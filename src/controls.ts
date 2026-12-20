/**
 * 控件级翻译开关：按页面控件（设置项 / 按钮 / 下拉框 / 输入框 / 文本块）
 * 记住是否翻译。规则保存为可读字符串（如 `setting:enable sync`），
 * 重新渲染或切换语言后仍按控件的原文标题/文字匹配。
 */

export type ControlKind = "setting" | "button" | "select" | "input" | "text";

export interface ControlRule {
	kind: ControlKind;
	key: string;
}

export interface ControlTarget {
	rule: ControlRule;
	element: HTMLElement;
	kindLabel: string;
	/** 控件当前显示的文字，用于提示。 */
	name: string;
}

/** 控件内一条可单独控制的可翻译文字（细项）。 */
export interface ControlDetailItem {
	/** 归一化前的原文。 */
	text: string;
	/** 当前缓存译文（如果有）。 */
	translation?: string;
	/** 是否实际保持原文（整个控件被忽略，或这一条被单独忽略）。 */
	disabled: boolean;
	/** 是否命中了仅针对该文字的 text 规则。 */
	textDisabled: boolean;
}

const KINDS: ControlKind[] = ["setting", "button", "select", "input", "text"];

const INTERACTIVE_SELECTOR =
	"button, a, [role='button'], .clickable-icon, select, input, textarea, .checkbox-container, [role='combobox']";

const TEXT_BLOCK_SELECTOR =
	".modal-title, .setting-item-heading, .setting-tab, .vertical-tab-nav-item, h1, h2, h3, h4, h5, h6, p, li, .setting-item-name, .setting-item-description";

/** 归一化控件标识：合并空白并忽略大小写，避免译文/原排版差异影响匹配。 */
export function normalizeControlKey(text: string): string {
	return text.replace(/\s+/g, " ").trim().toLowerCase();
}

export function formatControlRule(rule: ControlRule): string {
	return `${rule.kind}:${rule.key}`;
}

export function parseControlRule(value: string): ControlRule | null {
	const index = value.indexOf(":");
	if (index <= 0) return null;
	const kind = value.slice(0, index).trim().toLowerCase() as ControlKind;
	if (!KINDS.includes(kind)) return null;
	const key = normalizeControlKey(value.slice(index + 1));
	if (!key) return null;
	return { kind, key };
}

/** 清洗规则列表：丢弃无效行、去重并排序。 */
export function normalizeControlRules(rules: unknown): string[] {
	if (!Array.isArray(rules)) return [];
	const result = new Set<string>();
	for (const value of rules) {
		if (typeof value !== "string") continue;
		const parsed = parseControlRule(value);
		if (parsed) result.add(formatControlRule(parsed));
	}
	return Array.from(result).sort();
}

function collapse(text: string | null | undefined): string {
	return (text ?? "").replace(/\s+/g, " ").trim();
}

/** 归一化后的「原文」标识：如果当前文字是译文，先反查回原文。 */
function cleanOriginal(text: string | null | undefined, originalOf: (text: string) => string): string {
	const raw = collapse(text);
	if (!raw) return "";
	const original = collapse(originalOf(raw)) || raw;
	return normalizeControlKey(original);
}

function pushKey(set: Set<string>, text: string | null | undefined, originalOf: (text: string) => string): void {
	const raw = collapse(text);
	if (!raw) return;
	const norm = normalizeControlKey(raw);
	if (norm) set.add(norm);
	const orig = normalizeControlKey(originalOf(raw));
	if (orig) set.add(orig);
}

function settingKeyCandidates(item: Element, originalOf: (text: string) => string): string[] {
	const list = new Set<string>();
	const name = item.querySelector(".setting-item-name");
	const desc = item.querySelector(".setting-item-description");
	pushKey(list, name?.textContent, originalOf);
	pushKey(list, desc?.textContent, originalOf);
	pushKey(list, item.getAttribute("aria-label"), originalOf);
	return Array.from(list);
}

function settingPrimaryKey(item: Element, originalOf: (text: string) => string): string {
	const name = item.querySelector(".setting-item-name")?.textContent;
	const key = cleanOriginal(name, originalOf);
	if (key) return key;
	const desc = cleanOriginal(item.querySelector(".setting-item-description")?.textContent, originalOf);
	if (desc) return desc;
	return cleanOriginal(item.getAttribute("aria-label"), originalOf);
}

function buttonKeyCandidates(el: Element, originalOf: (text: string) => string): string[] {
	const list = new Set<string>();
	pushKey(list, el.textContent, originalOf);
	pushKey(list, el.getAttribute("aria-label"), originalOf);
	pushKey(list, el.getAttribute("title"), originalOf);
	return Array.from(list);
}

function buttonPrimaryKey(el: Element, originalOf: (text: string) => string): string {
	const raw = collapse(el.textContent) || el.getAttribute("aria-label") || el.getAttribute("title") || "";
	return cleanOriginal(raw, originalOf);
}

function labeledKeyCandidates(el: Element, originalOf: (text: string) => string): string[] {
	const list = new Set<string>();
	const item = el.closest(".setting-item");
	if (item) for (const key of settingKeyCandidates(item, originalOf)) list.add(key);
	for (const attr of ["aria-label", "title", "name", "id", "placeholder"]) {
		pushKey(list, el.getAttribute(attr), originalOf);
	}
	return Array.from(list);
}

function labeledPrimaryKey(el: Element, originalOf: (text: string) => string): string {
	const item = el.closest(".setting-item");
	if (item) {
		const key = settingPrimaryKey(item, originalOf);
		if (key) return key;
	}
	for (const attr of ["aria-label", "title", "name", "id", "placeholder"]) {
		const key = cleanOriginal(el.getAttribute(attr), originalOf);
		if (key) return key;
	}
	return "";
}

function displayOf(el: Element): string {
	const tag = el.tagName.toUpperCase();
	const raw =
		collapse(tag === "INPUT" || tag === "TEXTAREA"
			? el.getAttribute("placeholder") || el.getAttribute("aria-label") || el.getAttribute("name")
			: el.textContent) || el.getAttribute("aria-label") || "";
	if (!raw) return "";
	return raw.length > 40 ? `${raw.slice(0, 40)}…` : raw;
}

function settingDisplay(item: Element): string {
	const raw =
		collapse(item.querySelector(".setting-item-name")?.textContent) ||
		collapse(item.querySelector(".setting-item-description")?.textContent) ||
		collapse(item.getAttribute("aria-label"));
	if (!raw) return "未命名设置项";
	return raw.length > 40 ? `${raw.slice(0, 40)}…` : raw;
}

function makeTarget(
	kind: ControlKind,
	key: string,
	element: Element,
	kindLabel: string,
	name: string
): ControlTarget {
	return {
		rule: { kind, key },
		element: element as HTMLElement,
		kindLabel,
		name: name || "未命名",
	};
}

/**
 * 把页面上的点击目标解析为「控件」：
 * 优先具体可交互控件（按钮/下拉框/输入框），其次整个设置项，最后是文本块。
 */
export function resolveControlTarget(
	start: Element,
	originalOf: (text: string) => string
): ControlTarget | null {
	if (!start.isConnected) return null;

	const interactive = start.closest(INTERACTIVE_SELECTOR);
	if (interactive) {
		const tag = interactive.tagName.toUpperCase();
		const labeledItem = interactive.closest(".setting-item");
		const labeledName = labeledItem ? settingDisplay(labeledItem) : displayOf(interactive);
		if (tag === "SELECT") {
			const key = labeledPrimaryKey(interactive, originalOf);
			if (key) return makeTarget("select", key, interactive, "下拉框", labeledName);
		} else if (
			(tag === "INPUT" || tag === "TEXTAREA") &&
			!interactive.matches("input[type='checkbox'], input[type='radio']")
		) {
			const key = labeledPrimaryKey(interactive, originalOf);
			if (key) return makeTarget("input", key, interactive, "输入框", labeledName);
		} else if (!interactive.matches("input, textarea, .checkbox-container")) {
			const key = buttonPrimaryKey(interactive, originalOf);
			if (key) return makeTarget("button", key, interactive, "按钮", displayOf(interactive));
		}
	}

	const item = start.closest(".setting-item");
	if (item) {
		const key = settingPrimaryKey(item, originalOf);
		if (key) return makeTarget("setting", key, item, "设置项", settingDisplay(item));
	}

	const block = start.closest(TEXT_BLOCK_SELECTOR);
	if (block) {
		const raw = collapse(block.textContent);
		const key = cleanOriginal(raw, originalOf);
		if (key) {
			const name = raw.length > 40 ? `${raw.slice(0, 40)}…` : raw || "文本";
			return makeTarget("text", key, block, "文本", name);
		}
	}
	return null;
}

/** 可独立选择的子控件：按钮、链接、下拉框、非开关类输入框。 */
const CHILD_CONTROL_SELECTOR =
	"button, a[href], [role='button'], .clickable-icon, select, input:not([type='checkbox']):not([type='radio']), textarea";

export interface ControlChain {
	/** 从更细的子控件到更粗的父控件排列，默认选中 baseIndex。 */
	targets: ControlTarget[];
	baseIndex: number;
}

/**
 * 生成鼠标悬停元素对应的控件层级：子控件 → 当前控件 → 父控件。
 * 用于在选择模式里向上选父控件（例如设置项里的按钮 → 整个设置项）、
 * 向下选子控件（例如设置项 → 其中的按钮/下拉框），控制更精细。
 */
export function resolveControlChain(
	start: Element,
	root: Element,
	originalOf: (text: string) => string
): ControlChain | null {
	if (!start.isConnected) return null;
	const base = resolveControlTarget(start, originalOf);
	if (!base || !root.contains(base.element)) return null;

	const seen = new Set<Element>([base.element]);

	// 更细的子控件：当前控件内部可直接选择的按钮、下拉框、输入框等。
	const children: ControlTarget[] = [];
	// 悬停在容器（设置项等）上时，把内部可单独选择的子控件列为更细层级。
	for (const el of Array.from(base.element.querySelectorAll(CHILD_CONTROL_SELECTOR))) {
		if (seen.has(el)) continue;
		const target = resolveControlTarget(el, originalOf);
		if (!target || target.element === base.element || seen.has(target.element)) continue;
		if (!base.element.contains(target.element)) continue;
		seen.add(target.element);
		children.push(target);
	}

	// 更粗的父控件：沿 DOM 祖先逐层找能被识别为控件的容器（如整个设置项）。
	const parents: ControlTarget[] = [];
	let node = base.element.parentElement;
	while (node && node !== root && root.contains(node)) {
		const target = resolveControlTarget(node, originalOf);
		if (
			target &&
			target.element !== base.element &&
			!seen.has(target.element) &&
			target.element.contains(base.element)
		) {
			seen.add(target.element);
			parents.push(target);
		}
		node = node.parentElement;
	}

	const targets = [...children, base, ...parents];
	return { targets, baseIndex: children.length };
}

/**
 * 扫描时的控件规则匹配器：按元素自身/祖先判断是否处于「不翻译」控件内，
 * 并对文本规则做内容匹配。结果按元素缓存，避免遍历文本时重复计算。
 */
export class ControlMatcher {
	private readonly cache = new WeakMap<Element, boolean>();

	constructor(
		private readonly rules: Set<string>,
		private readonly originalOf: (text: string) => string
	) {}

	matchesText(text: string): boolean {
		if (this.rules.size === 0) return false;
		const raw = collapse(text);
		if (!raw) return false;
		const current = normalizeControlKey(raw);
		const original = normalizeControlKey(this.originalOf(raw));
		return this.rules.has(`text:${current}`) || this.rules.has(`text:${original}`);
	}

	matches(el: Element): boolean {
		if (this.rules.size === 0) return false;
		const cached = this.cache.get(el);
		if (cached !== undefined) return cached;
		const result = this.matchesSelf(el) || (el.parentElement ? this.matches(el.parentElement) : false);
		this.cache.set(el, result);
		return result;
	}

	private hasKind(kind: ControlKind, candidates: string[]): boolean {
		for (const key of candidates) {
			if (key && this.rules.has(`${kind}:${key}`)) return true;
		}
		return false;
	}

	private matchesSelf(el: Element): boolean {
		const tag = el.tagName.toUpperCase();
		if (
			(tag === "BUTTON" || el.matches("a, [role='button'], .clickable-icon")) &&
			this.hasKind("button", buttonKeyCandidates(el, this.originalOf))
		) {
			return true;
		}
		if (tag === "SELECT" && this.hasKind("select", labeledKeyCandidates(el, this.originalOf))) {
			return true;
		}
		if (
			(tag === "INPUT" || tag === "TEXTAREA") &&
			this.hasKind("input", labeledKeyCandidates(el, this.originalOf))
		) {
			return true;
		}
		if (el.matches(".setting-item") && this.hasKind("setting", settingKeyCandidates(el, this.originalOf))) {
			return true;
		}
		return false;
	}
}
