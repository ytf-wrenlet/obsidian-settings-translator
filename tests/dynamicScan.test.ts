// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import SettingsPageTranslator from "../src/main";
import { normalizeSettings } from "../src/settings";
import { TranslationCache } from "../src/cache";
import { translateTexts } from "../src/translator";

vi.mock("../src/translator", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/translator")>();
	return {
		...actual,
		translateTexts: vi.fn(async (texts: string[]) => ({
			provider: "ai",
			translations: texts.map((text) =>
				text.includes("{V0}")
					? "当前：{V1} {V0} - {V4}年{V2}月{V3}日"
					: `译文：${text}`
			),
		})),
	};
});

function createMemoryAdapter() {
	const files: Record<string, string> = {};
	return {
		files,
		async exists(path: string): Promise<boolean> {
			return path in files || Object.keys(files).some((file) => file.startsWith(`${path}/`));
		},
		async mkdir(): Promise<void> {},
		async read(path: string): Promise<string> {
			if (!(path in files)) throw new Error(`missing ${path}`);
			return files[path];
		},
		async write(path: string, content: string): Promise<void> {
			files[path] = content;
		},
		async list(path: string): Promise<{ files: string[]; folders: string[] }> {
			return { files: Object.keys(files).filter((file) => file.startsWith(`${path}/`)), folders: [] };
		},
	};
}

function createPlugin(root: HTMLElement): any {
	const adapter = createMemoryAdapter();
	const secrets = new Map<string, string>();
	const plugin = Object.create(SettingsPageTranslator.prototype) as any;
	Object.assign(plugin, {
		settings: normalizeSettings({
			targetLang: "简体中文",
			enabled: true,
			autoTranslate: true,
			guideSeen: true,
		}),
		app: {
			setting: {},
			plugins: { manifests: {} },
			vault: { configDir: ".obsidian", adapter },
			secretStorage: {
				getSecret: (id: string) => secrets.get(id) ?? null,
				setSecret: (id: string, value: string) => {
					secrets.set(id, value);
				},
			},
		},
		modalEl: root,
		handledTextByNode: new WeakMap(),
		originalByNode: new WeakMap(),
		pluginMetadata: new Set<string>(),
		activeLang: "",
		inFlight: new Set<string>(),
		failureCounts: new Map(),
		contextIdCache: new WeakMap(),
		userContentCache: null,
		scheduleScan: () => undefined,
	});
	plugin.cache = new TranslationCache(plugin);
	return { plugin, adapter };
}

let root: HTMLElement;

beforeEach(() => {
	document.body.innerHTML = '<div class="modal-container" id="root"></div>';
	root = document.querySelector<HTMLElement>("#root")!;
	vi.mocked(translateTexts).mockClear();
});

describe("动态日期时间的自动翻译链路", () => {
	it("首次请求发送稳定模板，之后时间变化只回填不重复请求", async () => {
		root.innerHTML = `<div class="setting-item-description">Currently: 5:04 下午 - 12 20, 2026</div>`;
		const { plugin } = createPlugin(root);
		const node = root.querySelector(".setting-item-description")!.firstChild as Text;

		await plugin.scan(false);
		expect(vi.mocked(translateTexts)).toHaveBeenCalledTimes(1);
		expect(vi.mocked(translateTexts).mock.calls[0][0]).toEqual([
			"Currently: {V0} {V1} - {V2} {V3}, {V4}",
		]);
		expect(node.nodeValue).toBe("当前：下午 5:04 - 2026年12月20日");

		// 模拟 Luxon 每秒把同一个节点改回新的英文日期时间。
		node.nodeValue = "Currently: 10:15 上午 - 12 21, 2026";
		await plugin.scan(false);
		expect(vi.mocked(translateTexts)).toHaveBeenCalledTimes(1);
		expect(node.nodeValue).toBe("当前：上午 10:15 - 2026年12月21日");
	});

	it("模板译文会随缓存文件持久化，重启后仍能回填", async () => {
		root.innerHTML = `<div class="setting-item-description">Currently: 5:04 下午 - 12 20, 2026</div>`;
		const { plugin, adapter } = createPlugin(root);
		await plugin.scan(false);
		const cacheFile = JSON.parse(adapter.files[".obsidian/settings-page-translator-cache/_global@简体中文.json"]);
		expect(cacheFile.templates["Currently: {V0} {V1} - {V2} {V3}, {V4}"]).toBe(
			"当前：{V1} {V0} - {V4}年{V2}月{V3}日"
		);

		// 新会话重新加载缓存，直接命中模板，无需请求接口。
		const reloaded = new TranslationCache(plugin);
		await reloaded.load();
		expect(reloaded.get("Currently: 11:59 下午 - 12 31, 2026", "简体中文")).toBe(
			"当前：下午 11:59 - 2026年12月31日"
		);
	});
});
