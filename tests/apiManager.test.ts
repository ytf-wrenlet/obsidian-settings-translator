// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();

	class MockModal {
		app: unknown;
		containerEl: HTMLElement;
		modalEl: HTMLElement;
		titleEl: HTMLElement;
		contentEl: HTMLElement;
		constructor(app: unknown) {
			this.app = app;
			this.containerEl = document.createElement("div");
			this.containerEl.className = "modal-container";
			this.modalEl = document.createElement("div");
			this.modalEl.className = "modal";
			this.titleEl = document.createElement("div");
			this.titleEl.className = "modal-title";
			this.contentEl = document.createElement("div");
			this.contentEl.className = "modal-content";
			this.modalEl.appendChild(this.titleEl);
			this.modalEl.appendChild(this.contentEl);
			this.containerEl.appendChild(this.modalEl);
		}
		open(): void {
			document.body.appendChild(this.containerEl);
			this.onOpen();
		}
		close(): void {
			this.onClose();
			this.containerEl.remove();
		}
		onOpen(): void {
			/* 子类实现 */
		}
		onClose(): void {
			/* 子类实现 */
		}
	}

	class MockNotice {
		static messages: string[] = [];
		constructor(message?: string) {
			MockNotice.messages.push(String(message ?? ""));
		}
	}

	class MockButton {
		buttonEl: HTMLButtonElement;
		constructor(container: HTMLElement) {
			this.buttonEl = document.createElement("button");
			container.appendChild(this.buttonEl);
		}
		setButtonText(text: string): this {
			this.buttonEl.textContent = text;
			return this;
		}
		setCta(): this {
			this.buttonEl.classList.add("mod-cta");
			return this;
		}
		setDisabled(disabled: boolean): this {
			this.buttonEl.disabled = disabled;
			return this;
		}
		setIcon(): this {
			return this;
		}
		setTooltip(): this {
			return this;
		}
		onClick(cb: () => unknown): this {
			this.buttonEl.addEventListener("click", () => void cb());
			return this;
		}
	}

	class MockDropdown {
		selectEl: HTMLSelectElement;
		constructor(container: HTMLElement) {
			this.selectEl = document.createElement("select");
			container.appendChild(this.selectEl);
		}
		addOption(value: string, display: string): this {
			const option = document.createElement("option");
			option.value = value;
			option.textContent = display;
			this.selectEl.appendChild(option);
			return this;
		}
		getValue(): string {
			return this.selectEl.value;
		}
		setValue(value: string): this {
			this.selectEl.value = value;
			return this;
		}
		onChange(): this {
			return this;
		}
	}

	class MockText {
		inputEl: HTMLInputElement;
		constructor(container: HTMLElement) {
			this.inputEl = document.createElement("input");
			container.appendChild(this.inputEl);
		}
		setPlaceholder(text: string): this {
			this.inputEl.placeholder = text;
			return this;
		}
		setValue(value: string): this {
			this.inputEl.value = value;
			return this;
		}
		onChange(): this {
			return this;
		}
	}

	class MockTextArea {
		inputEl: HTMLTextAreaElement;
		constructor(container: HTMLElement) {
			this.inputEl = document.createElement("textarea");
			container.appendChild(this.inputEl);
		}
		setPlaceholder(text: string): this {
			this.inputEl.placeholder = text;
			return this;
		}
		setValue(value: string): this {
			this.inputEl.value = value;
			return this;
		}
		onChange(): this {
			return this;
		}
	}

	class MockExtraButton extends MockButton {
		extraButtonEl: HTMLButtonElement;
		constructor(container: HTMLElement) {
			super(container);
			this.extraButtonEl = this.buttonEl;
		}
	}

	class MockToggle {
		constructor(container: HTMLElement) {
			container.appendChild(document.createElement("input"));
		}
		setValue(): this {
			return this;
		}
		onChange(): this {
			return this;
		}
	}

	class MockSetting {
		settingEl: HTMLElement;
		infoEl: HTMLElement;
		nameEl: HTMLElement;
		descEl: HTMLElement;
		controlEl: HTMLElement;
		constructor(container: HTMLElement) {
			this.settingEl = document.createElement("div");
			this.settingEl.className = "setting-item";
			this.infoEl = document.createElement("div");
			this.infoEl.className = "setting-item-info";
			this.nameEl = document.createElement("div");
			this.nameEl.className = "setting-item-name";
			this.descEl = document.createElement("div");
			this.descEl.className = "setting-item-description";
			this.controlEl = document.createElement("div");
			this.controlEl.className = "setting-item-control";
			this.infoEl.appendChild(this.nameEl);
			this.infoEl.appendChild(this.descEl);
			this.settingEl.appendChild(this.infoEl);
			this.settingEl.appendChild(this.controlEl);
			container.appendChild(this.settingEl);
		}
		setName(name: string): this {
			this.nameEl.textContent = name;
			return this;
		}
		setDesc(desc: string): this {
			this.descEl.textContent = desc;
			return this;
		}
		setClass(cls: string): this {
			for (const name of cls.split(/\s+/)) if (name) this.settingEl.classList.add(name);
			return this;
		}
		addDropdown(cb: (component: MockDropdown) => unknown): this {
			cb(new MockDropdown(this.controlEl));
			return this;
		}
		addButton(cb: (component: MockButton) => unknown): this {
			cb(new MockButton(this.controlEl));
			return this;
		}
		addText(cb: (component: MockText) => unknown): this {
			cb(new MockText(this.controlEl));
			return this;
		}
		addTextArea(cb: (component: MockTextArea) => unknown): this {
			cb(new MockTextArea(this.controlEl));
			return this;
		}
		addExtraButton(cb: (component: MockExtraButton) => unknown): this {
			cb(new MockExtraButton(this.controlEl));
			return this;
		}
		addToggle(cb: (component: MockToggle) => unknown): this {
			cb(new MockToggle(this.controlEl));
			return this;
		}
	}

	return {
		...actual,
		Modal: MockModal,
		Notice: MockNotice,
		Setting: MockSetting,
		ToggleComponent: MockToggle,
		DropdownComponent: MockDropdown,
		ButtonComponent: MockButton,
	};
});

function installDomHelpers(): void {
	const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
	if (typeof proto.empty === "function") return;
	proto.empty = function (this: HTMLElement) {
		this.replaceChildren();
	};
	proto.addClass = function (this: HTMLElement, ...classes: string[]) {
		for (const name of classes.join(" ").split(/\s+/)) if (name) this.classList.add(name);
	};
	proto.removeClass = function (this: HTMLElement, ...classes: string[]) {
		for (const name of classes.join(" ").split(/\s+/)) if (name) this.classList.remove(name);
	};
	proto.setText = function (this: HTMLElement, text: string) {
		this.textContent = text;
	};
	proto.createEl = function (
		this: HTMLElement,
		tag: string,
		opts?: string | Record<string, unknown>
	) {
		const el = document.createElement(tag);
		if (typeof opts === "string") {
			el.className = opts;
		} else if (opts) {
			const cls = opts.cls ?? opts.class;
			if (typeof cls === "string") {
				for (const name of cls.split(/\s+/)) if (name) el.classList.add(name);
			}
			if (opts.text !== undefined) el.textContent = String(opts.text);
			if (opts.attr && typeof opts.attr === "object") {
				for (const [key, value] of Object.entries(opts.attr as Record<string, unknown>)) {
					el.setAttribute(key, String(value));
				}
			}
			if (typeof opts.type === "string") (el as HTMLElement & { type: string }).type = opts.type;
			if (opts.value !== undefined && "value" in el) {
				(el as HTMLElement & { value: string }).value = String(opts.value);
			}
			if (typeof opts.placeholder === "string") {
				(el as HTMLElement & { placeholder: string }).placeholder = opts.placeholder;
			}
		}
		this.appendChild(el);
		return el;
	};
	proto.createDiv = function (this: HTMLElement, opts?: unknown) {
		return (this as unknown as { createEl: (tag: string, o?: unknown) => HTMLElement }).createEl(
			"div",
			opts
		);
	};
	proto.createSpan = function (this: HTMLElement, opts?: unknown) {
		return (this as unknown as { createEl: (tag: string, o?: unknown) => HTMLElement }).createEl(
			"span",
			opts
		);
	};
}

type ApiManagerModalCtor = new (app: unknown, plugin: unknown) => {
	open(): void;
	close(): void;
};

let ApiManagerModalClass: ApiManagerModalCtor;

function makePlugin() {
	return {
		settings: {
			apis: [] as Array<Record<string, unknown>>,
			activeApiId: null as string | null,
			apiCardExpanded: {} as Record<string, boolean>,
			libreEndpoint: "https://translate.terraprint.co",
		},
		saveSettings: vi.fn().mockResolvedValue(undefined),
		getSecret: () => "",
		setSecret: () => undefined,
		getApiKey: () => "",
		setApiKey: () => undefined,
		captureApiSecretIds: () => new Map<string, string>(),
		reconcileApiSecretIds: () => undefined,
		getActiveServiceLabel: () => "MyMemory",
		getTargetLang: () => "简体中文",
		getApiConfig: () => ({}),
	};
}

beforeAll(async () => {
	installDomHelpers();
	const { ApiManagerModal } = await import("../src/settings");
	ApiManagerModalClass = ApiManagerModal as unknown as ApiManagerModalCtor;
});

beforeEach(async () => {
	document.body.replaceChildren();
	const { Notice } = await import("obsidian");
	(Notice as unknown as { messages: string[] }).messages = [];
});

afterEach(() => {
	document.body.replaceChildren();
});

function clickAdd(container: HTMLElement): void {
	const button = container.querySelector<HTMLButtonElement>(".st-api-add button");
	expect(button).not.toBeNull();
	button!.click();
}

describe("ApiManagerModal 添加接口", () => {
	it("按钮可用且默认不选中任何预设，点击添加会提示选择预设", async () => {
		const plugin = makePlugin();
		const modal = new ApiManagerModalClass({}, plugin);
		modal.open();
		const button = document.querySelector<HTMLButtonElement>(".st-api-add button");
		expect(button?.disabled).toBe(false);
		clickAdd(document.body);
		const { Notice } = await import("obsidian");
		expect((Notice as unknown as { messages: string[] }).messages).toContain(
			"请先选择预设或「空白接口」"
		);
		expect(plugin.settings.apis).toHaveLength(0);
		expect(plugin.saveSettings).not.toHaveBeenCalled();
	});

	it("选择预设后点击添加会保存并在列表中显示新卡片", async () => {
		const plugin = makePlugin();
		const modal = new ApiManagerModalClass({}, plugin);
		modal.open();
		const select = document.querySelector<HTMLSelectElement>(".st-api-add select");
		expect(select).not.toBeNull();
		expect(Array.from(select!.options).map((option) => option.value)).toContain("OpenAI");
		select!.value = "OpenAI";
		clickAdd(document.body);
		await vi.waitFor(() => expect(plugin.settings.apis).toHaveLength(1));
		const entry = plugin.settings.apis[0];
		expect(entry.name).toBe("OpenAI");
		expect(entry.baseUrl).toBe("https://api.openai.com/v1");
		expect(entry.model).toBe("gpt-4o-mini");
		expect(plugin.settings.activeApiId).toBe(entry.id);
		expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
		expect(plugin.settings.apiCardExpanded[entry.id as string]).toBe(true);
		const { Notice } = await import("obsidian");
		expect((Notice as unknown as { messages: string[] }).messages.some((m) => m.includes("已添加"))).toBe(true);
		await vi.waitFor(() => {
			const names = Array.from(document.querySelectorAll(".st-api-custom-list .st-api-card-name")).map(
				(el) => el.textContent
			);
			expect(names).toContain("OpenAI");
		});
	});

	it("选择空白接口会生成可编辑的默认项", async () => {
		const plugin = makePlugin();
		const modal = new ApiManagerModalClass({}, plugin);
		modal.open();
		const select = document.querySelector<HTMLSelectElement>(".st-api-add select");
		select!.value = "__blank__";
		clickAdd(document.body);
		await vi.waitFor(() => expect(plugin.settings.apis).toHaveLength(1));
		expect(plugin.settings.apis[0].name).toBe("未命名接口");
	});

	it("保存失败时回滚新增项并提示失败", async () => {
		const plugin = makePlugin();
		plugin.saveSettings.mockRejectedValueOnce(new Error("磁盘只读"));
		const modal = new ApiManagerModalClass({}, plugin);
		modal.open();
		const select = document.querySelector<HTMLSelectElement>(".st-api-add select");
		select!.value = "OpenAI";
		clickAdd(document.body);
		const { Notice } = await import("obsidian");
		await vi.waitFor(() =>
			expect((Notice as unknown as { messages: string[] }).messages.some((m) => m.includes("添加接口失败"))).toBe(true)
		);
		expect(plugin.settings.apis).toHaveLength(0);
		expect(plugin.settings.activeApiId).toBeNull();
	});
});
