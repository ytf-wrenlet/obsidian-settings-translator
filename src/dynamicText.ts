/**
 * 动态文本模板：把日期、时间、数字等会变化的值抽成占位符，
 * 让「当前：5:04 下午 - 12 20, 2026」这类随秒/分/日变化的句子
 * 始终对应同一条缓存模板，只翻译一次，之后本地回填最新的值。
 */

export interface DynamicTemplate {
	/** 形如 "Currently: {V0} {V1} - {V2} {V3}, {V4}" 的稳定模板。 */
	template: string;
	/** 按占位符顺序保存的动态片段值。 */
	values: string[];
}

/** 一个文本最多抽取多少个动态值，超过则按普通文本处理。 */
const MAX_VALUES = 24;
/** 带占位符的模板匹配（兼容全角花括号与多余空格）。 */
const PLACEHOLDER_RE = /[{｛]\s*V\s*(\d+)\s*[}｝]/gi;

/**
 * 动态片段：
 * - 独立数字/时间/日期：5:04、12/20/2026、2.28、1,234（不切断字母数字标识符或版本号 v2.28.0）
 * - 中文时段：上午、下午、凌晨、早上、中午、傍晚、晚上、午夜
 * - 英文时段：AM / PM / a.m. / p.m.
 */
const DYNAMIC_RE =
	/(?<![\p{L}\p{N}_.-])\d+(?:[.,:/-]\d+)*(?![\p{L}\p{N}_])|(?:上午|下午|凌晨|早上|清晨|中午|傍晚|晚上|午夜)|\b(?:a\.?m\.?|p\.?m\.?)\b/giu;

/** 把原文拆成稳定模板与动态值；没有可替换的动态值时返回 null。 */
export function buildDynamicTemplate(text: string): DynamicTemplate | null {
	// 文本本身已含 {V*} 占位符时不启用，避免和模板标记混淆。
	if (new RegExp(PLACEHOLDER_RE.source, "i").test(text)) return null;
	const values: string[] = [];
	const template = text.replace(DYNAMIC_RE, (match) => {
		if (values.length >= MAX_VALUES) return match;
		const index = values.push(match) - 1;
		return `{V${index}}`;
	});
	if (values.length === 0) return null;
	// 去掉动态值后仍是纯数字/符号的文本没有翻译价值。
	const statics = template.replace(PLACEHOLDER_RE, "");
	if (!/\p{L}/u.test(statics)) return null;
	return { template, values };
}

/** 译文模板是否保留了原文模板里的全部占位符（缺任意一个都不能缓存）。 */
export function keepsDynamicPlaceholders(template: string, translated: string): boolean {
	const required = new Set<number>();
	for (const match of template.matchAll(PLACEHOLDER_RE)) required.add(Number(match[1]));
	const found = new Set<number>();
	for (const match of translated.matchAll(PLACEHOLDER_RE)) found.add(Number(match[1]));
	for (const index of required) {
		if (!found.has(index)) return false;
	}
	return required.size > 0;
}

/** 用当前动态值回填译文模板；占位符不完整或编号越界时返回 null。 */
export function applyDynamicTemplate(template: string, values: string[]): string | null {
	let valid = true;
	let replaced = false;
	const result = template.replace(PLACEHOLDER_RE, (match, rawIndex: string) => {
		const index = Number(rawIndex);
		if (!Number.isInteger(index) || index < 0 || index >= values.length) {
			valid = false;
			return match;
		}
		replaced = true;
		return values[index];
	});
	if (!valid || !replaced) return null;
	return result;
}

/** 提取文本里的模板占位符数量，用于缓存与调试。 */
export function countDynamicPlaceholders(text: string): number {
	return Array.from(text.matchAll(PLACEHOLDER_RE)).length;
}
