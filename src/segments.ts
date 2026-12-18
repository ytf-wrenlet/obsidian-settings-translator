/**
 * 块级翻译的分段占位符工具。
 *
 * 设置页里的一句话可能被行内标签切开，例如「Sync your <b>notes</b> across devices」
 * 会对应三个文本节点。逐节点翻译会切断句子，因此这里把同一块内的多段文本
 * 用 {B0}、{B1} 这类占位符拼成一句发给接口，译完再按占位符拆回各节点，
 * 既保持句子完整，也不破坏链接、加粗等行内结构。
 */

/** 匹配模型返回里的分段占位符，兼容全角花括号与多余空格。 */
const SEGMENT_MARKER = /\s*[{｛]\s*B\s*\d+\s*[}｝]\s*/g;

/** 把多段文本拼成带分段占位符的请求文本；单段时原样返回。 */
export function buildSegmentRequest(segments: string[]): string {
	const parts: string[] = [];
	segments.forEach((segment, index) => {
		parts.push(segment);
		if (index < segments.length - 1) parts.push(`{B${index}}`);
	});
	return parts.join(" ");
}

/**
 * 把译文按分段占位符拆回各段。
 * 段数不符、出现空段时返回 null，由调用方回退为整段写入首个节点。
 */
export function splitSegmentTranslation(translated: string, count: number): string[] | null {
	if (count <= 1) return [translated.trim()];
	const parts = translated.split(SEGMENT_MARKER).map((part) => part.trim());
	if (parts.length !== count) return null;
	if (parts.some((part) => part === "")) return null;
	return parts;
}
