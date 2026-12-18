import { App, Modal, Notice, PluginSettingTab, SearchComponent, Setting, ToggleComponent, setIcon } from "obsidian";
import type SettingsPageTranslator from "./main";
import { CACHE_MAX_ENTRIES, CACHE_TTL_DAYS } from "./cache";
import { FREE_PROVIDER_IDS, translateTexts } from "./translator";

/* ---------- 类型 ---------- */

export type FabSize = "small" | "medium" | "large";
export type BuiltinStyleId = "accent" | "glass" | "outline";

export interface ApiEntry {
	id: string;
	name: string;
	baseUrl: string;
	apiKey: string;
	model: string;
	extraPrompt: string;
}

export interface PluginProfile {
	/** 未设置时跟随全局开关。 */
	enabled?: boolean;
	/** 未设置时跟随全局「自动翻译」；可只让部分插件自动联网翻译。 */
	autoTranslate?: boolean;
	/** 仅对当前插件生效的忽略原文。 */
	skip: string[];
	/** 仅对当前插件生效的额外排除正则（在全局规则之外叠加）。 */
	excludePatterns?: string[];
}

export interface PluginSettings {
	/** 替换翻译内容：把缓存译文应用到界面，不发起网络请求。 */
	enabled: boolean;
	/** 自动翻译：发现未翻译文本时自动调用接口；平时可关闭，需要时再打开。 */
	autoTranslate: boolean;
	showInModalButton: boolean;
	fabSize: FabSize;
	fabOpacity: number;
	/** 悬浮球图标：文字或 emoji，留空使用「译」。 */
	fabIcon: string;
	/** 悬浮球背景图片地址；设置后替代文字图标。 */
	fabImage: string;
	/** 悬浮球主色（CSS 颜色值）；留空使用主题强调色渐变。 */
	fabColor: string;
	/** 外观完全交给 Style Settings，插件不再写入内联样式。 */
	fabUseStyleSettings: boolean;
	activeApiId: string | null;
	apis: ApiEntry[];
	activeStyleId: BuiltinStyleId;
	pluginProfiles: Record<string, PluginProfile>;
	/** 正则排除规则：命中后不显示在选译清单，也不自动翻译。 */
	excludePatterns: string[];
	/** 用户自己命名的区域选择器，这些内容不翻译。 */
	userContentSelectors: string[];
	/** 用户标记为「不翻译」的原文，保存到插件数据，更新插件后也不会丢失。 */
	ignoredStrings: string[];
	/** 译文目标语言；缓存按语言分别保存。 */
	targetLang: string;
	/** 术语表：每行「原文=译文」，用于固定插件名或专业术语。 */
	glossary: string;
	/** 自定义接口未填写 API Key 时也尝试调用（适合局域网/自建服务）。 */
	allowKeylessApi: boolean;
	/** LibreTranslate 服务器地址；公共实例可替换为自建地址。 */
	libreEndpoint: string;
	/** LibreTranslate 访问限制需要时填写。 */
	libreApiKey: string;
	/** DeepL Free 的 API Key。 */
	deeplApiKey: string;
	/** 是否已经看过首次使用说明。 */
	guideSeen: boolean;
	/** 已合并过的内置排除规则版本，用于升级时只补充一次。 */
	excludeRulesVersion?: number;
	/** 兼容迁移：旧字段已移入 apis，保留仅为向后加载 */
	baseUrl?: string;
	apiKey?: string;
	model?: string;
	extraPrompt?: string;
	/** 兼容迁移：旧版 fabStyles 数组已废弃 */
	fabStyles?: unknown;
}

/* ---------- 预设常量 ---------- */

const uid = () => Math.random().toString(36).slice(2, 10);

/** 目标语言的常用建议；也可以直接输入其他语言名称。 */
export const TARGET_LANGUAGES = [
	"简体中文",
	"繁體中文",
	"English",
	"日本語",
	"한국어",
];

/** 内置悬浮球样式（id 直接映射 styles.css 里的 st-fab--xxx class） */
export const BUILTIN_STYLES: { id: BuiltinStyleId; label: string }[] = [
	{ id: "accent", label: "强调色渐变（默认）" },
	{ id: "glass", label: "毛玻璃" },
	{ id: "outline", label: "描边" },
];

/** 悬浮球尺寸档位，label 附带具体像素值（移动端会自动放大） */
export const FAB_SIZES: { id: FabSize; label: string }[] = [
	{ id: "small", label: "小（42px）" },
	{ id: "medium", label: "中（52px）" },
	{ id: "large", label: "大（62px）" },
];

export const API_PRESETS: Array<Omit<ApiEntry, "id">> = [
	{
		name: "OpenAI",
		baseUrl: "https://api.openai.com/v1",
		apiKey: "",
		model: "gpt-4o-mini",
		extraPrompt: "",
	},
	{
		name: "DeepSeek",
		baseUrl: "https://api.deepseek.com/v1",
		apiKey: "",
		model: "deepseek-chat",
		extraPrompt: "",
	},
	{
		name: "阿里云 DashScope（通义）",
		baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
		apiKey: "",
		model: "qwen-plus",
		extraPrompt: "",
	},
	{
		name: "百度千帆",
		baseUrl: "https://qianfan.baidubce.com/v2",
		apiKey: "",
		model: "ernie-speed-8k",
		extraPrompt: "",
	},
	{
		name: "月之暗面 Kimi",
		baseUrl: "https://api.moonshot.cn/v1",
		apiKey: "",
		model: "moonshot-v1-8k",
		extraPrompt: "",
	},
	{
		name: "本地 Ollama",
		baseUrl: "http://localhost:11434/v1",
		apiKey: "",
		model: "llama3.1",
		extraPrompt: "",
	},
	{
		name: "Gemini（免费额度）",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
		apiKey: "",
		model: "gemini-2.5-flash",
		extraPrompt: "",
	},
	{
		name: "Groq（免费额度）",
		baseUrl: "https://api.groq.com/openai/v1",
		apiKey: "",
		model: "llama-3.3-70b-versatile",
		extraPrompt: "",
	},
	{
		name: "OpenRouter（免费模型）",
		baseUrl: "https://openrouter.ai/api/v1",
		apiKey: "",
		model: "meta-llama/llama-3.3-70b-instruct:free",
		extraPrompt: "",
	},
	{
		name: "硅基流动（免费模型）",
		baseUrl: "https://api.siliconflow.cn/v1",
		apiKey: "",
		model: "Qwen/Qwen2.5-7B-Instruct",
		extraPrompt: "",
	},
];

/** 1.7.0 起新增的专业名词排除规则，用于升级时一次性补入。 */
export const ADDITIONAL_EXCLUDE_PATTERNS = [
	"^(?:GPT(?:-\\d[\\w.]*)?|ChatGPT|Claude(?:\\s+\\d[\\w.]*)?|Gemini(?:\\s+\\d[\\w.]*)?|Llama(?:\\s*\\d[\\w.]*)?|DeepSeek[\\w.-]*|Qwen[\\w.-]*|Mistral[\\w.-]*|Grok[\\w.-]*|Ollama|OpenAI|Anthropic|Hugging\\s?Face|Whisper|Midjourney|Stable\\s+Diffusion|DALL[·-]?E|Perplexity|Copilot|Sora)$",
	"^[\\w-]+\\.(?:md|markdown|canvas|json|jsonl|ya?ml|toml|txt|csv|tsv|pdf|png|jpe?g|gif|svg|webp|avif|mp3|mp4|mov|wav|zip|7z|tar|gz|js|mjs|cjs|ts|tsx|jsx|css|scss|html?|xml|base|excalidraw)$",
	"^\\.[a-z][a-z0-9]{0,9}$",
	"^(?:API|SDK|URL|URI|HTTP|HTTPS|JSON|YAML|CSS|HTML|SVG|PDF|CSV|PNG|JPG|CLI|UI|UX|AI|LLM|RAG|MCP)$",
	"^(?:text|application|image|audio|video|font)/[\\w.+-]+$",
	"^\\{[^}]+\\}$",
	"^\\{\\{[\\s\\S]*\\}\\}$",
	"^(?:%[sd]|\\$\\{[^}]+\\})$",
	"^(?:Ctrl|Alt|Shift|Cmd|Meta|Option)(?:\\s*\\+\\s*(?:Ctrl|Alt|Shift|Cmd|Meta|Option|[A-Z0-9]))+$",
	"^(?:https?://\\S+|\\S+@\\S+\\.\\S+)$",
];

/** 默认不翻译的用户内容区域：用户创建的名称应保持原文。 */
export const DEFAULT_USER_CONTENT_SELECTORS = [
	".choiceListItemName",
	"[data-choice-id]",
];

/** 默认排除版本号、作者/版本标记、专业名词等元数据。 */
export const DEFAULT_EXCLUDE_PATTERNS = [
	"^v?\\d+(?:\\.\\d+){1,3}(?:[-+][\\w.-]+)?$",
	"^(?:version|ver\\.?|版本(?:号)?)\\s*[:：]?\\s*v?\\d+(?:\\.\\d+){1,3}(?:[-+][\\w.-]+)?$",
	"^(?:作者|author|by|written\\s+by|developed\\s+by)\\s*[:：]\\s*\\S.*$",
	"^v?\\d+(?:\\.\\d+){1,3}(?:[-+][\\w.-]+)?\\s*[，,·|;；]\\s*(?:作者|author|by)\\s*[:：]\\s*\\S.*$",
	"^v?\\d+(?:\\.\\d+){1,3}\\s+(?:by|作者)\\s+\\S.*$",
	...ADDITIONAL_EXCLUDE_PATTERNS,
];

export const DEFAULT_SETTINGS: PluginSettings = {
	enabled: true,
	autoTranslate: false,
	showInModalButton: true,
	fabSize: "medium",
	fabOpacity: 1,
	fabIcon: "",
	fabImage: "",
	fabColor: "",
	fabUseStyleSettings: false,
	activeApiId: null,
	apis: [],
	activeStyleId: "accent",
	pluginProfiles: {},
	excludePatterns: [...DEFAULT_EXCLUDE_PATTERNS],
	userContentSelectors: [...DEFAULT_USER_CONTENT_SELECTORS],
	ignoredStrings: [],
	targetLang: "简体中文",
	glossary: "",
	allowKeylessApi: false,
	libreEndpoint: "https://translate.terraprint.co",
	libreApiKey: "",
	deeplApiKey: "",
	guideSeen: false,
};

export function normalizeSettings(raw: unknown): PluginSettings {
	const s = { ...DEFAULT_SETTINGS, ...(raw as Record<string, unknown>) } as PluginSettings;
	if (!Array.isArray(s.apis)) s.apis = [];
	if (s.apis.length === 0 && s.baseUrl) {
		s.apis.push({
			id: uid(),
			name: "默认接口",
			baseUrl: (s.baseUrl as string) || "",
			apiKey: (s.apiKey as string) || "",
			model: (s.model as string) || "",
			extraPrompt: (s.extraPrompt as string) || "",
		});
	}
	// 允许所有接口都处于关闭状态，此时使用自动回退；仅清除已失效的接口 ID。
	if (
		s.activeApiId &&
		s.activeApiId !== FREE_PROVIDER_IDS.mymemory &&
		!s.apis.some((api) => api.id === s.activeApiId)
	) {
		s.activeApiId = null;
	}
	if (!s.pluginProfiles || typeof s.pluginProfiles !== "object" || Array.isArray(s.pluginProfiles)) {
		s.pluginProfiles = {};
	}
	if (!Array.isArray(s.excludePatterns)) {
		s.excludePatterns = [...DEFAULT_EXCLUDE_PATTERNS];
	} else {
		s.excludePatterns = s.excludePatterns
			.filter((x): x is string => typeof x === "string")
			.map((x) => x.trim())
			.filter(Boolean);
	}
	if (!Array.isArray(s.userContentSelectors)) {
		s.userContentSelectors = [...DEFAULT_USER_CONTENT_SELECTORS];
	} else {
		s.userContentSelectors = s.userContentSelectors
			.filter((x): x is string => typeof x === "string")
			.map((x) => x.trim())
			.filter(Boolean);
	}
	if (!Array.isArray(s.ignoredStrings)) {
		s.ignoredStrings = [];
	} else {
		s.ignoredStrings = s.ignoredStrings
			.filter((x): x is string => typeof x === "string")
			.map((x) => x.trim())
			.filter(Boolean);
	}
	for (const [id, profile] of Object.entries(s.pluginProfiles)) {
		const clean: PluginProfile = {
			enabled: typeof profile?.enabled === "boolean" ? profile.enabled : undefined,
			autoTranslate: typeof profile?.autoTranslate === "boolean" ? profile.autoTranslate : undefined,
			skip: Array.isArray(profile?.skip)
				? profile.skip
					.filter((x): x is string => typeof x === "string")
					.map((x) => x.trim())
					.filter(Boolean)
				: [],
			excludePatterns: Array.isArray(profile?.excludePatterns)
				? profile.excludePatterns
					.filter((x): x is string => typeof x === "string")
					.map((x) => x.trim())
					.filter(Boolean)
				: [],
		};
		// 全部为空时删除该条，避免设置里残留空配置。
		if (
			clean.enabled === undefined &&
			clean.autoTranslate === undefined &&
			clean.skip.length === 0 &&
			(clean.excludePatterns?.length ?? 0) === 0
		) {
			delete s.pluginProfiles[id];
			continue;
		}
		s.pluginProfiles[id] = clean;
	}
	// 旧版 fabStyles 数组已废弃
	if (!s.activeStyleId || !BUILTIN_STYLES.some((b) => b.id === s.activeStyleId)) {
		s.activeStyleId = "accent";
	}
	const targetLang = typeof s.targetLang === "string" ? s.targetLang.trim() : "";
	s.targetLang = targetLang && targetLang.length <= 40 ? targetLang : "简体中文";
	if (typeof s.glossary !== "string") s.glossary = "";
	if (typeof s.fabIcon !== "string") s.fabIcon = "";
	if (typeof s.fabImage !== "string") s.fabImage = "";
	if (typeof s.fabColor !== "string") s.fabColor = "";
	if (typeof s.fabUseStyleSettings !== "boolean") s.fabUseStyleSettings = false;
	if (typeof s.allowKeylessApi !== "boolean") s.allowKeylessApi = false;
	if (typeof s.libreEndpoint !== "string") s.libreEndpoint = DEFAULT_SETTINGS.libreEndpoint;
	if (typeof s.libreApiKey !== "string") s.libreApiKey = "";
	if (typeof s.deeplApiKey !== "string") s.deeplApiKey = "";
	s.libreEndpoint = s.libreEndpoint.trim() || DEFAULT_SETTINGS.libreEndpoint;
	s.libreApiKey = s.libreApiKey.trim();
	s.deeplApiKey = s.deeplApiKey.trim();
	if (typeof s.autoTranslate !== "boolean") s.autoTranslate = false;
	if (typeof s.guideSeen !== "boolean") s.guideSeen = false;
	delete (s as { baseUrl?: string }).baseUrl;
	delete (s as { apiKey?: string }).apiKey;
	delete (s as { model?: string }).model;
	delete (s as { extraPrompt?: string }).extraPrompt;
	delete (s as { fabStyles?: unknown }).fabStyles;
	// 2.11.0 起移除 Google 免费通道，清理旧设置字段。
	delete (s as { enableGoogleFree?: boolean }).enableGoogleFree;
	return s;
}

export function newApiEntry(): ApiEntry {
	return {
		id: uid(),
		name: "未命名接口",
		baseUrl: "",
		apiKey: "",
		model: "",
		extraPrompt: "",
	};
}

/* ---------- 工具：Modal 容器加 data-st-skip，避免插件自身翻译自己的界面 ---------- */
function modalSkipContent(el: HTMLElement): void {
	el.setAttribute("data-st-skip", "");
	// 同时标记整个 Modal，防止最上层弹窗检测把本插件自己的标题也纳入翻译。
	el.closest(".modal")?.setAttribute("data-st-skip", "");
}

/* ============================================================
   设置页（扁平化，只保留常用开关和功能按钮）
   ============================================================ */

export class SettingsTranslatorSettingTab extends PluginSettingTab {
	/** 当前会话内折叠的区块标题，重建设置页时保持状态。 */
	private readonly collapsedSections = new Set<string>();

	constructor(
		app: App,
		private readonly plugin: SettingsPageTranslator
	) {
		super(app, plugin);
	}

	/** 重建设置页时保留滚动位置，避免关闭子弹窗后跳回顶部。 */
	private refreshPreservingScroll(): void {
		const scrollEl = (this.containerEl.closest(".vertical-tab-content") as HTMLElement | null) ?? this.containerEl;
		const top = scrollEl.scrollTop;
		const left = scrollEl.scrollLeft;
		this.display();
		scrollEl.scrollTop = top;
		scrollEl.scrollLeft = left;
	}

	display(): void {
		const { containerEl } = this;
		const settings = this.plugin.settings;

		containerEl.empty();
		containerEl.addClass("st-settings");
		containerEl.setAttribute("data-st-skip", "");

		const hero = containerEl.createDiv({ cls: "st-hero st-settings-card" });
		new Setting(hero)
			.setName("替换翻译内容")
			.setDesc("用本地缓存替换界面文字，不发起网络请求。")
			.addToggle((toggle) =>
				toggle.setValue(settings.enabled).onChange(async (value) => {
					settings.enabled = value;
					await this.plugin.saveSettings();
				})
			);
		new Setting(hero)
			.setName("自动翻译")
			.setDesc("发现未翻译内容时自动调用接口；关闭后所有插件都只用缓存，手动翻译不受影响。")
			.addToggle((toggle) =>
				toggle.setValue(settings.autoTranslate).onChange(async (value) => {
					settings.autoTranslate = value;
					await this.plugin.saveSettings();
				})
			);

		const createSection = (title: string, desc: string, icon: string): HTMLElement => {
			const section = containerEl.createDiv({ cls: "st-settings-section" });
			const header = section.createDiv({
				cls: "st-settings-section-header",
				attr: { role: "button", tabindex: "0", "aria-label": `${title}（点击折叠或展开）` },
			});
			const titleRow = header.createDiv({ cls: "st-settings-section-title-row" });
			const caret = titleRow.createSpan({ cls: "st-settings-section-caret" });
			setIcon(caret, "chevron-right");
			const titleIcon = titleRow.createSpan({ cls: "st-settings-section-icon" });
			setIcon(titleIcon, icon);
			titleRow.createEl("h3", { cls: "st-settings-section-title", text: title });
			if (desc) header.createEl("p", { cls: "st-settings-section-desc", text: desc });
			const toggle = () => {
				const collapsed = section.classList.toggle("is-collapsed");
				if (collapsed) this.collapsedSections.add(title);
				else this.collapsedSections.delete(title);
				header.setAttribute("aria-expanded", collapsed ? "false" : "true");
			};
			header.addEventListener("click", toggle);
			header.addEventListener("keydown", (ev) => {
				if (ev.key !== "Enter" && ev.key !== " ") return;
				ev.preventDefault();
				toggle();
			});
			if (this.collapsedSections.has(title)) {
				section.classList.add("is-collapsed");
				header.setAttribute("aria-expanded", "false");
			} else {
				header.setAttribute("aria-expanded", "true");
			}
			const card = section.createDiv({ cls: "st-settings-card" });
			return card;
		};

		const service = createSection("翻译服务", "接口、目标语言与术语", "languages");
		new Setting(service)
			.setName("当前接口")
			.setDesc(this.plugin.getActiveServiceLabel())
			.addButton((btn) =>
				btn.setButtonText("管理接口").onClick(() => new ApiManagerModal(this.app, this.plugin).open())
			);

		const targetSetting = new Setting(service)
			.setName("目标语言")
			.setDesc("可输入任意语言，自定义语言需配置 AI 接口。");
		targetSetting.addText((text) => {
			const listId = "st-target-language-list";
			text.setValue(settings.targetLang).setPlaceholder("例如：简体中文 / Italiano");
			text.inputEl.setAttribute("list", listId);
			let list = this.containerEl.querySelector<HTMLDataListElement>(`#${listId}`);
			if (!list) {
				list = this.containerEl.createEl("datalist");
				list.id = listId;
			}
			for (const lang of TARGET_LANGUAGES) list.createEl("option", { attr: { value: lang } });
			text.onChange((value) => {
				settings.targetLang = value;
			});
			text.inputEl.addEventListener("blur", async () => {
				const value = text.inputEl.value.trim();
				settings.targetLang = value || "简体中文";
				text.setValue(settings.targetLang);
				await this.plugin.saveSettings();
			});
		});

		const glossarySetting = new Setting(service)
			.setName("术语表")
			.setDesc("每行一条「原文=译文」，固定专有名词的译法。");
		glossarySetting.addTextArea((text) => {
			text.setValue(settings.glossary)
				.setPlaceholder("Dataview=数据视图\nTemplater=模板")
				.onChange((value) => {
					settings.glossary = value;
				});
			text.inputEl.rows = 4;
			text.inputEl.addEventListener("blur", () => void this.plugin.saveSettings());
		});

		new Setting(service)
			.setName("无 Key 调用自定义接口")
			.setDesc("适用于局域网或自建服务；失败仍回退免费通道。")
			.addToggle((toggle) =>
				toggle.setValue(settings.allowKeylessApi).onChange(async (value) => {
					settings.allowKeylessApi = value;
					await this.plugin.saveSettings();
				})
			);

		const profileCount = Object.keys(settings.pluginProfiles).length;
		const disabledCount = Object.values(settings.pluginProfiles)
			.filter((profile) => profile.enabled === false).length;
		const profileSummary = profileCount === 0
			? "尚未设置，所有插件跟随全局开关。"
			: `已为 ${profileCount} 个插件设置独立规则（停用 ${disabledCount} 个），优先于全局设置。`;
		const profiles = createSection("按插件独立规则", "为单个插件覆盖全局设置", "sliders-horizontal");
		const profileRow = new Setting(profiles)
			.setName("插件独立规则")
			.setDesc(profileSummary)
			.addButton((btn) =>
				btn.setButtonText("管理插件规则").onClick(
					() => new PluginProfilesModal(this.app, this.plugin, () => this.refreshPreservingScroll()).open()
				)
			);
		if (profileCount > 0) {
			profileRow.addButton((btn) =>
				btn.setButtonText("全部清除").setWarning().onClick(async () => {
					await this.plugin.clearAllPluginProfiles();
					new Notice("已清除全部插件的独立规则");
					this.refreshPreservingScroll();
				})
			);
		}

		const behavior = createSection("悬浮球与入口", "显示开关与外观", "mouse-pointer-2");
		new Setting(behavior)
			.setName("显示悬浮球")
			.setDesc("轻点选译，长按更多操作；拖动可移动位置。")
			.addToggle((toggle) =>
				toggle.setValue(settings.showInModalButton).onChange(async (value) => {
					settings.showInModalButton = value;
					await this.plugin.saveSettings();
					this.plugin.updateFab();
				})
			);

		const styleLabel = BUILTIN_STYLES.find((s) => s.id === settings.activeStyleId)?.label ?? "强调色渐变";
		const sizeLabel = FAB_SIZES.find((s) => s.id === settings.fabSize)?.label ?? "中";
		const sourceLabel = settings.fabUseStyleSettings ? "Style Settings" : `${styleLabel} · ${sizeLabel}`;
		new Setting(behavior)
			.setName("悬浮球外观")
			.setDesc(`${sourceLabel} · 不透明度 ${Math.round(settings.fabOpacity * 100)}%`)
			.addButton((btn) =>
				btn.setButtonText("调整外观").onClick(
					() => new FabAppearanceModal(this.app, this.plugin, () => this.refreshPreservingScroll()).open()
				)
			);

		const rules = createSection("识别规则", "决定哪些内容不翻译", "filter");
		new Setting(rules)
			.setName("用户内容选择器")
			.setDesc("这些区域内的文字视为用户创建的名称，不翻译；每行一个 CSS 选择器。")
			.addTextArea((text) => {
				text.setValue(settings.userContentSelectors.join("\n"))
					.setPlaceholder(DEFAULT_USER_CONTENT_SELECTORS.join("\n"))
					.onChange((value) => {
						settings.userContentSelectors = value
							.split(/\r?\n/)
							.map((line) => line.trim())
							.filter(Boolean);
					});
				text.inputEl.rows = 3;
				text.inputEl.addEventListener("blur", () => void this.plugin.saveSettings());
			});
		new Setting(rules)
			.setName("排除规则")
			.setDesc(`共 ${settings.excludePatterns.length} 条正则，命中不翻译；可与插件专属规则叠加。`)
			.addButton((btn) =>
				btn.setButtonText("编辑规则").onClick(
					() => new ExcludePatternsModal(this.app, this.plugin, () => this.refreshPreservingScroll()).open()
				)
			);
		new Setting(rules)
			.setName("不翻译名单")
			.setDesc(`共 ${this.plugin.getGlobalSkips().length} 条原文保持原样。`)
			.addButton((btn) =>
				btn.setButtonText("编辑名单").onClick(
					() => new SkipListModal(this.app, this.plugin, () => this.refreshPreservingScroll()).open()
				)
			);

		const data = createSection("缓存与数据", "译文、规则与备份", "database");
		new Setting(data)
			.setName("译文缓存")
			.setDesc(`共 ${this.plugin.cache.count()} 条，可搜索并修正。`)
			.addButton((btn) =>
				btn.setButtonText("编辑译文").onClick(() => new TranslationCacheModal(this.app, this.plugin).open())
			)
			.addButton((btn) =>
				btn.setButtonText("清空").setWarning().onClick(async () => {
					await this.plugin.cache.clear();
					new Notice("翻译缓存已清空");
					this.refreshPreservingScroll();
				})
			);
		new Setting(data)
			.setName("备份与恢复")
			.setDesc("导入或导出接口、规则与缓存。")
			.addButton((btn) =>
				btn.setButtonText("管理备份").onClick(
					() => new BackupModal(this.app, this.plugin, () => this.refreshPreservingScroll()).open()
				)
			);

		const about = containerEl.createDiv({ cls: "st-settings-about" });
		const aboutHead = about.createDiv({ cls: "st-settings-about-head" });
		aboutHead.createSpan({ cls: "st-settings-about-title", text: "AI 辅助开发" });
		aboutHead.createSpan({
			cls: "st-settings-about-version",
			text: `v${this.plugin.manifest.version} · ${this.plugin.manifest.author}`,
		});
		about.createEl("p", {
			cls: "st-settings-about-body",
			text: "本插件在需求梳理、代码实现、界面文案与文档撰写中使用了 AI 辅助，并由维护者审阅、测试后发布。AI 生成内容可能存在疏漏，涉及重要配置时建议先备份再小范围验证。本插件与 Obsidian 官方无关联。",
		});

		const footer = containerEl.createDiv({ cls: "st-settings-footer" });
		footer.createSpan({ text: "仅翻译第三方插件界面，Obsidian 正文保持原文。" });
		footer.createSpan({ cls: "st-settings-path", text: "缓存：" + this.plugin.cache.filePath });
	}
}

/* ============================================================
   翻译接口管理 Modal
   ============================================================ */

class ApiManagerModal extends Modal {
	/** 记住各接口卡片的折叠状态，新增预设或切换激活项后重绘时保持不变。 */
	private readonly collapsedByApiId = new Map<string, boolean>();
	/** 免费接口卡片的折叠状态。 */
	private readonly collapsedFreeById = new Map<string, boolean>();

	constructor(
		app: App,
		private readonly plugin: SettingsPageTranslator
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText("翻译接口管理");
		this.modalEl.addClass("st-api-manager-modal");
		this.contentEl.addClass("st-api-manager");
		modalSkipContent(this.contentEl);
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	/** 内置免费接口与自定义接口使用同一套启用逻辑，同时最多启用一个。 */
	private renderFreeProviders(parent: HTMLElement): void {
		const settings = this.plugin.settings;
		const providers = [
			{
				id: FREE_PROVIDER_IDS.mymemory,
				name: "MyMemory 免费接口",
				desc: "无需 API Key；有每日额度与字符数限制，额度耗尽后会暂停 10 分钟。",
			},
			{
				id: FREE_PROVIDER_IDS.libretranslate,
				name: "LibreTranslate（开源）",
				desc: "开源翻译引擎，可自建；默认公共实例可能限流，失败时可更换服务器地址。",
			},
			{
				id: FREE_PROVIDER_IDS.deepl,
				name: "DeepL Free",
				desc: "每月 50 万字符免费，翻译质量稳定；需要填写 API Key（免费版以 :fx 结尾）。",
			},
		];
		const list = parent.createDiv({ cls: "st-list st-api-free-list" });
		parent.insertBefore(
			parent.createDiv({ cls: "st-api-section-label", text: "免费接口" }),
			list
		);
		for (const provider of providers) {
			const isActive = settings.activeApiId === provider.id;
			const isCollapsed = this.collapsedFreeById.get(provider.id) ?? !isActive;
			this.collapsedFreeById.set(provider.id, isCollapsed);
			const card = list.createDiv({
				cls: [
					"st-api-card",
					isActive ? "is-active" : "",
					isCollapsed ? "is-collapsed" : "",
				]
					.filter(Boolean)
					.join(" "),
			});
			modalSkipContent(card);

			const header = card.createDiv({
				cls: "st-api-card-header",
				attr: {
					role: "button",
					tabindex: "0",
					"aria-expanded": isCollapsed ? "false" : "true",
					"aria-label": `${provider.name}（点击展开或收起）`,
				},
			});
			const chevron = header.createSpan({ cls: "st-api-card-chevron" });
			setIcon(chevron, "chevron-right");
			const main = header.createDiv({ cls: "st-api-card-main" });
			main.createDiv({ cls: "st-api-card-title-row" })
				.createSpan({ cls: "st-api-card-name", text: provider.name });

			const toggleCollapse = () => {
				const nowCollapsed = !card.classList.contains("is-collapsed");
				this.collapsedFreeById.set(provider.id, nowCollapsed);
				card.classList.toggle("is-collapsed", nowCollapsed);
				header.setAttribute("aria-expanded", nowCollapsed ? "false" : "true");
			};
			header.addEventListener("click", toggleCollapse);
			header.addEventListener("keydown", (ev) => {
				if (ev.target !== header) return;
				if (ev.key !== "Enter" && ev.key !== " ") return;
				ev.preventDefault();
				toggleCollapse();
			});

			const actions = header.createDiv({ cls: "st-api-card-actions" });
			const toggleHost = actions.createDiv({ cls: "st-api-card-toggle" });
			const toggle = new ToggleComponent(toggleHost);
			toggle.setValue(isActive).onChange(async (value) => {
				if (value && provider.id === FREE_PROVIDER_IDS.deepl && !settings.deeplApiKey.trim()) {
					new Notice("请先在下方填写 DeepL API Key");
					toggle.setValue(false);
					return;
				}
				settings.activeApiId = value ? provider.id : null;
				await this.plugin.saveSettings();
				this.render();
			});
			toggleHost.addEventListener("click", (ev) => ev.stopPropagation());
			toggleHost.addEventListener("pointerdown", (ev) => ev.stopPropagation());

			const body = card.createDiv({ cls: "st-api-card-body" });
			body.createDiv({ cls: "st-api-card-summary", text: provider.desc });
			if (provider.id === FREE_PROVIDER_IDS.libretranslate) this.renderLibreConfig(body);
			if (provider.id === FREE_PROVIDER_IDS.deepl) this.renderDeepLConfig(body);
		}
	}

	private renderLibreConfig(card: HTMLElement): void {
		const settings = this.plugin.settings;
		const config = card.createDiv({ cls: "st-api-card-config" });
		new Setting(config)
			.setName("服务器地址")
			.setDesc("默认公共实例可能限流；建议填写自建地址，例如 http://localhost:5000。")
			.addText((text) => {
				text.setPlaceholder("https://translate.terraprint.co").setValue(settings.libreEndpoint);
				this.saveOnBlur(text.inputEl, () => settings.libreEndpoint, (value) => {
					settings.libreEndpoint = value;
				});
			});
		new Setting(config)
			.setName("API Key（可选）")
			.setDesc("实例开启访问限制时才需要填写；留空表示匿名调用。")
			.addText((text) => {
				text.inputEl.type = "password";
				text.setPlaceholder("留空表示匿名调用").setValue(settings.libreApiKey);
				this.saveOnBlur(text.inputEl, () => settings.libreApiKey, (value) => {
					settings.libreApiKey = value;
				});
			});
	}

	private renderDeepLConfig(card: HTMLElement): void {
		const settings = this.plugin.settings;
		const config = card.createDiv({ cls: "st-api-card-config" });
		new Setting(config)
			.setName("API Key")
			.setDesc("在 DeepL 账户的 API 页面获取；免费版 Key 以 :fx 结尾，将自动使用免费接口域名。")
			.addText((text) => {
				text.inputEl.type = "password";
				text.setPlaceholder("xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx:fx").setValue(settings.deeplApiKey);
				this.saveOnBlur(text.inputEl, () => settings.deeplApiKey, (value) => {
					settings.deeplApiKey = value;
				});
			});
	}

	/** 输入失焦后且内容有变化时才保存，避免逐字写盘和触发扫描。 */
	private saveOnBlur(
		input: HTMLInputElement | HTMLTextAreaElement,
		current: () => string,
		apply: (value: string) => void
	): void {
		input.addEventListener("blur", () => {
			const value = input.value.trim();
			if (value === current()) return;
			apply(value);
			void this.plugin.saveSettings();
		});
	}

	private render(): void {
		const { contentEl } = this;
		const settings = this.plugin.settings;
		contentEl.empty();
		modalSkipContent(contentEl);

		// 顶部：预设选择与添加按钮并排，减少占用空间
		const top = contentEl.createDiv({ cls: "st-api-toolbar st-api-add-toolbar" });
		let selectedPreset = "";
		new Setting(top).setName("添加接口").setClass("st-api-add").addButton((btn) =>
			btn
				.setButtonText("添加")
				.setCta()
				.onClick(async () => {
					let entry: ApiEntry;
					if (selectedPreset === "__blank__") {
						entry = newApiEntry();
					} else {
						const preset = API_PRESETS.find((x) => x.name === selectedPreset);
						if (!preset) {
							new Notice("请先选择预设或「空白接口」");
							return;
						}
						entry = { ...preset, id: uid() };
					}
					settings.apis.push(entry);
					if (!settings.activeApiId) settings.activeApiId = entry.id;
					await this.plugin.saveSettings();
					new Notice(`已添加「${entry.name}」`);
					this.render();
				})
		).addDropdown((dd) => {
			dd.addOption("", "选择预设");
			for (const p of API_PRESETS) dd.addOption(p.name, p.name);
			dd.addOption("__blank__", "空白接口");
			dd.onChange((value) => {
				selectedPreset = value;
			});
		});

		this.renderFreeProviders(contentEl);
		contentEl.createEl("p", {
			cls: "st-hint",
			text: "同时最多启用一个接口；全部关闭时按 AI → MyMemory 自动选择。DeepL 与 LibreTranslate 仅在手动启用时使用。",
		});

		if (settings.apis.length === 0) {
			const empty = contentEl.createDiv({ cls: "st-api-empty" });
			empty.createEl("p", { text: "还没有自定义接口，添加预设后会显示在这里。" });
			return;
		}

		// 接口列表：首次打开时仅激活项展开；之后重绘沿用用户调整过的折叠状态。
		contentEl.createDiv({ cls: "st-api-section-label", text: "自定义接口" });
		const list = contentEl.createDiv({ cls: "st-list" });
		settings.apis.forEach((api) => {
			const isActive = api.id === settings.activeApiId;
			const isCollapsed = this.collapsedByApiId.get(api.id) ?? !isActive;
			this.collapsedByApiId.set(api.id, isCollapsed);
			const card = list.createDiv({
				cls: [
					"st-api-card",
					isActive ? "is-active" : "",
					isCollapsed ? "is-collapsed" : "",
				]
					.filter(Boolean)
					.join(" "),
			});
			modalSkipContent(card);

			const header = card.createDiv({
				cls: "st-api-card-header",
				attr: {
					role: "button",
					tabindex: "0",
					"aria-expanded": isCollapsed ? "false" : "true",
					"aria-label": `${api.name}（点击展开或收起）`,
				},
			});
			const chevron = header.createSpan({ cls: "st-api-card-chevron" });
			setIcon(chevron, "chevron-right");

			const main = header.createDiv({ cls: "st-api-card-main" });
			const titleRow = main.createDiv({ cls: "st-api-card-title-row" });
			const title = titleRow.createSpan({ cls: "st-api-card-name", text: api.name });

			const toggleCollapse = () => {
				const nowCollapsed = !card.classList.contains("is-collapsed");
				this.collapsedByApiId.set(api.id, nowCollapsed);
				card.classList.toggle("is-collapsed", nowCollapsed);
				header.setAttribute("aria-expanded", nowCollapsed ? "false" : "true");
			};
			header.addEventListener("click", toggleCollapse);
			header.addEventListener("keydown", (ev) => {
				if (ev.target !== header) return;
				if (ev.key !== "Enter" && ev.key !== " ") return;
				ev.preventDefault();
				toggleCollapse();
			});

			const actions = header.createDiv({ cls: "st-api-card-actions" });
			const toggleHost = actions.createDiv({ cls: "st-api-card-toggle" });
			const toggle = new ToggleComponent(toggleHost);
			toggle.setValue(isActive).onChange(async (value) => {
				settings.activeApiId = value ? api.id : null;
				await this.plugin.saveSettings();
				this.render();
			});
			toggleHost.addEventListener("click", (ev) => ev.stopPropagation());
			toggleHost.addEventListener("pointerdown", (ev) => ev.stopPropagation());
			if (settings.apis.length > 1) {
				const deleteBtn = actions.createEl("button", { text: "删除", cls: "st-api-delete" });
				let confirmTimer: number | null = null;
				deleteBtn.addEventListener("click", async (ev) => {
					ev.stopPropagation();
					if (deleteBtn.dataset.confirm !== "true") {
						deleteBtn.dataset.confirm = "true";
						deleteBtn.textContent = "确认";
						deleteBtn.addClass("mod-warning");
						confirmTimer = window.setTimeout(() => {
							deleteBtn.dataset.confirm = "false";
							deleteBtn.textContent = "删除";
							deleteBtn.removeClass("mod-warning");
						}, 3000);
						return;
					}
					if (confirmTimer !== null) window.clearTimeout(confirmTimer);
					settings.apis = settings.apis.filter((a) => a.id !== api.id);
					this.collapsedByApiId.delete(api.id);
					if (settings.activeApiId === api.id) {
						settings.activeApiId = null;
					}
					await this.plugin.saveSettings();
					new Notice("已删除接口");
					this.render();
				});
			}

			const body = card.createDiv({ cls: "st-api-card-body" });
			const summary = body.createDiv({
				cls: "st-api-card-summary",
				text: api.baseUrl || "未设置接口地址",
			});

			new Setting(body).setName("名称").addText((t) => {
				t.setValue(api.name);
				this.saveOnBlur(t.inputEl, () => api.name, (value) => {
					api.name = value || "未命名接口";
					t.inputEl.value = api.name;
					title.textContent = api.name;
				});
			});
			new Setting(body)
				.setName("接口地址")
				.setDesc("OpenAI 兼容的 Base URL")
				.addText((t) => {
					t.setPlaceholder("https://api.openai.com/v1").setValue(api.baseUrl);
					this.saveOnBlur(t.inputEl, () => api.baseUrl, (value) => {
						api.baseUrl = value.replace(/\/+$/, "");
						t.inputEl.value = api.baseUrl;
						summary.textContent = api.baseUrl || "未设置接口地址";
					});
				});

			let keyInput!: HTMLInputElement;
			const keySetting = new Setting(body).setName("API Key").setDesc("留空时回退免费通道");
			keySetting.addText((t) => {
				keyInput = t.inputEl;
				keyInput.type = "password";
				t.setPlaceholder("sk-...").setValue(api.apiKey);
				this.saveOnBlur(keyInput, () => api.apiKey, (value) => {
					api.apiKey = value;
				});
			});
			keySetting.addExtraButton((button) => {
				button.setIcon("eye").setTooltip("显示 API Key");
				button.onClick(() => {
					const show = keyInput.type === "password";
					keyInput.type = show ? "text" : "password";
					button.setIcon(show ? "eye-off" : "eye").setTooltip(show ? "隐藏 API Key" : "显示 API Key");
				});
			});

			new Setting(body)
				.setName("模型")
				.setDesc("例如 gpt-4o-mini、deepseek-chat")
				.addText((t) => {
					t.setValue(api.model);
					this.saveOnBlur(t.inputEl, () => api.model, (value) => {
						api.model = value;
					});
				});
			new Setting(body)
				.setName("附加提示词")
				.setDesc("可选，追加到系统提示")
				.addTextArea((area) => {
					area.inputEl.rows = 2;
					area.setValue(api.extraPrompt);
					this.saveOnBlur(area.inputEl, () => api.extraPrompt, (value) => {
						api.extraPrompt = value;
					});
				});
		});

		// 测试
		const active = settings.apis.find((a) => a.id === settings.activeApiId);
		const canTest = settings.activeApiId !== null;
		const testCard = contentEl.createDiv({ cls: "st-api-toolbar" });
		new Setting(testCard)
			.setName("测试当前接口")
			.setDesc(
				active
					? `「${active.name}」连通性验证`
					: canTest
						? `「${this.plugin.getActiveServiceLabel()}」连通性验证`
						: "未配置接口时不可用"
			)
			.addButton((button) =>
				button.setDisabled(!canTest).setButtonText("测试").onClick(async () => {
					button.setDisabled(true).setButtonText("测试中…");
					try {
						const { translations, provider } = await translateTexts(
							["Open settings"],
							this.plugin.getTargetLang(),
							this.plugin.getApiConfig()
						);
						const label =
							provider === "ai"
								? "AI"
								: provider === "deepl"
									? "DeepL"
									: provider === "libretranslate"
										? "LibreTranslate"
										: "MyMemory";
						new Notice(`连接正常（${label}）：Open settings → ${translations[0]}`);
					} catch (error) {
						const message = error instanceof Error ? error.message : String(error);
						new Notice(`连接失败：${message}`);
					} finally {
						button.setDisabled(false).setButtonText("测试");
					}
				})
			);
	}
}

/* ============================================================
   按插件独立配置 Modal
   ============================================================ */

class PluginProfilesModal extends Modal {
	private query = "";
	private listEl: HTMLElement | null = null;
	private readonly expanded = new Set<string>();
	private readonly _afterClose?: () => void;

	constructor(
		app: App,
		private readonly plugin: SettingsPageTranslator,
		onClose?: () => void
	) {
		super(app);
		this._afterClose = onClose;
	}

	onOpen(): void {
		this.titleEl.setText("插件独立规则");
		this.modalEl.addClass("st-profiles-modal");
		modalSkipContent(this.contentEl);
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
		this._afterClose?.();
	}

	/** 用简短文字概括某个插件覆盖了哪些全局设置。 */
	private describe(profile: PluginProfile): string {
		const parts: string[] = [];
		if (profile.enabled === false) parts.push("停用翻译");
		else if (profile.enabled === true) parts.push("强制翻译");
		if (profile.autoTranslate === false) parts.push("不自动联网");
		else if (profile.autoTranslate === true) {
			// 全局总闸关闭时，插件单独开启也不会联网，避免误以为仍在自动翻译。
			parts.push(this.plugin.settings.autoTranslate ? "自动联网" : "自动联网（待全局开启）");
		}
		if (profile.skip.length > 0) parts.push(`忽略 ${profile.skip.length} 条`);
		if ((profile.excludePatterns?.length ?? 0) > 0) {
			parts.push(`排除 ${profile.excludePatterns?.length} 条`);
		}
		return parts.length > 0 ? parts.join(" · ") : "跟随全局";
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		modalSkipContent(contentEl);
		const plugins = this.plugin.listConfigurablePlugins();
		if (plugins.length === 0) {
			contentEl.createEl("p", { text: "尚未安装可配置的第三方插件。", cls: "st-hint" });
			return;
		}

		const configured = Object.keys(this.plugin.settings.pluginProfiles).length;
		const chips = contentEl.createDiv({ cls: "st-rule-chips" });
		chips.createSpan({ cls: "st-rule-chip", text: `已配置 ${configured} 个插件` });
		chips.createSpan({ cls: "st-rule-chip", text: "未设置的项跟随全局" });

		new Setting(contentEl)
			.setName("批量操作")
			.setDesc("同时控制替换翻译与自动翻译，保留各插件的排除规则和忽略名单。")
			.addButton((btn) =>
				btn.setButtonText("全部启用").onClick(async () => {
					await this.plugin.setAllPluginsEnabled(true);
					new Notice("已启用全部插件的替换翻译与自动翻译");
					this.render();
				})
			)
			.addButton((btn) =>
				btn.setButtonText("全部停用").setWarning().onClick(async () => {
					await this.plugin.setAllPluginsEnabled(false);
					new Notice("已停用全部插件的翻译");
					this.render();
				})
			);

		const search = contentEl.createEl("input", {
			cls: "st-profile-search",
			attr: { type: "text", placeholder: "搜索插件名称或 ID" },
		});
		search.value = this.query;
		search.addEventListener("input", () => {
			this.query = search.value;
			this.renderList();
		});

		this.listEl = contentEl.createDiv({ cls: "st-profile-list" });
		this.renderList();
	}

	/** 按筛选条件重建插件卡片列表。 */
	private renderList(): void {
		const list = this.listEl;
		if (!list) return;
		// 开关或批量操作会重建列表：保留滚动位置，避免卡片跳动。
		const scroller = list.closest(".modal-content") as HTMLElement | null;
		const scrollTop = scroller?.scrollTop ?? 0;
		list.empty();
		const query = this.query.trim().toLowerCase();
		const plugins = this.plugin.listConfigurablePlugins();
		const filtered = query
			? plugins.filter(
				(p) => p.name.toLowerCase().includes(query) || p.id.toLowerCase().includes(query)
			)
			: plugins;
		if (filtered.length === 0) {
			list.createEl("p", { text: "没有匹配的插件。", cls: "st-hint" });
			return;
		}
		for (const item of filtered) this.renderCard(list, item);
		if (scroller) scroller.scrollTop = scrollTop;
	}

	/** 单个插件卡片：名称、版本、翻译开关与可展开的译文详情。 */
	private renderCard(
		parent: HTMLElement,
		plugin: { id: string; name: string; version?: string }
	): void {
		const profile = this.plugin.getPluginProfile(plugin.id);
		const configured = this.plugin.settings.pluginProfiles[plugin.id] !== undefined;
		const effectiveEnabled = profile.enabled ?? this.plugin.settings.enabled;
		const expanded = this.expanded.has(plugin.id);

		const card = parent.createDiv({
			cls: `st-profile-card${effectiveEnabled ? " is-on" : ""}`,
		});
		const head = card.createDiv({ cls: "st-profile-card-head" });
		const info = head.createDiv({ cls: "st-profile-card-info" });
		info.createDiv({ cls: "st-profile-card-name", text: plugin.name });
		if (plugin.version) {
			info.createDiv({ cls: "st-profile-card-version", text: `v${plugin.version}` });
		}

		const detailsBtn = head.createEl("button", {
			cls: "st-profile-card-details",
			attr: { type: "button", "aria-expanded": expanded ? "true" : "false" },
		});
		const chevron = detailsBtn.createSpan({ cls: "st-profile-card-chevron" });
		setIcon(chevron, expanded ? "chevron-down" : "chevron-right");
		detailsBtn.createSpan({ text: "译文详情" });

		/** 只展开或收起当前卡片，避免整列表重绘导致滚动位置跳动。 */
		let detailsEl: HTMLElement | null = null;
		const syncDetails = (scroll: boolean) => {
			const open = this.expanded.has(plugin.id);
			detailsBtn.setAttribute("aria-expanded", open ? "true" : "false");
			chevron.empty();
			setIcon(chevron, open ? "chevron-down" : "chevron-right");
			detailsEl?.remove();
			detailsEl = null;
			if (!open) return;
			const target = card.createDiv({ cls: "st-profile-details" });
			this.renderDetails(target, plugin.id, profile);
			detailsEl = target;
			// 卡片下半部分可能在视口外，滚动到刚好可见的位置，减少手动找卡片。
			if (scroll) {
				window.requestAnimationFrame(() => {
					target.scrollIntoView({ block: "nearest" });
				});
			}
		};
		detailsBtn.addEventListener("click", () => {
			if (this.expanded.has(plugin.id)) this.expanded.delete(plugin.id);
			else this.expanded.add(plugin.id);
			syncDetails(true);
		});

		// 使用原生开关组件：自行切换 is-enabled 并派发变更，避免手写 checkbox 点不动。
		const toggle = new ToggleComponent(head);
		toggle.setValue(effectiveEnabled);
		toggle.toggleEl.addClass("st-profile-card-toggle");
		toggle.toggleEl.setAttribute("aria-label", `${plugin.name}：同时控制替换翻译内容与自动翻译`);
		toggle.onChange(async (value) => {
			// 右侧开关同时控制「替换翻译内容」与「自动翻译」：
			// 打开即该插件彻底启用翻译并自动联网，关闭即完全停用。
			const next = this.plugin.getPluginProfile(plugin.id);
			next.enabled = value;
			next.autoTranslate = value;
			await this.plugin.savePluginProfile(plugin.id, next);
			this.renderList();
		});

		const status = card.createDiv({
			cls: `st-profile-card-status ${effectiveEnabled ? "is-on" : "is-off"}`,
		});
		status.createSpan({ cls: "st-profile-dot" });
		const text = !effectiveEnabled
			? "已停用翻译"
			: configured
				? this.describe(profile)
				: "跟随全局设置";
		status.createSpan({ text });

		if (expanded) syncDetails(false);
	}

	/** 展开后的独立规则：翻译概况、额外排除正则与专属忽略名单。 */
	private renderDetails(details: HTMLElement, id: string, profile: PluginProfile): void {
		const save = () => this.plugin.savePluginProfile(id, profile);

		this.renderStats(details, id, profile);

		new Setting(details)
			.setName("额外排除规则")
			.setDesc("每行一条正则，只对该插件生效，并与全局排除规则叠加。")
			.addTextArea((area) => {
				area.inputEl.rows = 4;
				area.setValue((profile.excludePatterns ?? []).join("\n"));
				area.inputEl.addEventListener("blur", async () => {
					const valid: string[] = [];
					const invalid: string[] = [];
					for (const line of area.getValue().split(/\r?\n/)) {
						const pattern = line.trim();
						if (!pattern) continue;
						try {
							new RegExp(pattern, "i");
							valid.push(pattern);
						} catch {
							invalid.push(pattern);
						}
					}
					profile.excludePatterns = valid;
					if (invalid.length > 0) {
						new Notice(`已忽略 ${invalid.length} 条无效正则：${invalid.join("；")}`);
					}
					await save();
				});
			});

		new Setting(details)
			.setName("专属忽略名单")
			.setDesc("每行一条原文，失焦后保存；只影响当前插件，并与全局名单叠加。")
			.addTextArea((area) => {
				area.inputEl.rows = 5;
				area.setValue(profile.skip.join("\n"));
				area.inputEl.addEventListener("blur", async () => {
					profile.skip = area.getValue().split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
					await save();
				});
			});

		new Setting(details)
			.setName("恢复跟随全局")
			.setDesc("清除该插件的全部独立规则。")
			.addButton((btn) =>
				btn.setButtonText("清除独立配置").setWarning().onClick(async () => {
					await this.plugin.savePluginProfile(id, { skip: [] });
					new Notice("已恢复跟随全局");
					this.expanded.delete(id);
					this.renderList();
				})
			);
	}

	/** 译文概况：当前页面可直接显示已翻译与待翻译数量。 */
	private renderStats(details: HTMLElement, id: string, profile: PluginProfile): void {
		const stats = this.plugin.getPluginTranslationStats(id);
		const box = details.createDiv({ cls: "st-profile-stats" });
		const grid = box.createDiv({ cls: "st-profile-stats-grid" });
		const tiles = stats.live
			? [
				{ label: "原文总数", value: stats.live.total },
				{ label: "已翻译", value: stats.live.translated, tone: "is-good" },
				{
					label: "未翻译",
					value: stats.live.pending,
					tone: stats.live.pending > 0 ? "is-warn" : "",
				},
				{ label: "已忽略", value: stats.live.skipped },
			]
			: [
				{ label: "已缓存译文", value: stats.cached },
				{ label: "专属忽略", value: stats.skipped },
				{ label: "额外排除", value: stats.excludeRules },
			];
		for (const tile of tiles) {
			const cell = grid.createDiv({
				cls: `st-profile-stat${tile.tone ? ` ${tile.tone}` : ""}`,
			});
			cell.createDiv({ cls: "st-profile-stat-value", text: String(tile.value) });
			cell.createDiv({ cls: "st-profile-stat-label", text: tile.label });
		}

		const replaceText =
			profile.enabled === undefined ? "跟随全局" : profile.enabled ? "开启" : "关闭";
		const autoText = !this.plugin.settings.autoTranslate
			? profile.autoTranslate === true
				? "已暂停（全局关闭）"
				: "关闭"
			: profile.autoTranslate === undefined
				? "跟随全局"
				: profile.autoTranslate
					? "开启"
					: "关闭";
		box.createDiv({
			cls: "st-profile-stats-meta",
			text: `替换翻译 ${replaceText} · 自动翻译 ${autoText} · ${stats.lang}`,
		});
		box.createDiv({
			cls: "st-profile-stats-note",
			text: stats.live
				? `当前页面实时统计${stats.cached > 0 ? `；缓存中已记录该插件 ${stats.cached} 条译文` : ""}`
				: "打开该插件的设置页或弹窗后，这里会显示实时待翻译数量",
		});
	}

}

/* ============================================================
   悬浮球外观调整 Modal
   ============================================================ */

/** 把本地图片压缩成小尺寸 data URL，避免插件数据文件过大。 */
function readFabImageFile(file: File, maxSize = 256): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onerror = () => reject(new Error("读取图片失败"));
		reader.onload = () => {
			const img = new Image();
			img.onerror = () => reject(new Error("无法识别图片格式"));
			img.onload = () => {
				try {
					const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
					const canvas = document.createElement("canvas");
					canvas.width = Math.max(1, Math.round(img.width * scale));
					canvas.height = Math.max(1, Math.round(img.height * scale));
					const ctx = canvas.getContext("2d");
					if (!ctx) {
						resolve(String(reader.result));
						return;
					}
					ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
					resolve(canvas.toDataURL("image/png"));
				} catch (error) {
					reject(error instanceof Error ? error : new Error("处理图片失败"));
				}
			};
			img.src = String(reader.result);
		};
		reader.readAsDataURL(file);
	});
}

class FabAppearanceModal extends Modal {
	private readonly _afterClose?: () => void;
	private readonly plugin: SettingsPageTranslator;

	constructor(app: App, plugin: SettingsPageTranslator, onClose?: () => void) {
		super(app);
		this.plugin = plugin;
		this._afterClose = onClose;
	}

	onOpen(): void {
		this.titleEl.setText("悬浮球外观调整");
		this.modalEl.addClass("st-fab-appearance-modal");
		modalSkipContent(this.contentEl);

		const settings = this.plugin.settings;

		// 预览小球（static 位置，仅展示）
		this.contentEl.createEl("p", { cls: "st-hint", text: "实时预览：" });
		const previewWrap = this.contentEl.createDiv({ cls: "st-fab-preview-wrap" });
		const preview = previewWrap.createDiv({ cls: "st-fab st-fab-preview is-medium st-fab--accent" });
		preview.style.position = "static";
		preview.dataset.state = "idle";
		const toggle = preview.createEl("button", { cls: "st-fab-toggle" });
		toggle.type = "button";

		// Style Settings 中保存过的变量优先级更高，提前说明避免误以为这里调整无效。
		const overridden = [
			["--st-fab-size", "大小"],
			["--st-fab-opacity", "不透明度"],
			["--st-fab-bg", "背景色"],
			["--st-fab-icon", "图标"],
			["--st-fab-image", "背景图片"],
		]
			.filter(([name]) => getComputedStyle(document.body).getPropertyValue(name).trim() !== "")
			.map(([, label]) => label);
		if (overridden.length) {
			this.contentEl.createEl("p", {
				cls: "st-hint",
				text: `检测到 Style Settings 已设置${overridden.join("、")}，实际悬浮球优先使用那里的值；如需在这里调整，请先在 Style Settings 中重置对应项。`,
			});
		}

		// 预览同步：样式完全由 CSS 变量驱动，与正式悬浮球保持一致。
		const syncPreview = () => {
			preview.classList.remove("is-small", "is-medium", "is-large");
			if (!settings.fabUseStyleSettings) preview.classList.add(`is-${settings.fabSize}`);
			for (const s of BUILTIN_STYLES) {
				preview.classList.toggle(`st-fab--${s.id}`, s.id === settings.activeStyleId);
			}
			preview.style.removeProperty("--st-fab-opacity");
			if (!settings.fabUseStyleSettings) {
				preview.style.setProperty("--st-fab-opacity", String(settings.fabOpacity));
			}
			const vars: Array<[string, string]> = settings.fabUseStyleSettings
				? []
				: [
					["--st-fab-icon", settings.fabIcon.trim() ? JSON.stringify(settings.fabIcon.trim()) : ""],
					["--st-fab-image", settings.fabImage.trim() ? `url("${settings.fabImage.trim()}")` : ""],
					["--st-fab-bg", settings.fabColor.trim()],
				];
			for (const [name, value] of vars) {
				if (value) preview.style.setProperty(name, value);
				else preview.style.removeProperty(name);
			}
			preview.classList.toggle("has-image", !settings.fabUseStyleSettings && !!settings.fabImage.trim());
		};
		syncPreview();

		this.contentEl.createEl("hr");

		new Setting(this.contentEl).setName("样式").addDropdown((dd) => {
			for (const s of BUILTIN_STYLES) dd.addOption(s.id, s.label);
			dd.setValue(settings.activeStyleId);
			dd.onChange(async (value) => {
				settings.activeStyleId = value as BuiltinStyleId;
				await this.plugin.saveSettings();
				syncPreview();
				this.plugin.updateFab();
			});
		});

		new Setting(this.contentEl)
			.setName("尺寸")
			.setDesc("选「中」时跟随 Style Settings 或默认 52px；选「小」「大」时以此处为准。")
			.addDropdown((dd) => {
				for (const s of FAB_SIZES) dd.addOption(s.id, s.label);
				dd.setValue(settings.fabSize);
				dd.onChange(async (value) => {
					settings.fabSize = value as FabSize;
					await this.plugin.saveSettings();
					syncPreview();
					this.plugin.updateFab();
				});
			});

		new Setting(this.contentEl)
			.setName("不透明度")
			.setDesc("悬停或展开时会自动恢复完全不透明；保持 100% 时跟随 Style Settings。")
			.addSlider((slider) =>
				slider
					.setLimits(0.3, 1, 0.05)
					.setValue(settings.fabOpacity)
					.setDynamicTooltip()
					.onChange(async (value) => {
						settings.fabOpacity = value;
						await this.plugin.saveSettings();
						syncPreview();
						this.plugin.updateFab();
					})
			);

		new Setting(this.contentEl)
			.setName("图标")
			.setDesc("文字或 emoji，留空显示「译」；设置了背景图片时以图片为准。")
			.addText((text) => {
				text.setPlaceholder("译");
				text.setValue(settings.fabIcon);
				text.onChange(async (value) => {
					settings.fabIcon = value;
					await this.plugin.saveSettings();
					syncPreview();
					this.plugin.updateFab();
				});
			});

		let imageEl: HTMLInputElement | null = null;
		const imageSetting = new Setting(this.contentEl)
			.setName("背景图片")
			.setDesc("可输入网络地址，或点击「选择图片」从本地导入；本地图片会压缩到 256px 内保存，留空则使用文字图标。");
		imageSetting.addText((text) => {
			imageEl = text.inputEl;
			text.setPlaceholder("https://example.com/icon.png");
			text.setValue(settings.fabImage);
			text.onChange(async (value) => {
				settings.fabImage = value.trim();
				await this.plugin.saveSettings();
				syncPreview();
				this.plugin.updateFab();
			});
		});
		imageSetting.addButton((btn) =>
			btn.setButtonText("选择图片").onClick(() => {
				const input = document.createElement("input");
				input.type = "file";
				input.accept = "image/*";
				input.style.display = "none";
				this.contentEl.appendChild(input);
				input.addEventListener("change", () => {
					const file = input.files?.[0];
					input.remove();
					if (!file) return;
					void readFabImageFile(file)
						.then(async (dataUrl) => {
							settings.fabImage = dataUrl;
							await this.plugin.saveSettings();
							if (imageEl) imageEl.value = dataUrl;
							syncPreview();
							this.plugin.updateFab();
							new Notice("已使用本地图片作为悬浮球背景");
						})
						.catch((error: unknown) => {
							new Notice(error instanceof Error ? error.message : "读取图片失败");
						});
				});
				input.click();
			})
		);
		imageSetting.addButton((btn) =>
			btn.setButtonText("清除").onClick(async () => {
				settings.fabImage = "";
				await this.plugin.saveSettings();
				if (imageEl) imageEl.value = "";
				syncPreview();
				this.plugin.updateFab();
			})
		);

		// 背景预设用色块直接选择，免去手写渐变或颜色值。
		const backgrounds = [
			{ name: "主题", value: "" },
			{ name: "紫色", value: "linear-gradient(135deg, #7c5cff, #a78bfa)" },
			{ name: "蓝色", value: "linear-gradient(135deg, #2563eb, #60a5fa)" },
			{ name: "青色", value: "linear-gradient(135deg, #0891b2, #22d3ee)" },
			{ name: "绿色", value: "linear-gradient(135deg, #059669, #34d399)" },
			{ name: "橙色", value: "linear-gradient(135deg, #ea580c, #fb923c)" },
		];
		const paletteSetting = new Setting(this.contentEl)
			.setName("背景预设")
			.setDesc("用于「强调色渐变」样式；点击色块即可应用，「主题」跟随当前 Obsidian 主题。");
		const palette = paletteSetting.controlEl.createDiv({ cls: "st-fab-palette" });
		let colorText!: HTMLInputElement;
		let colorPicker!: HTMLInputElement;
		const syncColorControls = () => {
			colorText.value = settings.fabColor;
			const hex = settings.fabColor.match(/^#([\da-f]{3}|[\da-f]{6})$/i)?.[1];
			if (hex) {
				colorPicker.value = hex.length === 3
					? `#${hex.split("").map((char) => char + char).join("")}`
					: `#${hex}`;
			}
			palette.querySelectorAll<HTMLButtonElement>("button").forEach((button) => {
				button.classList.toggle("is-active", button.dataset.value === settings.fabColor);
			});
		};
		for (const background of backgrounds) {
			const button = palette.createEl("button", {
				cls: "st-fab-color-swatch",
				attr: { type: "button", title: background.name, "aria-label": `背景：${background.name}` },
			});
			button.dataset.value = background.value;
			button.style.background = background.value ||
				"linear-gradient(135deg, var(--interactive-accent), var(--interactive-accent-hover))";
			if (!background.value) button.textContent = "主题";
			button.addEventListener("click", async () => {
				settings.fabColor = background.value;
				await this.plugin.saveSettings();
				syncColorControls();
				syncPreview();
				this.plugin.updateFab();
			});
		}

		const colorSetting = new Setting(this.contentEl)
			.setName("自定义颜色")
			.setDesc("仅用于「强调色渐变」样式；可用取色器选择纯色，也可输入颜色或 CSS 渐变，留空跟随主题或 Style Settings。");
		colorSetting.addText((text) => {
			colorText = text.inputEl;
			text.setPlaceholder("#7c5cff 或 linear-gradient(...)");
			text.setValue(settings.fabColor);
			text.inputEl.addEventListener("blur", async () => {
				const value = text.inputEl.value.trim();
				if (value && !CSS.supports("background", value)) {
					new Notice("颜色或背景格式无效，请输入 CSS 颜色或渐变");
					text.setValue(settings.fabColor);
					return;
				}
				settings.fabColor = value;
				await this.plugin.saveSettings();
				syncColorControls();
				syncPreview();
				this.plugin.updateFab();
			});
		});
		colorPicker = colorSetting.controlEl.createEl("input", {
			cls: "st-fab-color-picker",
			attr: { type: "color", value: "#7c5cff", "aria-label": "选择悬浮球纯色" },
		});
		colorSetting.controlEl.prepend(colorPicker);
		colorPicker.addEventListener("change", async () => {
			settings.fabColor = colorPicker.value;
			await this.plugin.saveSettings();
			syncColorControls();
			syncPreview();
			this.plugin.updateFab();
		});
		syncColorControls();

		new Setting(this.contentEl)
			.setName("使用 Style Settings 调整外观")
			.setDesc("开启后完全交给 Style Settings；关闭时，只要 Style Settings 里设置过对应变量，也会优先使用那里的值。")
			.addToggle((t) =>
				t.setValue(settings.fabUseStyleSettings).onChange(async (value) => {
					settings.fabUseStyleSettings = value;
					await this.plugin.saveSettings();
					syncPreview();
					this.plugin.updateFab();
				})
			);

		new Setting(this.contentEl)
			.setName("复制样式变量")
			.setDesc("复制一份可直接用于 CSS 片段的悬浮球变量。")
			.addButton((btn) =>
				btn.setButtonText("复制").onClick(async () => {
					const snippet = [
						"/* 插件界面翻译 · 悬浮球 */",
						"body {",
						"\t--st-fab-size: 56px;",
						"\t--st-fab-opacity: 0.9;",
						"\t--st-fab-bg: linear-gradient(135deg, #7c5cff, #a78bfa);",
						"\t--st-fab-color: #ffffff;",
						'\t--st-fab-icon: "🌐";',
						"\t--st-fab-icon-size: 22px;",
						"\t--st-fab-radius: 50%;",
						"\t--st-fab-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);",
						'\t--st-fab-image: none;',
						"}",
					].join("\n");
					try {
						await navigator.clipboard.writeText(snippet);
						new Notice("样式变量已复制，可粘贴到 CSS 片段或 Style Settings");
					} catch {
						new Notice("复制失败，请手动选择变量文本");
					}
				})
			);

		this.contentEl.createEl("hr");

		new Setting(this.contentEl)
			.setName("重置位置")
			.setDesc("清除记住的拖动位置，让悬浮球回到屏幕右下角。")
			.addButton((btn) =>
				btn.setButtonText("重置位置").onClick(() => {
					this.plugin.resetFabPosition();
					new Notice("位置已重置，下次打开设置页时生效");
				})
			);
	}

	onClose(): void {
		this.contentEl.empty();
		this._afterClose?.();
	}
}

/* ============================================================
   正则排除规则 Modal
   ============================================================ */

class ExcludePatternsModal extends Modal {
	private readonly _afterClose?: () => void;

	constructor(
		app: App,
		private readonly plugin: SettingsPageTranslator,
		onClose?: () => void
	) {
		super(app);
		this._afterClose = onClose;
	}

	onOpen(): void {
		this.titleEl.setText("排除规则");
		this.modalEl.addClass("st-exclude-modal");
		modalSkipContent(this.contentEl);
		const { contentEl } = this;

		contentEl.createEl("p", {
			cls: "st-hint",
			text: "逐条添加正则表达式（不区分大小写），输入时会实时匹配已翻译的原文；命中后不会出现在选译清单，也不会自动翻译。",
		});
		const originals = this.plugin.cache.listOriginals();
		const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const list = contentEl.createDiv({ cls: "st-rule-list" });
		const rows: HTMLInputElement[] = [];
		const addRow = (value = "") => {
			const item = list.createDiv({ cls: "st-rule-item" });
			const row = item.createDiv({ cls: "st-rule-row" });
			const input = row.createEl("input", {
				cls: "st-rule-input",
				attr: { type: "text", spellcheck: "false", placeholder: "例如：^v?\\d+\\.\\d+" },
			});
			input.value = value;
			const match = item.createDiv({ cls: "st-rule-match" });
			let timer: number | null = null;
			const update = () => {
				if (timer !== null) window.clearTimeout(timer);
				timer = window.setTimeout(() => {
					timer = null;
					if (!item.isConnected) return;
					match.textContent = "";
					match.classList.remove("is-invalid");
					row.classList.remove("is-invalid");
					const pattern = input.value.trim();
					if (!pattern) return;
					let regexp: RegExp;
					try {
						regexp = new RegExp(pattern, "i");
					} catch {
						row.classList.add("is-invalid");
						match.classList.add("is-invalid");
						match.textContent = "正则无效";
						return;
					}
					let total = 0;
					const samples: string[] = [];
					for (const text of originals) {
						if (!regexp.test(text)) continue;
						total += 1;
						if (samples.length < 3) samples.push(text);
					}
					if (total === 0) {
						match.textContent = originals.length === 0 ? "暂无已翻译内容可供测试" : "未匹配到已翻译原文";
						return;
					}
					match.textContent = `匹配已翻译原文 ${total} 条：`;
					for (const sample of samples) {
						const chip = match.createEl("button", {
							cls: "st-rule-sample",
							text: sample,
							attr: { type: "button", title: "点击生成这条原文的精确规则" },
						});
						chip.addEventListener("click", () => {
							input.value = `^${escapeRegExp(sample)}$`;
							update();
						});
					}
				}, 180);
			};
			input.addEventListener("input", () => {
				row.classList.remove("is-invalid");
				update();
			});
			const remove = row.createEl("button", {
				cls: "st-rule-remove",
				text: "×",
				attr: { type: "button", "aria-label": "删除这条规则" },
			});
			remove.addEventListener("click", () => {
				if (timer !== null) window.clearTimeout(timer);
				const index = rows.indexOf(input);
				if (index >= 0) rows.splice(index, 1);
				item.remove();
			});
			rows.push(input);
			update();
		};
		for (const pattern of this.plugin.settings.excludePatterns) addRow(pattern);

		const error = contentEl.createDiv({ cls: "st-hint st-exclude-error" });
		const actions = contentEl.createDiv({ cls: "st-rule-actions" });
		actions.createEl("button", { text: "＋ 添加规则" }).addEventListener("click", () => {
			addRow();
			rows[rows.length - 1]?.focus();
		});
		actions.createEl("button", { text: "恢复默认" }).addEventListener("click", () => {
			rows.splice(0, rows.length);
			list.empty();
			for (const pattern of DEFAULT_EXCLUDE_PATTERNS) addRow(pattern);
			error.textContent = "";
		});

		const footer = contentEl.createDiv({ cls: "st-exclude-footer" });
		footer.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
		footer.createEl("button", { text: "保存", cls: "mod-cta" }).addEventListener("click", async () => {
			const patterns: string[] = [];
			const invalid: string[] = [];
			for (const input of rows) {
				const pattern = input.value.trim();
				if (!pattern) continue;
				try {
					new RegExp(pattern, "i");
					patterns.push(pattern);
				} catch {
					invalid.push(pattern);
					input.parentElement?.classList.add("is-invalid");
				}
			}
			if (invalid.length > 0) {
				error.textContent = `正则无效：${invalid[0]}`;
				return;
			}
			const unique = Array.from(new Set(patterns));
			this.plugin.settings.excludePatterns = unique;
			await this.plugin.saveSettings();
			this.plugin.reapplyExclusions();
			new Notice(`已保存 ${unique.length} 条排除规则`);
			this.close();
		});
	}

	onClose(): void {
		this.contentEl.empty();
		this._afterClose?.();
	}
}

/* ============================================================
   不翻译名单编辑 Modal
   ============================================================ */

class SkipListModal extends Modal {
	private readonly _afterClose?: () => void;

	constructor(
		app: App,
		private readonly plugin: SettingsPageTranslator,
		onClose?: () => void
	) {
		super(app);
		this._afterClose = onClose;
	}

	onOpen(): void {
		this.titleEl.setText("不翻译名单");
		this.modalEl.addClass("st-skip-modal");
		modalSkipContent(this.contentEl);
		const { contentEl } = this;
		const lines = this.plugin.getGlobalSkips();

		contentEl.createEl("p", {
			text: `逐条维护原文（精确匹配）。命中的内容在任何设置页都不会被翻译，已翻译的会自动恢复。当前共 ${lines.length} 条。`,
			cls: "st-hint",
		});

		const list = contentEl.createDiv({ cls: "st-rule-list" });
		const rows: HTMLInputElement[] = [];
		const addRow = (value = "") => {
			const row = list.createDiv({ cls: "st-rule-row" });
			const input = row.createEl("input", {
				cls: "st-rule-input",
				attr: { type: "text", placeholder: "输入要保持原文的文本" },
			});
			input.value = value;
			const remove = row.createEl("button", {
				cls: "st-rule-remove",
				text: "×",
				attr: { type: "button", "aria-label": "删除这条" },
			});
			remove.addEventListener("click", () => {
				const index = rows.indexOf(input);
				if (index >= 0) rows.splice(index, 1);
				row.remove();
			});
			rows.push(input);
		};
		for (const line of lines) addRow(line);

		const actions = contentEl.createDiv({ cls: "st-rule-actions" });
		actions.createEl("button", { text: "＋ 添加一条" }).addEventListener("click", () => {
			addRow();
			rows[rows.length - 1]?.focus();
		});

		const footer = contentEl.createDiv({ cls: "st-rule-footer" });
		footer
			.createEl("button", { text: "清空", cls: "mod-warning" })
			.addEventListener("click", async () => {
				this.plugin.applySkipList([]);
				new Notice("不翻译名单已清空");
				this._afterClose?.();
				this.close();
			});
		footer.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
		footer.createEl("button", { text: "保存", cls: "mod-cta" }).addEventListener("click", async () => {
			const arr = Array.from(new Set(
				rows.map((input) => input.value.trim()).filter(Boolean)
			));
			this.plugin.applySkipList(arr);
			new Notice(`已保存 ${arr.length} 条`);
			this._afterClose?.();
			this.close();
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/* ============================================================
   配置备份与恢复 Modal
   ============================================================ */

interface TranslatorBackup {
	type: "settings-page-translator-backup";
	version: 1;
	exportedAt: string;
	apis: ApiEntry[];
	activeApiId: string | null;
	pluginProfiles: Record<string, PluginProfile>;
	skip: string[];
	excludePatterns?: string[];
	targetLang?: string;
	glossary?: string;
	allowKeylessApi?: boolean;
	autoTranslate?: boolean;
	cache: Record<string, Record<string, string>>;
	/** 原文所属插件，用于恢复按插件隔离的缓存。 */
	owners?: Record<string, Record<string, string>>;
}

class BackupModal extends Modal {
	private includeKeys = false;
	private backupText = "";
	private readonly _afterClose?: () => void;

	constructor(
		app: App,
		private readonly plugin: SettingsPageTranslator,
		onClose?: () => void
	) {
		super(app);
		this._afterClose = onClose;
	}

	onOpen(): void {
		this.titleEl.setText("配置备份与恢复");
		this.modalEl.addClass("st-backup-modal");
		modalSkipContent(this.contentEl);
		const { contentEl } = this;

		new Setting(contentEl)
			.setName("导出时包含 API Key")
			.setDesc("默认关闭。开启后备份文件会包含明文密钥，请妥善保管。")
			.addToggle((toggle) => toggle.setValue(this.includeKeys).onChange((value) => {
				this.includeKeys = value;
			}));

		const actions = contentEl.createDiv({ cls: "st-backup-actions" });
		actions.createEl("button", { text: "下载备份", cls: "mod-cta" }).addEventListener("click", () => {
			this.exportBackup(true);
		});
		actions.createEl("button", { text: "生成 JSON" }).addEventListener("click", () => {
			this.exportBackup(false);
		});
		actions.createEl("button", { text: "复制 JSON" }).addEventListener("click", async () => {
			if (!this.backupText) this.exportBackup(false);
			try {
				await navigator.clipboard.writeText(this.backupText);
				new Notice("备份 JSON 已复制");
			} catch {
				new Notice("复制失败，请手动复制下方 JSON");
			}
		});

		const fileInput = contentEl.createEl("input", {
			attr: { type: "file", accept: ".json,application/json" },
			cls: "st-backup-file",
		});
		fileInput.addEventListener("change", async () => {
			const file = fileInput.files?.[0];
			if (!file) return;
			try {
				this.backupText = await file.text();
				textarea.value = this.backupText;
				new Notice("备份文件已读取，请确认后点击「合并导入」");
			} catch {
				new Notice("读取备份文件失败");
			}
		});

		const textarea = contentEl.createEl("textarea", {
			attr: {
				rows: "10",
				placeholder: "导出的 JSON 会显示在这里；也可以直接粘贴备份 JSON。",
			},
			cls: "st-backup-text",
		});
		textarea.addEventListener("input", () => {
			this.backupText = textarea.value;
		});

		contentEl.createEl("p", {
			cls: "st-hint",
			text: "导入采用合并方式：同 ID 接口会更新，未包含的 API Key 保留本地原值；忽略名单和译文缓存会合并，不会清空现有数据。目标语言属于本机偏好，不会被备份覆盖。",
		});
		new Setting(contentEl).setName("恢复配置").addButton((btn) =>
			btn.setButtonText("合并导入").setCta().onClick(async () => {
				btn.setDisabled(true).setButtonText("导入中…");
				try {
					await this.importBackup();
					this._afterClose?.();
					this.close();
				} catch (error) {
					new Notice(`导入失败：${error instanceof Error ? error.message : String(error)}`);
				} finally {
					btn.setDisabled(false).setButtonText("合并导入");
				}
			})
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private exportBackup(download: boolean): void {
		const settings = this.plugin.settings;
		const payload: TranslatorBackup = {
			type: "settings-page-translator-backup",
			version: 1,
			exportedAt: new Date().toISOString(),
			apis: settings.apis.map((api) => ({
				...api,
				apiKey: this.includeKeys ? api.apiKey : "",
			})),
			activeApiId: settings.activeApiId,
			pluginProfiles: JSON.parse(JSON.stringify(settings.pluginProfiles)) as Record<string, PluginProfile>,
			skip: this.plugin.getGlobalSkips(),
			excludePatterns: [...settings.excludePatterns],
			targetLang: settings.targetLang,
			glossary: settings.glossary,
			allowKeylessApi: settings.allowKeylessApi,
			autoTranslate: settings.autoTranslate,
			cache: this.plugin.cache.exportEntries(),
			owners: this.plugin.cache.exportOwners(),
		};
		this.backupText = JSON.stringify(payload, null, 2);
		const textarea = this.contentEl.querySelector<HTMLTextAreaElement>(".st-backup-text");
		if (textarea) textarea.value = this.backupText;
		if (download) {
			const blob = new Blob([this.backupText], { type: "application/json" });
			const url = URL.createObjectURL(blob);
			const link = document.createElement("a");
			link.href = url;
			link.download = `settings-page-translator-backup-${new Date().toISOString().slice(0, 10)}.json`;
			link.click();
			window.setTimeout(() => URL.revokeObjectURL(url), 1000);
			new Notice(this.includeKeys ? "备份已下载（包含 API Key）" : "备份已下载（不含 API Key）");
		} else {
			new Notice("备份 JSON 已生成");
		}
	}

	private async importBackup(): Promise<void> {
		if (this.backupText.length > 10 * 1024 * 1024) {
			throw new Error("备份内容超过 10MB，已取消导入");
		}
		let parsed: Partial<TranslatorBackup>;
		try {
			parsed = JSON.parse(this.backupText) as Partial<TranslatorBackup>;
		} catch {
			throw new Error("备份内容不是有效的 JSON");
		}
		if (parsed.type !== "settings-page-translator-backup" || parsed.version !== 1) {
			throw new Error("不是有效的设置页翻译插件备份");
		}
		const settings = this.plugin.settings;
		const existing = new Map(settings.apis.map((api) => [api.id, api]));
		let apiCount = 0;
		if (Array.isArray(parsed.apis)) {
			for (const raw of parsed.apis) {
				if (!raw || typeof raw !== "object") continue;
				const id = typeof raw.id === "string" && raw.id ? raw.id : uid();
				const previous = existing.get(id);
				const entry: ApiEntry = {
					id,
					name: typeof raw.name === "string" ? raw.name : "未命名接口",
					baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl : "",
					apiKey: typeof raw.apiKey === "string" && raw.apiKey
						? raw.apiKey : previous?.apiKey ?? "",
					model: typeof raw.model === "string" ? raw.model : "",
					extraPrompt: typeof raw.extraPrompt === "string" ? raw.extraPrompt : "",
				};
				existing.set(id, entry);
				apiCount += 1;
			}
		}
		settings.apis = Array.from(existing.values());
		if (parsed.activeApiId === null) {
			settings.activeApiId = null;
		} else if (
			parsed.activeApiId === FREE_PROVIDER_IDS.mymemory ||
			parsed.activeApiId === FREE_PROVIDER_IDS.libretranslate ||
			parsed.activeApiId === FREE_PROVIDER_IDS.deepl
		) {
			settings.activeApiId = parsed.activeApiId;
		} else if (parsed.activeApiId && existing.has(parsed.activeApiId)) {
			settings.activeApiId = parsed.activeApiId;
		} else {
			settings.activeApiId = null;
		}

		if (parsed.pluginProfiles && typeof parsed.pluginProfiles === "object") {
			const imported = normalizeSettings({ pluginProfiles: parsed.pluginProfiles }).pluginProfiles;
			settings.pluginProfiles = { ...settings.pluginProfiles, ...imported };
		}
		if (Array.isArray(parsed.skip)) {
			this.plugin.applySkipList([
				...this.plugin.getGlobalSkips(),
				...parsed.skip.filter((x): x is string => typeof x === "string"),
			]);
		}
		if (Array.isArray(parsed.excludePatterns)) {
			settings.excludePatterns = Array.from(new Set([
				...settings.excludePatterns,
				...parsed.excludePatterns.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean),
			]));
		}
		if (typeof parsed.glossary === "string") settings.glossary = parsed.glossary;
		if (typeof parsed.allowKeylessApi === "boolean") settings.allowKeylessApi = parsed.allowKeylessApi;
		if (typeof parsed.autoTranslate === "boolean") settings.autoTranslate = parsed.autoTranslate;
		const cacheResult = parsed.cache
			? await this.plugin.cache.importEntries(parsed.cache, parsed.owners)
			: { imported: 0, skipped: 0 };
		await this.plugin.saveSettings();
		this.plugin.reapplyExclusions();
		await this.plugin.cache.flush();
		const skippedNote = cacheResult.skipped > 0
			? `，已跳过 ${cacheResult.skipped} 条超长或超额数据`
			: "";
		new Notice(`导入完成：${apiCount} 个接口，${cacheResult.imported} 条缓存有新增或更新${skippedNote}`);
	}
}

/* ============================================================
   译文缓存编辑 Modal
   ============================================================ */

class TranslationCacheModal extends Modal {
	private lang = "";
	private query = "";
	private listEl!: HTMLElement;
	private countEl!: HTMLElement;

	constructor(
		app: App,
		private readonly plugin: SettingsPageTranslator
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText("编辑译文缓存");
		this.modalEl.addClass("st-cache-modal");
		modalSkipContent(this.contentEl);
		const { contentEl } = this;

		this.lang = this.plugin.getTargetLang();

		const toolbar = contentEl.createDiv({ cls: "st-cache-toolbar" });
		const search = new SearchComponent(toolbar);
		search.setPlaceholder("搜索原文或译文…");
		search.onChange((value) => {
			this.query = value.trim().toLowerCase();
			this.renderList();
		});

		this.countEl = contentEl.createDiv({ cls: "st-hint" });
		contentEl.createDiv({
			cls: "st-hint",
			text: `最多保留 ${CACHE_MAX_ENTRIES.toLocaleString()} 条；超过 ${CACHE_TTL_DAYS} 天未使用的译文会自动清理，并在下次需要时重新翻译。`,
		});
		this.listEl = contentEl.createDiv({ cls: "st-cache-list" });
		this.renderList();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private renderList(): void {
		const entries = this.plugin.cache.entriesWithOwner(this.lang)
			.filter(({ original, translated }) =>
				!this.query || original.toLowerCase().includes(this.query) || translated.toLowerCase().includes(this.query)
			)
			.sort((a, b) => a.original.localeCompare(b.original) || a.owner.localeCompare(b.owner));
		this.listEl.empty();
		this.countEl.textContent = entries.length > 100
			? `找到 ${entries.length} 条，仅显示前 100 条；可继续搜索缩小范围。`
			: `共 ${entries.length} 条译文，按插件分别保存；修改后点击「保存」立即生效。`;
		if (entries.length === 0) {
			this.listEl.createEl("p", { text: "没有匹配的译文。", cls: "st-hint" });
			return;
		}

		for (const entry of entries.slice(0, 100)) {
			const row = this.listEl.createDiv({ cls: "st-cache-row" });
			const originalEl = row.createDiv({ cls: "st-cache-original" });
			originalEl.createSpan({
				cls: "st-cache-owner",
				text: this.ownerLabel(entry.owner),
				attr: { title: entry.owner === "_global" ? "未归属任何插件" : entry.owner },
			});
			originalEl.createSpan({ text: entry.original, attr: { title: entry.original } });
			const input = row.createEl("textarea", { cls: "st-cache-translation" });
			input.rows = 2;
			input.value = entry.translated;
			const save = row.createEl("button", { text: "保存", cls: "st-cache-save mod-cta" });
			save.addEventListener("click", async () => {
				const next = input.value.trim();
				if (!next) {
					new Notice("译文不能为空");
					return;
				}
				save.disabled = true;
				try {
					this.plugin.cache.set(entry.original, this.lang, next, entry.owner);
					await this.plugin.cache.flush();
					this.plugin.applyEditedTranslation(entry.original, this.lang, entry.owner);
					save.textContent = "已保存";
					window.setTimeout(() => { save.textContent = "保存"; }, 1200);
				} finally {
					save.disabled = false;
				}
			});
		}
	}

	/** 缓存归属的展示名：优先插件名，无法识别时显示插件 ID。 */
	private ownerLabel(owner: string): string {
		if (owner === "_global") return "通用";
		const manifests = (this.plugin.app as unknown as {
			plugins?: { manifests?: Record<string, { name?: string }> };
		}).plugins?.manifests;
		return manifests?.[owner]?.name || owner;
	}
}
