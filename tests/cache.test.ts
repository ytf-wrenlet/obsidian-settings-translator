import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CACHE_IMPORT_MAX_TEXT, CACHE_TTL_DAYS, TranslationCache } from "../src/cache";

const DIR = ".obsidian/settings-page-translator-cache";
const langFile = (owner: string, lang = "简体中文") => `${DIR}/${owner}@${lang}.json`;
const GLOBAL_FILE = langFile("_global");

class MemoryAdapter {
	files: Record<string, string> = {};
	written: string[] = [];
	private readonly dirs = new Set<string>();

	async exists(path: string): Promise<boolean> {
		return this.dirs.has(path) || path in this.files ||
			Object.keys(this.files).some((file) => file.startsWith(`${path}/`));
	}

	async mkdir(path: string): Promise<void> {
		this.dirs.add(path);
	}

	async read(path: string): Promise<string> {
		if (!(path in this.files)) throw new Error(`missing ${path}`);
		return this.files[path];
	}

	async write(path: string, content: string): Promise<void> {
		this.files[path] = content;
		this.written.push(path);
	}

	async remove(path: string): Promise<void> {
		delete this.files[path];
	}

	async list(path: string): Promise<{ files: string[]; folders: string[] }> {
		return {
			files: Object.keys(this.files).filter((file) => file.startsWith(`${path}/`)),
			folders: [],
		};
	}
}

function makePlugin(adapter: MemoryAdapter) {
	return { app: { vault: { configDir: ".obsidian", adapter } } } as never;
}

beforeEach(() => {
	vi.stubGlobal("window", {
		setTimeout: globalThis.setTimeout.bind(globalThis),
		clearTimeout: globalThis.clearTimeout.bind(globalThis),
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("TranslationCache 按插件分文件、平铺在缓存根目录", () => {
	it("译文直接写在缓存根目录，且只写入发生变化的插件文件", async () => {
		const adapter = new MemoryAdapter();
		const cache = new TranslationCache(makePlugin(adapter));
		cache.set("hello", "简体中文", "你好");
		await cache.flush();
		expect(cache.get("hello", "简体中文")).toBe("你好");
		expect(adapter.files[GLOBAL_FILE]).toBeDefined();
		// 缓存根目录下没有 plugins/ 等子目录，文件平铺保存。
		expect(Object.keys(adapter.files).every((path) => !path.includes("/plugins/"))).toBe(true);

		adapter.written = [];
		cache.set("world", "简体中文", "世界");
		await cache.flush();
		expect(adapter.written).toEqual([GLOBAL_FILE]);
	});

	it("写盘的译文文件使用缩进排版，便于直接打开阅读和修改", async () => {
		const adapter = new MemoryAdapter();
		const cache = new TranslationCache(makePlugin(adapter));
		cache.set("Save", "简体中文", "保存");
		cache.set("Query", "简体中文", "查询");
		await cache.flush();
		const content = adapter.files[GLOBAL_FILE];
		// 不再是挤在一行的紧凑 JSON：包含换行和 Tab 缩进，且能被正常解析。
		expect(content).toContain("\n\t");
		const parsed = JSON.parse(content);
		expect(parsed.lang).toBe("简体中文");
		expect(parsed.entries.Save).toBe("保存");
		expect(content).toBe(JSON.stringify(parsed, null, "\t"));

		const reloaded = new TranslationCache(makePlugin(adapter));
		await reloaded.load();
		expect(reloaded.get("Query", "简体中文")).toBe("查询");
	});

	it("可以从根目录的插件文件重新加载译文；忽略名单不落在缓存目录", async () => {
		const adapter = new MemoryAdapter();
		const plugin = makePlugin(adapter);
		const first = new TranslationCache(plugin);
		first.set("Save", "简体中文", "保存");
		first.addSkip("Version");
		await first.flush();

		const second = new TranslationCache(plugin);
		await second.load();
		expect(second.get("Save", "简体中文")).toBe("保存");
		// 忽略名单的持久化源是插件数据 settings.ignoredStrings，缓存不负责重载它。
		expect(second.isSkipped("Version")).toBe(false);
		expect(second.count()).toBe(1);
	});

	it("不同插件之间完全隔离，只回退到通用缓存", async () => {
		const adapter = new MemoryAdapter();
		const plugin = makePlugin(adapter);
		const cache = new TranslationCache(plugin);
		cache.set("Save", "简体中文", "保存", "dataview");
		cache.set("Save", "简体中文", "储存", "quickadd");
		cache.set("Global", "简体中文", "全局");

		expect(cache.get("Save", "简体中文", "dataview")).toBe("保存");
		expect(cache.get("Save", "简体中文", "quickadd")).toBe("储存");
		expect(cache.get("Save", "简体中文", "other")).toBeUndefined();
		expect(cache.get("Global", "简体中文", "dataview")).toBe("全局");

		const forDataView = new Map(cache.entriesFor("简体中文", "dataview"));
		expect(forDataView.get("Save")).toBe("保存");
		expect(forDataView.get("Global")).toBe("全局");
		expect(Array.from(forDataView.values())).not.toContain("储存");

		cache.activate("quickadd");
		expect(cache.get("Save", "简体中文")).toBe("储存");
		expect(cache.getActiveOwner()).toBe("quickadd");

		await cache.flush();
		expect(adapter.files[langFile("dataview")]).toBeDefined();
		expect(adapter.files[langFile("quickadd")]).toBeDefined();
		expect(adapter.files[GLOBAL_FILE]).toBeDefined();
	});

	it("按来源插件统计译文数量，重载后保留并在删除时减少", async () => {
		const adapter = new MemoryAdapter();
		const plugin = makePlugin(adapter);
		const cache = new TranslationCache(plugin);
		cache.set("Save", "简体中文", "保存", "dataview");
		cache.set("Query", "简体中文", "查询", "dataview");
		cache.set("Note", "简体中文", "笔记", "quickadd");
		expect(cache.countByOwner("简体中文", "dataview")).toBe(2);
		await cache.flush();

		const reloaded = new TranslationCache(plugin);
		await reloaded.load();
		expect(reloaded.countByOwner("简体中文", "dataview")).toBe(2);
		expect(reloaded.countByOwner("简体中文", "quickadd")).toBe(1);

		await reloaded.remove("Save", "简体中文", "dataview");
		expect(reloaded.countByOwner("简体中文", "dataview")).toBe(1);
		expect(reloaded.get("Query", "简体中文", "dataview")).toBe("查询");
	});

	it("清空译文时移除缓存文件，忽略名单保留在内存且不落盘", async () => {
		const adapter = new MemoryAdapter();
		const plugin = makePlugin(adapter);
		const cache = new TranslationCache(plugin);
		cache.set("Save", "简体中文", "保存");
		cache.addSkip("Version");
		await cache.flush();
		await cache.clear();

		expect(adapter.files[GLOBAL_FILE]).toBeUndefined();
		expect(cache.isSkipped("Version")).toBe(true);
		expect(cache.count()).toBe(0);
	});

	it("超过有效期未使用的译文视为未命中，并写入使用时间", async () => {
		const adapter = new MemoryAdapter();
		const plugin = makePlugin(adapter);
		const cache = new TranslationCache(plugin);
		cache.set("Save", "简体中文", "保存");
		await cache.flush();
		const file = JSON.parse(adapter.files[GLOBAL_FILE]);
		expect(typeof file.used?.Save).toBe("number");

		const now = Date.now();
		const later = now + (CACHE_TTL_DAYS + 1) * 24 * 60 * 60 * 1000;
		const spy = vi.spyOn(Date, "now").mockReturnValue(later);
		expect(cache.get("Save", "简体中文")).toBeUndefined();
		expect(cache.count()).toBe(0);
		spy.mockRestore();
		await cache.flush();
	});

	it("启动时清理过期条目并立即写盘", async () => {
		const adapter = new MemoryAdapter();
		const plugin = makePlugin(adapter);
		const cache = new TranslationCache(plugin);
		cache.set("Save", "简体中文", "保存");
		await cache.flush();
		const file = JSON.parse(adapter.files[GLOBAL_FILE]);
		file.used.Save = Date.now() - (CACHE_TTL_DAYS + 1) * 24 * 60 * 60 * 1000;
		adapter.files[GLOBAL_FILE] = JSON.stringify(file);

		const reloaded = new TranslationCache(plugin);
		await reloaded.load();
		expect(reloaded.count()).toBe(0);
		// 清理结果在 load() 内已经写回：空缓存文件被移除，不必等下一次翻译。
		expect(adapter.files[GLOBAL_FILE]).toBeUndefined();
	});

	it("导入时跳过超长或非字符串缓存", async () => {
		const adapter = new MemoryAdapter();
		const cache = new TranslationCache(makePlugin(adapter));
		const longText = "x".repeat(CACHE_IMPORT_MAX_TEXT + 1);
		const result = await cache.importEntries({
			"简体中文": { Save: "保存", [longText]: "过长" },
			English: { Hello: 1 },
		});
		expect(result.imported).toBe(1);
		expect(result.skipped).toBe(2);
	});

	it("导出时的插件归属可在导入后恢复", async () => {
		const adapter = new MemoryAdapter();
		const cache = new TranslationCache(makePlugin(adapter));
		cache.set("Save", "简体中文", "保存", "dataview");
		cache.set("Note", "简体中文", "笔记", "quickadd");

		const imported = new TranslationCache(makePlugin(new MemoryAdapter()));
		await imported.importEntries(cache.exportEntries(), cache.exportOwners());
		expect(imported.get("Save", "简体中文", "dataview")).toBe("保存");
		expect(imported.get("Note", "简体中文", "quickadd")).toBe("笔记");
		expect(imported.get("Save", "简体中文", "quickadd")).toBeUndefined();
	});

	it("批量删除译文只写盘一次", async () => {
		const adapter = new MemoryAdapter();
		const plugin = makePlugin(adapter);
		const cache = new TranslationCache(plugin);
		cache.set("Save", "简体中文", "保存");
		cache.set("Query", "简体中文", "查询");
		await cache.flush();
		adapter.written = [];

		const removed = await cache.removeMany(["Save", "Missing"], "简体中文");
		expect(removed).toBe(1);
		expect(cache.count()).toBe(1);
		expect(adapter.written).toEqual([GLOBAL_FILE]);

		adapter.written = [];
		expect(await cache.removeMany(["Query"], "简体中文")).toBe(1);
		// 全部删除后不保留空文件，目录保持干净。
		expect(adapter.files[GLOBAL_FILE]).toBeUndefined();
	});

	it("动态日期时间按模板缓存，时间变化后本地回填并随文件持久化", async () => {
		const adapter = new MemoryAdapter();
		const plugin = makePlugin(adapter);
		const cache = new TranslationCache(plugin);
		const template = "Currently: {V0} {V1} - {V2} {V3}, {V4}";
		const translated = "当前：{V1} {V0} - {V4}年{V2}月{V3}日";
		cache.setTemplate(template, "简体中文", translated, "dataview");

		expect(cache.get("Currently: 5:04 下午 - 12 20, 2026", "简体中文", "dataview")).toBe(
			"当前：下午 5:04 - 2026年12月20日"
		);
		expect(cache.get("Currently: 10:15 上午 - 12 21, 2026", "简体中文", "dataview")).toBe(
			"当前：上午 10:15 - 2026年12月21日"
		);
		// 模板与普通译文一样按插件隔离。
		expect(cache.get("Currently: 5:04 下午 - 12 20, 2026", "简体中文", "quickadd")).toBeUndefined();

		await cache.flush();
		const reloaded = new TranslationCache(plugin);
		await reloaded.load();
		expect(reloaded.get("Currently: 11:59 下午 - 12 31, 2026", "简体中文", "dataview")).toBe(
			"当前：下午 11:59 - 2026年12月31日"
		);

		// 缺失占位符的译文拒绝写入模板缓存。
		reloaded.setTemplate("Currently: {V0}", "简体中文", "当前：", "quickadd");
		expect(reloaded.getTemplate("Currently: {V0}", "简体中文", "quickadd")).toBeUndefined();

		// 强制重译 / 批量删除时同步失效模板。
		await reloaded.removeMany([template], "简体中文", "dataview");
		expect(reloaded.get("Currently: 5:04 下午 - 12 20, 2026", "简体中文", "dataview")).toBeUndefined();
	});

	it("不同语言分别保存为独立文件，互不干扰", async () => {
		const adapter = new MemoryAdapter();
		const cache = new TranslationCache(makePlugin(adapter));
		cache.set("Save", "简体中文", "保存", "dataview");
		cache.set("Save", "English", "Save now", "dataview");
		await cache.flush();
		expect(adapter.files[langFile("dataview", "简体中文")]).toBeDefined();
		expect(adapter.files[langFile("dataview", "English")]).toBeDefined();
		expect(adapter.files[langFile("dataview")]).not.toBe(langFile("dataview", "English"));
		expect(Object.keys(adapter.files)).toHaveLength(2);

		cache.set("Query", "English", "Query now", "dataview");
		adapter.written = [];
		await cache.flush();
		// 只重写发生变化的那一种语言。
		expect(adapter.written).toEqual([langFile("dataview", "English")]);

		const reloaded = new TranslationCache(makePlugin(adapter));
		await reloaded.load();
		expect(reloaded.get("Save", "简体中文", "dataview")).toBe("保存");
		expect(reloaded.get("Query", "English", "dataview")).toBe("Query now");
	});

	it("非当前版本的缓存文件会被忽略", async () => {
		const adapter = new MemoryAdapter();
		const oldPath = `${DIR}/old.json`;
		adapter.files[oldPath] = JSON.stringify({
			version: 1,
			pluginId: "dataview",
			entries: { "简体中文": { Save: "保存" } },
		});
		const cache = new TranslationCache(makePlugin(adapter));
		await cache.load();
		expect(cache.get("Save", "简体中文", "dataview")).toBeUndefined();
		expect(cache.count()).toBe(0);
	});

	it("可按语言或按插件清理缓存，并统计语言与归属", async () => {
		const adapter = new MemoryAdapter();
		const cache = new TranslationCache(makePlugin(adapter));
		cache.set("Save", "简体中文", "保存", "dataview");
		cache.set("Query", "简体中文", "查询", "dataview");
		cache.set("Note", "简体中文", "笔记", "quickadd");
		cache.set("Save", "English", "Save now", "dataview");
		await cache.flush();

		expect(cache.availableLanguages()).toEqual(["English", "简体中文"]);
		expect(cache.ownersFor("简体中文")).toEqual([
			{ owner: "dataview", count: 2 },
			{ owner: "quickadd", count: 1 },
		]);
		expect(cache.listOwners().sort()).toEqual(["dataview", "quickadd"]);

		// 按语言清理只影响该语言。
		expect(await cache.clearLanguage("English")).toBe(1);
		expect(cache.get("Save", "English", "dataview")).toBeUndefined();
		expect(cache.get("Save", "简体中文", "dataview")).toBe("保存");
		expect(adapter.files[langFile("dataview", "English")]).toBeUndefined();

		// 按插件清理该插件的全部语言。
		cache.set("Save", "English", "Save now", "dataview");
		await cache.flush();
		expect(await cache.clearOwner("dataview")).toBe(3);
		expect(cache.get("Save", "简体中文", "dataview")).toBeUndefined();
		expect(cache.get("Save", "English", "dataview")).toBeUndefined();
		expect(adapter.files[langFile("dataview")]).toBeUndefined();
		expect(adapter.files[langFile("dataview", "English")]).toBeUndefined();
		expect(cache.get("Note", "简体中文", "quickadd")).toBe("笔记");
	});

	it("写盘期间新增的译文不会被并发 flush 吞掉", async () => {
		const adapter = new MemoryAdapter();
		const originalWrite = adapter.write.bind(adapter);
		let release: (() => void) | null = null;
		let started!: () => void;
		const writeStarted = new Promise<void>((resolve) => {
			started = resolve;
		});
		let holdFirst = true;
		adapter.write = async (path, content) => {
			if (path === GLOBAL_FILE && holdFirst) {
				holdFirst = false;
				await new Promise<void>((resolve) => {
					release = resolve;
					started();
				});
			}
			await originalWrite(path, content);
		};
		const cache = new TranslationCache(makePlugin(adapter));
		cache.set("Save", "简体中文", "保存");
		const first = cache.flush();
		await writeStarted;
		// 第一次写盘尚未结束时又新增条目：必须在下一轮 flush 写入，不能因脏标记被清掉而丢失。
		cache.set("Query", "简体中文", "查询");
		release?.();
		expect(await first).toBe(true);
		await cache.flush();
		const parsed = JSON.parse(adapter.files[GLOBAL_FILE]);
		expect(parsed.entries).toEqual({ Save: "保存", Query: "查询" });
	});
});
