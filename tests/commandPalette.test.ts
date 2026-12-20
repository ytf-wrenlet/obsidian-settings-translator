// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import SettingsPageTranslator from "../src/main";
import { normalizeSettings } from "../src/settings";
import { TranslationCache } from "../src/cache";
import { translateTexts } from "../src/translator";

vi.mock("../src/translator", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/translator")>();
	return {
		...actual,
		translateTexts: vi.fn(async (texts: string[]) => ({
			provider: "ai",
			translations: texts.map((text) => {
				if (text === "Templater: Open Insert Template") return "Templater: 打开插入模板模态框";
				if (text === "to select") return "选择";
				return `译文：${text}`;
			}),
		})),
	};
});

function createMemoryAdapter() {
	const files: Record<string, string> = {};
	return {
		files,
		async exists(path: string): Promise<boolean> {
			return path in files || Object.keys(files).some((file) => file.startsWith(`${path}/`));
		},
		async mkdir(): Promise<void> {},
		async read(path: string): Promise<string> {
			if (!(path in files)) throw new Error(`missing ${path}`);
			return files[path];
		},
		async write(path: string, content: string): Promise<void> {
			files[path] = content;
		},
		async list(path: string): Promise<{ files: string[]; folders: string[] }> {
			return { files: Object.keys(files).filter((file) => file.startsWith(`${path}/`)), folders: [] };
		},
	};
}

function createPlugin(root: HTMLElement): any {
	const adapter = createMemoryAdapter();
	const secrets = new Map<string, string>();
	const plugin = Object.create(SettingsPageTranslator.prototype) as any;
	Object.assign(plugin, {
		settings: normalizeSettings({
			targetLang: "简体中文",
			enabled: true,
			autoTranslate: true,
			guideSeen: true,
		}),
		app: {
			setting: {},
			plugins: {
				manifests: {
					quickadd: { name: "QuickAdd" },
					templater: { name: "Templater" },
				},
			},
			commands: {
				commands: {
					"app:open-settings": { id: "app:open-settings", name: "Open settings" },
					"templater:insert-template": {
						id: "templater:insert-template",
						name: "Open Insert Template modal",
					},
				},
			},
			vault: { configDir: ".obsidian", adapter },
			secretStorage: {
				getSecret: (id: string) => secrets.get(id) ?? null,
				setSecret: (id: string, value: string) => {
					secrets.set(id, value);
				},
			},
		},
		modalEl: root,
		handledTextByNode: new WeakMap(),
		originalByNode: new WeakMap(),
		pluginMetadata: new Set<string>(),
		activeLang: "",
		inFlight: new Set<string>(),
		failureCounts: new Map(),
		contextIdCache: new WeakMap(),
		userContentCache: null,
		commandLabelCache: null,
		scheduleScan: () => undefined,
	});
	plugin.cache = new TranslationCache(plugin);
	return { plugin, adapter };
}

const commandPaletteHtml = `
	<div class="modal-container" id="palette-container">
		<div class="prompt" id="palette">
			<div class="prompt-input-container">
				<input class="prompt-input" placeholder="Type a command...">
			</div>
			<div class="prompt-results">
				<div class="suggestion-item">
					<div class="suggestion-content">
						<div class="suggestion-prefix">Templater</div>
						<div class="suggestion-title">Open <span class="suggestion-highlight">Insert</span> Template</div>
					</div>
				</div>
			</div>
			<div class="prompt-instructions">
				<div class="prompt-instruction">
					<span class="prompt-instruction-command">↵</span>to select
				</div>
			</div>
		</div>
	</div>
`;

let root: HTMLElement;
const rect = {
	width: 100,
	height: 100,
	top: 0,
	left: 0,
	bottom: 100,
	right: 100,
	x: 0,
	y: 0,
	toJSON: () => ({}),
} as DOMRect;

beforeEach(() => {
	document.body.innerHTML = '<div class="modal-container" id="root"></div>';
	root = document.querySelector<HTMLElement>("#root")!;
	vi.mocked(translateTexts).mockClear();
});

describe("命令面板翻译", () => {
	it("识别命令面板、排除快速切换器，并作为全局内容翻译", () => {
		document.body.innerHTML = `
			<div class="modal-container" id="settings">
				<div class="modal mod-settings"><div class="vertical-tab-content">QuickAdd settings</div></div>
			</div>
			${commandPaletteHtml}
		`;
		const rectsSpy = vi
			.spyOn(HTMLElement.prototype, "getClientRects")
			.mockReturnValue([rect] as unknown as DOMRectList);
		try {
			const palette = document.querySelector<HTMLElement>("#palette")!;
			const { plugin } = createPlugin(palette);
			plugin.app.setting = { lastTabId: "quickadd" };

			expect(plugin.isCommandPalettePrompt(palette)).toBe(true);
			expect(plugin.resolveRoot()).toBe(palette);
			expect(plugin.isThirdPartyRoot(palette)).toBe(true);
			// 命令面板不继承背后设置页的插件归属，使用全局规则与 _global 缓存。
			expect(plugin.getContextPluginId(palette)).toBeNull();

			// 本地化占位符不含 command 时，也能靠命令标题匹配识别；快速切换器仍被排除。
			const localized = document.createElement("div");
			localized.className = "prompt";
			localized.innerHTML = `
				<input class="prompt-input" placeholder="输入内容…">
				<div class="prompt-results">
					<div class="suggestion-title">Open settings</div>
				</div>
			`;
			document.body.appendChild(localized);
			expect(plugin.isCommandPalettePrompt(localized)).toBe(true);

			localized.remove();
			const quickSwitcher = document.createElement("div");
			quickSwitcher.className = "prompt";
			quickSwitcher.innerHTML = `
				<input class="prompt-input" placeholder="Type to create a new note...">
				<div class="prompt-results">
					<div class="suggestion-title">Daily Notes</div>
				</div>
			`;
			document.body.appendChild(quickSwitcher);
			expect(plugin.isCommandPalettePrompt(quickSwitcher)).toBe(false);
			expect(plugin.resolveRoot()).toBeNull();
		} finally {
			rectsSpy.mockRestore();
		}
	});

	it("自动翻译命令名称与快捷键提示，关闭翻译后恢复原文", async () => {
		document.body.innerHTML = commandPaletteHtml;
		const palette = document.querySelector<HTMLElement>("#palette")!;
		const { plugin, adapter } = createPlugin(palette);
		plugin.refreshPluginMetadata();
		const rectsSpy = vi
			.spyOn(HTMLElement.prototype, "getClientRects")
			.mockReturnValue([rect] as unknown as DOMRectList);
		try {
			await plugin.scan(false);
			expect(vi.mocked(translateTexts)).toHaveBeenCalledTimes(1);
			const requested = vi.mocked(translateTexts).mock.calls[0][0];
			// 命令面板按完整命令标签缓存，与快捷键设置页的译文共用同一条记录。
			expect(requested).toContain("Templater: Open Insert Template");
			expect(requested).toContain("to select");
			// 插件名前缀节点保持原样，只改写命令标题。
			expect(palette.querySelector(".suggestion-prefix")?.textContent).toBe("Templater");
			expect(palette.querySelector(".suggestion-title")?.textContent?.trim()).toBe(
				"打开插入模板模态框"
			);
			expect(palette.querySelector(".prompt-instruction")?.textContent).toContain("选择");
			// 命令面板译文写入全局缓存，不写入背后插件目录；键保持完整命令标签。
			const cacheFile = JSON.parse(adapter.files[".obsidian/settings-page-translator-cache/_global@简体中文.json"]);
			expect(cacheFile.entries["Templater: Open Insert Template"]).toBe(
				"Templater: 打开插入模板模态框"
			);

			plugin.settings.enabled = false;
			plugin.settings.autoTranslate = false;
			await plugin.scan(false);
			expect(palette.querySelector(".suggestion-title")?.textContent?.replace(/\s+/g, " ").trim()).toBe(
				"Open Insert Template"
			);
			expect(palette.querySelector(".suggestion-highlight")?.textContent).toBe("Insert");
			expect(palette.querySelector(".suggestion-prefix")?.textContent).toBe("Templater");
			expect(palette.querySelector(".prompt-instruction")?.textContent).toContain("to select");
		} finally {
			rectsSpy.mockRestore();
		}
	});

	it("快捷键设置页缓存的命令译文会回填到命令面板，关闭后恢复且保留高亮分段", async () => {
		document.body.innerHTML = `
			<div class="modal-container" id="palette-container">
				<div class="prompt" id="palette">
					<input class="prompt-input" placeholder="输入内容…">
					<div class="prompt-results">
						<div class="suggestion-item">
							<div class="suggestion-prefix">Templater:</div>
							<div class="suggestion-title">Open <span class="suggestion-highlight">insert</span> template modal</div>
						</div>
					</div>
				</div>
			</div>
		`;
		const palette = document.querySelector<HTMLElement>("#palette")!;
		const { plugin } = createPlugin(palette);
		// 模拟快捷键设置页「选译」写入的全局缓存：完整标签带插件名前缀。
		plugin.cache.set(
			"Templater: Open insert template modal",
			"简体中文",
			"Templater: 打开插入模板模态框",
			null
		);
		const rectsSpy = vi
			.spyOn(HTMLElement.prototype, "getClientRects")
			.mockReturnValue([rect] as unknown as DOMRectList);
		try {
			// 即使命令清单不可用，也能凭插件名前缀识别命令面板。
			plugin.app.commands = {};
			expect(plugin.isCommandPalettePrompt(palette)).toBe(true);
			await plugin.scan(false, false);
			expect(vi.mocked(translateTexts)).not.toHaveBeenCalled();
			expect(palette.querySelector(".suggestion-prefix")?.textContent).toBe("Templater:");
			expect(palette.querySelector(".suggestion-title")?.textContent?.trim()).toBe(
				"打开插入模板模态框"
			);

			plugin.settings.enabled = false;
			plugin.settings.autoTranslate = false;
			await plugin.scan(false, false);
			expect(palette.querySelector(".suggestion-title")?.textContent?.replace(/\s+/g, " ").trim()).toBe(
				"Open insert template modal"
			);
			expect(palette.querySelector(".suggestion-highlight")?.textContent).toBe("insert");
			expect(palette.querySelector(".suggestion-prefix")?.textContent).toBe("Templater:");
		} finally {
			rectsSpy.mockRestore();
		}
	});

	it("恢复原文后再次开启翻译，带高亮分段的命令仍能重新翻译", async () => {
		document.body.innerHTML = `
			<div class="modal-container" id="palette-container">
				<div class="prompt" id="palette">
					<input class="prompt-input" placeholder="输入内容…">
					<div class="prompt-results">
						<div class="suggestion-item">
							<div class="suggestion-prefix">Templater:</div>
							<div class="suggestion-title">Open <span class="suggestion-highlight">insert</span> template modal</div>
						</div>
					</div>
				</div>
			</div>
		`;
		const palette = document.querySelector<HTMLElement>("#palette")!;
		const { plugin } = createPlugin(palette);
		const rectsSpy = vi
			.spyOn(HTMLElement.prototype, "getClientRects")
			.mockReturnValue([rect] as unknown as DOMRectList);
		try {
			await plugin.scan(false);
			expect(palette.querySelector(".suggestion-title")?.textContent?.trim()).toBe("译文：Templater: Open insert template modal");
			plugin.settings.enabled = false;
			plugin.settings.autoTranslate = false;
			await plugin.scan(false);
			expect(palette.querySelector(".suggestion-title")?.textContent?.replace(/\s+/g, " ").trim()).toBe(
				"Open insert template modal"
			);
			// 重新开启后应再次采集并回填，而不是因原节点记录仍在而跳过。
			plugin.settings.enabled = true;
			plugin.settings.autoTranslate = false;
			await plugin.scan(false, false);
			expect(palette.querySelector(".suggestion-title")?.textContent?.trim()).toBe("译文：Templater: Open insert template modal");
		} finally {
			rectsSpy.mockRestore();
		}
	});

	it("选译按完整命令标签列出命令面板条目，编辑译文后回填标题", async () => {
		document.body.innerHTML = commandPaletteHtml;
		const palette = document.querySelector<HTMLElement>("#palette")!;
		const { plugin } = createPlugin(palette);
		const items = await plugin.collectPageStrings();
		const texts = (items ?? []).map((item: { text: string }) => item.text);
		expect(texts).toContain("Templater: Open Insert Template");
		expect(texts).not.toContain("Templater");
		expect(texts).not.toContain("Open Insert Template");

		plugin.cache.set("Templater: Open Insert Template", "简体中文", "打开插入模板模态框", null);
		plugin.applyEditedTranslation("Templater: Open Insert Template", "简体中文", null);
		expect(palette.querySelector(".suggestion-title")?.textContent?.trim()).toBe("打开插入模板模态框");
		expect(palette.querySelector(".suggestion-prefix")?.textContent).toBe("Templater");
	});
});
