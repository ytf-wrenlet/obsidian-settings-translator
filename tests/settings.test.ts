import { describe, expect, it } from "vitest";
import {
	DEFAULT_SETTINGS,
	DEFAULT_USER_CONTENT_SELECTORS,
	normalizeSettings,
} from "../src/settings";

describe("normalizeSettings", () => {
	it("空数据回退到默认值", () => {
		const settings = normalizeSettings({});
		expect(settings.targetLang).toBe(DEFAULT_SETTINGS.targetLang);
		expect(settings.enabled).toBe(true);
		expect(settings.autoTranslate).toBe(false);
		expect(settings.userContentSelectors).toEqual(DEFAULT_USER_CONTENT_SELECTORS);
	});

	it("用户内容选择器不是数组时回退默认值", () => {
		const settings = normalizeSettings({ userContentSelectors: "not-an-array" });
		expect(settings.userContentSelectors).toEqual(DEFAULT_USER_CONTENT_SELECTORS);
	});

	it("清理排除规则里的非字符串与空白项", () => {
		const settings = normalizeSettings({ excludePatterns: ["^a$", 1, "  ^b$  "] });
		expect(settings.excludePatterns).toEqual(["^a$", "^b$"]);
	});

	it("过长的目标语言回退默认值", () => {
		const settings = normalizeSettings({ targetLang: "x".repeat(41) });
		expect(settings.targetLang).toBe(DEFAULT_SETTINGS.targetLang);
	});

	it("未知悬浮球样式回退到强调色", () => {
		const settings = normalizeSettings({ activeStyleId: "unknown" as never });
		expect(settings.activeStyleId).toBe("accent");
	});

	it("保留 MyMemory 选择，移除已下线的 Google 选择", () => {
		const free = normalizeSettings({ activeApiId: "free:mymemory", apis: [] });
		expect(free.activeApiId).toBe("free:mymemory");
		const removed = normalizeSettings({ activeApiId: "free:google", apis: [] });
		expect(removed.activeApiId).toBeNull();
		const custom = normalizeSettings({
			activeApiId: null,
			apis: [{ id: "one", name: "接口", baseUrl: "", apiKey: "", model: "", extraPrompt: "" }],
		});
		expect(custom.activeApiId).toBeNull();
	});

	it("免费接口配置使用默认值并清理空白", () => {
		const settings = normalizeSettings({
			libreEndpoint: "  ",
			libreApiKey: "  key  ",
			deeplApiKey: "  fx  ",
		});
		expect(settings.libreEndpoint).toBe(DEFAULT_SETTINGS.libreEndpoint);
		expect(settings.libreApiKey).toBe("key");
		expect(settings.deeplApiKey).toBe("fx");
	});

	it("清理插件独立规则的空字段并移除空配置", () => {
		const settings = normalizeSettings({
			pluginProfiles: {
				dataview: {
					enabled: false,
					skip: ["x", 1],
					excludePatterns: ["^a$", 2],
				},
				empty: { skip: [] },
			},
		});
		expect(settings.pluginProfiles.dataview).toEqual({
			enabled: false,
			autoTranslate: undefined,
			skip: ["x"],
			excludePatterns: ["^a$"],
		});
		expect(settings.pluginProfiles.empty).toBeUndefined();
	});
});
