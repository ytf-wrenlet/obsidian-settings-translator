import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, DEFAULT_USER_CONTENT_SELECTORS, createApiEntryFromSelection, normalizeSettings } from "../src/settings";

describe("normalizeSettings", () => {
	it("空数据回退到默认值", () => {
		const settings = normalizeSettings({});
		expect(settings.targetLang).toBe(DEFAULT_SETTINGS.targetLang);
		expect(settings.enabled).toBe(true);
		expect(settings.autoTranslate).toBe(false);
		expect(settings.fabPreset).toBe("accent");
	});

	it("用户内容保护默认开启，选择器去重校验；旧悬浮球外观字段在加载时丢弃", () => {
		const defaults = normalizeSettings({});
		expect(defaults.protectUserContent).toBe(true);
		expect(defaults.userContentSelectors).toEqual(DEFAULT_USER_CONTENT_SELECTORS);

		const custom = normalizeSettings({ userContentSelectors: [" .foo ", ".foo", "", 3] });
		expect(custom.userContentSelectors).toEqual([".foo"]);

		const nonArray = normalizeSettings({ userContentSelectors: "bad" });
		expect(nonArray.userContentSelectors).toEqual(DEFAULT_USER_CONTENT_SELECTORS);

		const settings = normalizeSettings({
			fabIcon: "🌐",
			fabImage: "https://example.com/a.png",
			fabUseStyleSettings: true,
			activeStyleId: "glass",
			fabShape: "bogus",
			fabDock: "yes",
			fabColor: "#fff",
		}) as unknown as Record<string, unknown>;
		expect("fabIcon" in settings).toBe(false);
		expect("fabImage" in settings).toBe(false);
		expect("fabUseStyleSettings" in settings).toBe(false);
		expect("activeStyleId" in settings).toBe(false);
		expect("fabDock" in settings).toBe(false);
		expect(settings.fabShape).toBe("circle");
		// 非法的三位色值回退默认自定义主色。
		expect(settings.fabColor).toBe("#4f46e5");
	});

	it("轻点动作默认打开选译，非法值回退", () => {
		expect(normalizeSettings({}).fabTapAction).toBe("review");
		expect(normalizeSettings({ fabTapAction: "translate" }).fabTapAction).toBe("translate");
		expect(normalizeSettings({ fabTapAction: "bogus" }).fabTapAction).toBe("review");
	});

	it("旧版的术语表与排除规则字段在加载时丢弃", () => {
		const settings = normalizeSettings({
			excludePatterns: ["^a$"],
			glossary: "Sync=同步",
			excludeRulesVersion: 3,
			allowKeylessApi: true,
			pluginProfiles: { legacy: { skip: [], excludePatterns: ["^b$"] } },
		}) as unknown as Record<string, unknown>;
		expect("excludePatterns" in settings).toBe(false);
		expect("glossary" in settings).toBe(false);
		expect("excludeRulesVersion" in settings).toBe(false);
		expect("allowKeylessApi" in settings).toBe(false);
		expect(settings.pluginProfiles).toEqual({});
	});

	it("内置免费接口（含 LibreTranslate / DeepL）的启用状态不会被规范化清除", () => {
		expect(normalizeSettings({ activeApiId: "free:mymemory" }).activeApiId).toBe("free:mymemory");
		expect(normalizeSettings({ activeApiId: "free:libretranslate" }).activeApiId).toBe("free:libretranslate");
		expect(normalizeSettings({ activeApiId: "free:deepl" }).activeApiId).toBe("free:deepl");
	});

	it("接口卡片展开状态只保留布尔值，非法数据回退为空对象", () => {
		expect(normalizeSettings({ apiCardExpanded: { a: true, b: false, c: "yes", "": true } }).apiCardExpanded).toEqual({
			a: true,
			b: false,
		});
		expect(normalizeSettings({ apiCardExpanded: ["a"] }).apiCardExpanded).toEqual({});
		expect(normalizeSettings({}).apiCardExpanded).toEqual({});
	});

	it("过长的目标语言回退默认值", () => {
		const settings = normalizeSettings({ targetLang: "x".repeat(41) });
		expect(settings.targetLang).toBe(DEFAULT_SETTINGS.targetLang);
	});

	it("悬浮球预设与尺寸非法时回退默认值，不透明度限制在 30%–100%", () => {
		expect(normalizeSettings({ fabPreset: "unknown" as never }).fabPreset).toBe("accent");
		expect(normalizeSettings({ fabSize: "huge" as never }).fabSize).toBe("medium");
		expect(normalizeSettings({ fabOpacity: 0.1 }).fabOpacity).toBe(0.3);
		expect(normalizeSettings({ fabOpacity: 9 }).fabOpacity).toBe(1);
		expect(normalizeSettings({ fabPreset: "ink" }).fabPreset).toBe("ink");
		expect(normalizeSettings({ fabPreset: "custom" }).fabPreset).toBe("custom");
		// 精简掉的旧预设不再保留，回退到强调色。
		expect(normalizeSettings({ fabPreset: "teal" as never }).fabPreset).toBe("accent");
		expect(normalizeSettings({ fabPreset: "outline" as never }).fabPreset).toBe("accent");
		expect(normalizeSettings({ fabShape: "pill" as never }).fabShape).toBe("pill");
		expect(normalizeSettings({ fabShape: "squircle" as never }).fabShape).toBe("squircle");
		expect(normalizeSettings({ fabColor: "#2563EB" }).fabColor).toBe("#2563eb");
		expect(normalizeSettings({ fabColor: "red" }).fabColor).toBe("#4f46e5");
		expect("fabDock" in normalizeSettings({ fabDock: false } as never)).toBe(false);
	});

	it("保留 MyMemory 选择，移除已下线的 Google 选择", () => {
		const free = normalizeSettings({ activeApiId: "free:mymemory", apis: [] });
		expect(free.activeApiId).toBe("free:mymemory");
		const removed = normalizeSettings({ activeApiId: "free:google", apis: [] });
		expect(removed.activeApiId).toBeNull();
		const custom = normalizeSettings({
			activeApiId: null,
			apis: [{ id: "one", name: "接口", baseUrl: "", model: "", extraPrompt: "" }],
		});
		expect(custom.activeApiId).toBeNull();
	});

	it("免费接口地址使用默认值，明文密钥字段不再进入设置数据", () => {
		const settings = normalizeSettings({
			libreEndpoint: "  ",
			libreApiKey: "key",
			deeplApiKey: "fx",
			apiKey: "legacy",
			apis: [{ id: "one", name: "接口", baseUrl: "", apiKey: "sk-test", model: "", extraPrompt: "" }],
		}) as unknown as Record<string, unknown>;
		expect(settings.libreEndpoint).toBe(DEFAULT_SETTINGS.libreEndpoint);
		expect("libreApiKey" in settings).toBe(false);
		expect("deeplApiKey" in settings).toBe(false);
		expect("apiKey" in settings).toBe(false);
		expect(settings.apis).toEqual([{ id: "one", name: "接口", baseUrl: "", model: "", extraPrompt: "" }]);
	});

	it("清理插件独立规则的空字段并移除空配置", () => {
		const settings = normalizeSettings({
			pluginProfiles: {
				dataview: {
					enabled: false,
					skip: ["x", 1],
					disabledControls: [" Setting: A ", "bad", "setting:a"],
				},
				empty: { skip: [] },
				invalidControls: { disabledControls: ["not-a-rule"] },
			},
		});
		expect(settings.pluginProfiles.dataview).toEqual({
			enabled: false,
			autoTranslate: undefined,
			skip: ["x"],
			disabledControls: ["setting:a"],
		});
		expect(settings.pluginProfiles.empty).toBeUndefined();
		expect(settings.pluginProfiles.invalidControls).toBeUndefined();
		expect(normalizeSettings({ disabledControls: [" Button: Reload ", "nope"] }).disabledControls).toEqual([
			"button:reload",
		]);
	});
});

describe("createApiEntryFromSelection", () => {
	it("按预设名称生成带新 ID 的接口，空白接口生成可编辑的默认项，空值返回 null", async () => {
		const { API_PRESETS } = await import("../src/settings");
		const openai = createApiEntryFromSelection("OpenAI");
		expect(openai).not.toBeNull();
		expect(openai?.name).toBe("OpenAI");
		expect(openai?.baseUrl).toBe("https://api.openai.com/v1");
		expect(openai?.model).toBe("gpt-4o-mini");
		expect(openai?.id).toBeTruthy();
		expect(API_PRESETS.some((item) => item.name === "OpenAI")).toBe(true);

		const blank = createApiEntryFromSelection("__blank__");
		expect(blank?.name).toBe("未命名接口");
		expect(blank?.id).not.toBe(openai?.id);

		expect(createApiEntryFromSelection("")).toBeNull();
		expect(createApiEntryFromSelection("不存在的预设")).toBeNull();
	});
});
