import { requestUrl } from "obsidian";

const TIMEOUT_MS = 8000;
const CONCURRENCY = 4;

/** MyMemory 免费额度耗尽后暂停请求的时长。 */
const MYMEMORY_COOLDOWN_MS = 10 * 60 * 1000;

/** MyMemory 免费额度耗尽时抛出，调用方据此给出明确提示。 */
export class FreeQuotaError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "FreeQuotaError";
	}
}

let myMemoryQuotaUntil = 0;

/** 当前是否处于 MyMemory 额度冷却期。 */
export function isMyMemoryQuotaExceeded(): boolean {
	return Date.now() < myMemoryQuotaUntil;
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("请求超时")), ms);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error) => {
				clearTimeout(timer);
				reject(error);
			}
		);
	});
}

async function withRetry<T>(fn: () => Promise<T>, attempts = 2): Promise<T> {
	let last: unknown;
	for (let index = 0; index < attempts; index++) {
		try {
			return await fn();
		} catch (error) {
			// 额度耗尽时重试没有意义，直接抛出明确提示。
			if (error instanceof FreeQuotaError) throw error;
			last = error;
			if (index < attempts - 1) await delay(400);
		}
	}
	throw last instanceof Error ? last : new Error(String(last));
}

async function mapLimit<T, R>(
	items: T[],
	limit: number,
	fn: (item: T) => Promise<R>
): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await fn(items[index]);
		}
	});
	await Promise.all(workers);
	return results;
}

async function translateOneWithMyMemory(text: string, target: string): Promise<string> {
	if (isMyMemoryQuotaExceeded()) {
		throw new FreeQuotaError("MyMemory 免费额度已用完，已暂停 10 分钟，请改用其他接口。");
	}
	const url =
		"https://api.mymemory.translated.net/get?langpair=" +
		encodeURIComponent(`en|${target}`) +
		`&q=${encodeURIComponent(text)}`;

	const response = await withRetry(() =>
		withTimeout(requestUrl({ url, method: "GET", throw: false }), TIMEOUT_MS)
	);
	if (response.status !== 200) throw new Error(`MyMemory ${response.status}`);

	const data = response.json as
		| {
			responseStatus?: number | string;
			responseDetails?: string;
			responseData?: { translatedText?: string };
		}
		| undefined;
	const details = `${data?.responseDetails ?? ""} ${data?.responseData?.translatedText ?? ""}`;
	if (/quota|free translations|limit|额度/i.test(details)) {
		myMemoryQuotaUntil = Date.now() + MYMEMORY_COOLDOWN_MS;
		throw new FreeQuotaError("MyMemory 今日免费额度已用完，已暂停 10 分钟，请改用其他接口。");
	}
	const status = Number(data?.responseStatus ?? 200);
	if (status === 403 || status === 429) {
		myMemoryQuotaUntil = Date.now() + MYMEMORY_COOLDOWN_MS;
		throw new FreeQuotaError("MyMemory 今日免费额度已用完，已暂停 10 分钟，请改用其他接口。");
	}
	const translated = data?.responseData?.translatedText;
	if (!translated || typeof translated !== "string") throw new Error("MyMemory 未返回译文");
	return translated;
}

/** LibreTranslate 使用 ISO 639-1 语言代码，繁中部分实例用 zt。 */
const LIBRE_TARGETS: Record<string, string> = {
	"zh-CN": "zh",
	"zh-TW": "zt",
	en: "en",
	ja: "ja",
	ko: "ko",
	fr: "fr",
	de: "de",
	es: "es",
	ru: "ru",
};

/** DeepL 的英语必须带区域，中文统一用 ZH。 */
const DEEPL_TARGETS: Record<string, string> = {
	"zh-CN": "ZH",
	"zh-TW": "ZH",
	en: "EN-US",
	ja: "JA",
	ko: "KO",
	fr: "FR",
	de: "DE",
	es: "ES",
	ru: "RU",
};

function libreUrl(endpoint: string): string {
	const base = endpoint.trim().replace(/\/+$/, "");
	return /\/translate$/i.test(base) ? base : `${base}/translate`;
}

/** LibreTranslate：开源翻译引擎，可自建；公共实例可能限流或需要 Key。 */
export async function translateWithLibreTranslate(
	texts: string[],
	target: string,
	endpoint: string,
	apiKey = ""
): Promise<string[]> {
	const base = endpoint.trim();
	if (!base) throw new Error("请先在接口管理中填写 LibreTranslate 服务器地址");
	const targetCode = LIBRE_TARGETS[target] ?? target;
	const url = libreUrl(base);

	return mapLimit(texts, CONCURRENCY, async (text) => {
		const response = await withRetry(() =>
			withTimeout(
				requestUrl({
					url,
					method: "POST",
					contentType: "application/json",
					body: JSON.stringify({
						q: text,
						source: "auto",
						target: targetCode,
						format: "text",
						...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
					}),
					throw: false,
				}),
				TIMEOUT_MS
			)
		);
		if (response.status === 429) {
			throw new FreeQuotaError("LibreTranslate 实例限流，请稍后再试或更换服务器地址。");
		}
		if (response.status === 403 || response.status === 401) {
			throw new Error("LibreTranslate 拒绝访问：该实例可能需要 API Key，或不允许匿名调用。");
		}
		const data = response.json as { translatedText?: string; error?: string } | undefined;
		if (response.status !== 200) {
			throw new Error(`LibreTranslate ${response.status}${data?.error ? `：${data.error}` : ""}`);
		}
		if (data?.error) throw new Error(`LibreTranslate：${data.error}`);
		const translated = data?.translatedText;
		if (typeof translated !== "string" || !translated.trim()) {
			throw new Error("LibreTranslate 未返回译文");
		}
		return translated;
	});
}

async function requestDeepLChunk(
	texts: string[],
	targetLang: string,
	apiKey: string
): Promise<string[]> {
	const endpoint = apiKey.endsWith(":fx")
		? "https://api-free.deepl.com/v2/translate"
		: "https://api.deepl.com/v2/translate";
	const response = await withRetry(() =>
		withTimeout(
			requestUrl({
				url: endpoint,
				method: "POST",
				contentType: "application/json",
				headers: { Authorization: `DeepL-Auth-Key ${apiKey}` },
				body: JSON.stringify({ text: texts, target_lang: targetLang }),
				throw: false,
			}),
			TIMEOUT_MS
		)
	);
	if (response.status === 401 || response.status === 403) {
		throw new Error("DeepL 鉴权失败：请检查 API Key 是否正确。");
	}
	if (response.status === 456 || response.status === 429) {
		throw new FreeQuotaError("DeepL 本月免费额度已用完或触发限流，请下月再试或更换接口。");
	}
	const data = response.json as
		| { translations?: Array<{ text?: string }>; message?: string }
		| undefined;
	if (response.status !== 200) {
		throw new Error(`DeepL ${response.status}${data?.message ? `：${data.message}` : ""}`);
	}
	const translated = data?.translations?.map((item) => item?.text ?? "") ?? [];
	if (translated.length !== texts.length || translated.some((text) => !text)) {
		throw new Error("DeepL 返回的译文条数不一致");
	}
	return translated;
}

/** DeepL Free：每月 50 万字符免费，Key 以 :fx 结尾时走免费域名。 */
export async function translateWithDeepL(
	texts: string[],
	target: string,
	apiKey: string
): Promise<string[]> {
	const key = apiKey.trim();
	if (!key) throw new Error("请先在接口管理中填写 DeepL API Key");
	const targetLang = DEEPL_TARGETS[target];
	if (!targetLang) throw new Error("DeepL 不支持该目标语言");

	// DeepL 单次最多 50 条文本，超过后分批请求。
	const results: string[] = [];
	for (let index = 0; index < texts.length; index += 50) {
		results.push(
			...(await requestDeepLChunk(texts.slice(index, index + 50), targetLang, key))
		);
	}
	return results;
}

export async function translateWithMyMemory(texts: string[], target: string): Promise<string[]> {
	if (isMyMemoryQuotaExceeded()) {
		throw new FreeQuotaError("MyMemory 免费额度已用完，已暂停 10 分钟，请改用其他接口。");
	}
	return mapLimit(texts, CONCURRENCY, (text) => translateOneWithMyMemory(text, target));
}
