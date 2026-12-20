// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import SettingsPageTranslator, { resolveAutoTranslate } from "../src/main";
import { normalizeSettings } from "../src/settings";

/* eslint-disable @typescript-eslint/no-explicit-any */
function createPlugin(root: HTMLElement): any {
	const plugin = Object.create(SettingsPageTranslator.prototype) as any;
	const reviewSnapshots = new Map<string, { signature: string; savedAt: number; items: Array<{ text: string; kind: "text" | "option" }> }>();
	Object.assign(plugin, {
		settings: normalizeSettings({
			targetLang: "简体中文",
			excludePatterns: [],
			userContentSelectors: [".choiceListItemName", "[data-choice-id]"],
			pluginProfiles: {},
		}),
		cache: {
			activate: () => undefined,
			getActiveOwner: () => "_global",
			isSkipped: () => false,
			isTranslation: () => false,
			get: () => undefined,
			entriesFor: () => [],
			listSkips: () => [],
			getReviewSnapshot: (owner: string) => reviewSnapshots.get(owner) ?? null,
			loadReviewSnapshot: async () => null,
			saveReviewSnapshot: async (
				owner: string,
				data: { signature: string; savedAt: number; items: Array<{ text: string; kind: "text" | "option" }> }
			) => {
				reviewSnapshots.set(owner, data);
			},
		},
		app: { setting: {}, plugins: { manifests: {} } },
		modalEl: root,
		handledTextByNode: new WeakMap(),
		originalByNode: new WeakMap(),
		pluginMetadata: new Set<string>(),
		excludeCache: null,
		userContentCache: null,
		activeLang: "简体中文",
	});
	return plugin;
}

let root: HTMLElement;

beforeEach(() => {
	document.body.innerHTML = '<div id="root"></div>';
	root = document.querySelector<HTMLElement>("#root")!;
});

describe("设置页 DOM 采集与回填", () => {
	it("合并被行内标签切开的句子，并在切换语言时恢复原文", () => {
		root.innerHTML = '<div class="setting-item-name">Enable <strong>sync</strong></div>';
		const plugin = createPlugin(root);
		const jobs = plugin.collectTextJobs(root, "简体中文", "auto");
		expect(Array.from(jobs.textJobs.keys())).toEqual(["Enable {B0} sync"]);

		const groups = jobs.textJobs.get("Enable {B0} sync");
		plugin.applyTextJobs(groups, "启用 {B0} 同步");
		expect(root.textContent).toBe("启用 同步");
		expect(root.querySelector("strong")?.textContent).toBe("同步");

		plugin.syncTargetLanguage("English");
		expect(root.textContent).toBe("Enable sync");
	});

	it("自动回填复用选译按节点保存的行内分段译文", () => {
		const description = "A choice is an action QuickAdd can run: create a note, capture text, or run a macro. Group them with folders.";
		root.innerHTML = `<div class="setting-item-description">${description}<a>Learn more</a></div>`;
		const translations = new Map([
			[description, "选项是 QuickAdd 可以运行的操作。"],
			["Learn more", "了解更多"],
		]);
		const plugin = createPlugin(root);
		plugin.cache.get = (text: string) => translations.get(text);

		const jobs = plugin.collectTextJobs(root, "简体中文", "auto");
		expect(Array.from(jobs.textJobs.keys())).toEqual([description, "Learn more"]);
		for (const [original, groups] of jobs.textJobs) {
			plugin.applyTextJobs(groups, translations.get(original));
		}
		expect(root.textContent).toBe("选项是 QuickAdd 可以运行的操作。了解更多");
	});

	it("跳过用户内容、插件自身区域和已经是中文的内容", () => {
		root.innerHTML = `
			<div class="setting-item-name">Enable sync</div>
			<div class="choiceListItemName">My workflow</div>
			<div data-choice-id="custom">My choice</div>
			<div data-st-skip>Internal label</div>
			<div class="setting-item-description">界面 Settings</div>
		`;
		const plugin = createPlugin(root);
		const jobs = plugin.collectTextJobs(root, "简体中文", "auto");
		expect(Array.from(jobs.textJobs.keys())).toEqual(["Enable sync"]);
	});

	it("忽略名单只在所属插件页面生效", () => {
		root.innerHTML = `
			<div class="setting-item-name">Enable sync</div>
			<div class="setting-item-description">Another setting</div>
		`;
		const plugin = createPlugin(root);
		plugin.settings.pluginProfiles.dataview = {
			enabled: true,
			autoTranslate: true,
			skip: ["Enable sync"],
			excludePatterns: [],
		};
		plugin.getContextPluginId = () => "dataview";
		let jobs = plugin.collectTextJobs(root, "简体中文", "auto");
		expect(Array.from(jobs.textJobs.keys())).toEqual(["Another setting"]);

		plugin.getContextPluginId = () => "quickadd";
		// 模拟切到另一插件后生成的新 DOM 节点，不复用上一页的已处理标记。
		plugin.handledTextByNode = new WeakMap();
		jobs = plugin.collectTextJobs(root, "简体中文", "auto");
		expect(Array.from(jobs.textJobs.keys())).toEqual(["Enable sync", "Another setting"]);
	});

	it("从弹窗标题识别插件归属，并在标题翻译后保持归属", () => {
		root.className = "modal-container";
		root.innerHTML = '<div class="modal-title">Dataview</div>';
		const plugin = createPlugin(root);
		plugin.app.plugins.manifests = {
			dataview: { name: "Dataview" },
			quickadd: { name: "QuickAdd" },
		};
		expect(plugin.getContextPluginId(root)).toBe("dataview");
		root.querySelector(".modal-title")!.textContent = "数据视图";
		expect(plugin.getContextPluginId(root)).toBe("dataview");
	});

	it("优先使用弹窗 DOM 标识，无法识别时不套用其他插件规则", () => {
		root.className = "modal-container";
		root.innerHTML = '<div data-plugin-id="quickadd"></div><div class="modal-title">Custom dialog</div>';
		const plugin = createPlugin(root);
		plugin.app.plugins.manifests = {
			dataview: { name: "Dataview" },
			quickadd: { name: "QuickAdd" },
		};
		expect(plugin.getContextPluginId(root)).toBe("quickadd");

		const unknown = document.createElement("div");
		unknown.innerHTML = '<div class="modal-title">Custom dialog</div>';
		document.body.appendChild(unknown);
		expect(plugin.getContextPluginId(unknown)).toBeNull();
	});

	it("启动时把旧缓存忽略项迁移到全局设置，并排除插件专属项", () => {
		const plugin = createPlugin(root);
		plugin.settings.ignoredStrings = ["Global"];
		plugin.settings.pluginProfiles.dataview = {
			enabled: true,
			autoTranslate: true,
			skip: ["Plugin only"],
			excludePatterns: [],
		};
		plugin.cache.listSkips = () => ["Global", "Legacy", "Plugin only"];
		plugin.cache.replaceSkips = vi.fn();
		plugin.saveData = vi.fn().mockResolvedValue(undefined);
		plugin.restoreIgnoredStrings();
		expect(plugin.settings.ignoredStrings).toEqual(["Global", "Legacy"]);
		expect(plugin.cache.replaceSkips).toHaveBeenCalledWith(["Global", "Legacy"]);
	});

	it("选译清单分片采集页面原文并排序", async () => {
		root.innerHTML = `
			<div class="setting-item-name">Enable sync</div>
			<div class="setting-item-description">Another setting</div>
		`;
		const plugin = createPlugin(root);
		plugin.cache.get = () => undefined;
		plugin.cache.entriesFor = () => new Map();
		plugin.cache.listSkips = () => [];
		plugin.getContextPluginId = () => null;
		const progress: number[] = [];
		const items = await plugin.collectPageStrings((scanned: number) => progress.push(scanned));
		expect(items?.map((item: { text: string }) => item.text)).toEqual([
			"Another setting",
			"Enable sync",
		]);
		expect(progress.length).toBeGreaterThan(0);
	});

	it("选译清单复用快照，强制刷新时重新采集", async () => {
		root.innerHTML = '<div class="setting-item-name">Enable sync</div>';
		const plugin = createPlugin(root);
		let syncTranslation: string | undefined;
		plugin.cache.get = (text: string) => (text === "Enable sync" ? syncTranslation : undefined);
		plugin.cache.entriesFor = () => new Map();
		plugin.cache.listSkips = () => [];
		plugin.getContextPluginId = () => null;

		const first = await plugin.collectPageStrings();
		expect(first?.map((item: { text: string }) => item.text)).toEqual(["Enable sync"]);

		// 页面结构未变时继续复用快照，避免每次打开都重扫。
		root.querySelector(".setting-item-name")!.textContent = "Enable sync now";
		const reused = await plugin.collectPageStrings();
		expect(reused?.map((item: { text: string }) => item.text)).toEqual(["Enable sync"]);

		// 复用快照时仍会读取最新译文。
		syncTranslation = "启用同步";
		const updated = await plugin.collectPageStrings();
		expect(updated?.[0]?.cached).toBe("启用同步");

		// 手动刷新后重新遍历页面，能看到更新后的原文。
		const refreshed = await plugin.collectPageStrings(undefined, undefined, true);
		expect(refreshed?.map((item: { text: string }) => item.text)).toEqual(["Enable sync now"]);
	});

	it("页面被翻译后仍复用快照，不因标题变成中文重新采集", async () => {
		root.className = "modal-container";
		root.innerHTML = `
			<div class="modal-title">Dataview</div>
			<div class="setting-item">
				<div class="setting-item-name">Enable sync</div>
			</div>
		`;
		const plugin = createPlugin(root);
		plugin.getContextPluginId = () => "dataview";

		const first = await plugin.collectPageStrings();
		expect(first?.map((item: { text: string }) => item.text)).toEqual(["Dataview", "Enable sync"]);
		// 打开弹窗时用同步快照直接渲染，不经过异步采集。
		expect(plugin.peekReviewStrings()?.map((item: { text: string }) => item.text)).toEqual([
			"Dataview",
			"Enable sync",
		]);

		// 模拟页面翻译完成：标题与正文都变成中文。
		root.querySelector(".modal-title")!.textContent = "数据视图";
		root.querySelector(".setting-item-name")!.textContent = "启用同步";
		const reused = await plugin.collectPageStrings();
		expect(reused?.map((item: { text: string }) => item.text)).toEqual(["Dataview", "Enable sync"]);
		expect(plugin.peekReviewStrings()?.map((item: { text: string }) => item.text)).toEqual([
			"Dataview",
			"Enable sync",
		]);

		// 页面结构变化时才重新采集。
		root.insertAdjacentHTML(
			"beforeend",
			'<div class="setting-item"><div class="setting-item-name">Another</div></div>'
		);
		const refreshed = await plugin.collectPageStrings();
		expect(refreshed?.map((item: { text: string }) => item.text)).toEqual(["Another"]);
	});

	it("免费接口的 403 不误判为 API Key 鉴权失败", () => {
		const plugin = createPlugin(root);
		plugin.settings.activeApiId = "free:mymemory";
		expect(plugin.classifyFailure("MyMemory 403")).toBe("other");
		plugin.settings.activeApiId = "custom-ai";
		expect(plugin.classifyFailure("API 403")).toBe("auth");
	});

	it("AI 接口错误给出可操作的提示", () => {
		const plugin = createPlugin(root);
		plugin.settings.activeApiId = "custom-ai";
		expect(plugin.formatFailureMessage("API 鉴权失败（401）：invalid key")).toContain("API Key");
		expect(plugin.formatFailureMessage("API 404: not found")).toContain("Base URL");
		expect(plugin.formatFailureMessage("API 400: bad model")).toContain("模型名称");
		expect(plugin.formatFailureMessage("API 429: rate limit")).toContain("稍后");
		expect(plugin.formatFailureMessage("API 500: oops")).toContain("5xx");
	});

	it("全局关闭自动翻译时，插件单独开启也不会联网", () => {
		expect(resolveAutoTranslate(false, true)).toBe(false);
		expect(resolveAutoTranslate(false, undefined)).toBe(false);
		expect(resolveAutoTranslate(true, undefined)).toBe(true);
		expect(resolveAutoTranslate(true, true)).toBe(true);
		expect(resolveAutoTranslate(true, false)).toBe(false);
	});

	it("统计当前插件页面的原文、已翻译、待翻译与已忽略数量", () => {
		root.className = "modal-container";
		root.setAttribute("data-st-plugin-id", "dataview");
		root.innerHTML = `
			<div class="setting-item-name">Enable sync</div>
			<div class="setting-item-name">启用同步</div>
			<div class="setting-item-name">Ignore me</div>
		`;
		const plugin = createPlugin(root);
		plugin.app.plugins.manifests = { dataview: { name: "Dataview" } };
		plugin.settings.pluginProfiles.dataview = {
			enabled: true,
			autoTranslate: true,
			skip: ["Ignore me"],
			excludePatterns: [],
		};
		plugin.cache.isTranslation = (_lang: string, text: string) => text === "启用同步";
		plugin.cache.countByOwner = () => 5;

		const stats = plugin.getPluginTranslationStats("dataview");
		expect(stats.cached).toBe(5);
		expect(stats.skipped).toBe(1);
		expect(stats.excludeRules).toBe(0);
		expect(stats.live).toEqual({ total: 3, translated: 1, pending: 1, skipped: 1 });
	});

	it("页面不属于该插件时只返回缓存统计，不给出误导性的待翻译数", () => {
		root.className = "modal-container";
		root.setAttribute("data-st-plugin-id", "quickadd");
		root.innerHTML = '<div class="setting-item-name">Enable sync</div>';
		const plugin = createPlugin(root);
		plugin.app.plugins.manifests = {
			dataview: { name: "Dataview" },
			quickadd: { name: "QuickAdd" },
		};
		plugin.cache.countByOwner = () => 2;
		expect(plugin.getPluginTranslationStats("dataview").live).toBeNull();
	});

	it("采集并翻译下拉选项，语言切换后恢复显示文本", () => {
		root.innerHTML = `
			<select><option>Enabled</option></select>
			<div role="option">Disabled</div>
		`;
		const plugin = createPlugin(root);
		const jobs = plugin.collectTextJobs(root, "简体中文", "auto");
		expect(Array.from(jobs.optionJobs.keys())).toEqual(["Enabled", "Disabled"]);

		plugin.applyOptions(jobs.optionJobs.get("Enabled"), "已启用");
		plugin.applyOptions(jobs.optionJobs.get("Disabled"), "已停用");
		expect(root.querySelector("option")?.textContent).toBe("已启用");
		expect(root.querySelector("[role='option']")?.textContent).toBe("已停用");

		plugin.syncTargetLanguage("English");
		expect(root.querySelector("option")?.textContent).toBe("Enabled");
		expect(root.querySelector("[role='option']")?.textContent).toBe("Disabled");
	});

	it("停止或切换语言时中断提示条翻译", () => {
		const plugin = createPlugin(root);
		plugin.fabStatus = { state: "running", done: 0, total: 0 };
		const abort = vi.fn();
		plugin.noticeRunning = true;
		plugin.noticeAbort = abort;
		plugin.cancelScan();
		expect(plugin.noticeCancelled).toBe(true);
		expect(abort).toHaveBeenCalledTimes(1);

		plugin.noticeRunning = true;
		plugin.noticeCancelled = false;
		plugin.noticeAbort = abort;
		plugin.activeLang = "English";
		plugin.syncTargetLanguage("简体中文");
		expect(plugin.noticeCancelled).toBe(true);
	});

	it("失败记录超过一小时后自动清理", () => {
		const plugin = createPlugin(root);
		plugin.failureCounts = new Map();
		plugin.failureCounts.set("old", { count: 3, at: Date.now() - 2 * 60 * 60 * 1000 });
		plugin.recordFailure(["Save"], "简体中文");
		expect(plugin.failureCounts.has("old")).toBe(false);
		expect(plugin.failureCounts.size).toBe(1);
	});
});
