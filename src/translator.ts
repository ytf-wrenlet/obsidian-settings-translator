import { requestUrl } from "obsidian";
import { translateWithDeepL, translateWithLibreTranslate, translateWithMyMemory } from "./freeProviders";

export interface ApiConfig {
	baseUrl: string;
	apiKey: string;
	model: string;
	extraPrompt: string;
	/** LibreTranslate 服务器地址与可选 API Key。 */
	libreEndpoint?: string;
	libreApiKey?: string;
	/** DeepL Free 的 API Key。 */
	deeplApiKey?: string;
	/** 显式选择免费通道时只使用该通道；AI 或未设置时保留自动回退。 */
	provider?: ProviderName;
}

export interface TranslationOutcome {
	translations: string[];
	provider: ProviderName;
}

export type ProviderName = "ai" | "mymemory" | "libretranslate" | "deepl";

export const FREE_PROVIDER_IDS = {
	mymemory: "free:mymemory",
	libretranslate: "free:libretranslate",
	deepl: "free:deepl",
} as const;

/** 用户在翻译过程中主动中断时抛出，调用方据此保留已完成的部分结果。 */
export class TranslationAborted extends Error {
	constructor() {
		super("翻译已中断");
		this.name = "TranslationAborted";
	}
}

/**
 * AI 通道的不可降级错误：鉴权失败、接口返回非 2xx 等。
 * 用户明确配置了 AI 接口，此时不应把界面文本转交给第三方免费通道。
 */
export class FatalAiError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "FatalAiError";
	}
}

type ShouldAbort = () => boolean;

function ensureNotAborted(shouldAbort?: ShouldAbort): void {
	if (shouldAbort?.()) throw new TranslationAborted();
}

/** AI 请求超时：避免接口挂起时「停止」迟迟没有反应。 */
const REQUEST_TIMEOUT_MS = 25000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = window.setTimeout(() => reject(new Error("请求超时")), ms);
		promise.then(
			(value) => {
				window.clearTimeout(timer);
				resolve(value);
			},
			(error) => {
				window.clearTimeout(timer);
				reject(error);
			}
		);
	});
}

const CHINESE_TARGETS = /中文|汉语|漢語|简体|繁体|繁體|^(zh|chinese)/i;
const JAPANESE_TARGETS = /日本語|日本语|日文|^(ja|japanese)/i;
const KOREAN_TARGETS = /한국어|韩语|韓語|韩|韓|^(ko|korean)/i;
const ENGLISH_TARGETS = /english|英语|英語|^en/i;
const FRENCH_TARGETS = /法语|法文|french|français|francais|^fr/i;
const GERMAN_TARGETS = /德语|德文|german|deutsch|^de/i;
const SPANISH_TARGETS = /西班牙|spanish|español|espanol|^es/i;
const RUSSIAN_TARGETS = /俄语|俄文|russian|русский|^ru/i;
const HAN_CHARS = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;
const KANA_CHARS = /[\u3040-\u30ff]/g;
const HANGUL_CHARS = /[\uac00-\ud7af]/g;
const CYRILLIC_CHARS = /[\u0400-\u04ff]/g;
const FRENCH_MARKERS = /[çœæ]/i;
const FRENCH_ACCENTS = /[àâéèêëîïôûùÿ]/gi;
const GERMAN_MARKERS = /[äöüß]/i;
const SPANISH_MARKERS = /[ñ¿¡]/i;
const FRENCH_STOPWORDS = /\b(?:le|la|les|un|une|des|du|et|est|pour|avec|dans|sur|que|qui|aux|ce|cette|ces|pas)\b/gi;
const GERMAN_STOPWORDS = /\b(?:der|die|das|und|mit|für|von|ein|eine|ist|den|dem|des|nicht|auf|werden|wird)\b/gi;
const SPANISH_STOPWORDS = /\b(?:el|la|los|las|un|una|de|del|que|y|en|para|con|por|se|al|es|son)\b/gi;
/** 中文时段词：Luxon 等日期时间会只把时段本地化，不能因此把整句英文判为中文。 */
const CHINESE_TIME_MARKERS = /(?:上午|下午|凌晨|早上|清晨|中午|傍晚|晚上|午夜)/g;

const HOTKEY_MODIFIER_RE =
	/^(?:Ctrl|Control|Strg|Alt|Option|Opt|Shift|Umschalt|Cmd|Command|Meta|Super|Win|Mod|[⌘⌥⌃⇧⊞⎈])$/i;
const HOTKEY_NAMED_KEY_RE =
	/^(?:Enter|Return|Esc|Escape|Tab|Space(?:bar)?|Backspace|Delete|Del|Insert|Ins|Home|End|Page\s*Up|Page\s*Down|PgUp|PgDn|Up|Down|Left|Right|Arrow\s*(?:Up|Down|Left|Right)|Print\s*Screen|PrtSc|Pause|Caps\s*Lock|Num\s*Lock|Scroll\s*Lock|F(?:[1-9]|1\d|2[0-4])|[↑↓←→])$/i;
const HOTKEY_SINGLE_KEY_RE =
	/^(?:[A-Za-z0-9]|[`~!@#$%^&*()_\-=\[\]\\|;:'",.<>/?{}])$/;

/**
 * 是否为纯快捷键文本（如 Alt + Enter、Ctrl + ,、Ctrl + Shift + K、⌘K、F2）。
 * 快捷键是键位名称而非界面文案，翻译或列入选译都没有意义。
 */
export function isHotkeyText(text: string): boolean {
	const value = text.trim();
	if (!value) return false;
	// 仅由修饰键符号与一个按键组成（如 ⌘K、⌥⇧P）。
	if (/^[⌘⌥⌃⇧⊞⎈]+[A-Za-z0-9]$/u.test(value)) return true;
	// 单独的功能键（F1–F24）。
	if (/^F(?:[1-9]|1\d|2[0-4])$/i.test(value)) return true;
	if (!value.includes("+")) return false;
	const parts = value.split(/\s*\+\s*/).map((part) => part.trim());
	if (parts.length < 2 || parts.length > 5) return false;
	let hasModifier = false;
	for (const part of parts) {
		if (!part) return false;
		if (HOTKEY_MODIFIER_RE.test(part)) {
			hasModifier = true;
			continue;
		}
		if (HOTKEY_NAMED_KEY_RE.test(part) || HOTKEY_SINGLE_KEY_RE.test(part)) continue;
		return false;
	}
	// 至少包含一个修饰键，避免把 “A + B” 这类普通文本误判为快捷键。
	return hasModifier;
}

function countMatches(text: string, pattern: RegExp): number {
	return text.match(pattern)?.length ?? 0;
}

function wordCount(text: string): number {
	return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * 判断文本看起来是否已经是目标语言，避免重复翻译已本地化的界面。
 * 中文按「汉字占多数」判定，允许夹带少量英文产品名；
 * 日语要求含假名；韩语要求含谚文；俄语按西里尔字母占比；
 * 英法德西要求不含中日韩字符，并用语言特征或常用词做保守判断。
 * 其他目标语言不做启发式判断，交给缓存去重。
 */
export function looksTranslated(text: string, lang: string): boolean {
	const value = lang.trim();
	const chinese = CHINESE_TARGETS.test(value);
	const japanese = JAPANESE_TARGETS.test(value);
	const korean = KOREAN_TARGETS.test(value);
	const english = ENGLISH_TARGETS.test(value);
	const french = FRENCH_TARGETS.test(value);
	const german = GERMAN_TARGETS.test(value);
	const spanish = SPANISH_TARGETS.test(value);
	const russian = RUSSIAN_TARGETS.test(value);
	if (!chinese && !japanese && !korean && !english && !french && !german && !spanish && !russian) {
		return false;
	}
	const letters = text.replace(/[^\p{L}]/gu, "");
	if (letters.length < 2) return false;
	const han = text.match(HAN_CHARS)?.length ?? 0;
	const kana = text.match(KANA_CHARS)?.length ?? 0;
	const hangul = text.match(HANGUL_CHARS)?.length ?? 0;
	const cyrillic = text.match(CYRILLIC_CHARS)?.length ?? 0;
	if (russian) return cyrillic / letters.length >= 0.5;
	if (korean) return hangul > 0;
	if (japanese) return kana > 0;
	if (chinese) {
		if (kana > 0 || hangul > 0) return false;
		// 出现两个以上汉字时，还要排除「英文句子夹带中文时间标记」的情况，
		// 例如 “Currently: 5:34 下午”：时段词不计入汉字占比。
		if (han >= 2) {
			const timeMarkers = text.match(CHINESE_TIME_MARKERS)?.length ?? 0;
			const coreHan = Math.max(0, han - timeMarkers * 2);
			if (coreHan === 0) return false;
			const latinWords = text.match(/[A-Za-z]+/g)?.length ?? 0;
			if (latinWords <= 3) return true;
			return coreHan / letters.length >= 0.3;
		}
		return han / letters.length >= 0.4;
	}
	if (french) {
		if (FRENCH_MARKERS.test(text)) return true;
		if (countMatches(text, FRENCH_ACCENTS) >= 2) return true;
		return wordCount(text) >= 3 && countMatches(text, FRENCH_STOPWORDS) >= 2;
	}
	if (german) {
		if (GERMAN_MARKERS.test(text)) return true;
		return wordCount(text) >= 3 && countMatches(text, GERMAN_STOPWORDS) >= 2;
	}
	if (spanish) {
		if (SPANISH_MARKERS.test(text)) return true;
		return wordCount(text) >= 3 && countMatches(text, SPANISH_STOPWORDS) >= 2;
	}
	// 英语目标：含大量西里尔字母时明显不是英语。
	if (cyrillic / letters.length >= 0.5) return false;
	// 含明显其他语言特征时交给翻译，避免把法/德/西/俄原文当成英语。
	if (GERMAN_MARKERS.test(text) || SPANISH_MARKERS.test(text) || FRENCH_MARKERS.test(text)) {
		return false;
	}
	if (countMatches(text, FRENCH_ACCENTS) >= 2) return false;
	if (
		wordCount(text) >= 3 &&
		(countMatches(text, FRENCH_STOPWORDS) >= 2 ||
			countMatches(text, GERMAN_STOPWORDS) >= 2 ||
			countMatches(text, SPANISH_STOPWORDS) >= 2)
	) {
		return false;
	}
	return han === 0 && kana === 0 && hangul === 0;
}

/** 翻译场景：设置页正文，或「第三方插件」列表里的插件描述。 */
export type TranslationContext = "settings" | "descriptions";

/**
 * 不翻译的专业名词：AI 模型、文件类型/扩展名、常见缩写与产品名。
 * 发送前替换为 {Tn} 占位符，收到译文后再还原，避免模型擅自翻译或改写。
 */
const PROTECTED_TERMS: RegExp[] = [
	/\{[Vv]\d+\}/g,
	/\b(?:GPT(?:-\d[\w.]*)?|ChatGPT|Claude(?:\s+\d[\w.]*)?|Gemini(?:\s+\d[\w.]*)?|Llama(?:\s*\d[\w.]*)?|DeepSeek[\w.-]*|Qwen[\w.-]*|Mistral[\w.-]*|Grok[\w.-]*|Ollama|OpenAI|Anthropic|Hugging\s?Face|Whisper|Midjourney|Stable\s+Diffusion|DALL[·-]?E|Perplexity|Copilot|Sora)\b/gi,
	/\b[\w-]+\.(?:md|markdown|canvas|json|jsonl|yaml|yml|toml|txt|csv|tsv|pdf|png|jpe?g|gif|svg|webp|avif|mp3|mp4|mov|wav|zip|7z|tar|gz|js|mjs|cjs|ts|tsx|jsx|css|scss|html?|xml|base|excalidraw)\b/gi,
	/(?<![\w-])\.[a-z][a-z0-9]{0,9}\b/gi,
	/\b(?:API|SDK|URL|URI|HTTP|HTTPS|JSON|YAML|CSS|HTML|SVG|PDF|CSV|PNG|JPG|CLI|UI|UX|AI|LLM|RAG|MCP)\b/g,
	/\b(?:Obsidian|Markdown|GitHub|GitLab|Discord|Reddit|Chrome|Firefox|Safari|Windows|macOS|Linux|iOS|Android)\b/g,
];

/** 把受保护术语替换为占位符，并返回把占位符还原为原文的函数。 */
export function protectTerms(text: string): { text: string; restore: (value: string) => string } {
	const originals: string[] = [];
	let next = text;
	for (const pattern of PROTECTED_TERMS) {
		next = next.replace(pattern, (match) => {
			const index = originals.push(match) - 1;
			return `{T${index}}`;
		});
	}
	return {
		text: next,
		restore: (value) =>
			value.replace(/[{｛]\s*T\s*(\d+)\s*[}｝]/gi, (match, index) => originals[Number(index)] ?? match),
	};
}

/** 整段文本只是受保护的术语（如 GPT-4、.md）时无需翻译。 */
export function isProtectedTerm(text: string): boolean {
	const { text: protectedText } = protectTerms(text);
	return protectedText.replace(/[{｛]\s*T\s*\d+\s*[}｝]/gi, "").trim().length === 0;
}

/** 收集文本里的 {Tn} 占位符编号，兼容全角花括号与多余空格。 */
function collectTermPlaceholders(text: string): Set<string> {
	const found = new Set<string>();
	for (const match of text.matchAll(/[{｛]\s*T\s*(\d+)\s*[}｝]/gi)) found.add(match[1]);
	return found;
}

/** 译文是否完整保留了原文里的 {Tn} 占位符；缺任何一个都应回退原文。 */
export function keepsPlaceholders(prepared: string, translated: string): boolean {
	const required = collectTermPlaceholders(prepared);
	if (required.size === 0) return true;
	const returned = collectTermPlaceholders(translated);
	for (const id of required) {
		if (!returned.has(id)) return false;
	}
	return true;
}

function buildSystemPrompt(
	targetLang: string,
	extraPrompt: string,
	context: TranslationContext,
	contextHint?: string
): string {
	const common = [
		"- Return ONLY a JSON object with the same keys as the input, values replaced by the translation.",
		"- Preserve placeholders ({name}, %s, {{value}}, {T0}, {B0}), HTML tags, markdown syntax, keyboard shortcuts, URLs and file extensions.",
		"- Never translate AI model names (GPT-4o, Claude, Gemini, Llama, DeepSeek, Qwen, Ollama), file types/extensions (.md, .canvas, .json, .pdf), acronyms (API, URL, JSON, CSS), product names (Obsidian, GitHub, Windows, macOS), plugin names, user-created names/labels or code identifiers.",
		"- Tokens like {T0}, {T1}, {B0}, {B1} are protected placeholders: copy them unchanged into the translation, keep them in the same order, and never merge or drop them.",
	];
	const lines = context === "descriptions"
		? [
			"You are a localization engine for the Obsidian community plugin list.",
			`Translate every plugin description value of the input JSON object into ${targetLang}.`,
			"Rules:",
			...common,
			"- Keep plugin names, author names and version numbers unchanged.",
			"- Keep each translation concise and natural.",
		]
		: [
			"You are a localization engine for the Obsidian settings UI.",
			`Translate every value of the input JSON object into ${targetLang}.`,
			"Rules:",
			...common,
			"- Keep plugin names unchanged (e.g. Dataview, Templater, Kanban stay as-is). Only translate the surrounding UI labels and descriptions.",
			"- Keep user-created names and labels unchanged: template names, preset names, custom list items, folder/file names, tags and any user-defined text. Only Obsidian's own UI text should be translated.",
			"- Keep each translation short enough to fit a settings label.",
		];
	// 页面上下文用于统一术语，例如当前插件名会让模型保持一致译名。
	if (contextHint) lines.push(`Page context: ${contextHint}`);
	if (extraPrompt) lines.push(`Additional instruction: ${extraPrompt}`);
	return lines.join("\n");
}

/** 从任意文本中截取第一个完整的 JSON 对象，字符串内的大括号不会干扰配对。 */
function extractFirstJsonObject(text: string): string | null {
	const start = text.indexOf("{");
	if (start === -1) return null;
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let index = start; index < text.length; index += 1) {
		const char = text[index];
		if (inString) {
			if (escaped) escaped = false;
			else if (char === "\\") escaped = true;
			else if (char === '"') inString = false;
			continue;
		}
		if (char === '"') {
			inString = true;
		} else if (char === "{") {
			depth += 1;
		} else if (char === "}") {
			depth -= 1;
			if (depth === 0) return text.slice(start, index + 1);
		}
	}
	return null;
}

/** 解析模型返回的 JSON；兼容代码围栏、前后说明文字与译文中的大括号。 */
export function parseTranslationMap(content: string): Record<string, unknown> {
	let text = content.trim();
	const fence = text.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
	if (fence) text = fence[1].trim();
	const extracted = extractFirstJsonObject(text);
	const candidates = extracted && extracted !== text ? [text, extracted] : [text];
	for (const candidate of candidates) {
		try {
			const parsed = JSON.parse(candidate) as unknown;
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			// 尝试下一个候选片段。
		}
	}
	throw new Error("无法解析 API 返回的 JSON");
}

/**
 * 调用 OpenAI 兼容的 /chat/completions 接口，一次翻译多条界面文本。
 * 返回值与输入等长；模型漏译时回退为原文。
 */
export async function translateBatch(
	texts: string[],
	targetLang: string,
	cfg: ApiConfig,
	shouldAbort?: ShouldAbort,
	context: TranslationContext = "settings",
	contextHint?: string
): Promise<string[]> {
	if (texts.length === 0) return [];
	ensureNotAborted(shouldAbort);

	const requestMap = async (input: Record<string, string>): Promise<Record<string, unknown>> => {
		const payload = {
			model: cfg.model,
			stream: false,
			messages: [
				{
					role: "system",
					content: buildSystemPrompt(targetLang, cfg.extraPrompt, context, contextHint),
				},
				{ role: "user", content: JSON.stringify(input) },
			],
		};
		const base = cfg.baseUrl.trim().replace(/\/+$/, "");
		const url = /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
		const response = await withTimeout(
			requestUrl({
				url,
				method: "POST",
				contentType: "application/json",
				headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {},
				body: JSON.stringify(payload),
				throw: false,
			}),
			REQUEST_TIMEOUT_MS
		);
		ensureNotAborted(shouldAbort);
		if (response.status === 0) {
			// 状态码为 0 通常是网络错误，允许按原逻辑降级到免费通道。
			throw new Error("无法连接翻译接口");
		}
		if (response.status < 200 || response.status >= 300) {
			const detail = (response.text ?? "").slice(0, 300);
			const suffix = detail ? `: ${detail}` : "";
			// 鉴权失败与接口错误都不降级：避免把用户内容静默发送到免费通道。
			if (response.status === 401 || response.status === 403) {
				throw new FatalAiError(`API 鉴权失败（${response.status}）：请检查 API Key${suffix}`);
			}
			throw new FatalAiError(`API ${response.status}${suffix}`);
		}
		const content = response.json?.choices?.[0]?.message?.content;
		if (typeof content !== "string" || content.trim() === "") {
			throw new Error("API 返回内容为空");
		}
		return parseTranslationMap(content);
	};

	const input: Record<string, string> = {};
	texts.forEach((text, index) => {
		input[String(index)] = text;
	});
	const map = await requestMap(input);

	// 模型偶尔会漏掉部分键：单独补译漏项，避免一整条文本停留在原文。
	const missing: Record<string, string> = {};
	texts.forEach((text, index) => {
		const value = map[String(index)];
		if (typeof value !== "string" || value.trim() === "") missing[String(index)] = text;
	});
	if (Object.keys(missing).length > 0) {
		try {
			Object.assign(map, await requestMap(missing));
		} catch (error) {
			if (error instanceof TranslationAborted) throw error;
			console.warn("[settings-page-translator] 补译漏项失败", error);
		}
	}

	return texts.map((text, index) => {
		const value = map[String(index)];
		return typeof value === "string" && value.trim() !== "" ? value.trim() : text;
	});
}

const LANG_RULES: Array<[RegExp, string]> = [
	[/简体|简體|chinese simplified|zh[-_ ]?cn|zh[-_ ]?hans/i, "zh-CN"],
	[/繁体|繁體|traditional|zh[-_ ]?tw|zh[-_ ]?hant/i, "zh-TW"],
	[/中文|汉语|漢語|^zh$/i, "zh-CN"],
	[/日本|日文|japanese|^ja/i, "ja"],
	[/韩|韓|korean|^ko/i, "ko"],
	[/english|英语|英語|^en/i, "en"],
	[/法语|法文|french|français|francais|^fr/i, "fr"],
	[/德语|德文|german|deutsch|^de/i, "de"],
	[/西班牙|spanish|español|espanol|^es/i, "es"],
	[/俄语|俄文|russian|русский|^ru/i, "ru"],
];

/** 把界面里的目标语言名称映射成免费通道使用的语言代码。 */
export function resolveLangCode(lang: string): string | null {
	const value = lang.trim();
	for (const [pattern, code] of LANG_RULES) {
		if (pattern.test(value)) return code;
	}
	return null;
}

/** 是否值得尝试 AI 通道：填了 API Key，或指向无需鉴权的本地模型服务。 */
export function isAiUsable(cfg: ApiConfig): boolean {
	if (!cfg.baseUrl || !cfg.model) return false;
	if (cfg.apiKey) return true;
	return /localhost|127\.0\.0\.1|0\.0\.0\.0/.test(cfg.baseUrl);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * 按「AI（已配置时）→ MyMemory」的链路依次尝试，
 * 任意一层成功即返回；全部失败才抛错，保证零配置也能工作。
 */
export async function translateTexts(
	texts: string[],
	targetLang: string,
	cfg: ApiConfig,
	shouldAbort?: ShouldAbort,
	context: TranslationContext = "settings",
	contextHint?: string
): Promise<TranslationOutcome> {
	if (texts.length === 0) return { translations: [], provider: "ai" };

	// 专业名词先替换为占位符，翻译完成后再还原，避免模型改写模型名、扩展名等。
	const protectedItems = texts.map((text) => protectTerms(text));
	const preparedTexts = protectedItems.map((item) => item.text);
	/** 模型漏掉占位符时回退原文，避免专业名词被改写或丢失。 */
	const restoreOne = (index: number, value: string): string => {
		if (!keepsPlaceholders(preparedTexts[index] ?? "", value)) {
			console.warn(
				"[settings-page-translator] 译文缺少占位符，已回退原文",
				preparedTexts[index],
				texts[index],
				value
			);
			return texts[index] ?? value;
		}
		return protectedItems[index]?.restore(value) ?? value;
	};
	const restoreAll = (translations: string[]): string[] =>
		translations.map((value, index) => restoreOne(index, value));

	// 免费 API 没有 prompt 概念，先用本地占位符保护专业名词，译文返回后再还原。
	const freeTermItems = texts.map((text) => protectTerms(text));
	const freePreparedTexts = freeTermItems.map((item) => item.text);
	const freeRestoreAll = (translations: string[]): string[] =>
		translations.map((value, index) => {
			if (!keepsPlaceholders(freeTermItems[index]?.text ?? "", value)) {
				console.warn(
					"[settings-page-translator] 免费通道译文缺少占位符，已回退原文",
					freePreparedTexts[index],
					texts[index],
					value
				);
				return texts[index] ?? value;
			}
			return freeTermItems[index]?.restore(value) ?? value;
		});

	const failures: string[] = [];
	ensureNotAborted(shouldAbort);

	// 在接口管理里显式选择免费通道时不再先请求 AI，也不自动换通道。
	if (
		cfg.provider === "mymemory" ||
		cfg.provider === "libretranslate" ||
		cfg.provider === "deepl"
	) {
		const code = resolveLangCode(targetLang);
		if (!code) throw new Error("免费接口不支持该目标语言，请使用 AI 接口");
		if (cfg.provider === "libretranslate") {
			return {
				translations: freeRestoreAll(
					await translateWithLibreTranslate(
						freePreparedTexts,
						code,
						cfg.libreEndpoint ?? "",
						cfg.libreApiKey
					)
				),
				provider: "libretranslate",
			};
		}
		if (cfg.provider === "deepl") {
			return {
				translations: freeRestoreAll(
					await translateWithDeepL(freePreparedTexts, code, cfg.deeplApiKey ?? "")
				),
				provider: "deepl",
			};
		}
		const translations = await translateWithMyMemory(freePreparedTexts, code);
		return { translations: freeRestoreAll(translations), provider: "mymemory" };
	}

	if (isAiUsable(cfg)) {
		try {
			return {
				translations: restoreAll(
					await translateBatch(preparedTexts, targetLang, cfg, shouldAbort, context, contextHint)
				),
				provider: "ai",
			};
		} catch (error) {
			if (error instanceof TranslationAborted) throw error;
			// 鉴权与接口错误直接终止，不把文本转交给第三方免费通道。
			if (error instanceof FatalAiError) throw error;
			failures.push(`AI: ${errorMessage(error)}`);
			console.warn("[settings-page-translator] AI 通道失败，降级到免费通道", error);
		}
	}

	// AI 不可用或失败后降级到 MyMemory：同样使用本地占位符保护专业名词。
	const code = resolveLangCode(targetLang);
	if (code) {
		ensureNotAborted(shouldAbort);
		try {
			return {
				translations: freeRestoreAll(await translateWithMyMemory(freePreparedTexts, code)),
				provider: "mymemory",
			};
		} catch (error) {
			if (error instanceof TranslationAborted) throw error;
			failures.push(`MyMemory: ${errorMessage(error)}`);
		}
	}

	throw new Error(failures.join("；") || "没有可用的翻译通道");
}
