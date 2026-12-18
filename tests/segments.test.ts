import { describe, expect, it } from "vitest";
import { buildSegmentRequest, splitSegmentTranslation } from "../src/segments";

describe("buildSegmentRequest", () => {
	it("单段文本原样返回", () => {
		expect(buildSegmentRequest(["Enable sync"])).toBe("Enable sync");
	});

	it("多段文本用 {Bn} 占位符拼接", () => {
		expect(buildSegmentRequest(["Learn more at", "the docs"])).toBe(
			"Learn more at {B0} the docs"
		);
	});

	it("三段文本按顺序编号", () => {
		expect(buildSegmentRequest(["A", "B", "C"])).toBe("A {B0} B {B1} C");
	});
});

describe("splitSegmentTranslation", () => {
	it("按占位符拆回各段", () => {
		expect(splitSegmentTranslation("更多信息请查看 {B0} 文档", 2)).toEqual([
			"更多信息请查看",
			"文档",
		]);
	});

	it("兼容全角花括号与缺失空格", () => {
		expect(splitSegmentTranslation("查看｛B0｝文档", 2)).toEqual(["查看", "文档"]);
	});

	it("占位符丢失时返回 null", () => {
		expect(splitSegmentTranslation("更多信息请查看文档", 2)).toBeNull();
	});

	it("占位符数量不足时返回 null", () => {
		expect(splitSegmentTranslation("A {B0} B", 3)).toBeNull();
	});

	it("出现空段时返回 null", () => {
		expect(splitSegmentTranslation("A {B0} ", 2)).toBeNull();
	});

	it("单段直接返回译文", () => {
		expect(splitSegmentTranslation("  译文  ", 1)).toEqual(["译文"]);
	});
});
