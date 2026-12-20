import type { Plugin } from "obsidian";
import {
	applyDynamicTemplate,
	buildDynamicTemplate,
	keepsDynamicPlaceholders,
} from "./dynamicText";

type CacheBucket = Record<string, string>;
type CacheData = Record<string, CacheBucket>;

/** 没有插件归属的译文（备份或无法识别来源的页面）。 */
const GLOBAL_OWNER = "_global";

/** 提示词或译文语义改变时递增；忽略名单不受版本升级影响。 */
const CACHE_VERSION = 4;

/** 最多保留的译文条数；超出后按最近使用时间淘汰。 */
export const CACHE_MAX_ENTRIES = 20000;
/** 导入时单条原文或译文的最大长度，超过则跳过。 */
export const CACHE_IMPORT_MAX_TEXT = 2000;
/** 超过该天数未再使用的译文会失效并重新翻译。 */
export const CACHE_TTL_DAYS = 180;
const CACHE_TTL_MS = CACHE_TTL_DAYS * 24 * 60 * 60 * 1000;
/** 使用时间至少每天持久化一次，避免长期使用仍被误判为过期。 */
const USAGE_PERSIST_MS = 24 * 60 * 60 * 1000;

/** 一个插件的一种目标语言一个 JSON 文件。 */
interface CacheFile {
	version: number;
	pluginId: string;
	lang: string;
	entries: CacheBucket;
	/** 原文 -> 最近使用时间戳。 */
	used: Record<string, number>;
	/** 动态文本模板缓存：原文模板 -> 译文模板（含 {V0} 等占位符）。 */
	templates?: CacheBucket;
}

/** 语言名用作文件名时替换掉各平台不允许的字符，保持中文等可读。 */
export function langFileStem(lang: string): string {
	const safe = lang
		.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/[. ]+$/g, "");
	return safe || "unknown";
}

function cleanBucket(raw: unknown): CacheBucket {
	const clean: CacheBucket = {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return clean;
	for (const [text, translation] of Object.entries(raw as Record<string, unknown>)) {
		if (typeof translation === "string") clean[text] = translation;
	}
	return clean;
}

/**
 * 译文缓存按「插件 + 目标语言」分文件、平铺在缓存根目录：
 * settings-page-translator-cache/<插件ID>@<语言>.json，每个文件内为平铺的原文 -> 译文。
 * 查询默认使用最近一次 activate() 设置的插件；找不到时回退到无归属的通用缓存。
 * 忽略名单保存在插件数据 settings.ignoredStrings，不落在缓存目录。
 */
export class TranslationCache {
	/** 插件 ID -> 目标语言 -> 原文 -> 译文。 */
	private buckets = new Map<string, CacheData>();
	/** 插件 ID -> 目标语言 -> 动态文本模板 -> 译文模板。 */
	private templates = new Map<string, CacheData>();
	/** 插件 ID -> 目标语言 -> 译文 -> 引用次数。 */
	private valueCounts = new Map<string, Map<string, Map<string, number>>>();
	/** 插件 ID -> 目标语言 -> 原文 -> 最近使用时间戳。 */
	private lastUsed = new Map<string, Map<string, Map<string, number>>>();
	private skipSet = new Set<string>();
	private saveTimer: number | null = null;
	/** 需要写盘的文件，键为 `插件ID\0语言`。 */
	private readonly dirty = new Set<string>();
	/** 串行化写盘，避免重叠 flush 用旧快照覆盖新内容。 */
	private flushQueue: Promise<void> = Promise.resolve();
	private activeOwner = GLOBAL_OWNER;

	constructor(private readonly plugin: Plugin) {}

	/** 缓存不放在插件目录，避免频繁写文件触发 Obsidian 重载插件。 */
	private get cacheDir(): string {
		return `${this.plugin.app.vault.configDir}/settings-page-translator-cache`;
	}

	/** 设置页显示的缓存位置。 */
	get filePath(): string {
		return `${this.cacheDir}/`;
	}

	private filePathFor(owner: string, lang: string): string {
		return `${this.cacheDir}/${encodeURIComponent(owner)}@${langFileStem(lang)}.json`;
	}

	private static dirtyKey(owner: string, lang: string): string {
		return `${owner}\u0000${lang}`;
	}

	private markDirty(owner: string, lang: string): void {
		this.dirty.add(TranslationCache.dirtyKey(owner, lang));
	}

	private normalizeOwner(owner?: string | null): string {
		const value = (owner ?? "").trim();
		return value || GLOBAL_OWNER;
	}

	/** 设置后续查询默认使用的插件；传空表示无归属的通用缓存。 */
	activate(owner?: string | null): void {
		this.activeOwner = this.normalizeOwner(owner);
	}

	getActiveOwner(): string {
		return this.activeOwner;
	}

	private resolveOwner(owner?: string | null): string {
		return owner === undefined ? this.activeOwner : this.normalizeOwner(owner);
	}

	async load(): Promise<void> {
		const adapter = this.plugin.app.vault.adapter;
		try {
			if (await adapter.exists(this.cacheDir)) {
				await this.loadPluginFiles();
			}
			this.rebuildValues();
			this.pruneExpired();
			// 过期条目清理结果立即写盘，避免每次启动重复处理同一批数据。
			if (this.dirty.size > 0) await this.flush();
		} catch (error) {
			console.error("[settings-page-translator] 读取缓存失败", error);
		}
	}

	/** 读取缓存根目录下按插件与语言保存的译文文件；其他文件（如手工放置的 JSON）一律跳过。 */
	private async loadPluginFiles(): Promise<void> {
		const adapter = this.plugin.app.vault.adapter;
		const listed = await adapter.list(this.cacheDir);
		const prefix = `${this.cacheDir}/`;
		const paths = listed.files.filter((path) => path.startsWith(prefix) && path.endsWith(".json"));

		for (const path of paths) {
			try {
				const raw = JSON.parse(await adapter.read(path)) as Record<string, unknown>;
				if (
					raw.version !== CACHE_VERSION ||
					typeof raw.lang !== "string" ||
					!raw.entries ||
					typeof raw.entries !== "object"
				) {
					continue;
				}
				const file = raw as unknown as CacheFile;
				const owner = this.normalizeOwner(file.pluginId);
				const lang = file.lang;
				this.ensureData(owner)[lang] = cleanBucket(file.entries);
				const templates = cleanBucket(file.templates);
				if (Object.keys(templates).length > 0) {
					let data = this.templates.get(owner);
					if (!data) {
						data = {};
						this.templates.set(owner, data);
					}
					data[lang] = templates;
				}
				const used = new Map<string, number>();
				for (const [text, at] of Object.entries(file.used ?? {})) {
					if (typeof at === "number" && Number.isFinite(at)) used.set(text, at);
				}
				if (used.size > 0) {
					let byLang = this.lastUsed.get(owner);
					if (!byLang) {
						byLang = new Map();
						this.lastUsed.set(owner, byLang);
					}
					byLang.set(lang, used);
				}
			} catch (error) {
				console.error(`[settings-page-translator] 读取插件缓存失败：${path}`, error);
			}
		}
	}

	private ensureData(owner: string): CacheData {
		let data = this.buckets.get(owner);
		if (!data) {
			data = {};
			this.buckets.set(owner, data);
		}
		return data;
	}

	private getBucket(owner: string, lang: string): CacheBucket | undefined {
		return this.buckets.get(owner)?.[lang];
	}

	private ensureBucket(owner: string, lang: string): CacheBucket {
		const data = this.ensureData(owner);
		if (!data[lang]) data[lang] = {};
		return data[lang];
	}

	private getUsed(owner: string, lang: string): Map<string, number> | undefined {
		return this.lastUsed.get(owner)?.get(lang);
	}

	private ensureUsed(owner: string, lang: string): Map<string, number> {
		let byLang = this.lastUsed.get(owner);
		if (!byLang) {
			byLang = new Map();
			this.lastUsed.set(owner, byLang);
		}
		let used = byLang.get(lang);
		if (!used) {
			used = new Map();
			byLang.set(lang, used);
		}
		return used;
	}

	private ensureCounts(owner: string, lang: string): Map<string, number> {
		let byLang = this.valueCounts.get(owner);
		if (!byLang) {
			byLang = new Map();
			this.valueCounts.set(owner, byLang);
		}
		let counts = byLang.get(lang);
		if (!counts) {
			counts = new Map();
			byLang.set(lang, counts);
		}
		return counts;
	}

	/** 清理超过有效期未使用的条目；缺失时间戳的条目按当前时间继续保留。 */
	private pruneExpired(now = Date.now()): void {
		for (const [owner, data] of this.buckets) {
			for (const [lang, bucket] of Object.entries(data)) {
				const used = this.ensureUsed(owner, lang);
				for (const [text, translation] of Object.entries(bucket)) {
					const at = used.get(text);
					if (at === undefined) {
						used.set(text, now);
						continue;
					}
					if (now - at <= CACHE_TTL_MS) continue;
					this.decrementValue(owner, lang, translation);
					delete bucket[text];
					used.delete(text);
					this.markDirty(owner, lang);
				}
				for (const text of Array.from(used.keys())) {
					if (!(text in bucket)) used.delete(text);
				}
				// 清空后的语言桶不再保留，对应缓存文件会在写盘时被移除。
				if (Object.keys(bucket).length === 0) {
					delete data[lang];
					this.markDirty(owner, lang);
				}
			}
		}
	}

	get(text: string, lang: string, owner?: string | null): string | undefined {
		const key = this.resolveOwner(owner);
		const value = this.lookup(key, text, lang);
		if (value !== undefined) return value;
		// 通用缓存只作为无归属页面的兜底，不同插件之间不会互相读取。
		if (key !== GLOBAL_OWNER) {
			const fallback = this.lookup(GLOBAL_OWNER, text, lang);
			if (fallback !== undefined) return fallback;
		}
		// 日期、时间等动态文本：命中模板后用当前值回填，避免每次变化都重新请求。
		const dynamic = this.lookupDynamic(key, text, lang);
		if (dynamic !== undefined) return dynamic;
		return key !== GLOBAL_OWNER ? this.lookupDynamic(GLOBAL_OWNER, text, lang) : undefined;
	}

	private lookupDynamic(owner: string, text: string, lang: string): string | undefined {
		const dynamic = buildDynamicTemplate(text);
		if (!dynamic) return undefined;
		const translatedTemplate = this.templates.get(owner)?.[lang]?.[dynamic.template];
		if (!translatedTemplate) return undefined;
		return applyDynamicTemplate(translatedTemplate, dynamic.values) ?? undefined;
	}

	/** 动态文本模板的缓存查询；主流程请求模板后用它回填所有共享该模板的文本。 */
	getTemplate(template: string, lang: string, owner?: string | null): string | undefined {
		const key = this.resolveOwner(owner);
		const own = this.templates.get(key)?.[lang]?.[template];
		if (own !== undefined) return own;
		if (key !== GLOBAL_OWNER) return this.templates.get(GLOBAL_OWNER)?.[lang]?.[template];
		return undefined;
	}

	/** 写入动态文本模板译文；占位符不完整的译文不缓存。 */
	setTemplate(template: string, lang: string, translation: string, owner?: string | null): void {
		if (!template || !translation || !keepsDynamicPlaceholders(template, translation)) return;
		const key = this.resolveOwner(owner);
		let data = this.templates.get(key);
		if (!data) {
			data = {};
			this.templates.set(key, data);
		}
		if (!data[lang]) data[lang] = {};
		if (data[lang][template] === translation) return;
		data[lang][template] = translation;
		this.markDirty(key, lang);
		this.scheduleSave();
	}

	private lookup(owner: string, text: string, lang: string): string | undefined {
		const bucket = this.getBucket(owner, lang);
		if (!bucket || !(text in bucket)) return undefined;
		const used = this.ensureUsed(owner, lang);
		const now = Date.now();
		const at = used.get(text);
		if (at !== undefined && now - at > CACHE_TTL_MS) {
			this.decrementValue(owner, lang, bucket[text]);
			delete bucket[text];
			used.delete(text);
			this.markDirty(owner, lang);
			this.scheduleSave();
			return undefined;
		}
		used.set(text, now);
		if (at === undefined || now - at > USAGE_PERSIST_MS) {
			this.markDirty(owner, lang);
			this.scheduleSave();
		}
		return bucket[text];
	}

	set(text: string, lang: string, translation: string, owner?: string | null): void {
		const key = this.resolveOwner(owner);
		const bucket = this.ensureBucket(key, lang);
		const used = this.ensureUsed(key, lang);
		const now = Date.now();
		const at = used.get(text);
		used.set(text, now);
		const previous = bucket[text];
		let dirty = previous !== translation || at === undefined || now - at > USAGE_PERSIST_MS;
		if (previous !== translation) {
			bucket[text] = translation;
			if (previous) this.decrementValue(key, lang, previous);
			this.incrementValue(key, lang, translation);
			dirty = true;
		}
		if (!dirty) return;
		this.markDirty(key, lang);
		this.scheduleSave();
	}

	/** 某个插件在某语言下当前保存的译文条数。 */
	countByOwner(lang: string, pluginId: string): number {
		const bucket = this.getBucket(this.normalizeOwner(pluginId), lang);
		return bucket ? Object.keys(bucket).length : 0;
	}

	async remove(text: string, lang: string, owner?: string | null): Promise<boolean> {
		const key = this.resolveOwner(owner);
		let removed = this.deleteFrom(key, lang, text);
		if (key !== GLOBAL_OWNER && this.deleteFrom(GLOBAL_OWNER, lang, text)) {
			removed = true;
		}
		if (removed) await this.flush();
		return removed;
	}

	/** 批量删除指定原文的译文，只写盘一次。 */
	async removeMany(texts: string[], lang: string, owner?: string | null): Promise<number> {
		const key = this.resolveOwner(owner);
		let removed = 0;
		for (const text of texts) {
			if (this.deleteFrom(key, lang, text)) removed += 1;
			if (key !== GLOBAL_OWNER && this.deleteFrom(GLOBAL_OWNER, lang, text)) removed += 1;
		}
		if (removed > 0) await this.flush();
		return removed;
	}

	private deleteFrom(owner: string, lang: string, text: string): boolean {
		let removed = false;
		const bucket = this.getBucket(owner, lang);
		if (bucket && text in bucket) {
			this.decrementValue(owner, lang, bucket[text]);
			delete bucket[text];
			this.getUsed(owner, lang)?.delete(text);
			this.markDirty(owner, lang);
			removed = true;
		}
		if (this.deleteTemplatesFor(owner, lang, text)) removed = true;
		return removed;
	}

	/** 删除与某原文对应的动态模板（强制重译或清理时同步失效）。 */
	private deleteTemplatesFor(owner: string, lang: string, text: string): boolean {
		const bucket = this.templates.get(owner)?.[lang];
		if (!bucket) return false;
		const keys = new Set<string>();
		if (/[{｛]\s*V\s*\d+\s*[}｝]/i.test(text)) keys.add(text);
		const dynamic = buildDynamicTemplate(text);
		if (dynamic) keys.add(dynamic.template);
		let removed = false;
		for (const key of keys) {
			if (!(key in bucket)) continue;
			delete bucket[key];
			removed = true;
		}
		if (removed) {
			this.markDirty(owner, lang);
			this.scheduleSave();
		}
		return removed;
	}

	private incrementValue(owner: string, lang: string, value: string): void {
		const counts = this.ensureCounts(owner, lang);
		counts.set(value, (counts.get(value) ?? 0) + 1);
	}

	private decrementValue(owner: string, lang: string, value: string): void {
		const counts = this.valueCounts.get(owner)?.get(lang);
		if (!counts) return;
		const next = (counts.get(value) ?? 0) - 1;
		if (next > 0) counts.set(value, next);
		else counts.delete(value);
	}

	isTranslation(lang: string, text: string, owner?: string | null): boolean {
		const key = this.resolveOwner(owner);
		if (this.valueCounts.get(key)?.get(lang)?.has(text)) return true;
		return key !== GLOBAL_OWNER
			? (this.valueCounts.get(GLOBAL_OWNER)?.get(lang)?.has(text) ?? false)
			: false;
	}

	isSkipped(text: string): boolean {
		return this.skipSet.has(text);
	}

	/** 忽略名单只在内存中维护，持久化由插件数据 settings.ignoredStrings 负责。 */
	addSkip(text: string): void {
		const value = text.trim();
		if (!value || this.skipSet.has(value)) return;
		this.skipSet.add(value);
	}

	removeSkip(text: string): void {
		const value = text.trim();
		if (!this.skipSet.has(value)) return;
		this.skipSet.delete(value);
	}

	listSkips(): string[] {
		return Array.from(this.skipSet).sort((a, b) => a.localeCompare(b));
	}

	skipCount(): number {
		return this.skipSet.size;
	}

	replaceSkips(texts: string[]): void {
		this.skipSet = new Set(texts.map((t) => t.trim()).filter(Boolean));
	}

	clearSkips(): void {
		this.skipSet.clear();
	}

	private rebuildValues(): void {
		this.valueCounts.clear();
		for (const [owner, data] of this.buckets) {
			for (const [lang, bucket] of Object.entries(data)) {
				const counts = this.ensureCounts(owner, lang);
				for (const value of Object.values(bucket)) {
					counts.set(value, (counts.get(value) ?? 0) + 1);
				}
			}
		}
	}

	count(): number {
		let total = 0;
		for (const data of this.buckets.values()) {
			for (const bucket of Object.values(data)) total += Object.keys(bucket).length;
		}
		return total;
	}

	/** 当前插件（或指定插件）在某语言下的译文；包含无归属的通用兜底。 */
	entriesFor(lang: string, owner?: string | null): Array<[string, string]> {
		const key = this.resolveOwner(owner);
		const result = new Map<string, string>(Object.entries(this.getBucket(key, lang) ?? {}));
		if (key !== GLOBAL_OWNER) {
			for (const [text, translation] of Object.entries(this.getBucket(GLOBAL_OWNER, lang) ?? {})) {
				if (!result.has(text)) result.set(text, translation);
			}
		}
		return Array.from(result.entries());
	}

	/** 所有插件的译文，用于缓存管理页展示；同一原文可能因插件隔离而出现多条。 */
	entriesWithOwner(lang: string): Array<{ original: string; translated: string; owner: string }> {
		const result: Array<{ original: string; translated: string; owner: string }> = [];
		for (const [owner, data] of this.buckets) {
			for (const [original, translated] of Object.entries(data[lang] ?? {})) {
				result.push({ original, translated, owner });
			}
		}
		return result;
	}

	/** 缓存中已有的全部目标语言，供缓存管理切换查看。 */
	availableLanguages(): string[] {
		const langs = new Set<string>();
		for (const data of this.buckets.values()) {
			for (const [lang, bucket] of Object.entries(data)) {
				if (Object.keys(bucket).length > 0) langs.add(lang);
			}
		}
		for (const data of this.templates.values()) {
			for (const [lang, bucket] of Object.entries(data)) {
				if (Object.keys(bucket).length > 0) langs.add(lang);
			}
		}
		return Array.from(langs).sort((a, b) => a.localeCompare(b));
	}

	/** 某语言下各插件（含通用）的译文条数，用于缓存管理列表。 */
	ownersFor(lang: string): Array<{ owner: string; count: number }> {
		const result: Array<{ owner: string; count: number }> = [];
		for (const [owner, data] of this.buckets) {
			const count = Object.keys(data[lang] ?? {}).length;
			if (count > 0) result.push({ owner, count });
		}
		return result.sort((a, b) => b.count - a.count || a.owner.localeCompare(b.owner));
	}

	/** 所有曾有缓存的插件 ID（用于识别已卸载插件的残留缓存）。 */
	listOwners(): string[] {
		const owners = new Set<string>();
		for (const [owner, data] of this.buckets) {
			for (const bucket of Object.values(data)) {
				if (Object.keys(bucket).length > 0) owners.add(owner);
			}
		}
		for (const [owner, data] of this.templates) {
			for (const bucket of Object.values(data)) {
				if (Object.keys(bucket).length > 0) owners.add(owner);
			}
		}
		return Array.from(owners);
	}

	listOriginals(): string[] {
		const originals = new Set<string>();
		for (const data of this.buckets.values()) {
			for (const bucket of Object.values(data)) {
				for (const text of Object.keys(bucket)) originals.add(text);
			}
		}
		return Array.from(originals);
	}

	exportEntries(): CacheData {
		const merged: CacheData = {};
		for (const data of this.buckets.values()) {
			for (const [lang, bucket] of Object.entries(data)) {
				merged[lang] = { ...(merged[lang] ?? {}), ...bucket };
			}
		}
		return JSON.parse(JSON.stringify(merged)) as CacheData;
	}

	/** 备份用：原文 -> 所属插件，导入时恢复插件归属。 */
	exportOwners(): Record<string, Record<string, string>> {
		const owners: Record<string, Record<string, string>> = {};
		for (const [owner, data] of this.buckets) {
			if (owner === GLOBAL_OWNER) continue;
			for (const [lang, bucket] of Object.entries(data)) {
				if (!owners[lang]) owners[lang] = {};
				for (const text of Object.keys(bucket)) owners[lang][text] = owner;
			}
		}
		return owners;
	}

	async importEntries(
		entries: unknown,
		owners?: unknown
	): Promise<{ imported: number; skipped: number }> {
		if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
			throw new Error("译文缓存格式不正确");
		}
		const ownerMap = (owners && typeof owners === "object" && !Array.isArray(owners))
			? owners as Record<string, Record<string, string>>
			: {};
		let imported = 0;
		let skipped = 0;
		for (const [lang, bucket] of Object.entries(entries as Record<string, unknown>)) {
			if (!bucket || typeof bucket !== "object" || Array.isArray(bucket)) continue;
			for (const [text, translation] of Object.entries(bucket as Record<string, unknown>)) {
				if (typeof translation !== "string") {
					skipped += 1;
					continue;
				}
				if (
					!text ||
					text.length > CACHE_IMPORT_MAX_TEXT ||
					translation.length > CACHE_IMPORT_MAX_TEXT ||
					imported >= CACHE_MAX_ENTRIES
				) {
					skipped += 1;
					continue;
				}
				const owner = this.normalizeOwner(ownerMap[lang]?.[text]);
				if (this.get(text, lang, owner) === translation) continue;
				this.set(text, lang, translation, owner);
				imported += 1;
			}
		}
		await this.flush();
		return { imported, skipped };
	}

	async clear(): Promise<void> {
		const keys = new Set<string>();
		for (const [owner, data] of this.buckets) {
			for (const lang of Object.keys(data)) keys.add(TranslationCache.dirtyKey(owner, lang));
		}
		for (const [owner, data] of this.templates) {
			for (const lang of Object.keys(data)) keys.add(TranslationCache.dirtyKey(owner, lang));
		}
		for (const key of keys) this.dirty.add(key);
		this.buckets.clear();
		this.templates.clear();
		this.valueCounts.clear();
		this.lastUsed.clear();
		await this.flush();
	}

	/** 清理某一种目标语言的全部缓存（含通用缓存与动态模板），返回清理的条数。 */
	async clearLanguage(lang: string): Promise<number> {
		let removed = 0;
		const owners = new Set<string>([...this.buckets.keys(), ...this.templates.keys()]);
		for (const owner of owners) {
			const bucket = this.buckets.get(owner)?.[lang];
			if (bucket) removed += Object.keys(bucket).length;
			const templates = this.templates.get(owner)?.[lang];
			if (templates) removed += Object.keys(templates).length;
			const data = this.buckets.get(owner);
			if (data && lang in data) delete data[lang];
			const templateData = this.templates.get(owner);
			if (templateData && lang in templateData) delete templateData[lang];
			this.lastUsed.get(owner)?.delete(lang);
			this.valueCounts.get(owner)?.delete(lang);
			this.markDirty(owner, lang);
		}
		if (owners.size > 0) await this.flush();
		return removed;
	}

	/** 清理某个插件的缓存；不传语言时清理该插件的全部语言。返回清理的条数。 */
	async clearOwner(owner: string, lang?: string): Promise<number> {
		const key = this.normalizeOwner(owner);
		let removed = 0;
		const langs = new Set<string>();
		const data = this.buckets.get(key);
		if (data) {
			for (const [itemLang, bucket] of Object.entries(data)) {
				if (lang !== undefined && itemLang !== lang) continue;
				langs.add(itemLang);
				removed += Object.keys(bucket).length;
				delete data[itemLang];
			}
		}
		const templateData = this.templates.get(key);
		if (templateData) {
			for (const [itemLang, bucket] of Object.entries(templateData)) {
				if (lang !== undefined && itemLang !== lang) continue;
				langs.add(itemLang);
				removed += Object.keys(bucket).length;
				delete templateData[itemLang];
			}
		}
		for (const itemLang of langs) {
			if (lang === undefined || itemLang === lang) {
				this.lastUsed.get(key)?.delete(itemLang);
				this.valueCounts.get(key)?.delete(itemLang);
				this.markDirty(key, itemLang);
			}
		}
		if (langs.size > 0) await this.flush();
		return removed;
	}

	private scheduleSave(): void {
		if (this.saveTimer !== null) return;
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.flush();
		}, 600);
	}

	/** 超过容量上限时，按最近使用时间淘汰最旧条目。 */
	private evictIfNeeded(): void {
		let total = this.count();
		if (total <= CACHE_MAX_ENTRIES) return;
		const candidates: Array<{ owner: string; lang: string; text: string; used: number }> = [];
		for (const [owner, data] of this.buckets) {
			for (const [lang, bucket] of Object.entries(data)) {
				const used = this.getUsed(owner, lang);
				for (const text of Object.keys(bucket)) {
					candidates.push({ owner, lang, text, used: used?.get(text) ?? 0 });
				}
			}
		}
		candidates.sort((a, b) => a.used - b.used);
		const removeCount = total - CACHE_MAX_ENTRIES;
		for (let index = 0; index < removeCount; index += 1) {
			const item = candidates[index];
			if (!item) continue;
			const bucket = this.getBucket(item.owner, item.lang);
			if (!bucket || !(item.text in bucket)) continue;
			this.decrementValue(item.owner, item.lang, bucket[item.text]);
			delete bucket[item.text];
			this.getUsed(item.owner, item.lang)?.delete(item.text);
			this.markDirty(item.owner, item.lang);
			total -= 1;
		}
	}

	/** 只写变化的分语言文件；失败的文件保留脏标记，等待下次保存。多次调用按顺序串行写盘。 */
	flush(): Promise<boolean> {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		const run = this.flushQueue.then(() => this.runFlush());
		this.flushQueue = run.then(() => undefined, () => undefined);
		return run;
	}

	private async runFlush(): Promise<boolean> {
		// 没有变化时直接返回：扫描结束后都会调用 flush，避免每次都遍历全部条目做淘汰检查。
		if (this.dirty.size === 0) return true;
		this.evictIfNeeded();
		const adapter = this.plugin.app.vault.adapter;
		let succeeded = true;
		try {
			if (!(await adapter.exists(this.cacheDir))) await adapter.mkdir(this.cacheDir);
			for (const key of Array.from(this.dirty)) {
				// 先认领本次写入：写盘期间的新改动会重新标脏，留到下一轮 flush，不会被末尾清理吞掉。
				this.dirty.delete(key);
				const separator = key.indexOf("\u0000");
				const owner = key.slice(0, separator);
				const lang = key.slice(separator + 1);
				const entries = this.getBucket(owner, lang) ?? {};
				const templates = this.templates.get(owner)?.[lang] ?? {};
				const path = this.filePathFor(owner, lang);
				const hasEntries = Object.keys(entries).length > 0;
				const hasTemplates = Object.keys(templates).length > 0;
				try {
					if (!hasEntries && !hasTemplates) {
						// 空缓存不保留空文件，清理后目录保持干净。
						if (await adapter.exists(path)) await adapter.remove(path);
						continue;
					}
					const usedRecord: Record<string, number> = {};
					for (const [text, at] of this.getUsed(owner, lang) ?? []) {
						if (text in entries) usedRecord[text] = at;
					}
					const payload: CacheFile = {
						version: CACHE_VERSION,
						pluginId: owner,
						lang,
						entries,
						used: usedRecord,
						...(hasTemplates ? { templates } : {}),
					};
					// 保留缩进排版，方便直接打开缓存文件阅读和手工修改。
					await adapter.write(path, JSON.stringify(payload, null, "\t"));
				} catch (error) {
					this.dirty.add(key);
					succeeded = false;
					console.error(`[settings-page-translator] 写入插件缓存失败：${owner} / ${lang}`, error);
				}
			}
		} catch (error) {
			succeeded = false;
			console.error("[settings-page-translator] 写入缓存失败", error);
		}
		return succeeded;
	}
}
