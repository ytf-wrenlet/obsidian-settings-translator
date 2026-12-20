// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ControlPicker } from "../src/controlPicker";

function setup() {
	document.body.innerHTML = `
		<div class="modal-container" id="settings">
			<div class="modal mod-settings">
				<div class="setting-item">
					<div class="setting-item-name">Enable sync</div>
					<div class="setting-item-control"><button>Reload</button></div>
				</div>
				<div class="setting-item">
					<div class="setting-item-name">Language</div>
					<div class="setting-item-control"><select><option>Auto</option></select></div>
				</div>
			</div>
		</div>
	`;
	const root = document.querySelector<HTMLElement>("#settings")!;
	const plugin = {
		getPickerRoot: () => root,
		hasPickerRoot: () => true,
		createControlResolver: () => (text: string) => text,
		isPickerTargetAllowed: (el: Element | null) => (el ? root.contains(el) : true),
		isControlRuleDisabled: () => false,
		toggleControlRule: vi.fn(async () => true),
		refreshControlPicker: null as (() => void) | null,
	};
	return { root, plugin };
}

const targetText = () => document.querySelector(".st-control-picker-target")?.textContent ?? "";
const levelText = () => document.querySelector(".st-control-picker-level")?.textContent ?? "";

afterEach(() => {
	document.body.innerHTML = "";
	document.body.className = "";
});

describe("控件选择器交互", () => {
	it("开始后显示引导提示，点击控件时切换规则并拦截控件原本的点击行为", async () => {
		const { plugin } = setup();
		const picker = new ControlPicker(plugin as never);
		picker.start();
		expect(picker.isActive()).toBe(true);
		const guide = document.querySelector<HTMLElement>(".st-control-picker-guide")!;
		expect(guide).not.toBeNull();
		expect(guide.style.display).toBe("block");
		expect(document.querySelector<HTMLElement>(".st-control-picker-bar")!.style.display).toBe("none");

		const button = document.querySelector<HTMLButtonElement>("#settings button")!;
		const clicked = vi.fn();
		button.addEventListener("click", clicked);
		const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
		button.dispatchEvent(event);

		expect(clicked).not.toHaveBeenCalled();
		expect(plugin.toggleControlRule).toHaveBeenCalledTimes(1);
		expect(plugin.toggleControlRule).toHaveBeenCalledWith(
			{ kind: "button", key: "reload" },
			button
		);
		expect(guide.style.display).toBe("none");
		expect(targetText()).toContain("按钮「Reload」");
		await Promise.resolve();
	});

	it("悬停在按钮上可用「↑ 父级」切到整个设置项，并直接点击工具条切换", async () => {
		const { plugin } = setup();
		const picker = new ControlPicker(plugin as never);
		picker.start();
		const button = document.querySelector<HTMLButtonElement>("#settings button")!;
		const item = document.querySelector<HTMLElement>("#settings .setting-item")!;

		button.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
		expect(targetText()).toContain("按钮「Reload」");
		// 层级用可点击路径展示：父级 › 当前控件。
		expect(levelText()).toBe("设置项·Enable sync›按钮·Reload");
		expect(document.querySelectorAll(".st-control-picker-crumb")).toHaveLength(2);
		expect(
			document.querySelector<HTMLElement>(".st-control-picker-crumb.is-current")?.textContent
		).toBe("按钮·Reload");

		const [parentBtn, childBtn] = Array.from(
			document.querySelectorAll<HTMLButtonElement>(".st-control-picker-nav-btn")
		);
		expect(parentBtn.disabled).toBe(false);
		expect(childBtn.disabled).toBe(true);

		// 鼠标移到工具条按钮、空白区域时保留当前层级。
		parentBtn.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
		document.body.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
		expect(targetText()).toContain("按钮「Reload」");

		parentBtn.click();
		expect(targetText()).toContain("设置项「Enable sync」");
		expect(levelText()).toBe("设置项·Enable sync›按钮·Reload");
		expect(
			document.querySelector<HTMLElement>(".st-control-picker-crumb.is-current")?.textContent
		).toBe("设置项·Enable sync");
		expect(parentBtn.disabled).toBe(true);
		expect(childBtn.disabled).toBe(false);

		// 工具条上的「设为不翻译」直接切换当前选中的父级控件。
		const toggleBtn = document.querySelector<HTMLButtonElement>(".st-control-picker-toggle")!;
		expect(toggleBtn.textContent).toBe("设为不翻译");
		toggleBtn.click();
		await Promise.resolve();
		expect(plugin.toggleControlRule).toHaveBeenCalledTimes(1);
		expect(plugin.toggleControlRule).toHaveBeenLastCalledWith(
			{ kind: "setting", key: "enable sync" },
			item
		);

		// 点击路径中的子控件段可直接跳回对应层级。
		const crumbs = Array.from(document.querySelectorAll<HTMLButtonElement>(".st-control-picker-crumb"));
		expect(crumbs.map((crumb) => crumb.textContent)).toEqual(["设置项·Enable sync", "按钮·Reload"]);
		crumbs[1].click();
		expect(targetText()).toContain("按钮「Reload」");
		expect(
			document.querySelector<HTMLElement>(".st-control-picker-crumb.is-current")?.textContent
		).toBe("按钮·Reload");
	});

	it("点击页面上的原按钮时沿用已选中的父级层级", async () => {
		const { plugin } = setup();
		const picker = new ControlPicker(plugin as never);
		picker.start();
		const button = document.querySelector<HTMLButtonElement>("#settings button")!;
		const item = document.querySelector<HTMLElement>("#settings .setting-item")!;
		button.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
		document.querySelectorAll<HTMLButtonElement>(".st-control-picker-nav-btn")[0].click();
		button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
		await Promise.resolve();
		expect(plugin.toggleControlRule).toHaveBeenLastCalledWith(
			{ kind: "setting", key: "enable sync" },
			item
		);
	});

	it("悬停在设置项上可用「↓ 子级」或 ↓ 键细化到内部按钮", async () => {
		const { plugin } = setup();
		const picker = new ControlPicker(plugin as never);
		picker.start();
		const name = document.querySelector<HTMLElement>("#settings .setting-item-name")!;
		const button = document.querySelector<HTMLButtonElement>("#settings button")!;

		name.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
		expect(targetText()).toContain("设置项「Enable sync」");

		document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
		expect(targetText()).toContain("按钮「Reload」");

		document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
		expect(targetText()).toContain("设置项「Enable sync」");

		const childBtn = document.querySelectorAll<HTMLButtonElement>(".st-control-picker-nav-btn")[1];
		childBtn.click();
		expect(targetText()).toContain("按钮「Reload」");
		button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
		await Promise.resolve();
		expect(plugin.toggleControlRule).toHaveBeenLastCalledWith(
			{ kind: "button", key: "reload" },
			button
		);
	});

	it("触屏直接轻点设置项后可用工具条切到内部下拉框", async () => {
		const { plugin } = setup();
		const picker = new ControlPicker(plugin as never);
		picker.start();
		const name = document.querySelectorAll<HTMLElement>("#settings .setting-item-name")[1]!;
		const select = document.querySelector<HTMLSelectElement>("#settings select")!;
		name.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
		await Promise.resolve();
		expect(targetText()).toContain("设置项「Language」");
		const childBtn = document.querySelectorAll<HTMLButtonElement>(".st-control-picker-nav-btn")[1];
		expect(childBtn.disabled).toBe(false);
		childBtn.click();
		expect(targetText()).toContain("下拉框「Language」");
		document.querySelector<HTMLButtonElement>(".st-control-picker-toggle")!.click();
		await Promise.resolve();
		expect(plugin.toggleControlRule).toHaveBeenLastCalledWith(
			{ kind: "select", key: "language" },
			select
		);
	});

	it("按 Esc 或「完成」退出并清理高亮与工具条界面", () => {
		const { plugin } = setup();
		const picker = new ControlPicker(plugin as never);
		picker.start();
		document.querySelector<HTMLButtonElement>(".st-control-picker-done")!.click();
		expect(picker.isActive()).toBe(false);
		expect(document.querySelector(".st-control-picker-guide")).toBeNull();
		expect(document.querySelector(".st-control-picker-bar")).toBeNull();
		expect(document.querySelector(".st-control-picker-box")).toBeNull();
		expect(document.body.classList.contains("st-control-picking")).toBe(false);

		picker.start();
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		expect(picker.isActive()).toBe(false);
	});

	it("细项面板逐条控制控件内文字，并支持重译与编辑译文", async () => {
		const { plugin } = setup();
		const item = document.querySelector<HTMLElement>("#settings .setting-item")!;
		const rules = new Set<string>();
		plugin.getContextPluginId = () => "demo";
		plugin.isControlRuleDisabled = (rule: { kind: string; key: string }) =>
			rules.has(`${rule.kind}:${rule.key}`);
		plugin.getControlRuleSource = (rule: { kind: string; key: string }) =>
			rules.has(`${rule.kind}:${rule.key}`) ? "plugin" : null;
		plugin.collectControlDetails = () => [
			{
				text: "Enable sync",
				translation: "启用同步",
				disabled: rules.has("text:enable sync"),
				textDisabled: rules.has("text:enable sync"),
			},
			{
				text: "Syncs notes to cloud",
				translation: undefined,
				disabled: rules.has("text:syncs notes to cloud"),
				textDisabled: rules.has("text:syncs notes to cloud"),
			},
			{
				text: "Reload",
				translation: "重新加载",
				disabled: rules.has("text:reload"),
				textDisabled: rules.has("text:reload"),
			},
		];
		plugin.setControlTextRule = vi.fn(async (text: string, disabled: boolean) => {
			const key = `text:${text.toLowerCase()}`;
			if (disabled) rules.add(key);
			else rules.delete(key);
		});
		plugin.applyControlTranslation = vi.fn(async () => true);
		plugin.retranslateControl = vi.fn(async () => ({
			ok: true,
			translated: 2,
			total: 2,
			message: "已重译 2 条",
		}));
		plugin.openReview = vi.fn();

		const picker = new ControlPicker(plugin as never);
		picker.start();
		const name = document.querySelector<HTMLElement>("#settings .setting-item-name")!;
		name.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
		expect(targetText()).toContain("设置项「Enable sync」");
		const state = () =>
			document.querySelector<HTMLElement>(".st-control-picker-state")?.textContent ?? "";
		expect(state()).toBe("有 1 条未翻译");

		const tools = Array.from(
			document.querySelectorAll<HTMLButtonElement>(".st-control-picker-tool-btn")
		);
		expect(tools.map((btn) => btn.textContent)).toEqual(["细项", "重译此控件", "编辑译文"]);
		tools[0].click();
		const details = document.querySelector<HTMLElement>(".st-control-picker-details")!;
		expect(details.style.display).toBe("flex");
		expect(tools[0].textContent).toBe("收起细项");
		const rows = Array.from(details.querySelectorAll(".st-control-detail-row"));
		expect(rows).toHaveLength(3);
		expect(rows[0].querySelector(".st-control-detail-text")?.textContent).toBe("Enable sync");
		expect(rows[0].querySelector<HTMLInputElement>("input")!.value).toBe("启用同步");
		expect(rows[1].querySelector(".st-control-detail-state")?.textContent).toBe("未翻译");
		expect(rows[1].querySelector<HTMLInputElement>("input")!.placeholder).toContain("自动保存");

		// 单独把第一条设为不翻译。
		rows[0].querySelector<HTMLButtonElement>(".st-control-detail-toggle")!.click();
		await Promise.resolve();
		await Promise.resolve();
		expect(plugin.setControlTextRule).toHaveBeenCalledWith("Enable sync", true);
		const updatedRows = Array.from(details.querySelectorAll(".st-control-detail-row"));
		expect(updatedRows[0].querySelector(".st-control-detail-state")?.textContent).toBe("保持原文");
		expect(updatedRows[0].querySelector<HTMLInputElement>("input")!.disabled).toBe(true);
		expect(updatedRows[0].querySelector<HTMLButtonElement>(".st-control-detail-toggle")!.textContent).toBe(
			"恢复翻译"
		);

		// 直接在细项里编辑译文，失焦自动保存。
		const input = updatedRows[1].querySelector<HTMLInputElement>("input")!;
		input.value = "同步笔记到云端";
		input.dispatchEvent(new Event("blur"));
		await Promise.resolve();
		await Promise.resolve();
		expect(plugin.applyControlTranslation).toHaveBeenCalledWith(
			"Syncs notes to cloud",
			"同步笔记到云端"
		);

		// 重译此控件与只编辑该控件译文。
		tools[1].click();
		await Promise.resolve();
		await Promise.resolve();
		expect(plugin.retranslateControl).toHaveBeenCalledWith(item);
		expect(document.querySelector<HTMLElement>(".st-control-picker-toast")?.textContent).toBe(
			"已重译 2 条"
		);
		tools[2].click();
		expect(plugin.openReview).toHaveBeenCalledWith(item);
	});

	it("工具条显示忽略规则来源", () => {
		const { plugin } = setup();
		plugin.getContextPluginId = () => "demo";
		plugin.isControlRuleDisabled = () => true;
		plugin.getControlRuleSource = () => "plugin";
		plugin.collectControlDetails = () => [];

		const picker = new ControlPicker(plugin as never);
		picker.start();
		const name = document.querySelector<HTMLElement>("#settings .setting-item-name")!;
		name.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
		expect(
			document.querySelector<HTMLElement>(".st-control-picker-state")?.textContent
		).toBe("已忽略 · 插件");
		expect(document.querySelector<HTMLButtonElement>(".st-control-picker-toggle")!.textContent).toBe(
			"恢复翻译"
		);

		plugin.getControlRuleSource = () => "global";
		const name2 = document.querySelectorAll<HTMLElement>("#settings .setting-item-name")[1]!;
		name2.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
		expect(
			document.querySelector<HTMLElement>(".st-control-picker-state")?.textContent
		).toBe("已忽略 · 全局");
	});

	it("细项编辑支持 Esc 取消、空值提示与保存反馈，输入时按键不退出选择模式", async () => {
		const { plugin } = setup();
		plugin.getContextPluginId = () => "demo";
		plugin.collectControlDetails = () => [
			{
				text: "Enable sync",
				translation: "启用同步",
				disabled: false,
				textDisabled: false,
			},
		];
		plugin.applyControlTranslation = vi.fn(async () => true);
		plugin.retranslateControl = vi.fn(async () => ({
			ok: false,
			translated: 0,
			total: 1,
			message: "重译失败，请检查翻译接口或稍后重试。",
		}));

		const picker = new ControlPicker(plugin as never);
		picker.start();
		const name = document.querySelector<HTMLElement>("#settings .setting-item-name")!;
		name.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
		const tools = Array.from(
			document.querySelectorAll<HTMLButtonElement>(".st-control-picker-tool-btn")
		);
		tools[0].click();
		const toast = () => document.querySelector<HTMLElement>(".st-control-picker-toast");
		const input = document.querySelector<HTMLInputElement>(".st-control-detail-input")!;

		// 在输入框内按 Esc 只取消本次编辑，不退出选择模式，工具条路径保持不变。
		input.focus();
		input.value = "新译文";
		input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		expect(input.value).toBe("启用同步");
		expect(plugin.applyControlTranslation).not.toHaveBeenCalled();
		expect(picker.isActive()).toBe(true);
		expect(document.querySelector<HTMLElement>(".st-control-picker-details")!.style.display).toBe("flex");

		// 在输入框内按方向键不会切换控件层级。
		input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
		expect(targetText()).toContain("设置项「Enable sync」");

		// 清空后失焦会提示并恢复原值，而不是静默丢弃。
		input.value = "";
		input.dispatchEvent(new Event("blur"));
		expect(toast()?.textContent).toBe("译文不能为空，已恢复原值");
		expect(input.value).toBe("启用同步");
		expect(plugin.applyControlTranslation).not.toHaveBeenCalled();

		// Enter 保存后显示「已保存」反馈。
		input.focus();
		input.value = "开启同步";
		input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
		await Promise.resolve();
		await Promise.resolve();
		expect(plugin.applyControlTranslation).toHaveBeenCalledWith("Enable sync", "开启同步");
		expect(toast()?.textContent).toBe("已保存");

		// 重译失败时工具条给出明确原因。
		tools[1].click();
		await Promise.resolve();
		await Promise.resolve();
		expect(toast()?.textContent).toBe("重译失败，请检查翻译接口或稍后重试。");
		expect(document.querySelector<HTMLButtonElement>(".st-control-picker-tool-btn:nth-child(2)")?.textContent)
			.toBe("重译此控件");
	});
});
