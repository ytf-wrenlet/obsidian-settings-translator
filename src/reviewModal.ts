import { App, Modal, Notice, SearchComponent } from "obsidian";
import type SettingsPageTranslator from "./main";
import type { ReviewString } from "./main";

type ReviewFilter = "all" | "untranslated" | "cached" | "skipped";
type ReviewSaveState = "idle" | "dirty" | "saving" | "saved" | "error";

const FILTERS: Array<{ value: ReviewFilter; label: string }> = [
	{ value: "all", label: "全部" },
	{ value: "untranslated", label: "未翻译" },
	{ value: "cached", label: "已翻译" },
	{ value: "skipped", label: "已忽略" },
];

/**
 * 选译清单：逐条列出当前页面中的原文，译文可直接编辑，
 * 失焦自动保存；勾选后可批量翻译，翻译过程中可随时停止。
 */
export class TranslationReviewModal extends Modal {
	private items: ReviewString[] = [];
	private boxes = new Map<string, HTMLInputElement>();
	private previews = new Map<string, HTMLTextAreaElement>();
	private skipBtns = new Map<string, HTMLButtonElement>();
	private rows = new Map<string, HTMLElement>();
	private stateBadges = new Map<string, HTMLElement>();
	private saveStates = new Map<string, HTMLButtonElement>();
	private saveVersions = new Map<string, number>();
	private readonly autoSaveTimers = new Map<string, number>();
	private filterSelect: HTMLSelectElement | null = null;
	private masterBox: HTMLInputElement | null = null;
	private countEl: HTMLElement | null = null;
	private progressTextEl: HTMLElement | null = null;
	private progressFillEl: HTMLElement | null = null;
	private translateProgress: { done: number; total: number } | null = null;
	private emptyEl: HTMLElement | null = null;
	private translateButton: HTMLButtonElement | null = null;
	private retranslateButton: HTMLButtonElement | null = null;
	private saveButton: HTMLButtonElement | null = null;
	private stopButton: HTMLButtonElement | null = null;
	private activePreview: HTMLTextAreaElement | null = null;
	private cancelToken: { cancelled: boolean } | null = null;
	private translating = false;
	private closing = false;
	private renderingRows = false;
	private renderGeneration = 0;
	private loadingDescEl: HTMLElement | null = null;
	private originalClose: (() => void) | null = null;
	/** 浏览器支持 field-sizing 时不再逐行测量文本框高度。 */
	private previewCssSizing = false;
	private readonly pendingPreviewResize = new Set<HTMLTextAreaElement>();
	private previewResizeFrame: number | null = null;
	private query = "";
	private filter: ReviewFilter = "all";
	private keyboardTimer: number | null = null;
	private readonly viewportChange = () => {
		this.updateViewportHeight();
		this.keepFocusedPreviewVisible();
	};
	private readonly closeIntent = (ev: Event) => {
		if (ev instanceof KeyboardEvent) {
			if (ev.key === "Escape") {
				this.releasePreviousFocus();
				this.blurActiveInput();
			}
			return;
		}
		const target = ev.target;
		if (target instanceof HTMLElement &&
			(target.classList.contains("modal-bg") || target.closest(".modal-close-button"))) {
			this.releasePreviousFocus();
			this.blurActiveInput();
		}
	};

	constructor(
		app: App,
		private readonly plugin: SettingsPageTranslator,
		private readonly owner: string | null,
		private readonly onClosed: () => void,
		/** 可选：只采集并编辑某个控件内的文字。 */
		private readonly scopeEl: HTMLElement | null = null
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(this.scopeEl ? "编辑控件译文" : "选译");
		this.previewCssSizing = typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");
		// 移动端默认会把弹窗从底部上滑进来；这里关闭打开动画，点击后直接显示。
		this.containerEl.classList.add("st-no-modal-animation");
		this.modalEl.classList.add("st-review-modal");
		this.modalEl.setAttribute("data-st-skip", "");
		this.contentEl.setAttribute("data-st-skip", "");
		// 选译每次实时采集当前页面，先显示加载态再渲染。
		this.modalEl.classList.add("is-loading");
		this.contentEl.setAttribute("aria-busy", "true");
		this.renderLoading();
		void this.render();
		this.containerEl.addEventListener("pointerdown", this.closeIntent, true);
		this.containerEl.addEventListener("keydown", this.closeIntent, true);
		window.visualViewport?.addEventListener("resize", this.viewportChange);
		window.visualViewport?.addEventListener("scroll", this.viewportChange);
		this.viewportChange();

		// 关闭时清空 Obsidian 记录的焦点元素，避免关闭后焦点回到输入框重新唤起键盘。
		this.originalClose = this.close.bind(this);
		this.close = () => {
			if (this.closing) return;
			this.closing = true;
			this.releasePreviousFocus();
			this.blurActiveInput();
			this.originalClose?.();
			window.setTimeout(() => this.blurActiveInput(), 0);
			window.setTimeout(() => this.blurActiveInput(), 180);
		};
	}

	private releasePreviousFocus(): void {
		const modal = this as unknown as {
			previousFocusEl?: HTMLElement | null;
			_previousFocusEl?: HTMLElement | null;
		};
		modal.previousFocusEl = null;
		modal._previousFocusEl = null;
	}

	onClose(): void {
		this.closing = true;
		this.renderingRows = false;
		this.loadingDescEl = null;
		this.releasePreviousFocus();
		if (this.cancelToken) this.cancelToken.cancelled = true;
		this.cancelToken = null;
		this.blurActiveInput();
		window.setTimeout(() => this.blurActiveInput(), 0);
		this.containerEl.removeEventListener("pointerdown", this.closeIntent, true);
		this.containerEl.removeEventListener("keydown", this.closeIntent, true);
		window.visualViewport?.removeEventListener("resize", this.viewportChange);
		window.visualViewport?.removeEventListener("scroll", this.viewportChange);
		if (this.keyboardTimer !== null) window.clearTimeout(this.keyboardTimer);
		this.keyboardTimer = null;
		if (this.previewResizeFrame !== null) window.cancelAnimationFrame(this.previewResizeFrame);
		this.previewResizeFrame = null;
		this.pendingPreviewResize.clear();
		this.flushPendingEdits();
		this.contentEl.empty();
		this.resetRowCaches();
		this.onClosed();
	}

	/** 关闭前把尚未失焦/尚未自动保存的编辑写入缓存，避免未点别处就丢失修改。 */
	private flushPendingEdits(): void {
		let dirty = false;
		for (const item of this.items) {
			if (item.skipped) continue;
			const preview = this.previews.get(item.text);
			if (!preview) continue;
			this.clearAutoSave(item.text);
			const next = preview.value.trim();
			if (!next) continue;
			const lang = this.plugin.getTargetLang();
			if (next === (this.plugin.cache.get(item.text, lang, this.owner) ?? "")) continue;
			this.plugin.cache.set(item.text, lang, next, this.owner);
			dirty = true;
		}
		if (dirty) void this.plugin.cache.flush();
	}

	/** 清空行级引用与编辑状态，重绘或刷新时避免指向已移除的 DOM。 */
	private resetRowCaches(): void {
		for (const timer of this.autoSaveTimers.values()) window.clearTimeout(timer);
		this.autoSaveTimers.clear();
		this.items = [];
		this.boxes.clear();
		this.previews.clear();
		this.skipBtns.clear();
		this.rows.clear();
		this.stateBadges.clear();
		this.saveStates.clear();
		this.saveVersions.clear();
		this.filterSelect = null;
		this.masterBox = null;
		this.countEl = null;
		this.progressTextEl = null;
		this.progressFillEl = null;
		this.translateProgress = null;
		this.emptyEl = null;
		this.translateButton = null;
		this.retranslateButton = null;
		this.saveButton = null;
		this.stopButton = null;
		this.activePreview = null;
		this.pendingPreviewResize.clear();
	}

	/** 重新采集当前页面内容；页面更新后可用工具栏的「刷新」手动触发。 */
	private async reload(): Promise<void> {
		if (this.closing) return;
		if (this.translating) {
			new Notice("正在翻译，请先停止后再刷新");
			return;
		}
		this.blurActiveInput();
		this.renderGeneration += 1;
		this.renderingRows = false;
		this.modalEl.classList.add("is-loading");
		this.contentEl.setAttribute("aria-busy", "true");
		this.renderLoading();
		await this.render();
	}

	/** 采集开始前的占位：让弹窗立即可见，并用动画说明正在处理。 */
	private renderLoading(): void {
		const { contentEl } = this;
		contentEl.empty();
		const box = contentEl.createDiv({ cls: "st-review-loading" });
		box.createDiv({ cls: "st-review-spinner", attr: { "aria-hidden": "true" } });
		box.createDiv({
			cls: "st-review-loading-title",
			text: this.scopeEl ? "正在整理该控件内的原文…" : "正在整理当前页面的原文…",
		});
		this.loadingDescEl = box.createDiv({
			cls: "st-review-loading-desc",
			text: "内容较多时需要稍等片刻，完成后会按状态列在这里。",
		});
	}

	private updateLoadingProgress(scanned: number): void {
		if (!this.loadingDescEl) return;
		this.loadingDescEl.textContent = `已扫描 ${scanned.toLocaleString()} 个文本节点…`;
	}

	private async render(): Promise<void> {
		// 让加载态先完成一次绘制，再开始遍历。
		await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
		if (this.closing) return;
		const items = await this.plugin.collectPageStrings(
			(scanned) => this.updateLoadingProgress(scanned),
			() => this.closing,
			this.scopeEl
		);
		if (this.closing) return;
		this.loadingDescEl = null;
		this.renderItems(items);
	}

	/** 把采集结果渲染成列表。 */
	private renderItems(items: ReviewString[] | null): void {
		if (this.closing) return;
		const { contentEl } = this;
		contentEl.empty();
		this.resetRowCaches();
		this.modalEl.classList.remove("is-loading");
		this.contentEl.removeAttribute("aria-busy");

		if (!items) {
			contentEl.createDiv({
				cls: "st-review-notice",
				text: "请先打开设置页、插件弹窗或 Style Settings 面板。",
			});
			return;
		}
		this.items = items;

		const toolbar = contentEl.createDiv({ cls: "st-review-toolbar" });
		const searchWrap = toolbar.createDiv({ cls: "st-review-search-wrap" });
		const search = new SearchComponent(searchWrap);
		search.setPlaceholder("搜索原文或译文…");
		search.inputEl.setAttribute("aria-label", "搜索选译条目");
		search.setValue(this.query);
		search.onChange((value) => {
			this.query = value.trim().toLocaleLowerCase();
			this.applyFilters();
		});

		const controls = toolbar.createDiv({ cls: "st-review-controls" });
		controls.createSpan({
			cls: "st-review-lang",
			text: this.plugin.getTargetLang(),
			attr: { title: "当前目标语言，可在插件设置中修改" },
		});
		this.filterSelect = controls.createEl("select", {
			cls: "st-review-filter-select",
			attr: { "aria-label": "按翻译状态筛选" },
		});
		for (const { value, label } of FILTERS) {
			this.filterSelect.createEl("option", { text: label, attr: { value } });
		}
		this.filterSelect.addEventListener("change", () => {
			this.filter = this.filterSelect?.value as ReviewFilter;
			this.applyFilters();
		});
		this.filterSelect.value = this.filter;
		const selectAll = controls.createEl("label", { cls: "st-review-selectall" });
		this.masterBox = selectAll.createEl("input", {
			attr: { type: "checkbox", "aria-label": "全选当前筛选结果" },
		});
		selectAll.createSpan({ text: "全选" });
		this.masterBox.addEventListener("change", () => this.setAll(this.masterBox?.checked ?? false));

		const refresh = controls.createEl("button", {
			cls: "st-review-refresh",
			text: "刷新",
			attr: { type: "button", title: "重新采集当前页面内容" },
		});
		refresh.addEventListener("click", () => void this.reload());

		const listEl = contentEl.createDiv({ cls: "st-review-list" });
		this.emptyEl = listEl.createDiv({
			cls: "st-review-empty",
			text: "没有符合当前搜索或筛选条件的条目。",
		});
		this.emptyEl.style.display = "none";
		this.renderRowsChunked(listEl, items, ++this.renderGeneration);

		const footer = contentEl.createDiv({ cls: "st-review-footer" });
		const footerInfo = footer.createDiv({ cls: "st-review-footer-info" });
		this.countEl = footerInfo.createSpan({ cls: "st-review-count", text: "" });
		const progress = footerInfo.createDiv({ cls: "st-review-progress" });
		const progressTrack = progress.createDiv({ cls: "st-review-progress-track" });
		this.progressFillEl = progressTrack.createDiv({ cls: "st-review-progress-fill" });
		this.progressTextEl = progress.createSpan({ cls: "st-review-progress-text", text: "" });
		const footerActions = footer.createDiv({ cls: "st-review-footer-actions" });
		this.stopButton = footerActions.createEl("button", {
			cls: "st-review-stop",
			text: "停止",
			attr: { type: "button" },
		});
		this.stopButton.addEventListener("click", () => this.requestStop());
		this.saveButton = footerActions.createEl("button", {
			text: "保存",
			cls: "st-review-save",
			attr: { type: "button", title: "保存当前编辑的译文到本地缓存文件" },
		});
		this.saveButton.addEventListener("click", () => void this.saveAllEdits());
		this.retranslateButton = footerActions.createEl("button", {
			text: "重译选中",
			cls: "st-review-retranslate",
			attr: { type: "button" },
		});
		this.retranslateButton.addEventListener("click", () => void this.translateSelected(true));
		this.translateButton = footerActions.createEl("button", {
			text: "翻译选中",
			cls: "mod-cta st-review-translate",
			attr: { type: "button" },
		});
		this.translateButton.addEventListener("click", () => void this.translateSelected());

		this.applyFilters();
	}

	private stats(): Record<ReviewFilter, number> {
		const total = this.items.length;
		const skipped = this.items.filter((item) => item.skipped).length;
		const cached = this.items.filter((item) => !item.skipped && !!item.cached).length;
		return { all: total - skipped, untranslated: total - skipped - cached, cached, skipped };
	}

	/** 条目较多时分帧渲染，避免一次性创建大量输入框导致弹窗卡顿。 */
	private renderRowsChunked(listEl: HTMLElement, items: ReviewString[], generation: number): void {
		const chunk = 50;
		let index = 0;
		this.renderingRows = true;
		const step = () => {
			if (this.closing || generation !== this.renderGeneration) return;
			const end = Math.min(index + chunk, items.length);
			for (; index < end; index += 1) this.renderRow(listEl, items[index]);
			this.applyFilters();
			if (index < items.length) {
				window.requestAnimationFrame(step);
			} else {
				// 全部条目渲染完成后才允许批量操作，避免只处理到一半的行。
				this.renderingRows = false;
				this.applyFilters();
			}
		};
		step();
	}

	private renderRow(listEl: HTMLElement, item: ReviewString): void {
		const rowCls = ["st-review-row"];
		if (item.skipped) rowCls.push("is-skipped");
		else if (item.cached) rowCls.push("is-cached");
		const row = listEl.createDiv({ cls: rowCls.join(" ") });

		const check = row.createEl("label", { cls: "st-review-check" });
		const box = check.createEl("input", { attr: { type: "checkbox" } });
		box.setAttribute("aria-label", `选择「${item.text}」`);
		// 已翻译的默认不勾选；已忽略的条目不可勾选。
		box.checked = !item.cached && !item.skipped;
		box.disabled = !!item.skipped;
		box.addEventListener("change", () => this.updateCount());
		this.boxes.set(item.text, box);

		const originalField = row.createDiv({ cls: "st-review-field st-review-field-original" });
		const originalHeader = originalField.createDiv({ cls: "st-review-field-header" });
		originalHeader.createSpan({ cls: "st-review-field-label", text: "原文" });
		const badge = originalHeader.createSpan({ cls: "st-review-state" });
		this.stateBadges.set(item.text, badge);
		// 保存状态紧跟在「已翻译 / 未翻译」旁边，避免在译文列右侧单独占一行显得悬空。
		const saveState = document.createElement("button");
		saveState.type = "button";
		saveState.className = "st-review-save-state";
		saveState.disabled = true;
		saveState.setAttribute("aria-live", "polite");
		originalHeader.appendChild(saveState);
		this.saveStates.set(item.text, saveState);
		const skipBtn = document.createElement("button");
		skipBtn.type = "button";
		skipBtn.className = "st-review-skip";
		skipBtn.textContent = item.skipped ? "恢复" : "忽略";
		skipBtn.title = item.skipped ? "取消忽略并恢复译文" : "恢复原文，以后不再翻译这条内容";
		skipBtn.addEventListener("click", () => this.toggleSkip(item));
		originalHeader.appendChild(skipBtn);
		this.skipBtns.set(item.text, skipBtn);
		originalField.createDiv({ cls: "st-review-original", text: item.text });

		const editField = row.createDiv({ cls: "st-review-field st-review-field-translation" });
		const preview = editField.createEl("textarea", { cls: "st-review-preview" });
		preview.rows = 1;
		preview.value = item.skipped ? "" : item.cached ?? "";
		preview.placeholder = item.skipped ? "已忽略" : item.cached ? "" : "未翻译，可直接输入译文";
		preview.readOnly = !!item.skipped;
		preview.setAttribute("aria-label", `编辑「${item.text}」的译文`);
		preview.addEventListener("focus", () => this.beginPreviewEditing(preview));
		preview.addEventListener("input", () => {
			this.saveVersions.set(item.text, (this.saveVersions.get(item.text) ?? 0) + 1);
			this.setSaveState(item.text, "dirty");
			this.resizePreview(preview);
			this.scheduleAutoSave(item, preview);
		});
		preview.addEventListener("blur", () => {
			this.clearAutoSave(item.text);
			this.endPreviewEditing(preview);
			void this.saveEditedTranslation(item, preview);
		});
		saveState.addEventListener("click", () => void this.saveEditedTranslation(item, preview, true));
		this.previews.set(item.text, preview);

		this.rows.set(item.text, row);
		this.refreshRowState(item);
	}

	private blurActiveInput(): void {
		const active = document.activeElement as HTMLElement | null;
		if (active?.matches("input, textarea, [contenteditable]:not([contenteditable='false'])")) active.blur();
	}

	private updateViewportHeight(): void {
		const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
		const maxHeight = Math.max(140, Math.min(window.innerHeight * 0.5, viewportHeight - 210));
		this.modalEl.style.setProperty("--st-review-list-max-height", `${maxHeight}px`);
		this.modalEl.classList.toggle("is-keyboard-open", viewportHeight < window.innerHeight - 120);
		this.previews.forEach((preview) => this.resizePreview(preview));
	}

	private keepFocusedPreviewVisible(): void {
		const active = document.activeElement;
		if (active instanceof HTMLTextAreaElement && this.contentEl.contains(active)) {
			this.scrollPreviewIntoView(active);
		}
	}

	private beginPreviewEditing(preview: HTMLTextAreaElement): void {
		this.activePreview = preview;
		this.modalEl.classList.add("is-editing");
		this.resizePreview(preview);
		this.scrollPreviewIntoView(preview);
	}

	private endPreviewEditing(preview: HTMLTextAreaElement): void {
		if (this.activePreview !== preview) return;
		this.activePreview = null;
		this.modalEl.classList.remove("is-editing");
	}

	private scrollPreviewIntoView(preview: HTMLTextAreaElement): void {
		if (this.keyboardTimer !== null) window.clearTimeout(this.keyboardTimer);
		// 等待软键盘动画完成后再按真实可视区域调整滚动位置。
		this.keyboardTimer = window.setTimeout(() => {
			this.keyboardTimer = null;
			if (!preview.isConnected || document.activeElement !== preview) return;
			const list = preview.closest<HTMLElement>(".st-review-list");
			if (!list) return;
			const viewport = window.visualViewport;
			const listRect = list.getBoundingClientRect();
			const contentRect = this.contentEl.getBoundingClientRect();
			const rect = preview.getBoundingClientRect();
			const viewTop = viewport?.offsetTop ?? 0;
			const viewBottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
			// 以清单、弹窗内容和可视区域的交集为边界，避免编辑框被标题和搜索区遮住。
			const visibleTop = Math.max(listRect.top, contentRect.top, viewTop) + 8;
			const visibleBottom = Math.min(listRect.bottom, contentRect.bottom, viewBottom) - 8;
			const span = Math.max(60, visibleBottom - visibleTop);
			const targetCenter = Math.max(
				visibleTop + rect.height / 2 + 6,
				visibleTop + span * 0.32
			);
			const top = list.scrollTop + rect.top + rect.height / 2 - targetCenter;
			list.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
		}, 300);
	}

	private refreshRowState(item: ReviewString): void {
		const key = item.text;
		const row = this.rows.get(key);
		if (row) {
			row.classList.toggle("is-cached", !item.skipped && !!item.cached);
			row.classList.toggle("is-skipped", !!item.skipped);
		}
		const badge = this.stateBadges.get(key);
		if (badge) {
			const state = item.skipped ? "skipped" : item.cached ? "cached" : "untranslated";
			badge.textContent = item.skipped ? "已忽略" : item.cached ? "已翻译" : "未翻译";
			badge.className = `st-review-state is-${state}`;
		}
		const preview = this.previews.get(key);
		if (preview && preview !== this.activePreview) {
			preview.readOnly = !!item.skipped;
			preview.value = item.skipped ? "" : item.cached ?? "";
			preview.placeholder = item.skipped ? "已忽略" : item.cached ? "" : "未翻译，可直接输入译文";
			this.schedulePreviewResize(preview);
		}
		const skipBtn = this.skipBtns.get(key);
		if (skipBtn) {
			skipBtn.textContent = item.skipped ? "恢复" : "忽略";
			skipBtn.title = item.skipped ? "取消忽略并恢复译文" : "恢复原文，以后不再翻译这条内容";
			skipBtn.classList.toggle("is-skipped", !!item.skipped);
		}
	}

	private setSaveState(text: string, state: ReviewSaveState): void {
		const el = this.saveStates.get(text);
		if (!el) return;
		const labels: Record<ReviewSaveState, string> = {
			idle: "",
			dirty: "未保存",
			saving: "保存中…",
			saved: "已保存",
			error: "保存失败 · 点击重试",
		};
		el.textContent = labels[state];
		el.className = `st-review-save-state${state === "idle" ? "" : ` is-${state}`}`;
		el.disabled = state !== "error";
	}

	private resizePreview(preview: HTMLTextAreaElement): void {
		this.pendingPreviewResize.delete(preview);
		// 支持 CSS 自动高度时跳过 scrollHeight 测量；逐行强制重排会明显延迟弹窗首帧。
		if (this.previewCssSizing) return;
		preview.style.height = "auto";
		const maxHeight = this.modalEl.classList.contains("is-keyboard-open") ? 120 : 160;
		const contentHeight = preview.scrollHeight;
		preview.style.height = `${Math.min(contentHeight, maxHeight)}px`;
		preview.style.overflowY = contentHeight > maxHeight ? "auto" : "hidden";
	}

	/** 初始渲染只在下一帧统一测量，避免逐行强制重排阻塞弹窗出现。 */
	private schedulePreviewResize(preview: HTMLTextAreaElement): void {
		if (this.previewCssSizing) return;
		this.pendingPreviewResize.add(preview);
		if (this.previewResizeFrame !== null) return;
		this.previewResizeFrame = window.requestAnimationFrame(() => {
			this.previewResizeFrame = null;
			for (const item of this.pendingPreviewResize) {
				if (item.isConnected) this.resizePreview(item);
			}
			this.pendingPreviewResize.clear();
		});
	}

	/** 编辑停顿后自动保存，避免必须点击别处失焦才写入缓存。 */
	private scheduleAutoSave(item: ReviewString, preview: HTMLTextAreaElement): void {
		this.clearAutoSave(item.text);
		const timer = window.setTimeout(() => {
			this.autoSaveTimers.delete(item.text);
			if (this.closing || item.skipped) return;
			void this.saveEditedTranslation(item, preview, false, true);
		}, 1200);
		this.autoSaveTimers.set(item.text, timer);
	}

	private clearAutoSave(text: string): void {
		const timer = this.autoSaveTimers.get(text);
		if (timer !== undefined) window.clearTimeout(timer);
		this.autoSaveTimers.delete(text);
	}

	/** 页脚「保存」：把所有编辑框里的改动集中写入缓存文件。 */
	private async saveAllEdits(): Promise<void> {
		const lang = this.plugin.getTargetLang();
		let saved = 0;
		let changed = false;
		for (const item of this.items) {
			if (item.skipped) continue;
			const preview = this.previews.get(item.text);
			if (!preview) continue;
			this.clearAutoSave(item.text);
			const next = preview.value.trim();
			const previous = this.plugin.cache.get(item.text, lang, this.owner) ?? "";
			if (next === previous) continue;
			if (!next) {
				preview.value = previous;
				this.resizePreview(preview);
				continue;
			}
			this.plugin.cache.set(item.text, lang, next, this.owner);
			item.cached = next;
			this.plugin.applyEditedTranslation(item.text, lang, this.owner);
			this.refreshRowState(item);
			this.setSaveState(item.text, "saved");
			const box = this.boxes.get(item.text);
			if (box) box.checked = false;
			saved += 1;
			changed = true;
		}
		if (!(await this.plugin.cache.flush())) {
			new Notice("保存失败：本地缓存写入失败");
			return;
		}
		if (changed) this.applyFilters();
		new Notice(saved > 0 ? `已保存 ${saved} 条译文` : "译文已保存");
	}

	private async saveEditedTranslation(
		item: ReviewString,
		preview: HTMLTextAreaElement,
		force = false,
		auto = false
	): Promise<void> {
		if (item.skipped) return;
		const key = item.text;
		const lang = this.plugin.getTargetLang();
		const previous = this.plugin.cache.get(key, lang, this.owner) ?? "";
		const next = preview.value.trim();
		if (!force && next === previous) {
			this.setSaveState(key, "idle");
			return;
		}
		if (!next) {
			preview.value = previous;
			this.resizePreview(preview);
			this.setSaveState(key, "idle");
			new Notice("译文不能为空，已恢复原内容");
			return;
		}

		const version = (this.saveVersions.get(key) ?? 0) + 1;
		this.saveVersions.set(key, version);
		this.setSaveState(key, "saving");
		try {
			this.plugin.cache.set(key, lang, next, this.owner);
			if (!(await this.plugin.cache.flush())) throw new Error("本地缓存写入失败");
			// 保存期间再次输入时，不让旧结果覆盖新编辑内容或状态。
			if (this.saveVersions.get(key) !== version) return;
			item.cached = next;
			this.plugin.applyEditedTranslation(key, lang, this.owner);
			const box = this.boxes.get(key);
			if (box) box.checked = false;
			this.refreshRowState(item);
			this.setSaveState(key, "saved");
			// 自动保存时不立即重跑筛选，避免正在输入时整行被筛走。
			if (auto) this.updateProgress();
			else this.applyFilters();
		} catch (error) {
			if (this.saveVersions.get(key) !== version) return;
			console.error("[settings-page-translator] 保存人工译文失败", error);
			this.setSaveState(key, "error");
		}
	}

	private toggleSkip(item: ReviewString): void {
		const newSkipped = !item.skipped;
		this.plugin.setSkipped(item.text, newSkipped, this.owner);
		item.skipped = newSkipped;
		this.setSaveState(item.text, "idle");
		this.refreshRowState(item);
		// 忽略后取消勾选，避免被批量翻译。
		const box = this.boxes.get(item.text);
		if (box && newSkipped) box.checked = false;
		this.applyFilters();
	}

	private matchesCurrentFilters(item: ReviewString): boolean {
		const statusMatches =
			this.filter === "skipped" ? !!item.skipped :
			this.filter === "cached" ? !item.skipped && !!item.cached :
			this.filter === "untranslated" ? !item.skipped && !item.cached :
			!item.skipped;
		if (!statusMatches) return false;
		if (!this.query) return true;
		return `${item.text}\n${item.cached ?? ""}`
			.toLocaleLowerCase()
			.includes(this.query);
	}

	private applyFilters(): void {
		const counts = this.stats();
		if (this.filterSelect) {
			for (const option of Array.from(this.filterSelect.options)) {
				const value = option.value as ReviewFilter;
				const label = FILTERS.find((entry) => entry.value === value)?.label ?? option.textContent;
				option.textContent = `${label}（${counts[value]}）`;
			}
			this.filterSelect.value = this.filter;
		}

		let visible = 0;
		for (const item of this.items) {
			const show = this.matchesCurrentFilters(item);
			this.rows.get(item.text)?.classList.toggle("is-filtered-out", !show);
			if (show) {
				visible += 1;
			} else {
				const box = this.boxes.get(item.text);
				if (box) box.checked = false;
			}
		}
		if (this.emptyEl) this.emptyEl.style.display = visible === 0 ? "block" : "none";
		this.updateCount();
	}

	private setAll(checked: boolean): void {
		for (const item of this.items) {
			if (!this.matchesCurrentFilters(item)) continue;
			const box = this.boxes.get(item.text);
			if (!box) continue;
			box.checked = checked && !item.skipped;
		}
		this.updateCount();
	}

	private updateCount(): void {
		const selectedItems = this.items.filter(
			(item) => this.boxes.get(item.text)?.checked
		);
		const selected = selectedItems.length;
		if (this.countEl) this.countEl.textContent = `已选 ${selected} 条`;
		if (this.translateButton) {
			this.translateButton.disabled = this.translating || this.renderingRows || selected === 0;
		}
		if (this.retranslateButton) {
			const hasCached = selectedItems.some((item) => !item.skipped && !!item.cached);
			this.retranslateButton.disabled = this.translating || this.renderingRows || !hasCached;
		}
		if (this.saveButton) {
			this.saveButton.disabled = this.translating || this.renderingRows;
		}
		this.updateMaster();
		this.updateProgress();
	}

	/** 底部进度条：展示当前清单的已译比例；批量翻译时改为显示本轮进度。 */
	private updateProgress(): void {
		const counts = this.stats();
		const total = counts.all;
		let percent = total > 0 ? Math.round((counts.cached / total) * 100) : 0;
		let text = `已译 ${counts.cached} / ${total}（${percent}%）`;
		if (counts.skipped > 0) text += ` · 已忽略 ${counts.skipped}`;
		if (this.translating && this.translateProgress) {
			const { done, total: batchTotal } = this.translateProgress;
			const batchPercent = batchTotal > 0
				? Math.min(100, Math.round((done / batchTotal) * 100))
				: 0;
			text = `正在翻译 ${done} / ${batchTotal}（${batchPercent}%）`;
			percent = batchPercent;
		}
		if (this.progressTextEl) this.progressTextEl.textContent = text;
		if (this.progressFillEl) this.progressFillEl.style.width = `${percent}%`;
	}

	private updateMaster(): void {
		const box = this.masterBox;
		if (!box) return;
		const selectable = this.items.filter(
			(item) => !item.skipped && this.matchesCurrentFilters(item)
		);
		const selected = selectable.filter((item) => this.boxes.get(item.text)?.checked).length;
		box.checked = selectable.length > 0 && selected === selectable.length;
		box.indeterminate = selected > 0 && selected < selectable.length;
		box.disabled = this.translating || this.renderingRows || selectable.length === 0;
	}

	private setTranslating(on: boolean): void {
		this.translating = on;
		this.modalEl.classList.toggle("is-translating", on);
		if (this.stopButton) {
			this.stopButton.disabled = false;
			this.stopButton.textContent = "停止";
		}
		this.updateCount();
	}

	private requestStop(): void {
		if (!this.cancelToken) return;
		this.cancelToken.cancelled = true;
		// 让在途请求立即结束等待，不必等接口返回。
		this.plugin.cancelScan();
		if (this.stopButton) {
			this.stopButton.disabled = true;
			this.stopButton.textContent = "停止中…";
		}
	}

	private async translateSelected(force = false): Promise<void> {
		if (this.translating) return;
		const selectedItems = this.items.filter(
			(item) => this.matchesCurrentFilters(item) && this.boxes.get(item.text)?.checked && !item.skipped
		);
		const eligibleItems = selectedItems.filter(
			(item) => (item.text.match(/\p{L}/gu)?.length ?? 0) >= 3
		);
		const shortCount = selectedItems.length - eligibleItems.length;
		if (shortCount > 0) {
			new Notice(`已跳过 ${shortCount} 条一到两个字符的条目`);
		}
		const texts = eligibleItems.map((item) => item.text);
		if (texts.length === 0) return;

		const token = { cancelled: false };
		this.cancelToken = token;
		this.translateProgress = { done: 0, total: texts.length };
		this.setTranslating(true);

		try {
			const result = await this.plugin.translateForReview(
				texts,
				token,
				force,
				(done, total) => {
					this.translateProgress = { done, total };
					this.updateProgress();
				}
			);
			const lang = this.plugin.getTargetLang();
			for (const item of eligibleItems) {
				const translated = this.plugin.cache.get(item.text, lang, this.owner);
				if (!translated) continue;
				item.cached = translated;
				// 正在编辑的输入框不被批量结果覆盖。
				if (this.activePreview !== this.previews.get(item.text)) {
					this.refreshRowState(item);
				}
				this.setSaveState(item.text, "saved");
				const box = this.boxes.get(item.text);
				if (box) box.checked = false;
			}
			new Notice(
				result.cancelled
					? `已中断翻译，完成 ${result.done} 条`
					: `${force ? "已重译" : "已翻译"} ${result.done} 条`
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			new Notice(`翻译失败：${message}`);
		} finally {
			this.cancelToken = null;
			this.translateProgress = null;
			this.setTranslating(false);
			this.applyFilters();
		}
	}
}
