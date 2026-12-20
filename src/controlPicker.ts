import type SettingsPageTranslator from "./main";
import {
	resolveControlChain,
	type ControlDetailItem,
	type ControlTarget,
} from "./controls";

const UI_CLASS = "st-control-picker-ui";
const PICKER_IGNORE_SELECTOR = `.${UI_CLASS}, [data-st-skip]`;

function makeEl<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className: string,
	text?: string
): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	el.className = className;
	if (text !== undefined) el.textContent = text;
	return el;
}

/**
 * 页面控件选择模式：悬停或轻点控件即可切换该控件是否翻译。
 * 选中控件后在高亮框旁显示「控件范围」工具条，可用父级 / 子级调整范围，
 * 展开「细项」可逐条控制控件内文字，并支持重译、只编辑该控件译文；
 * 规则保存到当前插件（或全局）。
 */
export class ControlPicker {
	private active = false;
	private box: HTMLElement | null = null;
	private guide: HTMLElement | null = null;
	private bar: HTMLElement | null = null;
	private targetLabel: HTMLElement | null = null;
	private stateLabel: HTMLElement | null = null;
	private levelLabel: HTMLElement | null = null;
	private parentBtn: HTMLButtonElement | null = null;
	private childBtn: HTMLButtonElement | null = null;
	private toggleBtn: HTMLButtonElement | null = null;
	private detailsBtn: HTMLButtonElement | null = null;
	private retranslateBtn: HTMLButtonElement | null = null;
	private editBtn: HTMLButtonElement | null = null;
	private detailsEl: HTMLElement | null = null;
	private target: ControlTarget | null = null;
	/** 最近一次悬停/点击的原始元素，用于重算层级链。 */
	private hoveredEl: Element | null = null;
	/** 当前元素的控件层级：子控件 → 当前 → 父控件。 */
	private chain: ControlTarget[] = [];
	private index = 0;
	private resolver: (text: string) => string = (text) => text;
	private detailsOpen = false;
	private detailBusy = false;
	private toastEl: HTMLElement | null = null;
	private toastTimer: number | null = null;
	/** 拖动工具条后的固定位置（视口坐标）；切换控件时恢复自动定位。 */
	private manualPos: { left: number; top: number } | null = null;
	private drag: { pointerId: number; dx: number; dy: number } | null = null;

	private readonly onMove = (ev: PointerEvent) => this.handleMove(ev);
	private readonly onPointerDown = (ev: PointerEvent) => this.handlePointerDown(ev);
	private readonly onClick = (ev: MouseEvent) => this.handleClick(ev);
	private readonly onDragMove = (ev: PointerEvent) => this.handleDragMove(ev);
	private readonly onDragEnd = (ev: PointerEvent) => this.handleDragEnd(ev);
	private readonly onKey = (ev: KeyboardEvent) => {
		if (!this.active) return;
		// 在细项输入框里按键交给输入框自己处理（Esc 取消编辑、Enter 保存）。
		const target = ev.target instanceof Element ? ev.target : null;
		if (target?.closest(`.${UI_CLASS} input, .${UI_CLASS} textarea, .${UI_CLASS} select`)) return;
		if (ev.key === "Escape") {
			ev.preventDefault();
			ev.stopPropagation();
			this.stop();
			return;
		}
		if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
			if (this.chain.length <= 1) return;
			ev.preventDefault();
			ev.stopPropagation();
			// 数组从子到父排列：向上 = 选父控件（index + 1），向下 = 选子控件（index - 1）。
			this.move(ev.key === "ArrowUp" ? 1 : -1);
		}
	};

	constructor(private readonly plugin: SettingsPageTranslator) {}

	isActive(): boolean {
		return this.active;
	}

	start(): void {
		if (this.active) return;
		if (!this.plugin.hasPickerRoot()) return;
		this.active = true;
		this.resolver = this.plugin.createControlResolver();
		document.body.classList.add("st-control-picking");
		document.addEventListener("pointermove", this.onMove, true);
		document.addEventListener("pointerdown", this.onPointerDown, true);
		document.addEventListener("click", this.onClick, true);
		document.addEventListener("keydown", this.onKey, true);
		window.addEventListener("scroll", this.onViewportChange, true);
		window.addEventListener("resize", this.onViewportChange);
		window.visualViewport?.addEventListener("resize", this.onViewportChange);
		window.visualViewport?.addEventListener("scroll", this.onViewportChange);
		this.buildUi();
		this.resetSelection();
		// 每轮扫描后页面元素可能被重绘，重新解析层级并定位高亮框。
		this.plugin.refreshControlPicker = () => this.refresh();
	}

	stop(): void {
		this.plugin.refreshControlPicker = null;
		if (!this.active) return;
		this.active = false;
		document.body.classList.remove("st-control-picking");
		document.removeEventListener("pointermove", this.onMove, true);
		document.removeEventListener("pointerdown", this.onPointerDown, true);
		document.removeEventListener("click", this.onClick, true);
		document.removeEventListener("keydown", this.onKey, true);
		window.removeEventListener("scroll", this.onViewportChange, true);
		window.removeEventListener("resize", this.onViewportChange);
		window.visualViewport?.removeEventListener("resize", this.onViewportChange);
		window.visualViewport?.removeEventListener("scroll", this.onViewportChange);
		window.removeEventListener("pointermove", this.onDragMove, true);
		window.removeEventListener("pointerup", this.onDragEnd, true);
		window.removeEventListener("pointercancel", this.onDragEnd, true);
		if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
		this.toastTimer = null;
		this.drag = null;
		this.manualPos = null;
		this.box?.remove();
		this.guide?.remove();
		this.bar?.remove();
		this.box = null;
		this.guide = null;
		this.bar = null;
		this.targetLabel = null;
		this.stateLabel = null;
		this.levelLabel = null;
		this.parentBtn = null;
		this.childBtn = null;
		this.toggleBtn = null;
		this.detailsBtn = null;
		this.retranslateBtn = null;
		this.editBtn = null;
		this.detailsEl = null;
		this.toastEl = null;
		this.target = null;
		this.hoveredEl = null;
		this.chain = [];
		this.index = 0;
		this.detailsOpen = false;
		this.detailBusy = false;
	}

	private readonly onViewportChange = () => this.position();

	private buildUi(): void {
		const box = makeEl("div", `${UI_CLASS} st-control-picker-box`);
		box.setAttribute("data-st-skip", "");
		box.style.display = "none";
		document.body.appendChild(box);

		const guide = makeEl("div", `${UI_CLASS} st-control-picker-guide`);
		guide.setAttribute("data-st-skip", "");
		guide.textContent = "选择控件：轻点切换「翻译 / 不翻译」 · Esc 退出";
		document.body.appendChild(guide);

		const bar = makeEl("div", `${UI_CLASS} st-control-picker-bar`);
		bar.setAttribute("data-st-skip", "");
		bar.setAttribute("role", "toolbar");
		bar.setAttribute("aria-label", "控件调整");
		bar.style.display = "none";

		const head = makeEl("div", "st-control-picker-bar-head");
		const dragHandle = makeEl("span", "st-control-picker-drag", "⋮⋮");
		dragHandle.title = "按住拖动工具条";
		dragHandle.setAttribute("aria-hidden", "true");
		dragHandle.addEventListener("pointerdown", (ev) => this.startDrag(ev));
		const targetLabel = makeEl("span", "st-control-picker-target");
		const stateLabel = makeEl("span", "st-control-picker-state");
		const levelLabel = makeEl("nav", "st-control-picker-level");
		levelLabel.setAttribute("aria-label", "控件层级");
		head.append(dragHandle, targetLabel, stateLabel, levelLabel);
		bar.appendChild(head);

		const actions = makeEl("div", "st-control-picker-bar-actions");

		const nav = makeEl("div", "st-control-picker-nav");
		const makeNavButton = (text: string, title: string, delta: number): HTMLButtonElement => {
			const btn = makeEl("button", "st-control-picker-nav-btn", text);
			btn.type = "button";
			btn.title = title;
			btn.setAttribute("aria-label", title);
			btn.addEventListener("click", (ev) => {
				ev.preventDefault();
				ev.stopPropagation();
				this.move(delta);
			});
			return btn;
		};
		const parentBtn = makeNavButton("↑ 父级", "扩大范围：选择父级控件（↑）", 1);
		const childBtn = makeNavButton("↓ 子级", "缩小范围：选择子级控件（↓）", -1);
		nav.append(parentBtn, childBtn);

		const toggleBtn = makeEl("button", "st-control-picker-toggle");
		toggleBtn.type = "button";
		toggleBtn.addEventListener("click", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			if (this.target) void this.toggle(this.target);
		});

		const doneBtn = makeEl("button", "st-control-picker-done", "完成");
		doneBtn.type = "button";
		doneBtn.addEventListener("click", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			this.stop();
		});
		actions.append(nav, toggleBtn, doneBtn);
		bar.appendChild(actions);

		// 精细操作：细项控制、重译当前控件、只编辑该控件译文。
		const tools = makeEl("div", "st-control-picker-tools");
		const detailsBtn = makeEl("button", "st-control-picker-tool-btn", "细项");
		detailsBtn.type = "button";
		detailsBtn.title = "展开控件内文字，逐条设为不翻译或编辑译文";
		detailsBtn.setAttribute("aria-expanded", "false");
		detailsBtn.addEventListener("click", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			this.toggleDetails();
		});

		const retranslateBtn = makeEl("button", "st-control-picker-tool-btn", "重译此控件");
		retranslateBtn.type = "button";
		retranslateBtn.title = "只清除并重新翻译这个控件内的文字";
		retranslateBtn.addEventListener("click", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			void this.retranslate();
		});

		const editBtn = makeEl("button", "st-control-picker-tool-btn", "编辑译文");
		editBtn.type = "button";
		editBtn.title = "打开只包含这个控件的译文编辑面板";
		editBtn.addEventListener("click", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			if (this.target) this.plugin.openReview(this.target.element);
		});
		tools.append(detailsBtn, retranslateBtn, editBtn);
		bar.appendChild(tools);

		const toastEl = makeEl("div", "st-control-picker-toast");
		toastEl.setAttribute("role", "status");
		toastEl.style.display = "none";
		bar.appendChild(toastEl);

		const detailsEl = makeEl("div", `${UI_CLASS} st-control-picker-details`);
		detailsEl.setAttribute("data-st-skip", "");
		detailsEl.style.display = "none";
		bar.appendChild(detailsEl);

		document.body.appendChild(bar);

		this.box = box;
		this.guide = guide;
		this.bar = bar;
		this.targetLabel = targetLabel;
		this.stateLabel = stateLabel;
		this.levelLabel = levelLabel;
		this.parentBtn = parentBtn;
		this.childBtn = childBtn;
		this.toggleBtn = toggleBtn;
		this.detailsBtn = detailsBtn;
		this.retranslateBtn = retranslateBtn;
		this.editBtn = editBtn;
		this.toastEl = toastEl;
		this.detailsEl = detailsEl;
	}

	/** 清空当前选择：隐藏工具条与高亮框，回到操作提示。 */
	private resetSelection(): void {
		this.target = null;
		this.hoveredEl = null;
		this.chain = [];
		this.index = 0;
		this.detailsOpen = false;
		this.manualPos = null;
		this.hideToast();
		if (this.box) this.box.style.display = "none";
		if (this.bar) this.bar.style.display = "none";
		if (this.guide) this.guide.style.display = "block";
		this.syncDetailsButton();
		this.renderDetails();
	}

	private getDetails(target: ControlTarget): ControlDetailItem[] {
		if (typeof this.plugin.collectControlDetails !== "function") return [];
		return this.plugin.collectControlDetails(target);
	}

	/** 工具条上的状态徽标：忽略来源 / 已缓存 / 还有几条未翻译。 */
	private updateStatus(target: ControlTarget | null): void {
		const el = this.stateLabel;
		if (!el) return;
		if (!target) {
			el.textContent = "";
			el.style.display = "none";
			return;
		}
		el.style.display = "inline-flex";
		el.className = "st-control-picker-state";

		const owner = this.plugin.getContextPluginId?.();
		const disabled = this.plugin.isControlRuleDisabled(target.rule, owner);
		if (disabled) {
			const source =
				typeof this.plugin.getControlRuleSource === "function"
					? this.plugin.getControlRuleSource(target.rule, owner)
					: null;
			el.textContent =
				source === "plugin" ? "已忽略 · 插件" : source === "global" ? "已忽略 · 全局" : "已忽略";
			el.classList.add("is-off");
			return;
		}

		const details = this.getDetails(target);
		let text: string;
		let tone = "";
		if (details.length === 0) {
			text = "无可翻译文字";
			tone = "is-muted";
		} else if (details.every((item) => item.disabled)) {
			text = "已忽略文字";
			tone = "is-off";
		} else {
			const pending = details.filter((item) => !item.disabled && !item.translation).length;
			if (pending > 0) {
				text = `有 ${pending} 条未翻译`;
				tone = "is-warn";
			} else {
				text = "已翻译（缓存）";
				tone = "is-good";
			}
		}
		el.textContent = text;
		if (tone) el.classList.add(tone);
	}

	/** 工具条上的层级路径：父级 › … › 当前控件，点击任意一段直接跳到该层。 */
	private renderPath(): void {
		const el = this.levelLabel;
		if (!el) return;
		el.replaceChildren();
		const total = this.chain.length;
		if (total === 0) return;
		for (let i = total - 1; i >= 0; i -= 1) {
			if (i !== total - 1) el.appendChild(makeEl("span", "st-control-picker-crumb-sep", "›"));
			const item = this.chain[i];
			const shortName = item.name.length > 12 ? `${item.name.slice(0, 12)}…` : item.name;
			const crumb = makeEl(
				"button",
				`st-control-picker-crumb${i === this.index ? " is-current" : ""}`,
				`${item.kindLabel}·${shortName}`
			);
			crumb.type = "button";
			crumb.title = `跳到：${item.kindLabel}「${item.name}」`;
			if (i === this.index) crumb.setAttribute("aria-current", "true");
			crumb.addEventListener("click", (ev) => {
				ev.preventDefault();
				ev.stopPropagation();
				this.jumpTo(i);
			});
			el.appendChild(crumb);
		}
	}

	private jumpTo(index: number): void {
		if (!this.active) return;
		if (index < 0 || index >= this.chain.length || index === this.index) return;
		this.index = index;
		this.showCurrent();
	}

	/** 工具条底部的临时提示（重译结果、细项保存状态等）。duration 为 0 表示不自动消失。 */
	private showToast(text: string, tone: "good" | "warn" | "error" | "" = "", duration = 2400): void {
		const el = this.toastEl;
		if (!el) return;
		if (this.toastTimer !== null) {
			window.clearTimeout(this.toastTimer);
			this.toastTimer = null;
		}
		el.textContent = text;
		el.className = `st-control-picker-toast${tone ? ` is-${tone}` : ""}`;
		el.style.display = "block";
		if (duration > 0) {
			this.toastTimer = window.setTimeout(() => {
				this.toastTimer = null;
				this.hideToast();
			}, duration);
		}
	}

	private hideToast(): void {
		if (this.toastTimer !== null) {
			window.clearTimeout(this.toastTimer);
			this.toastTimer = null;
		}
		if (!this.toastEl) return;
		this.toastEl.style.display = "none";
		this.toastEl.textContent = "";
	}

	private updateNav(): void {
		const hasTarget = !!this.target;
		if (this.parentBtn) this.parentBtn.disabled = !hasTarget || this.index >= this.chain.length - 1;
		if (this.childBtn) this.childBtn.disabled = !hasTarget || this.index <= 0;
		if (this.detailsBtn) this.detailsBtn.disabled = !hasTarget;
		if (this.retranslateBtn) {
			this.retranslateBtn.disabled =
				!hasTarget ||
				(typeof this.plugin.isTranslating === "function" && this.plugin.isTranslating());
		}
		if (this.editBtn) this.editBtn.disabled = !hasTarget;
		this.updateStatus(this.target);
		if (!this.toggleBtn) return;
		this.toggleBtn.disabled = !hasTarget;
		if (!this.target) return;
		const disabled = this.plugin.isControlRuleDisabled(this.target.rule);
		this.toggleBtn.textContent = disabled ? "恢复翻译" : "设为不翻译";
		this.toggleBtn.title = disabled
			? "恢复翻译当前选中的控件"
			: "将当前选中的控件设为不翻译";
		this.toggleBtn.classList.toggle("is-restore", disabled);
	}

	/** 解析元素的控件层级并默认选中命中的控件。 */
	private selectElement(el: Element): boolean {
		const root = this.plugin.getPickerRoot();
		if (!root) return false;
		const chain = resolveControlChain(el, root, this.resolver);
		if (!chain) return false;
		this.hoveredEl = el;
		this.chain = chain.targets;
		this.index = chain.baseIndex;
		this.showCurrent();
		return true;
	}

	/** 展示当前层级选中的控件：更新高亮框、工具条与导航按钮状态。 */
	private showCurrent(): void {
		const target = this.chain[this.index];
		if (!target) {
			this.resetSelection();
			return;
		}
		this.target = target;
		if (this.guide) this.guide.style.display = "none";
		if (this.targetLabel) {
			const name = target.name.length > 28 ? `${target.name.slice(0, 28)}…` : target.name;
			this.targetLabel.textContent = `${target.kindLabel}「${name}」`;
		}
		this.renderPath();
		this.updateNav();
		if (this.detailsOpen) this.renderDetails();
		else this.hideDetails();
		this.position();
	}

	/** 在当前悬停元素的层级链里向上（父级）或向下（子级）移动。 */
	private move(delta: number): void {
		if (!this.active || this.chain.length === 0) return;
		const next = Math.min(this.chain.length - 1, Math.max(0, this.index + delta));
		if (next === this.index) return;
		this.index = next;
		this.showCurrent();
	}

	private handleMove(ev: PointerEvent): void {
		if (!this.active) return;
		const el = ev.target instanceof Element ? ev.target : null;
		if (!el) return;
		// 移到工具条的父级 / 子级 / 切换 / 完成等按钮上时保留当前选择与层级。
		if (el.closest(`.${UI_CLASS}`)) return;
		// 空白、插件自身界面与不可选区域保持当前选择，避免移向工具条时丢失目标。
		if (el.closest(PICKER_IGNORE_SELECTOR) || !this.plugin.isPickerTargetAllowed(el)) return;
		if (this.hoveredEl === el && this.target) {
			this.position();
			return;
		}
		this.selectElement(el);
	}

	private handlePointerDown(ev: PointerEvent): void {
		if (!this.active || ev.pointerType !== "mouse") return;
		const el = ev.target instanceof Element ? ev.target : null;
		if (!el || el.closest(`.${UI_CLASS}`) || el.closest(".st-fab, .st-fab-toggle")) return;
		if (!this.plugin.isPickerTargetAllowed(el)) return;
		if (!el.closest("select")) return;
		// 原生 select 在 mousedown 就会展开下拉，鼠标操作时先挡住，交给 click 处理。
		ev.preventDefault();
		ev.stopPropagation();
	}

	/**
	 * 点击页面控件切换其翻译状态；保留用户已调整到的层级（例如已从按钮切到父级设置项）。
	 * 工具条按钮不在这里处理；触屏没有悬停过程时按点击位置即时解析层级。
	 */
	private handleClick(ev: MouseEvent): void {
		if (!this.active) return;
		if (ev.button !== 0) return;
		const el = ev.target instanceof Element ? ev.target : null;
		if (!el || el.closest(`.${UI_CLASS}`) || el.closest(".st-fab, .st-fab-toggle")) return;
		if (el.closest(PICKER_IGNORE_SELECTOR) || !this.plugin.isPickerTargetAllowed(el)) return;
		const root = this.plugin.getPickerRoot();
		if (!root) return;
		const chain = resolveControlChain(el, root, this.resolver);
		if (!chain) return;
		const current = this.target;
		const keepLevel = !!current && current.element.contains(el);
		if (!keepLevel) {
			this.hoveredEl = el;
			this.chain = chain.targets;
			this.index = chain.baseIndex;
		}
		this.showCurrent();
		const target = this.target;
		if (!target) return;
		ev.preventDefault();
		ev.stopPropagation();
		ev.stopImmediatePropagation();
		void this.toggle(target);
	}

	private async toggle(target: ControlTarget): Promise<void> {
		await this.plugin.toggleControlRule(target.rule, target.element);
		if (!this.active) return;
		// 规则变化可能触发重译，刷新译文→原文的反查表。
		this.resolver = this.plugin.createControlResolver();
		if (!this.hoveredEl?.isConnected || !target.element.isConnected) {
			this.resetSelection();
			return;
		}
		const root = this.plugin.getPickerRoot();
		const chain = root ? resolveControlChain(this.hoveredEl, root, this.resolver) : null;
		if (!chain) {
			// 重新解析失败时至少保留当前选中的控件并更新按钮文案。
			this.showCurrent();
			return;
		}
		this.chain = chain.targets;
		this.index = Math.min(this.index, chain.targets.length - 1);
		this.showCurrent();
	}

	/* ---------- 细项面板 ---------- */

	private syncDetailsButton(): void {
		if (!this.detailsBtn) return;
		this.detailsBtn.classList.toggle("is-active", this.detailsOpen);
		this.detailsBtn.setAttribute("aria-expanded", String(this.detailsOpen));
		this.detailsBtn.textContent = this.detailsOpen ? "收起细项" : "细项";
	}

	private hideDetails(): void {
		if (!this.detailsEl) return;
		this.detailsEl.style.display = "none";
		this.detailsEl.replaceChildren();
	}

	private toggleDetails(): void {
		if (!this.target) return;
		this.detailsOpen = !this.detailsOpen;
		this.syncDetailsButton();
		if (this.detailsOpen) this.renderDetails();
		else this.hideDetails();
		this.position();
	}

	private renderDetails(force = false): void {
		const panel = this.detailsEl;
		const target = this.target;
		if (!panel) return;
		if (!this.detailsOpen || !target) {
			this.hideDetails();
			return;
		}
		// 正在输入译文时不要重建面板，避免打断编辑。
		if (!force && panel.querySelector("input:focus, textarea:focus")) return;
		panel.replaceChildren();
		panel.style.display = "flex";

		const details = this.getDetails(target);
		const owner = this.plugin.getContextPluginId?.();
		const wholeDisabled = this.plugin.isControlRuleDisabled(target.rule, owner);

		const head = makeEl("div", "st-control-details-head");
		head.appendChild(makeEl("span", "st-control-details-title", `控件内文字（${details.length}）`));
		if (wholeDisabled) {
			head.appendChild(makeEl("span", "st-control-details-note", "整个控件已设不翻译"));
		}
		panel.appendChild(head);

		if (details.length === 0) {
			panel.appendChild(
				makeEl("div", "st-control-details-empty", "此控件内没有可单独调整的文字。")
			);
			return;
		}

		const list = makeEl("div", "st-control-details-list");
		for (const item of details) {
			list.appendChild(this.buildDetailRow(item, wholeDisabled));
		}
		panel.appendChild(list);
	}

	private buildDetailRow(item: ControlDetailItem, wholeDisabled: boolean): HTMLElement {
		const row = makeEl("div", `st-control-detail-row${item.disabled ? " is-disabled" : ""}`);

		const head = makeEl("div", "st-control-detail-head");
		const textEl = makeEl("span", "st-control-detail-text", item.text);
		textEl.title = item.text;

		const state = makeEl(
			"span",
			`st-control-detail-state ${
				item.disabled ? "is-off" : item.translation ? "is-good" : "is-warn"
			}`,
			item.disabled ? "保持原文" : item.translation ? "已翻译" : "未翻译"
		);

		const toggle = makeEl(
			"button",
			`st-control-detail-toggle${item.textDisabled ? " is-restore" : ""}`,
			item.textDisabled ? "恢复翻译" : "不翻译"
		);
		toggle.type = "button";
		toggle.disabled = wholeDisabled || this.detailBusy;
		toggle.title = wholeDisabled
			? "整个控件已设不翻译，请先用「恢复翻译」恢复整个控件"
			: item.textDisabled
				? "恢复翻译这段文字"
				: "这段文字保持原文，不翻译";
		toggle.addEventListener("click", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			void this.toggleDetailText(item.text, !item.textDisabled);
		});
		head.append(textEl, state, toggle);
		row.appendChild(head);

		const input = makeEl("input", "st-control-detail-input");
		input.type = "text";
		input.value = item.translation ?? "";
		input.placeholder = item.disabled ? "保持原文" : "未翻译，输入译文后自动保存";
		input.readOnly = item.disabled;
		input.disabled = item.disabled;
		input.setAttribute("aria-label", `编辑「${item.text}」的译文`);
		if (!item.disabled) {
			let cancelled = false;
			input.addEventListener("keydown", (ev) => {
				if (ev.key === "Escape") {
					// Esc 放弃本次修改并恢复原译文，不退出选择模式。
					ev.preventDefault();
					ev.stopPropagation();
					cancelled = true;
					input.value = item.translation ?? "";
					input.blur();
					return;
				}
				if (ev.key === "Enter") {
					ev.preventDefault();
					input.blur();
				}
			});
			input.addEventListener("blur", () => {
				if (cancelled) {
					cancelled = false;
					return;
				}
				const value = input.value.trim();
				const previous = item.translation ?? "";
				if (value === previous) return;
				if (!value) {
					input.value = previous;
					this.showToast("译文不能为空，已恢复原值", "warn");
					return;
				}
				void this.saveDetailTranslation(item.text, value);
			});
		}
		row.appendChild(input);
		return row;
	}

	private async toggleDetailText(text: string, disabled: boolean): Promise<void> {
		if (this.detailBusy) return;
		this.detailBusy = true;
		try {
			await this.plugin.setControlTextRule(text, disabled);
			this.resolver = this.plugin.createControlResolver();
			this.updateNav();
			this.renderDetails(true);
			this.showToast(disabled ? "已忽略这段文字" : "已恢复翻译", disabled ? "" : "good");
		} catch (error) {
			this.showToast("操作失败，请重试", "error");
			throw error;
		} finally {
			this.detailBusy = false;
		}
	}

	private async saveDetailTranslation(text: string, value: string): Promise<void> {
		if (this.detailBusy) return;
		this.detailBusy = true;
		this.showToast("保存中…", "", 0);
		try {
			const saved = await this.plugin.applyControlTranslation(text, value);
			this.resolver = this.plugin.createControlResolver();
			this.updateNav();
			this.renderDetails(true);
			if (saved === false) this.showToast("已应用，但写盘失败（稍后会重试）", "warn", 3000);
			else this.showToast("已保存", "good");
		} catch (error) {
			this.showToast("保存失败，请重试", "error", 3000);
		} finally {
			this.detailBusy = false;
		}
	}

	private async retranslate(): Promise<void> {
		if (!this.target || this.detailBusy) return;
		const target = this.target;
		this.detailBusy = true;
		if (this.retranslateBtn) {
			this.retranslateBtn.disabled = true;
			this.retranslateBtn.textContent = "重译中…";
		}
		this.showToast("正在重译当前控件…", "", 0);
		try {
			const result = (await this.plugin.retranslateControl(target.element)) as unknown;
			const record = typeof result === "object" && result !== null ? result as { ok?: boolean; message?: string } : null;
			const ok = record ? Boolean(record.ok) : Boolean(result);
			const message = record && typeof record.message === "string"
				? record.message
				: ok
					? "已重译"
					: "重译失败，请检查翻译接口";
			if (this.active) this.showToast(message, ok ? "good" : "warn", 3000);
		} catch (error) {
			if (this.active) this.showToast("重译失败，请检查翻译接口", "error", 3000);
		} finally {
			this.detailBusy = false;
			if (!this.active) return;
			if (this.retranslateBtn) this.retranslateBtn.textContent = "重译此控件";
			this.resolver = this.plugin.createControlResolver();
			this.refresh();
		}
	}

	private position(): void {
		if (!this.active) return;
		const box = this.box;
		const bar = this.bar;
		const el = this.target?.element;
		if (!box || !bar) return;
		if (!el || !el.isConnected) {
			box.style.display = "none";
			bar.style.display = "none";
			return;
		}
		const rect = el.getBoundingClientRect();
		const vw = window.innerWidth;
		// 软键盘弹出或页面缩放时，以可见视口为准，避免工具条和细项输入框被键盘挡住。
		const vv = window.visualViewport;
		const viewTop = vv ? vv.offsetTop : 0;
		const viewHeight = vv ? vv.height : window.innerHeight;
		const viewBottom = viewTop + viewHeight;
		if (
			rect.width <= 0 || rect.height <= 0 ||
			rect.bottom < viewTop || rect.top > viewBottom || rect.right < 0 || rect.left > vw
		) {
			box.style.display = "none";
			bar.style.display = "none";
			return;
		}
		box.style.display = "block";
		box.style.left = `${Math.max(0, rect.left)}px`;
		box.style.top = `${Math.max(0, rect.top)}px`;
		box.style.width = `${Math.min(vw, rect.width)}px`;
		box.style.height = `${Math.min(window.innerHeight, rect.height)}px`;

		const margin = 8;
		const maxHeight = Math.max(140, viewHeight - margin * 2);
		bar.style.maxHeight = `${maxHeight}px`;
		bar.style.display = "flex";
		bar.style.visibility = "hidden";
		const bw = bar.offsetWidth;
		const bh = bar.offsetHeight;

		if (this.manualPos) {
			// 用户拖动过工具条：保持在拖动后的位置，只做边界收敛。
			const left = Math.max(margin, Math.min(this.manualPos.left, vw - bw - margin));
			const top = Math.max(viewTop + margin, Math.min(this.manualPos.top, viewBottom - bh - margin));
			this.manualPos = { left, top };
			bar.style.left = `${left}px`;
			bar.style.top = `${top}px`;
			bar.style.visibility = "visible";
			return;
		}

		const gap = 10;
		let top = rect.bottom + gap;
		if (top + bh > viewBottom - margin) top = rect.top - bh - gap;
		top = Math.max(viewTop + margin, Math.min(top, viewBottom - bh - margin));
		let left = rect.left + rect.width / 2 - bw / 2;
		left = Math.max(margin, Math.min(left, vw - bw - margin));
		bar.style.left = `${left}px`;
		bar.style.top = `${top}px`;
		bar.style.visibility = "visible";
	}

	private startDrag(ev: PointerEvent): void {
		if (!this.bar || !this.active) return;
		if (ev.pointerType === "mouse" && ev.button !== 0) return;
		ev.preventDefault();
		ev.stopPropagation();
		const rect = this.bar.getBoundingClientRect();
		this.manualPos = { left: rect.left, top: rect.top };
		this.drag = { pointerId: ev.pointerId, dx: ev.clientX - rect.left, dy: ev.clientY - rect.top };
		window.addEventListener("pointermove", this.onDragMove, true);
		window.addEventListener("pointerup", this.onDragEnd, true);
		window.addEventListener("pointercancel", this.onDragEnd, true);
		this.bar.classList.add("is-dragging");
	}

	private handleDragMove(ev: PointerEvent): void {
		if (!this.drag || ev.pointerId !== this.drag.pointerId) return;
		ev.preventDefault();
		this.manualPos = { left: ev.clientX - this.drag.dx, top: ev.clientY - this.drag.dy };
		this.position();
	}

	private handleDragEnd(ev: PointerEvent): void {
		if (!this.drag || ev.pointerId !== this.drag.pointerId) return;
		this.drag = null;
		window.removeEventListener("pointermove", this.onDragMove, true);
		window.removeEventListener("pointerup", this.onDragEnd, true);
		window.removeEventListener("pointercancel", this.onDragEnd, true);
		this.bar?.classList.remove("is-dragging");
		this.position();
	}

	/** 页面因翻译/规则变化重绘后，重新解析当前选择并更新位置。 */
	private refresh(): void {
		if (!this.active) return;
		if (!this.target) return;
		if (!this.hoveredEl?.isConnected || !this.target.element.isConnected) {
			this.resetSelection();
			return;
		}
		const root = this.plugin.getPickerRoot();
		if (!root) {
			this.resetSelection();
			return;
		}
		const chain = resolveControlChain(this.hoveredEl, root, this.resolver);
		if (!chain) {
			this.resetSelection();
			return;
		}
		this.chain = chain.targets;
		this.index = Math.min(this.index, chain.targets.length - 1);
		this.showCurrent();
	}
}
