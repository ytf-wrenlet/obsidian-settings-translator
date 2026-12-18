import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CACHE_IMPORT_MAX_TEXT, CACHE_TTL_DAYS, TranslationCache } from "../src/cache";

const DIR = ".obsidian/settings-page-translator-cache";
const PLUGINS = `${DIR}/plugins`;
const REVIEW = `${DIR}/review`;
const LEGACY = ".obsidian/settings-page-translator-cache.json";
const GLOBAL_FILE = `${PLUGINS}/_global.json`;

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

describe("TranslationCache 按插件分文件", () => {
	it("迁移旧单文件，并且只写入发生变化的插件文件", async () => {
		const adapter = new MemoryAdapter();
		adapter.files[LEGACY] = JSON.stringify({
			version: 2,
			entries: {
				"简体中文": { hello: "你好" },
				English: { "你好": "hello" },
			},
			skip: ["Keep"],
		});
		const cache = new TranslationCache(makePlugin(adapter));
		await cache.load();
		expect(cache.get("hello", "简体中文")).toBe("你好");
		expect(cache.isSkipped("Keep")).toBe(true);
		expect(adapter.files[`${DIR}/index.json`]).toBeDefined();
		expect(adapter.files[GLOBAL_FILE]).toBeDefined();

		adapter.written = [];
		cache.set("world", "简体中文", "世界");
		await cache.flush();
		expect(adapter.written).toEqual([GLOBAL_FILE]);
	});

	it("迁移旧语言分片并保留插件归属", async () => {
		const adapter = new MemoryAdapter();
		adapter.files[`${DIR}/${encodeURIComponent("简体中文")}.json`] = JSON.stringify({
			version: 2,
			lang: "简体中文",
			entries: { Save: "保存", Query: "查询" },
			owners: { Query: "dataview" },
			used: { Save: Date.now() },
		});
		const cache = new TranslationCache(makePlugin(adapter));
		await cache.load();

		expect(cache.get("Save", "简体中文", "dataview")).toBe("保存");
		expect(cache.get("Query", "简体中文", "dataview")).toBe("查询");
		expect(cache.get("Query", "简体中文", "quickadd")).toBeUndefined();
		expect(adapter.files[`${PLUGINS}/dataview.json`]).toBeDefined();
		expect(adapter.files[GLOBAL_FILE]).toBeDefined();
	});

	it("可以从插件文件重新加载译文和忽略名单", async () => {
		const adapter = new MemoryAdapter();
		const plugin = makePlugin(adapter);
		const first = new TranslationCache(plugin);
		first.set("Save", "简体中文", "保存");
		first.addSkip("Version");
		await first.flush();

		const second = new TranslationCache(plugin);
		await second.load();
		expect(second.get("Save", "简体中文")).toBe("保存");
		expect(second.isSkipped("Version")).toBe(true);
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
		expect(adapter.files[`${PLUGINS}/dataview.json`]).toBeDefined();
		expect(adapter.files[`${PLUGINS}/quickadd.json`]).toBeDefined();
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

	it("清空译文时写空插件文件，但保留忽略名单", async () => {
		const adapter = new MemoryAdapter();
		const plugin = makePlugin(adapter);
		const cache = new TranslationCache(plugin);
		cache.set("Save", "简体中文", "保存");
		cache.addSkip("Version");
		await cache.flush();
		await cache.clear();

		const file = JSON.parse(adapter.files[GLOBAL_FILE]);
		const index = JSON.parse(adapter.files[`${DIR}/index.json`]);
		expect(file.entries).toEqual({});
		expect(index.skip).toEqual(["Version"]);
		expect(cache.count()).toBe(0);
	});

	it("超过有效期未使用的译文视为未命中，并写入使用时间", async () => {
		const adapter = new MemoryAdapter();
		const plugin = makePlugin(adapter);
		const cache = new TranslationCache(plugin);
		cache.set("Save", "简体中文", "保存");
		await cache.flush();
		const file = JSON.parse(adapter.files[GLOBAL_FILE]);
		expect(typeof file.used?.["简体中文"]?.Save).toBe("number");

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
		file.used["简体中文"].Save = Date.now() - (CACHE_TTL_DAYS + 1) * 24 * 60 * 60 * 1000;
		adapter.files[GLOBAL_FILE] = JSON.stringify(file);

		const reloaded = new TranslationCache(plugin);
		await reloaded.load();
		expect(reloaded.count()).toBe(0);
		// 清理结果在 load() 内已经写回，不必等下一次翻译。
		expect(JSON.parse(adapter.files[GLOBAL_FILE]).entries).toEqual({});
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

		const removed = await cache.removeMany(["Save", "Query", "Missing"], "简体中文");
		expect(removed).toBe(2);
		expect(cache.count()).toBe(0);
		expect(adapter.written).toEqual([GLOBAL_FILE]);
	});

	it("选译快照按插件分别保存并可重新读取", async () => {
		const adapter = new MemoryAdapter();
		const plugin = makePlugin(adapter);
		const cache = new TranslationCache(plugin);
		await cache.saveReviewSnapshot("dataview", {
			signature: "sig-1",
			savedAt: 123,
			items: [
				{ text: "Save", kind: "text" },
				{ text: "OK", kind: "option" },
			],
		});

		expect(adapter.files[`${REVIEW}/dataview.json`]).toBeDefined();
		// 保存后立即可同步读取，不用等磁盘。
		expect(cache.getReviewSnapshot("dataview")?.signature).toBe("sig-1");
		const reloaded = new TranslationCache(plugin);
		await reloaded.load();
		// 启动时读入内存，首次打开选译即可同步命中。
		expect(reloaded.getReviewSnapshot("dataview")?.items).toHaveLength(2);
		const saved = await reloaded.loadReviewSnapshot("dataview");
		expect(saved).toEqual({
			signature: "sig-1",
			savedAt: 123,
			items: [
				{ text: "Save", kind: "text" },
				{ text: "OK", kind: "option" },
			],
		});
		expect(await reloaded.loadReviewSnapshot("quickadd")).toBeNull();
	});
});
