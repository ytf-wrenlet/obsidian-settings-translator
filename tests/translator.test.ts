import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	isHotkeyText,
	isProtectedTerm,
	keepsPlaceholders,
	looksTranslated,
	parseTranslationMap,
	protectTerms,
	resolveLangCode,
	translateTexts,
} from "../src/translator";

const { requestHandler } = vi.hoisted(() => ({ requestHandler: vi.fn() }));
vi.mock("obsidian", () => ({ requestUrl: requestHandler }));

describe("protectTerms", () => {
	it("把模型名与扩展名替换为占位符，并能完整还原", () => {
		const source = "Use GPT-4o with .md files";
		const item = protectTerms(source);
		expect(item.text).not.toContain("GPT-4o");
		expect(item.text).not.toContain(".md");
		expect(item.restore(item.text)).toBe(source);
	});

	it("译文里的占位符能还原成原文术语", () => {
		const item = protectTerms("支持 API 与 .canvas");
		expect(item.text).not.toContain("API");
		expect(item.restore(item.text)).toBe("支持 API 与 .canvas");
	});

	it("动态文本的 {V0} 等占位符也会被保护并能原样还原", () => {
		const source = "Currently: {V0} {V1} - {V2} {V3}, {V4}";
		const item = protectTerms(source);
		expect(item.text).not.toContain("{V0}");
		expect(item.restore(item.text)).toBe(source);
	});
});

describe("isProtectedTerm", () => {
	it("纯模型名或扩展名视为受保护术语", () => {
		expect(isProtectedTerm("GPT-4o")).toBe(true);
		expect(isProtectedTerm(".md")).toBe(true);
	});

	it("普通句子不视为受保护术语", () => {
		expect(isProtectedTerm("Enable sync")).toBe(false);
	});

	it("精简掉的旧默认规则覆盖的术语仍受内置保护", () => {
		// 模型名（原默认规则含 Perplexity/Copilot/Sora）
		expect(isProtectedTerm("Perplexity")).toBe(true);
		expect(isProtectedTerm("Copilot")).toBe(true);
		expect(isProtectedTerm("Sora")).toBe(true);
		// 缩写（原默认规则含 LLM/RAG/MCP）
		expect(isProtectedTerm("LLM")).toBe(true);
		expect(isProtectedTerm("RAG")).toBe(true);
		expect(isProtectedTerm("MCP")).toBe(true);
		// 扩展名 htm（原默认规则 html?）
		expect(isProtectedTerm("index.htm")).toBe(true);
	});
});

describe("keepsPlaceholders", () => {
	it("译文保留全部占位符时通过", () => {
		expect(keepsPlaceholders("使用 {T0}", "使用 {T0}")).toBe(true);
	});

	it("原文没有占位符时始终通过", () => {
		expect(keepsPlaceholders("Enable sync", "启用同步")).toBe(true);
	});

	it("译文漏掉占位符时失败", () => {
		expect(keepsPlaceholders("使用 {T0}", "使用")).toBe(false);
		expect(keepsPlaceholders("A {T0} B {T1}", "A {T0} B")).toBe(false);
	});

	it("兼容全角花括号与多余空格", () => {
		expect(keepsPlaceholders("使用 {T0}", "使用 ｛ T0 ｝")).toBe(true);
	});
});

describe("isHotkeyText", () => {
	it("识别常见快捷键组合与功能键", () => {
		for (const text of [
			"Alt + Enter",
			"Ctrl + ,",
			"Ctrl + ;",
			"Ctrl + /",
			"Ctrl + Shift + K",
			"Ctrl+Shift+P",
			"Cmd + Option + I",
			"⌘ + P",
			"⌘K",
			"F2",
			"Shift + F10",
			"Strg + ,",
		]) {
			expect(isHotkeyText(text), text).toBe(true);
		}
	});

	it("不误伤普通文案与含加号的说明", () => {
		for (const text of [
			"Save changes",
			"Enable sync",
			"Alt + Enter to open",
			"A + B",
			"C++",
			"Ctrl",
			"Command palette",
			"Settings",
		]) {
			expect(isHotkeyText(text), text).toBe(false);
		}
	});
});

describe("looksTranslated", () => {
	it("中文目标下已本地化的文本返回 true", () => {
		expect(looksTranslated("设置界面", "简体中文")).toBe(true);
	});

	it("含中文的中英混排视为已是中文", () => {
		expect(looksTranslated("界面 Settings", "简体中文")).toBe(true);
		expect(looksTranslated("语枢 · 插件本地化", "简体中文")).toBe(true);
	});

	it("英文原文在中文目标下返回 false", () => {
		expect(looksTranslated("Settings", "简体中文")).toBe(false);
	});

	it("日语目标下没有假名时返回 false", () => {
		expect(looksTranslated("設定画面", "日本語")).toBe(false);
	});

	it("非中日韩目标不做启发式判断", () => {
		expect(looksTranslated("设置界面", "English")).toBe(false);
	});

	it("中文占多数时即使夹带英文产品名也视为已翻译", () => {
		expect(looksTranslated("界面设置 Sync", "简体中文")).toBe(true);
		expect(looksTranslated("OpenAI API 密钥", "简体中文")).toBe(true);
		expect(looksTranslated("设置 OpenAI API Key", "简体中文")).toBe(true);
	});

	it("英文句子夹带中文时间标记时仍应翻译", () => {
		expect(
			looksTranslated(
				"The default date and time format (see Luxon date format options). Currently: 5:34 下午 - 12 18, 2026",
				"简体中文"
			)
		).toBe(false);
		// 短句只有 “Currently + 时间 + 下午” 时也不能仅因两个汉字就判为已翻译。
		expect(looksTranslated("Currently: 5:04 下午", "简体中文")).toBe(false);
	});

	it("英语目标下不含中日韩字符的文本视为已翻译", () => {
		expect(looksTranslated("Enable sync", "English")).toBe(true);
		expect(looksTranslated("同步设置", "English")).toBe(false);
	});

	it("识别法语、德语、西班牙语与俄语的已翻译文本", () => {
		expect(looksTranslated("Modifier les paramètres de la page", "Français")).toBe(true);
		expect(looksTranslated("Einstellungen öffnen", "Deutsch")).toBe(true);
		expect(looksTranslated("Guardar los cambios en la nube", "Español")).toBe(true);
		expect(looksTranslated("Сохранить изменения", "Русский")).toBe(true);
	});

	it("英语目标下能识别出仍需翻译的其他语言原文", () => {
		expect(looksTranslated("Einstellungen öffnen", "English")).toBe(false);
		expect(looksTranslated("Modifier les paramètres de la page", "English")).toBe(false);
		expect(looksTranslated("Сохранить изменения", "English")).toBe(false);
	});

	it("英语原文在法语、德语、西班牙语、俄语目标下不会被误判", () => {
		expect(looksTranslated("Save changes", "Français")).toBe(false);
		expect(looksTranslated("Save changes", "Deutsch")).toBe(false);
		expect(looksTranslated("Save changes", "Español")).toBe(false);
		expect(looksTranslated("Save changes", "Русский")).toBe(false);
	});
});

describe("resolveLangCode", () => {
	it("识别常见目标语言的免费通道代码", () => {
		expect(resolveLangCode("简体中文")).toBe("zh-CN");
		expect(resolveLangCode("繁體中文")).toBe("zh-TW");
		expect(resolveLangCode("日本語")).toBe("ja");
		expect(resolveLangCode("English")).toBe("en");
	});

	it("未知语言返回 null", () => {
		expect(resolveLangCode("Klingon")).toBeNull();
	});
});

describe("parseTranslationMap", () => {
	it("解析普通 JSON 与代码围栏", () => {
		expect(parseTranslationMap('{"0":"保存"}')).toEqual({ "0": "保存" });
		expect(parseTranslationMap('```json\n{"0":"保存"}\n```')).toEqual({ "0": "保存" });
	});

	it("译文包含大括号时仍能正确截取完整对象", () => {
		const content = '{"0":"使用 {value} 与 {name}","1":"关闭 {x}"}';
		expect(parseTranslationMap(content)).toEqual({
			"0": "使用 {value} 与 {name}",
			"1": "关闭 {x}",
		});
	});

	it("忽略 JSON 前后的说明文字", () => {
		expect(parseTranslationMap('结果如下：\n{"0":"保存"}\n请查收。')).toEqual({ "0": "保存" });
	});

	it("无法解析时抛出明确错误", () => {
		expect(() => parseTranslationMap("not json")).toThrow("无法解析 API 返回的 JSON");
	});
});

describe("translateTexts 通道降级策略", () => {
	const aiConfig = {
		baseUrl: "https://api.example.com/v1",
		apiKey: "bad-key",
		model: "test-model",
		extraPrompt: "",
	};

	beforeEach(() => {
		vi.stubGlobal("window", {
			setTimeout: globalThis.setTimeout.bind(globalThis),
			clearTimeout: globalThis.clearTimeout.bind(globalThis),
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("鉴权失败时直接报错，不再调用免费通道", async () => {
		requestHandler.mockReset();
		requestHandler.mockResolvedValue({ status: 401, text: "invalid api key", json: null });
		await expect(translateTexts(["Hello"], "简体中文", aiConfig)).rejects.toThrow(/鉴权失败/);
		expect(requestHandler).toHaveBeenCalledTimes(1);
		expect(String(requestHandler.mock.calls[0][0].url)).toContain("api.example.com");
	});

	it("网络错误时仍可降级到 MyMemory", async () => {
		requestHandler.mockReset();
		requestHandler.mockImplementation(async (request: { url: string }) => {
			if (request.url.includes("api.example.com")) throw new Error("failed to fetch");
			return {
				status: 200,
				text: "",
				json: { responseStatus: 200, responseData: { translatedText: "你好" } },
			};
		});
		const result = await translateTexts(["Hello"], "简体中文", aiConfig);
		expect(result.provider).toBe("mymemory");
		expect(result.translations).toEqual(["你好"]);
	});

	it("MyMemory 额度耗尽时给出明确提示", async () => {
		requestHandler.mockReset();
		requestHandler.mockResolvedValue({
			status: 200,
			text: "",
			json: {
				responseStatus: 403,
				responseDetails: "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY",
			},
		});
		await expect(
			translateTexts(["Hello"], "简体中文", {
				baseUrl: "",
				apiKey: "",
				model: "",
				extraPrompt: "",
				provider: "mymemory",
			})
		).rejects.toThrow(/额度/);
	});

	it("LibreTranslate 使用配置的服务器地址与语言代码", async () => {
		requestHandler.mockReset();
		requestHandler.mockResolvedValue({
			status: 200,
			text: "",
			json: { translatedText: "你好" },
		});
		const result = await translateTexts(["Hello"], "简体中文", {
			baseUrl: "",
			apiKey: "",
			model: "",
			extraPrompt: "",
			provider: "libretranslate",
			libreEndpoint: "https://lt.example.com",
			libreApiKey: "secret",
		});
		expect(result.provider).toBe("libretranslate");
		expect(result.translations).toEqual(["你好"]);
		const request = requestHandler.mock.calls[0][0];
		expect(request.url).toBe("https://lt.example.com/translate");
		expect(JSON.parse(request.body)).toMatchObject({ target: "zh", api_key: "secret" });
	});

	it("DeepL 免费版自动使用免费域名并保持译文顺序", async () => {
		requestHandler.mockReset();
		requestHandler.mockResolvedValue({
			status: 200,
			text: "",
			json: { translations: [{ text: "你好" }, { text: "再见" }] },
		});
		const result = await translateTexts(["Hello", "Bye"], "简体中文", {
			baseUrl: "",
			apiKey: "",
			model: "",
			extraPrompt: "",
			provider: "deepl",
			deeplApiKey: "abc:fx",
		});
		expect(result.provider).toBe("deepl");
		expect(result.translations).toEqual(["你好", "再见"]);
		const request = requestHandler.mock.calls[0][0];
		expect(request.url).toContain("api-free.deepl.com");
		expect(request.headers.Authorization).toContain("DeepL-Auth-Key abc:fx");
		expect(JSON.parse(request.body)).toMatchObject({ target_lang: "ZH" });
	});

});
