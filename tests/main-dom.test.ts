// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Platform } from "obsidian";
import SettingsPageTranslator, { resolveAutoTranslate } from "../src/main";
import { normalizeSettings } from "../src/settings";

/* eslint-disable @typescript-eslint/no-explicit-any */
function createSecretStorage() {
	const store = new Map<string, string>();
	return {
		store,
		getSecret: (id: string): string | null => store.get(id) ?? null,
		setSecret: (id: string, value: string): void => {
			store.set(id, value);
		},
		listSecrets: (): string[] => Array.from(store.keys()),
	};
}

function createPlugin(root: HTMLElement): any {
	const plugin = Object.create(SettingsPageTranslator.prototype) as any;
	Object.assign(plugin, {
		settings: normalizeSettings({
			targetLang: "简体中文",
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
		},
		app: { setting: {}, plugins: { manifests: {} }, secretStorage: createSecretStorage() },
		modalEl: root,
		handledTextByNode: new WeakMap(),
		originalByNode: new WeakMap(),
		pluginMetadata: new Set<string>(),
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
	it("全部接口关闭时自动选用可用的自定义接口，否则回退免费通道", () => {
		const plugin = createPlugin(root);
		plugin.settings.activeApiId = null;
		plugin.settings.apis = [
			{ id: "remote", name: "远程接口", baseUrl: "https://api.example.com/v1", model: "gpt", extraPrompt: "" },
			{ id: "local", name: "本地模型", baseUrl: "http://localhost:11434/v1", model: "qwen", extraPrompt: "" },
		];
		expect(plugin.getApiConfig()).toMatchObject({
			baseUrl: "http://localhost:11434/v1",
			model: "qwen",
			provider: "ai",
		});
		expect(plugin.getActiveServiceLabel()).toBe("本地模型 · qwen（自动）");

		// 只有未填 Key 的远程接口时不自动调用，交给 MyMemory 免费通道。
		plugin.settings.apis = [plugin.settings.apis[0]];
		expect(plugin.getApiConfig().provider).toBeUndefined();
		expect(plugin.getActiveServiceLabel()).toBe("自动选择（MyMemory）");
	});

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

	it("设置为不翻译的控件不会进入采集结果，其他设置项不受影响", () => {
		root.innerHTML = `
			<div class="setting-item">
				<div class="setting-item-info"><div class="setting-item-name">Enable sync</div></div>
				<div class="setting-item-control"><button>Reload</button></div>
			</div>
			<div class="setting-item">
				<div class="setting-item-info"><div class="setting-item-name">Other setting</div></div>
			</div>
		`;
		const plugin = createPlugin(root);
		plugin.settings.disabledControls = ["setting:enable sync"];
		const jobs = plugin.collectTextJobs(root, "简体中文", "auto");
		const keys = Array.from(jobs.textJobs.keys());
		expect(keys).not.toContain("Enable sync");
		expect(keys).not.toContain("Reload");
		expect(keys).toContain("Other setting");

		// 按钮单独设为不翻译时，只跳过该按钮，设置项标题仍然采集。
		plugin.settings.disabledControls = ["button:reload"];
		const buttonOnly = plugin.collectTextJobs(root, "简体中文", "auto");
		const names = Array.from(buttonOnly.textJobs.keys());
		expect(names).toContain("Enable sync");
		expect(names).not.toContain("Reload");
	});

	it("移动端菜单浮层可作为翻译目标，本插件悬浮球菜单被排除", () => {
		document.body.innerHTML = `
			<div class="modal-container" id="settings">
				<div class="modal mod-settings"><div class="vertical-tab-content">body</div></div>
			</div>
			<div class="menu menu-container" id="plugin-menu"><div class="menu-item">Enable in command palette</div></div>
		`;
		const rect = { width: 100, height: 100, top: 0, left: 0, bottom: 100, right: 100, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
		const rectsSpy = vi
			.spyOn(HTMLElement.prototype, "getClientRects")
			.mockReturnValue([rect] as unknown as DOMRectList);
		const previousMobile = Platform.isMobile;
		(Platform as { isMobile: boolean }).isMobile = true;
		try {
			const plugin = createPlugin(document.querySelector<HTMLElement>("#settings")!);
			plugin.modalEl = document.querySelector<HTMLElement>("#settings");

			// QuickAdd 等第三方插件在移动端的底部菜单：作为最上层翻译目标。
			expect(plugin.resolveRoot()).toBe(document.querySelector("#plugin-menu"));
			expect(plugin.isThirdPartyRoot(document.querySelector<HTMLElement>("#plugin-menu")!)).toBe(true);
			plugin.modalEl = document.querySelector<HTMLElement>("#plugin-menu");
			expect(plugin.isPickerTargetAllowed(document.querySelector("#plugin-menu .menu-item"))).toBe(true);

			// 菜单关闭后回到背后的设置页。
			document.querySelector("#plugin-menu")!.remove();
			plugin.modalEl = document.querySelector<HTMLElement>("#settings");
			expect(plugin.resolveRoot()).toBe(document.querySelector("#settings"));

			// 本插件自己的悬浮球菜单：不参与翻译，也不能抢走设置页根。
			document.body.insertAdjacentHTML(
				"beforeend",
				`<div class="menu menu-container st-fab-menu" id="fab-menu" data-st-skip>
					<div class="menu-item">选择控件是否翻译</div>
				</div>`
			);
			expect(plugin.resolveRoot()).toBe(document.querySelector("#settings"));
			plugin.modalEl = document.querySelector<HTMLElement>("#settings");
			expect(plugin.isPickerTargetAllowed(document.querySelector("#fab-menu .menu-item"))).toBe(false);

			// 只剩本插件菜单、没有设置页时不会把菜单当翻译根。
			document.querySelector("#settings")!.remove();
			expect(plugin.resolveRoot()).toBeNull();
		} finally {
			(Platform as { isMobile: boolean }).isMobile = previousMobile;
			rectsSpy.mockRestore();
		}
	});


	it("移动端底部菜单继承背后设置页的插件归属，关闭该插件翻译后恢复原文", async () => {
		document.body.innerHTML = `
			<div class="modal-container" id="settings">
				<div class="modal mod-settings"><div class="vertical-tab-content">QuickAdd settings</div></div>
			</div>
			<div class="menu menu-container" id="quickadd-menu">
				<div class="menu-item">Templates</div>
			</div>
		`;
		const rect = { width: 100, height: 100, top: 0, left: 0, bottom: 100, right: 100, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
		const rectsSpy = vi
			.spyOn(HTMLElement.prototype, "getClientRects")
			.mockReturnValue([rect] as unknown as DOMRectList);
		const previousMobile = Platform.isMobile;
		(Platform as { isMobile: boolean }).isMobile = true;
		try {
			const menu = document.querySelector<HTMLElement>("#quickadd-menu")!;
			const plugin = createPlugin(menu);
			plugin.modalEl = menu;
			plugin.app.setting = { lastTabId: "quickadd" };
			plugin.app.plugins.manifests = { quickadd: { name: "QuickAdd" } };
			// 菜单本身没有标题，但背后的设置页属于 QuickAdd，应继承其插件归属。
			expect(plugin.getContextPluginId(menu)).toBe("quickadd");
			expect(plugin.getContextPluginId(menu.querySelector(".menu-item")!)).toBe("quickadd");

			const jobs = plugin.collectTextJobs(menu, "简体中文", "auto");
			expect(Array.from(jobs.textJobs.keys())).toEqual(["Templates"]);
			plugin.applyTextJobs(jobs.textJobs.get("Templates"), "模板");
			expect(menu.textContent?.trim()).toBe("模板");

			// 关闭 QuickAdd 的翻译：菜单继承归属后立即判定停用并恢复原文。
			plugin.settings.pluginProfiles.quickadd = {
				enabled: false,
				autoTranslate: false,
				skip: [],
			};
			expect(plugin.isEnabledHere()).toBe(false);
			await plugin.scan(false);
			expect(menu.textContent?.trim()).toBe("Templates");
		} finally {
			(Platform as { isMobile: boolean }).isMobile = previousMobile;
			rectsSpy.mockRestore();
		}
	});

	it("用户创建的内容命中保护选择器时保持原文，恢复保护会清理残留译文", () => {
		root.innerHTML = `
			<div class="choiceListItemName">Project Notes</div>
			<div class="tag">#research</div>
			<div class="setting-item-name">Enable sync</div>
			<div role="option" data-choice-id="weekly-review">Weekly Review</div>
		`;
		const plugin = createPlugin(root);
		const jobs = plugin.collectTextJobs(root, "简体中文", "auto");
		expect(Array.from(jobs.textJobs.keys())).toEqual(["Enable sync"]);
		expect(Array.from(jobs.optionJobs.keys())).toEqual([]);

		// 保护选择器生效前已写入译文的节点，重新应用设置时恢复原文。
		const node = root.querySelector(".choiceListItemName")!.firstChild as Text;
		node.nodeValue = "项目笔记";
		plugin.originalByNode.set(node, "Project Notes");
		plugin.handledTextByNode.set(node, "项目笔记");
		plugin.settings.userContentSelectors = [".choiceListItemName"];
		plugin.userContentCache = null;
		plugin.revertUserContent(root);
		expect(node.nodeValue).toBe("Project Notes");

		// 关闭保护后，用户内容重新进入翻译清单。
		plugin.settings.protectUserContent = false;
		plugin.userContentCache = null;
		const unprotected = plugin.collectTextJobs(root, "简体中文", "auto");
		expect(Array.from(unprotected.textJobs.keys())).toContain("Project Notes");
		expect(Array.from(unprotected.optionJobs.keys())).toContain("Weekly Review");
	});

	it("日期时间节点被外部改写时立即用模板译文回填最新值", () => {
		root.innerHTML = `<div class="setting-item-description" id="desc">Currently: 5:04 下午 - 12 20, 2026</div>`;
		const plugin = createPlugin(root);
		const node = root.querySelector("#desc")!.firstChild as Text;
		plugin.originalByNode.set(node, "Currently: 5:04 下午 - 12 20, 2026");
		plugin.handledTextByNode.set(node, "当前：下午 5:04 - 2026年12月20日");
		plugin.cache.getTemplate = (template: string) =>
			template === "Currently: {V0} {V1} - {V2} {V3}, {V4}"
				? "当前：{V1} {V0} - {V4}年{V2}月{V3}日"
				: undefined;

		// 模拟 Luxon 这类插件把文本改写为新的时间日期。
		node.nodeValue = "Currently: 10:15 上午 - 12 21, 2026";
		plugin.reapplyDynamicMutation(node);
		expect(node.nodeValue).toBe("当前：上午 10:15 - 2026年12月21日");
		expect(plugin.handledTextByNode.get(node)).toBe(node.nodeValue);

		// 已是译文时不会再次改写，避免观察器循环。
		plugin.reapplyDynamicMutation(node);
		expect(node.nodeValue).toBe("当前：上午 10:15 - 2026年12月21日");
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

	it("跳过插件自身区域和已经是中文的内容", () => {
		root.innerHTML = `
			<div class="setting-item-name">Enable sync</div>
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

	it("API Key 按名称或模型生成可读钥匙串 ID，不进入设置数据", () => {
		const plugin = createPlugin(root);
		plugin.settings.apis = [
			{ id: "remote", name: "远程接口", baseUrl: "https://api.example.com/v1", model: "gpt-4o-mini", extraPrompt: "" },
		];
		const api = plugin.settings.apis[0];
		plugin.settings.activeApiId = "remote";
		// 中文名称转不出可用片段时使用模型名。
		plugin.setApiKey(api, "sk-secret");
		expect(plugin.app.secretStorage.getSecret("spt-gpt-4o-mini")).toBe("sk-secret");
		expect(plugin.getApiKey(api)).toBe("sk-secret");
		expect(plugin.getApiConfig().apiKey).toBe("sk-secret");
		expect(JSON.stringify(plugin.settings)).not.toContain("sk-secret");

		// 有英文名称时优先使用名称，改名时把 Key 迁移到新 ID。
		const previous = plugin.captureApiSecretIds();
		api.name = "OpenAI 主接口";
		plugin.reconcileApiSecretIds(previous);
		expect(plugin.getApiSecretId(api)).toBe("spt-openai");
		expect(plugin.app.secretStorage.getSecret("spt-openai")).toBe("sk-secret");
		// 清空：钥匙串写入空值，不再保留旧 Key。
		plugin.setApiKey(api, "");
		expect(plugin.app.secretStorage.getSecret("spt-openai")).toBe("");
		expect(plugin.getApiKey(api)).toBe("");
	});

	it("接口改名时把钥匙串中的 Key 迁移到新 ID", () => {
		const plugin = createPlugin(root);
		plugin.settings.apis = [
			{ id: "remote", name: "远程接口", baseUrl: "https://api.example.com/v1", model: "gpt", extraPrompt: "" },
		];
		const api = plugin.settings.apis[0];
		plugin.setApiKey(api, "sk-move");
		const previous = plugin.captureApiSecretIds();
		expect(plugin.getApiSecretId(api)).toBe("spt-gpt");
		api.name = "custom-proxy";
		plugin.reconcileApiSecretIds(previous);
		expect(plugin.getApiSecretId(api)).toBe("spt-custom-proxy");
		expect(plugin.app.secretStorage.getSecret("spt-custom-proxy")).toBe("sk-move");
		expect(plugin.app.secretStorage.getSecret("spt-gpt")).toBe("");
		expect(plugin.getApiKey(api)).toBe("sk-move");
	});

	it("同名接口的钥匙串 ID 自动追加接口 ID 避免互相覆盖", () => {
		const plugin = createPlugin(root);
		plugin.settings.apis = [
			{ id: "first", name: "OpenAI", baseUrl: "https://a.example.com/v1", model: "gpt", extraPrompt: "" },
			{ id: "second", name: "OpenAI", baseUrl: "https://b.example.com/v1", model: "gpt", extraPrompt: "" },
		];
		const [first, second] = plugin.settings.apis;
		plugin.setApiKey(first, "sk-first");
		plugin.setApiKey(second, "sk-second");
		expect(plugin.getApiSecretId(first)).toBe("spt-openai");
		expect(plugin.getApiSecretId(second)).toBe("spt-openai-second");
		expect(plugin.getApiKey(first)).toBe("sk-first");
		expect(plugin.getApiKey(second)).toBe("sk-second");
	});

	it("钥匙串 ID 最长 24 字符，免费接口密钥独立读写", () => {
		const plugin = createPlugin(root);
		plugin.settings.apis = [
			{ id: "long", name: "very-long-api-provider-name-exceeding-limit", baseUrl: "", model: "", extraPrompt: "" },
		];
		expect(plugin.getApiSecretId(plugin.settings.apis[0])).toBe("spt-very-long-api-provider-n");

		plugin.setSecret("spt-deepl", "deepl-key");
		expect(plugin.getSecret("spt-deepl")).toBe("deepl-key");
		plugin.setSecret("spt-deepl", "");
		expect(plugin.getSecret("spt-deepl")).toBe("");
	});

	it("编辑忽略名单会同步缓存与设置数据", () => {
		const plugin = createPlugin(root);
		plugin.cache.replaceSkips = vi.fn();
		plugin.saveData = vi.fn().mockResolvedValue(undefined);
		plugin.modalEl = null;
		plugin.applySkipList([" B ", "A", "A", ""]);
		expect(plugin.cache.replaceSkips).toHaveBeenCalledWith([" B ", "A", "A", ""]);
		expect(plugin.settings.ignoredStrings).toEqual(["A", "B"]);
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

	it("选译清单每次实时采集当前页面，取消快照后取消缓存文件", async () => {
		root.innerHTML = '<div class="setting-item-name">Enable sync</div>';
		const plugin = createPlugin(root);
		let syncTranslation: string | undefined;
		plugin.cache.get = (text: string) => (text === "Enable sync now" ? syncTranslation : undefined);
		plugin.cache.entriesFor = () => new Map();
		plugin.cache.listSkips = () => [];
		plugin.getContextPluginId = () => null;

		const first = await plugin.collectPageStrings();
		expect(first?.map((item: { text: string }) => item.text)).toEqual(["Enable sync"]);

		// 页面内容变化后，再次打开选译会实时看到最新原文（不再复用旧快照）。
		root.querySelector(".setting-item-name")!.textContent = "Enable sync now";
		const rescanned = await plugin.collectPageStrings();
		expect(rescanned?.map((item: { text: string }) => item.text)).toEqual(["Enable sync now"]);

		// 实时采集仍会读取最新译文。
		syncTranslation = "启用同步";
		const updated = await plugin.collectPageStrings();
		expect(updated?.[0]?.cached).toBe("启用同步");
	});

	it("选译不再提供同步快照入口，按当前页面实时列出条目", async () => {
		root.className = "modal-container";
		root.innerHTML = `
			<div class="modal-title">Dataview</div>
			<div class="setting-item">
				<div class="setting-item-name">Enable sync</div>
			</div>
		`;
		const plugin = createPlugin(root);
		plugin.getContextPluginId = () => "dataview";

		// review 快照机制已移除：没有同步取数入口，弹窗每次都实时采集。
		expect(typeof plugin.peekReviewStrings).toBe("undefined");

		const first = await plugin.collectPageStrings();
		expect(first?.map((item: { text: string }) => item.text)).toEqual(["Dataview", "Enable sync"]);

		// 实时采集反映当前 DOM：页面新增条目会被列出。
		root.insertAdjacentHTML(
			"beforeend",
			'<div class="setting-item"><div class="setting-item-name">Another</div></div>'
		);
		const refreshed = await plugin.collectPageStrings();
		expect(refreshed?.map((item: { text: string }) => item.text)).toEqual([
			"Another",
			"Dataview",
			"Enable sync",
		]);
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
		};
		plugin.cache.isTranslation = (_lang: string, text: string) => text === "启用同步";
		plugin.cache.countByOwner = () => 5;

		const stats = plugin.getPluginTranslationStats("dataview");
		expect(stats.cached).toBe(5);
		expect(stats.skipped).toBe(1);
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

	it("自动收集已安装插件名并保持原文，不误伤普通 UI 文本", () => {
		const plugin = createPlugin(root);
		plugin.app.plugins.manifests = {
			dataview: { name: "Dataview", author: "Michael", version: "0.5.0" },
			quickadd: { name: "Quick Add", author: "Someone", version: "1.0.0" },
		};
		plugin.refreshPluginMetadata();
		expect(plugin.pluginMetadata.has("dataview")).toBe(true);
		expect(plugin.pluginMetadata.has("quick add")).toBe(true);
		expect(plugin.pluginMetadata.has("michael")).toBe(true);

		// 插件名整段命中时保持原文；普通设置项仍可翻译。
		expect(plugin.isTranslatable("Dataview", "简体中文", null, null)).toBe(false);
		expect(plugin.isTranslatable("Quick Add", "简体中文", null, null)).toBe(false);
		expect(plugin.isTranslatable("Enable sync", "简体中文", null, null)).toBe(true);
	});

	it("精简掉旧默认规则后，版本号/作者/URL 仍靠内置保护跳过", () => {
		const plugin = createPlugin(root); // 纯靠内置保护
		expect(plugin.isTranslatable("1.2.3", "简体中文", null, null)).toBe(false);
		expect(plugin.isTranslatable("version: v1.2.3", "简体中文", null, null)).toBe(false);
		expect(plugin.isTranslatable("by Michael", "简体中文", null, null)).toBe(false);
		expect(plugin.isTranslatable("作者: 张三", "简体中文", null, null)).toBe(false);
		expect(plugin.isTranslatable("https://example.com", "简体中文", null, null)).toBe(false);
		expect(plugin.isTranslatable("text/css", "简体中文", null, null)).toBe(false);
		expect(plugin.isTranslatable("{{value}}", "简体中文", null, null)).toBe(false);
		expect(plugin.isTranslatable("%s", "简体中文", null, null)).toBe(false);
		expect(plugin.isTranslatable("Ctrl + Shift + K", "简体中文", null, null)).toBe(false);
		expect(plugin.isTranslatable("dev@example.com", "简体中文", null, null)).toBe(false);
		expect(plugin.isTranslatable("Enable sync", "简体中文", null, null)).toBe(true);
	});

	it("悬浮球开关与独立规则同步：关闭时写 enabled/autoTranslate 并恢复当前页原文", async () => {
		root.innerHTML = '<div class="setting-item-name">Enable sync</div>';
		const plugin = createPlugin(root);
		plugin.app.plugins.manifests = { dataview: { name: "Dataview" } };
		plugin.app.setting.lastTabId = "dataview";
		// 让 getContextPluginId 命中该插件，并补上保存链路所需的 stub。
		plugin.getContextPluginId = () => "dataview";
		const saved: unknown[] = [];
		plugin.saveData = async (data: unknown) => { saved.push(data); };
		plugin.scheduleScan = () => undefined;

		// 模拟当前页已翻译的文本节点。
		const node = root.querySelector(".setting-item-name")!.firstChild as Text;
		plugin.originalByNode.set(node, "Enable sync");
		plugin.handledTextByNode.set(node, "启用同步");
		node.nodeValue = "启用同步";
		expect(root.textContent).toBe("启用同步");

		expect(plugin.isEnabledHere()).toBe(true); // 默认跟随全局 enabled=true
		await plugin.toggleCurrentPluginTranslation();

		const profile = plugin.settings.pluginProfiles["dataview"];
		expect(profile.enabled).toBe(false);
		expect(profile.autoTranslate).toBe(false);
		expect(plugin.isEnabledHere()).toBe(false);
		expect(root.textContent).toBe("Enable sync"); // 关闭后立即恢复原文
		expect(saved.length).toBeGreaterThan(0); // 已持久化
	});

	it("悬浮球开关：无插件归属时不改动任何配置", async () => {
		const plugin = createPlugin(root);
		plugin.getContextPluginId = () => null;
		plugin.saveData = async () => undefined;
		await plugin.toggleCurrentPluginTranslation();
		expect(Object.keys(plugin.settings.pluginProfiles)).toHaveLength(0);
	});

	it("轻点悬浮球按配置分发动作，默认打开选译", () => {
		const plugin = createPlugin(root);
		const calls: string[] = [];
		plugin.openReview = () => calls.push("review");
		plugin.translateCurrentPage = () => calls.push("translate");
		plugin.scan = () => { calls.push("scan"); };
		plugin.toggleCurrentPluginTranslation = () => { calls.push("toggle"); };

		plugin.settings.fabTapAction = "review";
		plugin.performFabTap();
		plugin.settings.fabTapAction = "translate";
		plugin.performFabTap();
		plugin.settings.fabTapAction = "retranslate";
		plugin.performFabTap();
		plugin.settings.fabTapAction = "toggle-plugin";
		plugin.performFabTap();

		expect(calls).toEqual(["review", "translate", "scan", "toggle"]);
		// 记录最近一次轻点时间，供移动端 click 兜底去重。
		expect(plugin.lastFabTapAt).toBeGreaterThan(0);
	});

	it("轻点动作非法值回退为打开选译", () => {
		const plugin = createPlugin(root);
		plugin.settings.fabTapAction = "not-a-real-action";
		plugin.openReview = () => undefined;
		expect(() => plugin.performFabTap()).not.toThrow();
	});

	it("重译当前页面忽略缓存，扫描时携带强制标记", () => {
		const plugin = createPlugin(root);
		const calls: unknown[][] = [];
		plugin.scan = (...args: unknown[]) => {
			calls.push(args);
			return Promise.resolve();
		};
		plugin.retranslateCurrentPage();
		expect(calls).toEqual([[true, true, true]]);
	});

	it("快捷键组合不参与翻译，也不列入选译清单", async () => {
		root.innerHTML = `
			<div class="setting-item">
				<div class="setting-item-info">
					<div class="setting-item-name">Toggle reading view</div>
				</div>
				<div class="setting-item-control">
					<div class="setting-hotkey">Alt + Enter</div>
					<div class="setting-hotkey">Ctrl + ,</div>
					<div class="setting-hotkey">Ctrl + ;</div>
					<div class="setting-hotkey">Ctrl + /</div>
				</div>
			</div>
		`;
		const plugin = createPlugin(root);
		plugin.cache.get = () => undefined;
		plugin.cache.entriesFor = () => new Map();
		plugin.cache.listSkips = () => [];
		plugin.getContextPluginId = () => null;

		for (const hotkey of ["Alt + Enter", "Ctrl + ,", "Ctrl + ;", "Ctrl + /"]) {
			expect(plugin.isTranslatable(hotkey, "简体中文", null, null)).toBe(false);
		}
		expect(plugin.isTranslatable("Toggle reading view", "简体中文", null, null)).toBe(true);

		const jobs = plugin.collectTextJobs(root, "简体中文", "auto");
		expect(Array.from(jobs.textJobs.keys())).toEqual(["Toggle reading view"]);

		const items = await plugin.collectPageStrings();
		expect(items?.map((item: { text: string }) => item.text)).toEqual(["Toggle reading view"]);
	});

	it("旧缓存里的快捷键译文不出现在选译清单，扫描时恢复原文", async () => {
		root.innerHTML = '<div class="setting-hotkey">Alt + Enter</div>';
		const plugin = createPlugin(root);
		const hotkey = root.querySelector(".setting-hotkey")!;
		const node = hotkey.firstChild as Text;
		plugin.originalByNode.set(node, "Alt + Enter");
		plugin.handledTextByNode.set(node, "Alt + 回车");
		node.nodeValue = "Alt + 回车";
		plugin.cache.entriesFor = () => new Map([["Alt + Enter", "Alt + 回车"]]);
		plugin.cache.listSkips = () => [];
		plugin.getContextPluginId = () => null;
		plugin.app.setting = {};

		const items = await plugin.collectPageStrings();
		expect(items?.map((item: { text: string }) => item.text) ?? []).not.toContain("Alt + Enter");

		expect(plugin.revertHotkeyText(root)).toBe(true);
		expect(hotkey.textContent).toBe("Alt + Enter");
	});

	it("列出控件内文字细项与状态，text 规则只忽略单条文字", () => {
		root.innerHTML = `
			<div class="setting-item">
				<div class="setting-item-name">Enable sync</div>
				<div class="setting-item-description">Syncs notes</div>
				<div class="setting-item-control">
					<button>Reload</button>
					<select><option>Option A</option></select>
				</div>
			</div>
		`;
		const plugin = createPlugin(root);
		plugin.getContextPluginId = () => "demo";
		const nameNode = root.querySelector(".setting-item-name")!.firstChild as Text;
		plugin.originalByNode.set(nameNode, "Enable sync");
		plugin.handledTextByNode.set(nameNode, "启用同步");
		nameNode.nodeValue = "启用同步";
		plugin.cache.get = (text: string) => (text === "Enable sync" ? "启用同步" : undefined);
		plugin.cache.entriesFor = () => new Map([["Enable sync", "启用同步"]]);
		plugin.settings.pluginProfiles.demo = {
			skip: [],
			disabledControls: ["text:syncs notes"],
		};
		const element = root.querySelector<HTMLElement>(".setting-item")!;
		const details = plugin.collectControlDetails({
			rule: { kind: "setting", key: "enable sync" },
			element,
			kindLabel: "设置项",
			name: "Enable sync",
		});
		expect(details.map((item: { text: string }) => item.text)).toEqual([
			"Enable sync",
			"Syncs notes",
			"Reload",
			"Option A",
		]);
		expect(details[0]).toMatchObject({
			translation: "启用同步",
			disabled: false,
			textDisabled: false,
		});
		expect(details[1]).toMatchObject({ disabled: true, textDisabled: true });
		expect(details[2]).toMatchObject({ disabled: false, textDisabled: false });
	});

	it("单独设置/恢复控件内文字规则并立即恢复原文", async () => {
		root.innerHTML = `
			<div class="setting-item">
				<div class="setting-item-name">Enable sync</div>
			</div>
		`;
		const plugin = createPlugin(root);
		plugin.getContextPluginId = () => "demo";
		plugin.saveData = vi.fn(async () => {});
		plugin.savePluginProfile = vi.fn(async (id: string, profile: unknown) => {
			plugin.settings.pluginProfiles[id] = profile;
		});
		plugin.scan = vi.fn(async () => {});
		plugin.scheduleScan = vi.fn();
		const node = root.querySelector(".setting-item-name")!.firstChild as Text;
		plugin.originalByNode.set(node, "Enable sync");
		plugin.handledTextByNode.set(node, "启用同步");
		node.nodeValue = "启用同步";

		await plugin.setControlTextRule("Enable sync", true);
		expect(plugin.settings.pluginProfiles.demo.disabledControls).toEqual(["text:enable sync"]);
		expect(node.nodeValue).toBe("Enable sync");

		await plugin.setControlTextRule("Enable sync", false);
		expect(plugin.settings.pluginProfiles.demo.disabledControls).toEqual([]);
		expect(plugin.scheduleScan).toHaveBeenCalled();
	});

	it("编辑控件译文与重译单个控件", async () => {
		root.innerHTML = `
			<div class="setting-item">
				<div class="setting-item-name">Enable sync</div>
			</div>
		`;
		const plugin = createPlugin(root);
		plugin.getContextPluginId = () => "demo";
		plugin.cache.set = vi.fn();
		plugin.cache.flush = vi.fn(async () => true);
		plugin.cache.removeMany = vi.fn(async () => 1);
		plugin.applyEditedTranslation = vi.fn();
		plugin.scan = vi.fn(async () => {});
		plugin.scheduleScan = vi.fn();
		plugin.cache.get = vi.fn((text: string) =>
			text === "Enable sync" ? "开启同步" : undefined
		);
		const item = root.querySelector<HTMLElement>(".setting-item")!;
		const node = item.querySelector(".setting-item-name")!.firstChild as Text;
		plugin.originalByNode.set(node, "Enable sync");
		plugin.handledTextByNode.set(node, "启用同步");
		node.nodeValue = "启用同步";

		expect(await plugin.applyControlTranslation("Enable sync", "开启同步")).toBe(true);
		expect(plugin.cache.set).toHaveBeenCalledWith("Enable sync", "简体中文", "开启同步", "demo");
		expect(plugin.applyEditedTranslation).toHaveBeenCalledWith("Enable sync", "简体中文", "demo");

		expect(await plugin.retranslateControl(item)).toMatchObject({
			ok: true,
			translated: 1,
			total: 1,
			message: "已重译 1 条",
		});
		expect(plugin.cache.removeMany).toHaveBeenCalledWith(["Enable sync"], "简体中文", "demo");
		expect(node.nodeValue).toBe("Enable sync");
		expect(plugin.scan).toHaveBeenCalledWith(true);
	});

	it("选译可以只采集指定控件范围内的文字", async () => {
		root.className = "modal-container";
		root.innerHTML = `
			<div class="setting-item" id="a"><div class="setting-item-name">Alpha</div></div>
			<div class="setting-item" id="b"><div class="setting-item-name">Beta</div></div>
		`;
		const plugin = createPlugin(root);
		plugin.getContextPluginId = () => null;
		const scope = root.querySelector<HTMLElement>("#b")!;
		const items = await plugin.collectPageStrings(undefined, undefined, scope);
		expect(items?.map((item: { text: string }) => item.text)).toEqual(["Beta"]);
	});

	it("统计实时进度时按当前插件归属查询缓存", () => {
		root.className = "modal-container";
		root.setAttribute("data-st-plugin-id", "dataview");
		root.innerHTML = '<div class="setting-item-name">Enable sync</div>';
		const plugin = createPlugin(root);
		plugin.app.plugins.manifests = { dataview: { name: "Dataview" } };
		plugin.cache.isTranslation = vi.fn(() => false);
		plugin.cache.countByOwner = () => 0;
		plugin.getPluginTranslationStats("dataview");
		expect(plugin.cache.isTranslation).toHaveBeenCalledWith("简体中文", "Enable sync", "dataview");
	});

	it("在插件页恢复被全局忽略的条目时同步移出全局忽略名单", () => {
		root.innerHTML = '<div class="setting-item-name">Save</div>';
		const plugin = createPlugin(root);
		plugin.settings.ignoredStrings = ["Save", "Other"];
		plugin.saveData = vi.fn().mockResolvedValue(undefined);
		plugin.savePluginProfile = vi.fn().mockResolvedValue(undefined);
		plugin.cache.removeSkip = vi.fn();
		plugin.scheduleScan = vi.fn();
		plugin.setSkipped("Save", false, "dataview");
		expect(plugin.settings.ignoredStrings).toEqual(["Other"]);
		expect(plugin.cache.removeSkip).toHaveBeenCalledWith("Save");
		expect(plugin.savePluginProfile).toHaveBeenCalled();
	});

	it("删除同名接口后剩余接口的 Key 跟随新 ID 保留", () => {
		const plugin = createPlugin(root);
		plugin.settings.apis = [
			{ id: "first", name: "OpenAI", baseUrl: "https://a.example.com/v1", model: "gpt", extraPrompt: "" },
			{ id: "second", name: "OpenAI", baseUrl: "https://b.example.com/v1", model: "gpt", extraPrompt: "" },
		];
		const [first, second] = plugin.settings.apis;
		plugin.setApiKey(first, "sk-first");
		plugin.setApiKey(second, "sk-second");
		expect(plugin.getApiSecretId(second)).toBe("spt-openai-second");

		const previous = plugin.captureApiSecretIds();
		plugin.settings.apis = plugin.settings.apis.filter((api: { id: string }) => api.id !== "first");
		plugin.reconcileApiSecretIds(previous);

		expect(plugin.getApiSecretId(second)).toBe("spt-openai");
		expect(plugin.getApiKey(second)).toBe("sk-second");
		expect(plugin.app.secretStorage.getSecret("spt-openai-second")).toBe("");
	});

	it("同名接口改名后双方 Key 都保留在原接口上", () => {
		const plugin = createPlugin(root);
		plugin.settings.apis = [
			{ id: "first", name: "OpenAI", baseUrl: "https://a.example.com/v1", model: "gpt", extraPrompt: "" },
			{ id: "second", name: "OpenAI", baseUrl: "https://b.example.com/v1", model: "gpt", extraPrompt: "" },
		];
		const [first, second] = plugin.settings.apis;
		plugin.setApiKey(first, "sk-first");
		plugin.setApiKey(second, "sk-second");

		const previous = plugin.captureApiSecretIds();
		first.name = "Custom";
		plugin.reconcileApiSecretIds(previous);

		expect(plugin.getApiSecretId(first)).toBe("spt-custom");
		expect(plugin.getApiKey(first)).toBe("sk-first");
		expect(plugin.getApiSecretId(second)).toBe("spt-openai");
		expect(plugin.getApiKey(second)).toBe("sk-second");
		expect(plugin.app.secretStorage.getSecret("spt-openai-second")).toBe("");
	});

	it("改名为另一接口同名时不会覆盖或丢失对方的 Key", () => {
		const plugin = createPlugin(root);
		plugin.settings.apis = [
			{ id: "first", name: "Alpha", baseUrl: "https://a.example.com/v1", model: "gpt", extraPrompt: "" },
			{ id: "second", name: "Beta", baseUrl: "https://b.example.com/v1", model: "gpt", extraPrompt: "" },
		];
		const [first, second] = plugin.settings.apis;
		plugin.setApiKey(first, "sk-a");
		plugin.setApiKey(second, "sk-b");

		const previous = plugin.captureApiSecretIds();
		first.name = "Beta";
		plugin.reconcileApiSecretIds(previous);

		expect(plugin.getApiKey(first)).toBe("sk-a");
		expect(plugin.getApiKey(second)).toBe("sk-b");
		expect(plugin.getApiSecretId(second)).toBe("spt-beta-second");
		expect(plugin.app.secretStorage.getSecret("spt-alpha")).toBe("");
	});
});
