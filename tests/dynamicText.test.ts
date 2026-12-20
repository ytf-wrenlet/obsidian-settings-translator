import { describe, expect, it } from "vitest";
import {
	applyDynamicTemplate,
	buildDynamicTemplate,
	keepsDynamicPlaceholders,
} from "../src/dynamicText";

describe("动态文本模板", () => {
	it("把日期时间与时段抽成占位符，时间变化后模板保持稳定", () => {
		const first = buildDynamicTemplate(
			"The default date and time format (see Luxon date format options). Currently: 5:04 下午 - 12 20, 2026"
		)!;
		expect(first.template).toBe(
			"The default date and time format (see Luxon date format options). Currently: {V0} {V1} - {V2} {V3}, {V4}"
		);
		expect(first.values).toEqual(["5:04", "下午", "12", "20", "2026"]);

		const later = buildDynamicTemplate(
			"The default date and time format (see Luxon date format options). Currently: 10:15 上午 - 12 21, 2026"
		)!;
		expect(later.template).toBe(first.template);
		expect(later.values).toEqual(["10:15", "上午", "12", "21", "2026"]);
	});

	it("回填译文模板时替换为最新动态值", () => {
		const translated =
			"默认日期时间格式（请参阅 Luxon 日期格式选项）。当前：{V1} {V0} - {V4}年{V2}月{V3}日";
		expect(applyDynamicTemplate(translated, ["5:04", "下午", "12", "20", "2026"])).toBe(
			"默认日期时间格式（请参阅 Luxon 日期格式选项）。当前：下午 5:04 - 2026年12月20日"
		);
		expect(applyDynamicTemplate(translated, ["10:15", "上午", "12", "21", "2026"])).toBe(
			"默认日期时间格式（请参阅 Luxon 日期格式选项）。当前：上午 10:15 - 2026年12月21日"
		);
	});

	it("占位符缺失、越界或文本不含翻译内容时不生成模板", () => {
		const template = "Currently: {V0} {V1} - {V2} {V3}, {V4}";
		expect(keepsDynamicPlaceholders(template, "当前：{V0} {V1} - {V2} {V3}, {V4}")).toBe(true);
		expect(keepsDynamicPlaceholders(template, "当前：{V0} {V1}")).toBe(false);
		expect(applyDynamicTemplate("当前：{V0} {V1}", ["12:00"])).toBeNull();
		expect(buildDynamicTemplate("12:00")).toBeNull();
		expect(buildDynamicTemplate("2026-12-20")).toBeNull();
		expect(buildDynamicTemplate("Enable sync")).toBeNull();
		// 字母数字标识符/版本号不被拆开，避免破坏受保护术语。
		expect(buildDynamicTemplate("Use GPT-4o")).toBeNull();
		expect(buildDynamicTemplate("Version v2.28.0")).toBeNull();
	});

	it("兼容全角花括号与多余空格", () => {
		expect(applyDynamicTemplate("当前：｛ V0 ｝", ["12:00"])).toBe("当前：12:00");
		expect(keepsDynamicPlaceholders("当前：{V0}", "当前：｛ V0 ｝")).toBe(true);
	});
});
