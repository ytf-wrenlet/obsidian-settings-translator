/**
 * 单元测试里的 obsidian 模块替身。
 * 只覆盖被测模块在导入阶段用到的符号，测试不会真正操作 Obsidian 或网络。
 */
export class App {}

export class Modal {
	app: unknown;
	constructor(app?: unknown) {
		this.app = app;
	}
}

export class Notice {
	message: string | undefined;
	constructor(message?: string) {
		this.message = message;
	}
}

export class PluginSettingTab {
	app: unknown;
	plugin: unknown;
	containerEl = {} as HTMLElement;
	constructor(app?: unknown, plugin?: unknown) {
		this.app = app;
		this.plugin = plugin;
	}
	display(): void {
		/* noop */
	}
}

export class SearchComponent {}

export class Setting {}

export class ToggleComponent {}

export function setIcon(): void {
	/* noop */
}

export class Plugin {
	app: unknown;
	manifest: unknown;
	constructor(app?: unknown, manifest?: unknown) {
		this.app = app;
		this.manifest = manifest;
	}
}

export class Menu {
	addItem(): this { return this; }
	addSeparator(): this { return this; }
	showAtPosition(): void { /* noop */ }
}

export const Platform = { isMobile: false };

export function debounce<T extends (...args: never[]) => unknown>(fn: T): T {
	return fn;
}

export async function requestUrl(): Promise<never> {
	throw new Error("测试环境不发起网络请求");
}
