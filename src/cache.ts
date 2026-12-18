import type { Plugin } from "obsidian";

type CacheBucket = Record<string, string>;
type CacheData = Record<string, CacheBucket>;

/** 没有插件归属的译文（旧缓存、备份或无法识别来源的页面）。 */
const GLOBAL_OWNER = "_global";

/** 提示词或译文语义改变时递增；忽略名单不受版本升级影响。 */
const CACHE_VERSION = 3;

/** 最多保留的译文条数；超出后按最近使用时间淘汰。 */
export const CACHE_MAX_ENTRIES = 20000;
/** 导入时单条原文或译文的最大长度，超过则跳过。 */
export const CACHE_IMPORT_MAX_TEXT = 2000;
/** 超过该天数未再使用的译文会失效并重新翻译。 */
export const CACHE_TTL_DAYS = 180;
const CACHE_TTL_MS = CACHE_TTL_DAYS * 24 * 60 * 60 * 1000;
/** 使用时间至少每天持久化一次，避免长期使用仍被误判为过期。 */
const USAGE_PERSIST_MS = 24 * 60 * 60 * 1000;

interface LegacyCacheFile {
	version?: number;
	entries?: CacheData;
	skip?: string[];
}

interface CacheIndex {
	version: number;
	/** 全局忽略名单；插件专属名单保存在各自的插件规则里。 */
	skip: string[];
}

/** 旧版按语言分片，仅用于升级迁移。 */
interface LegacyShard {
	version: number;
	lang: string;
	entries: CacheBucket;
	owners?: Record<string, string>;
	used?: Record<string, number>;
}

/** 新版按插件分文件，一个文件内包含该插件的全部目标语言。 */
interface CacheFile {
	version: number;
	pluginId: string;
	entries: CacheData;
	used: Record<string, Record<string, number>>;
}

export interface ReviewSnapshotItem {
	text: string;
	kind: "text" | "option";
}

export interface ReviewSnapshotData {
	signature: string;
	savedAt: number;
	items: ReviewSnapshotItem[];
}

/**
 * 译文缓存按插件分文件保存，同一插件内再按目标语言分桶。
 * 查询默认使用最近一次 activate() 设置的插件；找不到时只回退到无归属的通用缓存。
 */
export class TranslationCache {
	/** 插件 ID -> 目标语言 -> 原文 -> 译文。 */
	private buckets = new Map<string, CacheData>();
	/** 插件 ID -> 目标语言 -> 译文 -> 引用次数。 */
	private valueCounts = new Map<string, Map<string, Map<string, number>>>();
	/** 插件 ID -> 目标语言 -> 原文 -> 最近使用时间戳。 */
	private lastUsed = new Map<string, Map<string, Map<string, number>>>();
	private skipSet = new Set<string>();
	private saveTimer: number | null = null;
	/** 各插件最近一次选译清单，启动时读入，打开选译可直接同步取用。 */
	private readonly reviewSnapshots = new Map<string, ReviewSnapshotData>();
	/** 需要写盘的插件文件。 */
	private readonly dirtyOwners = new Set<string>();
	private indexDirty = false;
	private activeOwner = GLOBAL_OWNER;

	constructor(private readonly plugin: Plugin) {}

	/** 缓存不放在插件目录，避免频繁写文件触发 Obsidian 重载插件。 */
	private get cacheDir(): string {
		return `${this.plugin.app.vault.configDir}/settings-page-translator-cache`;
	}

	private get pluginsDir(): string {
		return `${this.cacheDir}/plugins`;
	}

	private get reviewDir(): string {
		return `${this.cacheDir}/review`;
	}

	private get legacyFilePath(): string {
		return `${this.plugin.app.vault.configDir}/settings-page-translator-cache.json`;
	}

	private get indexPath(): string {
		return `${this.cacheDir}/index.json`;
	}

	/** 设置页显示的缓存位置。 */
	get filePath(): string {
		return `${this.pluginsDir}/`;
	}

	private pluginPath(owner: string): string {
		return `${this.pluginsDir}/${encodeURIComponent(owner)}.json`;
	}

	private reviewPath(owner: string): string {
		return `${this.reviewDir}/${encodeURIComponent(owner)}.json`;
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
			if (await adapter.exists(this.pluginsDir)) {
				await this.loadPluginFiles();
			} else if (await adapter.exists(this.cacheDir)) {
				await this.migrateShards();
			} else if (await adapter.exists(this.legacyFilePath)) {
				await this.migrateLegacyFile();
			}
			this.rebuildValues();
			this.pruneExpired();
			await this.loadReviewSnapshots();
			// 清理结果立即落盘，避免每次启动重复清理同一批过期条目。
			if (this.dirtyOwners.size > 0) await this.flush();
		} catch (error) {
			console.error("[settings-page-translator] 读取缓存失败", error);
		}
	}

	private async readSkipList(): Promise<void> {
		const adapter = this.plugin.app.vault.adapter;
		if (!(await adapter.exists(this.indexPath))) return;
		try {
			const index = JSON.parse(await adapter.read(this.indexPath)) as Partial<CacheIndex>;
			this.skipSet = new Set(index.skip ?? []);
		} catch (error) {
			console.error("[settings-page-translator] 读取缓存索引失败", error);
		}
	}

	private async loadPluginFiles(): Promise<void> {
		const adapter = this.plugin.app.vault.adapter;
		await this.readSkipList();
		const listed = await adapter.list(this.pluginsDir);
		for (const path of listed.files) {
			if (!path.endsWith(".json")) continue;
			try {
				const file = JSON.parse(await adapter.read(path)) as Partial<CacheFile>;
				if (file.version !== CACHE_VERSION || !file.entries) continue;
				const owner = this.normalizeOwner(file.pluginId);
				this.buckets.set(owner, file.entries);
				const used = new Map<string, Map<string, number>>();
				for (const [lang, record] of Object.entries(file.used ?? {})) {
					used.set(lang, new Map(Object.entries(record)));
				}
				this.lastUsed.set(owner, used);
			} catch (error) {
				console.error(`[settings-page-translator] 读取插件缓存失败：${path}`, error);
			}
		}
	}

	/** 旧版按语言分片：读取后立即改写成按插件分文件。 */
	private async migrateShards(): Promise<void> {
		const adapter = this.plugin.app.vault.adapter;
		await this.readSkipList();
		const listed = await adapter.list(this.cacheDir);
		const legacyPaths: string[] = [];
		for (const path of listed.files) {
			if (path === this.indexPath || !path.endsWith(".json")) continue;
			try {
				const shard = JSON.parse(await adapter.read(path)) as Partial<LegacyShard>;
				if (shard.version !== 2 || !shard.entries || !shard.lang) continue;
				for (const [text, translation] of Object.entries(shard.entries)) {
					const owner = this.normalizeOwner(shard.owners?.[text]);
					this.set(text, shard.lang, translation, owner);
					const at = shard.used?.[text];
					if (at !== undefined) this.ensureUsed(owner, shard.lang).set(text, at);
				}
				legacyPaths.push(path);
			} catch (error) {
				console.error(`[settings-page-translator] 读取旧语言缓存失败：${path}`, error);
			}
		}
		this.indexDirty = true;
		// 写入成功后再清理旧分片，避免迁移中途失败导致译文丢失。
		if (await this.flush()) {
			for (const path of legacyPaths) await this.removeLegacyFile(path);
		}
	}

	/** 首次升级时读取旧单文件并立即改写。 */
	private async migrateLegacyFile(): Promise<void> {
		const adapter = this.plugin.app.vault.adapter;
		const parsed = JSON.parse(await adapter.read(this.legacyFilePath)) as LegacyCacheFile;
		if (parsed.version === 2 && parsed.entries) {
			for (const [lang, bucket] of Object.entries(parsed.entries)) {
				for (const [text, translation] of Object.entries(bucket)) {
					this.set(text, lang, translation, GLOBAL_OWNER);
				}
			}
		} else {
			console.info("[settings-page-translator] 旧缓存版本已过期，将重新翻译");
		}
		this.skipSet = new Set(parsed.skip ?? []);
		this.indexDirty = true;
		if (await this.flush()) await this.removeLegacyFile(this.legacyFilePath);
	}

	private async removeLegacyFile(path: string): Promise<void> {
		try {
			await this.plugin.app.vault.adapter.remove(path);
		} catch (error) {
			console.error(`[settings-page-translator] 清理旧缓存失败：${path}`, error);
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

	/** 清理超过有效期未使用的条目；缺失时间戳的旧缓存按当前时间继续保留。 */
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
					this.dirtyOwners.add(owner);
				}
				for (const text of Array.from(used.keys())) {
					if (!(text in bucket)) used.delete(text);
				}
				// 清空后的语言桶不再保留，避免插件文件里堆积空对象。
				if (Object.keys(bucket).length === 0) delete data[lang];
			}
		}
	}

	get(text: string, lang: string, owner?: string | null): string | undefined {
		const key = this.resolveOwner(owner);
		const value = this.lookup(key, text, lang);
		if (value !== undefined) return value;
		// 通用缓存只作为旧数据与无归属页面的兜底，不同插件之间不会互相读取。
		if (key !== GLOBAL_OWNER) return this.lookup(GLOBAL_OWNER, text, lang);
		return undefined;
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
			this.dirtyOwners.add(owner);
			this.scheduleSave();
			return undefined;
		}
		used.set(text, now);
		if (at === undefined || now - at > USAGE_PERSIST_MS) {
			this.dirtyOwners.add(owner);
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
		this.dirtyOwners.add(key);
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
		const bucket = this.getBucket(owner, lang);
		if (!bucket || !(text in bucket)) return false;
		this.decrementValue(owner, lang, bucket[text]);
		delete bucket[text];
		this.getUsed(owner, lang)?.delete(text);
		this.dirtyOwners.add(owner);
		return true;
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

	addSkip(text: string): void {
		const value = text.trim();
		if (!value || this.skipSet.has(value)) return;
		this.skipSet.add(value);
		this.indexDirty = true;
		this.scheduleSave();
	}

	removeSkip(text: string): void {
		const value = text.trim();
		if (!this.skipSet.has(value)) return;
		this.skipSet.delete(value);
		this.indexDirty = true;
		this.scheduleSave();
	}

	listSkips(): string[] {
		return Array.from(this.skipSet).sort((a, b) => a.localeCompare(b));
	}

	skipCount(): number {
		return this.skipSet.size;
	}

	replaceSkips(texts: string[]): void {
		this.skipSet = new Set(texts.map((t) => t.trim()).filter(Boolean));
		this.indexDirty = true;
		this.scheduleSave();
	}

	async clearSkips(): Promise<void> {
		this.skipSet.clear();
		this.indexDirty = true;
		await this.flush();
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
		const owners = Array.from(this.buckets.keys());
		this.buckets.clear();
		this.valueCounts.clear();
		this.lastUsed.clear();
		for (const owner of owners) this.dirtyOwners.add(owner);
		this.dirtyOwners.add(GLOBAL_OWNER);
		this.indexDirty = true;
		await this.flush();
	}

	/** 启动时把所有选译清单读入内存，之后打开选译无需等磁盘读取。 */
	private async loadReviewSnapshots(): Promise<void> {
		const adapter = this.plugin.app.vault.adapter;
		if (!(await adapter.exists(this.reviewDir))) return;
		try {
			const listed = await adapter.list(this.reviewDir);
			for (const path of listed.files) {
				if (!path.endsWith(".json")) continue;
				const name = path.slice(path.lastIndexOf("/") + 1, -5);
				let owner = name;
				try {
					owner = decodeURIComponent(name);
				} catch {
					// 文件名不是合法编码时按原名处理。
				}
				try {
					const data = this.parseReviewSnapshot(await adapter.read(path));
					if (data) this.reviewSnapshots.set(this.normalizeOwner(owner), data);
				} catch (error) {
					console.error(`[settings-page-translator] 读取选译快照失败：${path}`, error);
				}
			}
		} catch (error) {
			console.error("[settings-page-translator] 读取选译快照目录失败", error);
		}
	}

	private parseReviewSnapshot(raw: string): ReviewSnapshotData | null {
		try {
			const parsed = JSON.parse(raw) as Partial<ReviewSnapshotData>;
			if (!parsed.signature || !Array.isArray(parsed.items) || typeof parsed.savedAt !== "number") {
				return null;
			}
			const items: ReviewSnapshotItem[] = [];
			for (const item of parsed.items) {
				if (!item || typeof item.text !== "string" || !item.text) continue;
				items.push({
					text: item.text,
					kind: item.kind === "option" ? "option" : "text",
				});
			}
			return { signature: parsed.signature, savedAt: parsed.savedAt, items };
		} catch {
			return null;
		}
	}

	/** 同步读取内存中的选译清单；不存在时返回 null。 */
	getReviewSnapshot(owner: string): ReviewSnapshotData | null {
		return this.reviewSnapshots.get(this.normalizeOwner(owner)) ?? null;
	}

	async loadReviewSnapshot(owner: string): Promise<ReviewSnapshotData | null> {
		const key = this.normalizeOwner(owner);
		const cached = this.reviewSnapshots.get(key);
		if (cached) return cached;
		const adapter = this.plugin.app.vault.adapter;
		const path = this.reviewPath(key);
		if (!(await adapter.exists(path))) return null;
		try {
			const data = this.parseReviewSnapshot(await adapter.read(path));
			if (data) this.reviewSnapshots.set(key, data);
			return data;
		} catch (error) {
			console.error("[settings-page-translator] 读取选译快照失败", error);
			return null;
		}
	}

	async saveReviewSnapshot(owner: string, data: ReviewSnapshotData): Promise<void> {
		const key = this.normalizeOwner(owner);
		// 先更新内存，保证紧接着再次打开选译时能立即命中。
		this.reviewSnapshots.set(key, data);
		const adapter = this.plugin.app.vault.adapter;
		try {
			if (!(await adapter.exists(this.cacheDir))) await adapter.mkdir(this.cacheDir);
			if (!(await adapter.exists(this.reviewDir))) await adapter.mkdir(this.reviewDir);
			await adapter.write(this.reviewPath(key), JSON.stringify(data, null, "\t"));
		} catch (error) {
			console.error("[settings-page-translator] 保存选译快照失败", error);
		}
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
			this.dirtyOwners.add(item.owner);
			total -= 1;
		}
	}

	/** 只写变化的插件文件与索引；失败的文件保留脏标记，等待下次保存。 */
	async flush(): Promise<boolean> {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		this.evictIfNeeded();
		if (this.dirtyOwners.size === 0 && !this.indexDirty) return true;
		const adapter = this.plugin.app.vault.adapter;
		let succeeded = true;
		try {
			if (!(await adapter.exists(this.cacheDir))) await adapter.mkdir(this.cacheDir);
			if (!(await adapter.exists(this.pluginsDir))) await adapter.mkdir(this.pluginsDir);
			if (this.indexDirty) {
				const payload: CacheIndex = {
					version: CACHE_VERSION,
					skip: Array.from(this.skipSet),
				};
				await adapter.write(this.indexPath, JSON.stringify(payload, null, "\t"));
				this.indexDirty = false;
			}
			for (const owner of Array.from(this.dirtyOwners)) {
				const entries = this.buckets.get(owner) ?? {};
				const usedRecord: Record<string, Record<string, number>> = {};
				for (const [lang, map] of this.lastUsed.get(owner) ?? []) {
					const record: Record<string, number> = {};
					const bucket = entries[lang] ?? {};
					for (const [text, at] of map) {
						if (text in bucket) record[text] = at;
					}
					if (Object.keys(record).length > 0) usedRecord[lang] = record;
				}
				const payload: CacheFile = {
					version: CACHE_VERSION,
					pluginId: owner,
					entries,
					used: usedRecord,
				};
				try {
					await adapter.write(this.pluginPath(owner), JSON.stringify(payload, null, "\t"));
					this.dirtyOwners.delete(owner);
				} catch (error) {
					succeeded = false;
					console.error(`[settings-page-translator] 写入插件缓存失败：${owner}`, error);
				}
			}
		} catch (error) {
			succeeded = false;
			console.error("[settings-page-translator] 写入缓存索引失败", error);
		}
		return succeeded;
	}
}
