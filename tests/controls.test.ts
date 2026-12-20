// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
	ControlMatcher,
	formatControlRule,
	normalizeControlRules,
	parseControlRule,
	resolveControlChain,
	resolveControlTarget,
} from "../src/controls";

const identity = (text: string) => text;

function setup(html: string): HTMLElement {
	document.body.innerHTML = html;
	return document.body;
}

describe("控件选择：识别点击目标", () => {
	beforeEach(() => {
		document.body.innerHTML = "";
	});

	it("识别设置项、按钮、下拉框与独立文本块", () => {
		setup(`
			<div class="setting-item">
				<div class="setting-item-info">
					<div class="setting-item-name">Enable sync</div>
					<div class="setting-item-description">同步笔记到云端</div>
				</div>
				<div class="setting-item-control">
					<button><span>Reload</span></button>
					<select><option>Option A</option></select>
				</div>
			</div>
			<button class="clickable-icon" aria-label="More options"></button>
			<h2 class="modal-title">Plugin settings</h2>
		`);

		const button = document.querySelector(".setting-item button")!;
		// 点到按钮内的 span，仍归属整个按钮。
		const buttonTarget = resolveControlTarget(button.querySelector("span")!, identity)!;
		expect(buttonTarget.rule).toEqual({ kind: "button", key: "reload" });
		expect(buttonTarget.element).toBe(button);

		const selectTarget = resolveControlTarget(document.querySelector("select")!, identity)!;
		expect(selectTarget.rule).toEqual({ kind: "select", key: "enable sync" });

		const itemTarget = resolveControlTarget(
			document.querySelector(".setting-item-name")!,
			identity
		)!;
		expect(itemTarget.rule).toEqual({ kind: "setting", key: "enable sync" });
		expect(itemTarget.element).toBe(document.querySelector(".setting-item"));

		const iconTarget = resolveControlTarget(
			document.querySelector(".clickable-icon")!,
			identity
		)!;
		expect(iconTarget.rule).toEqual({ kind: "button", key: "more options" });

		const titleTarget = resolveControlTarget(document.querySelector(".modal-title")!, identity)!;
		expect(titleTarget.rule).toEqual({ kind: "text", key: "plugin settings" });
	});

	it("控件已被翻译时按原文生成规则键，规则不随语言变化", () => {
		setup(`
			<div class="setting-item">
				<div class="setting-item-name">启用同步</div>
				<div class="setting-item-control"><button>重新加载</button></div>
			</div>
		`);
		const resolver = (text: string) => (text === "启用同步" ? "Enable sync" : text === "重新加载" ? "Reload" : text);

		const itemTarget = resolveControlTarget(document.querySelector(".setting-item-name")!, resolver)!;
		expect(itemTarget.rule).toEqual({ kind: "setting", key: "enable sync" });
		const buttonTarget = resolveControlTarget(document.querySelector("button")!, resolver)!;
		expect(buttonTarget.rule).toEqual({ kind: "button", key: "reload" });
	});

	it("开关类输入框归属所在设置项，而不是单独的输入框", () => {
		setup(`
			<div class="setting-item">
				<div class="setting-item-name">Show icon</div>
				<div class="checkbox-container"><input type="checkbox"></div>
			</div>
		`);
		const target = resolveControlTarget(document.querySelector("input")!, identity)!;
		expect(target.rule).toEqual({ kind: "setting", key: "show icon" });
	});
});

describe("控件规则：序列化与匹配", () => {
	beforeEach(() => {
		document.body.innerHTML = "";
	});

	it("规范化规则列表，丢弃无效行并去重排序", () => {
		expect(formatControlRule(parseControlRule("  Setting:  Enable   Sync  ")!)).toBe(
			"setting:enable sync"
		);
		expect(parseControlRule("unknown:x")).toBeNull();
		expect(normalizeControlRules(["button:B", "setting:A", "setting:a", "bad", 12])).toEqual([
			"button:b",
			"setting:a",
		]);
	});

	it("命中设置项规则时，设置项内全部文本与按钮都被视为不翻译", () => {
		setup(`
			<div class="setting-item" id="target">
				<div class="setting-item-name">Enable sync</div>
				<div class="setting-item-description">同步笔记</div>
				<div class="setting-item-control"><button>Reload</button><select><option>Option A</option></select></div>
			</div>
			<div class="setting-item" id="other"><div class="setting-item-name">Other</div></div>
		`);
		const matcher = new ControlMatcher(new Set(["setting:enable sync"]), identity);
		const target = document.querySelector("#target")!;
		expect(matcher.matches(document.querySelector("#target .setting-item-description")!)).toBe(true);
		expect(matcher.matches(document.querySelector("#target button")!)).toBe(true);
		expect(matcher.matches(document.querySelector("#target option")!)).toBe(true);
		expect(matcher.matches(document.querySelector("#other .setting-item-name")!)).toBe(false);
		expect(target).toBeTruthy();
	});

	it("按钮规则按按钮文字或 aria-label 匹配，并兼容当前显示译文", () => {
		setup(`
			<button id="reload"><span>重新加载</span></button>
			<button id="other">Close</button>
		`);
		const resolver = (text: string) => (text === "重新加载" ? "Reload" : text);
		const matcher = new ControlMatcher(new Set(["button:reload"]), resolver);
		expect(matcher.matches(document.querySelector("#reload span")!)).toBe(true);
		expect(matcher.matches(document.querySelector("#other")!)).toBe(false);
	});

	it("下拉框规则可命中其选项，文本规则按原文或译文命中", () => {
		setup(`
			<div class="setting-item">
				<div class="setting-item-name">Language</div>
				<select><option>Simplified Chinese</option></select>
			</div>
			<h2 class="modal-title">Plugin settings</h2>
		`);
		const resolver = (text: string) => (text === "插件设置" ? "Plugin settings" : text);
		const selectMatcher = new ControlMatcher(new Set(["select:language"]), identity);
		expect(selectMatcher.matches(document.querySelector("option")!)).toBe(true);

		const textMatcher = new ControlMatcher(new Set(["text:plugin settings"]), resolver);
		expect(textMatcher.matchesText("插件设置")).toBe(true);
		expect(textMatcher.matchesText("Other text")).toBe(false);
	});
});


describe("控件层级：父控件与子控件", () => {
	beforeEach(() => {
		document.body.innerHTML = "";
	});

	it("悬停设置项内的按钮时，可向上切到整个设置项", () => {
		setup(`
			<div class="modal-container" id="root">
				<div class="modal">
					<div class="setting-item" id="item">
						<div class="setting-item-name">Enable sync</div>
						<div class="setting-item-control"><button id="reload">Reload</button></div>
					</div>
				</div>
			</div>
		`);
		const root = document.querySelector("#root")!;
		const button = document.querySelector("#reload")!;
		const chain = resolveControlChain(button, root, identity)!;
		expect(chain.targets.map((t) => `${t.rule.kind}:${t.rule.key}`)).toEqual([
			"button:reload",
			"setting:enable sync",
		]);
		expect(chain.baseIndex).toBe(0);
		expect(chain.targets[1].element).toBe(document.querySelector("#item"));
	});

	it("悬停设置项空白处时，可向下切到其中的子控件", () => {
		setup(`
			<div class="modal-container" id="root">
				<div class="setting-item" id="item">
					<div class="setting-item-name">Language</div>
					<div class="setting-item-control">
						<button>Reload</button>
						<select><option>简体中文</option></select>
						<input type="text" placeholder="Custom">
					</div>
				</div>
			</div>
		`);
		const root = document.querySelector("#root")!;
		const chain = resolveControlChain(document.querySelector("#item")!, root, identity)!;
		expect(chain.targets.map((t) => `${t.rule.kind}:${t.rule.key}`)).toEqual([
			"button:reload",
			"select:language",
			// 输入框归属所在设置项，规则键使用设置项名称 Language。
			"input:language",
			"setting:language",
		]);
		// 默认仍选中设置项自身，向下才细化到具体子控件。
		expect(chain.baseIndex).toBe(3);
	});

	it("父级链不会越过设置页根元素，悬浮在独立文本上也有一层", () => {
		setup(`
			<div class="modal-container" id="root">
				<h2 class="modal-title">Plugin settings</h2>
			</div>
		`);
		const root = document.querySelector("#root")!;
		const chain = resolveControlChain(document.querySelector(".modal-title")!, root, identity)!;
		expect(chain.targets).toHaveLength(1);
		expect(chain.targets[0].rule).toEqual({ kind: "text", key: "plugin settings" });
	});
});
