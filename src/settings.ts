import { App, DropdownComponent, Modal, Notice, PluginSettingTab, SearchComponent, Setting, ToggleComponent, setIcon } from "obsidian";
import type SettingsPageTranslator from "./main";
import { CACHE_MAX_ENTRIES, CACHE_TTL_DAYS } from "./cache";
import { normalizeControlRules } from "./controls";
import { FREE_PROVIDER_IDS, translateTexts } from "./translator";
import { DEEPL_API_KEY_SECRET, LIBRE_API_KEY_SECRET } from "./secrets";

/* ---------- 类型 ---------- */

export type FabSize = "small" | "medium" | "large";
export type FabPreset = "accent" | "glass" | "ink" | "custom";
export type FabShape = "circle" | "pill" | "squircle";
/** 轻点悬浮球执行的动作。 */
export type FabTapAction = "review" | "translate" | "toggle-plugin" | "retranslate";

export interface ApiEntry {
	id: string;
	name: string;
	baseUrl: string;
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
	/** 仅对当前插件生效的「不翻译控件」规则（如 setting:enable sync）。 */
	disabledControls?: string[];
}

export interface PluginSettings {
	/** 替换翻译内容：把缓存译文应用到界面，不发起网络请求。 */
	enabled: boolean;
	/** 自动翻译：发现未翻译文本时自动调用接口；平时可关闭，需要时再打开。 */
	autoTranslate: boolean;
	showInModalButton: boolean;
	/** 轻点悬浮球执行的动作；长按始终打开功能菜单。 */
	fabTapAction: FabTapAction;
	fabSize: FabSize;
	fabOpacity: number;
	/** 悬浮球预设外观：强调色 / 毛玻璃 / 墨色 / 自定义。 */
	fabPreset: FabPreset;
	/** 自定义预设下的主色（#rrggbb），文字颜色按亮度自动取黑或白。 */
	fabColor: string;
	/** 悬浮球形状：圆形 / 胶囊 / 圆角方形。 */
	fabShape: FabShape;
	activeApiId: string | null;
	apis: ApiEntry[];
	pluginProfiles: Record<string, PluginProfile>;
	/** 用户标记为「不翻译」的原文，保存到插件数据，更新插件后也不会丢失。 */
	ignoredStrings: string[];
	/** 在非插件设置页里通过「选择控件」标记为不翻译的控件规则。 */
	disabledControls: string[];
	/** 保护用户创建的内容：模板名、预设名、选项名、标签等保持原文。 */
	protectUserContent: boolean;
	/** 用户内容区域选择器；命中的文字不进入翻译。 */
	userContentSelectors: string[];
	/** 译文目标语言；缓存按语言分别保存。 */
	targetLang: string;
	/** 接口卡片展开状态（接口 id → 是否展开）；未记录时仅当前启用的接口默认展开。 */
	apiCardExpanded: Record<string, boolean>;
	/** LibreTranslate 服务器地址；公共实例可替换为自建地址。 */
	libreEndpoint: string;
	/** 是否已经看过首次使用说明。 */
	guideSeen: boolean;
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

/** 悬浮球预设外观（id 直接映射 styles.css 里的 st-fab--xxx class） */
export const FAB_PRESETS: { id: FabPreset; label: string; desc: string }[] = [
	{ id: "accent", label: "强调色", desc: "跟随主题色" },
	{ id: "glass", label: "毛玻璃", desc: "浅底模糊" },
	{ id: "ink", label: "墨色", desc: "深底白字" },
	{ id: "custom", label: "自定义", desc: "自选主色" },
];

/** 自定义主色的快捷色板。 */
export const FAB_COLORS: { value: string; label: string }[] = [
	{ value: "#4f46e5", label: "靛蓝" },
	{ value: "#2563eb", label: "蓝色" },
	{ value: "#0d9488", label: "青绿" },
	{ value: "#16a34a", label: "绿色" },
	{ value: "#d97706", label: "琥珀" },
	{ value: "#e11d48", label: "玫红" },
	{ value: "#7c3aed", label: "紫罗兰" },
	{ value: "#334155", label: "石墨" },
];

export const DEFAULT_FAB_COLOR = FAB_COLORS[0].value;

/** 按背景色亮度选择对比文字色，浅色底用深字，深色底用白字。 */
export function fabContrastColor(hex: string): string {
	const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
	if (!match) return "#ffffff";
	const value = parseInt(match[1], 16);
	const r = (value >> 16) & 255;
	const g = (value >> 8) & 255;
	const b = value & 255;
	const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
	return luminance > 0.68 ? "#111827" : "#ffffff";
}

/** 悬浮球形态：圆形最省空间，胶囊更易点按，圆角方形兼顾两者。 */
export const FAB_SHAPES: { id: FabShape; label: string }[] = [
	{ id: "circle", label: "圆形" },
	{ id: "pill", label: "胶囊" },
	{ id: "squircle", label: "圆角" },
];

/** 默认保护的用户内容区域：常见用户命名列表项、模板/预设/文件/标签等。 */
export const DEFAULT_USER_CONTENT_SELECTORS = [
	".choiceListItemName",
	"[data-choice-id]",
	"[data-user-content]",
	"[data-user-defined]",
	".user-content",
	".user-defined",
	".custom-item-name",
	".template-name",
	".preset-name",
	".tag",
	".nav-file-title",
	".nav-folder-title",
	"[data-path]",
	"[data-tag]",
];

/** 悬浮球尺寸档位（移动端会自动放大触控面积） */
export const FAB_SIZES: { id: FabSize; label: string }[] = [
	{ id: "small", label: "小" },
	{ id: "medium", label: "中" },
	{ id: "large", label: "大" },
];

/** 轻点悬浮球可执行的动作。 */
export const FAB_TAP_ACTIONS: { id: FabTapAction; label: string }[] = [
	{ id: "review", label: "打开选译（默认）" },
	{ id: "translate", label: "翻译当前页面" },
	{ id: "retranslate", label: "忽略缓存重新翻译当前页面" },
	{ id: "toggle-plugin", label: "开启/关闭当前插件翻译" },
];

export const API_PRESETS: Array<Omit<ApiEntry, "id">> = [
	{
		name: "OpenAI",
		baseUrl: "https://api.openai.com/v1",
		model: "gpt-4o-mini",
		extraPrompt: "",
	},
	{
		name: "DeepSeek",
		baseUrl: "https://api.deepseek.com/v1",
		model: "deepseek-chat",
		extraPrompt: "",
	},
	{
		name: "阿里云 DashScope（通义）",
		baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
		model: "qwen-plus",
		extraPrompt: "",
	},
	{
		name: "百度千帆",
		baseUrl: "https://qianfan.baidubce.com/v2",
		model: "ernie-speed-8k",
		extraPrompt: "",
	},
	{
		name: "月之暗面 Kimi",
		baseUrl: "https://api.moonshot.cn/v1",
		model: "moonshot-v1-8k",
		extraPrompt: "",
	},
	{
		name: "本地 Ollama",
		baseUrl: "http://localhost:11434/v1",
		model: "llama3.1",
		extraPrompt: "",
	},
	{
		name: "Gemini（免费额度）",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
		model: "gemini-2.5-flash",
		extraPrompt: "",
	},
	{
		name: "Groq（免费额度）",
		baseUrl: "https://api.groq.com/openai/v1",
		model: "llama-3.3-70b-versatile",
		extraPrompt: "",
	},
	{
		name: "OpenRouter（免费模型）",
		baseUrl: "https://openrouter.ai/api/v1",
		model: "meta-llama/llama-3.3-70b-instruct:free",
		extraPrompt: "",
	},
	{
		name: "硅基流动（免费模型）",
		baseUrl: "https://api.siliconflow.cn/v1",
		model: "Qwen/Qwen2.5-7B-Instruct",
		extraPrompt: "",
	},
];

export const DEFAULT_SETTINGS: PluginSettings = {
	enabled: true,
	autoTranslate: false,
	showInModalButton: true,
	fabTapAction: "review",
	fabSize: "medium",
	fabOpacity: 1,
	fabPreset: "accent",
	fabColor: DEFAULT_FAB_COLOR,
	fabShape: "circle",
	activeApiId: null,
	apis: [],
	pluginProfiles: {},
	ignoredStrings: [],
	disabledControls: [],
	protectUserContent: true,
	userContentSelectors: [...DEFAULT_USER_CONTENT_SELECTORS],
	targetLang: "简体中文",
	apiCardExpanded: {},
	libreEndpoint: "https://translate.terraprint.co",
	guideSeen: false,
};

export function normalizeSettings(raw: unknown): PluginSettings {
	const source = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
	const s: PluginSettings = {
		...DEFAULT_SETTINGS,
		apis: [],
		pluginProfiles: {},
		ignoredStrings: [],
		disabledControls: [],
		protectUserContent: true,
		userContentSelectors: [...DEFAULT_USER_CONTENT_SELECTORS],
		apiCardExpanded: {},
	};
	// 只接受当前设置字段：未知字段直接丢弃，不再写回 data.json。
	for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof PluginSettings>) {
		if (key in source) (s as unknown as Record<string, unknown>)[key] = source[key];
	}
	if (!Array.isArray(s.apis)) s.apis = [];
	s.apis = s.apis
		.filter((api): api is ApiEntry => !!api && typeof api === "object")
		.map((api) => ({
			id: typeof api.id === "string" && api.id ? api.id : uid(),
			name: typeof api.name === "string" && api.name ? api.name : "未命名接口",
			baseUrl: typeof api.baseUrl === "string" ? api.baseUrl : "",
			model: typeof api.model === "string" ? api.model : "",
			extraPrompt: typeof api.extraPrompt === "string" ? api.extraPrompt : "",
		}));
	// 允许所有接口都处于关闭状态，此时使用自动回退；仅清除已失效的接口 ID。
	// 内置免费接口（MyMemory / LibreTranslate / DeepL）不是自定义 apis 条目，必须一并保留。
	const builtinFreeIds: string[] = Object.values(FREE_PROVIDER_IDS);
	if (
		s.activeApiId &&
		!builtinFreeIds.includes(s.activeApiId) &&
		!s.apis.some((api) => api.id === s.activeApiId)
	) {
		s.activeApiId = null;
	}

	// 接口卡片展开状态：只保留布尔值，非法数据回退为空对象。
	if (
		!s.apiCardExpanded ||
		typeof s.apiCardExpanded !== "object" ||
		Array.isArray(s.apiCardExpanded)
	) {
		s.apiCardExpanded = {};
	} else {
		const expanded: Record<string, boolean> = {};
		for (const [id, value] of Object.entries(s.apiCardExpanded)) {
			if (id && typeof value === "boolean") expanded[id] = value;
		}
		s.apiCardExpanded = expanded;
	}
	if (!s.pluginProfiles || typeof s.pluginProfiles !== "object" || Array.isArray(s.pluginProfiles)) {
		s.pluginProfiles = {};
	}
	if (!Array.isArray(s.ignoredStrings)) {
		s.ignoredStrings = [];
	} else {
		s.ignoredStrings = s.ignoredStrings
			.filter((x): x is string => typeof x === "string")
			.map((x) => x.trim())
			.filter(Boolean);
	}
	if (!Array.isArray(s.disabledControls)) {
		s.disabledControls = [];
	} else {
		s.disabledControls = normalizeControlRules(s.disabledControls);
	}
	if (typeof s.protectUserContent !== "boolean") s.protectUserContent = true;
	if (!Array.isArray(s.userContentSelectors)) {
		s.userContentSelectors = [...DEFAULT_USER_CONTENT_SELECTORS];
	} else {
		s.userContentSelectors = Array.from(
			new Set(
				s.userContentSelectors
					.filter((x): x is string => typeof x === "string")
					.map((x) => x.trim())
					.filter(Boolean)
			)
		);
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
			disabledControls: normalizeControlRules(profile?.disabledControls),
		};
		// 全部为空时删除该条，避免设置里残留空配置。
		if (
			clean.enabled === undefined &&
			clean.autoTranslate === undefined &&
			clean.skip.length === 0 &&
			(clean.disabledControls?.length ?? 0) === 0
		) {
			delete s.pluginProfiles[id];
			continue;
		}
		s.pluginProfiles[id] = clean;
	}
	if (!s.fabPreset || !FAB_PRESETS.some((preset) => preset.id === s.fabPreset)) {
		s.fabPreset = "accent";
	}
	if (!s.fabShape || !FAB_SHAPES.some((shape) => shape.id === s.fabShape)) {
		s.fabShape = "circle";
	}
	if (typeof s.fabColor !== "string" || !/^#[0-9a-f]{6}$/i.test(s.fabColor.trim())) {
		s.fabColor = DEFAULT_FAB_COLOR;
	} else {
		s.fabColor = s.fabColor.trim().toLowerCase();
	}
	const targetLang = typeof s.targetLang === "string" ? s.targetLang.trim() : "";
	s.targetLang = targetLang && targetLang.length <= 40 ? targetLang : "简体中文";
	if (!FAB_TAP_ACTIONS.some((a) => a.id === s.fabTapAction)) s.fabTapAction = "review";
	if (typeof s.fabOpacity !== "number" || !Number.isFinite(s.fabOpacity)) s.fabOpacity = 1;
	s.fabOpacity = Math.min(1, Math.max(0.3, s.fabOpacity));
	if (!s.fabSize || !FAB_SIZES.some((size) => size.id === s.fabSize)) s.fabSize = "medium";
	if (typeof s.libreEndpoint !== "string") s.libreEndpoint = DEFAULT_SETTINGS.libreEndpoint;
	s.libreEndpoint = s.libreEndpoint.trim() || DEFAULT_SETTINGS.libreEndpoint;
	if (typeof s.autoTranslate !== "boolean") s.autoTranslate = false;
	if (typeof s.guideSeen !== "boolean") s.guideSeen = false;
	return s;
}

export function newApiEntry(): ApiEntry {
	return {
		id: uid(),
		name: "未命名接口",
		baseUrl: "",
		model: "",
		extraPrompt: "",
	};
}

/** 根据下拉选项值生成新接口；空值或未知预设返回 null。 */
export function createApiEntryFromSelection(selected: string): ApiEntry | null {
	if (selected === "__blank__") return newApiEntry();
	const preset = API_PRESETS.find((item) => item.name === selected);
	return preset ? { ...preset, id: uid() } : null;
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

		const service = createSection("翻译接口与语言", "当前接口与目标语言", "languages");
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

		const profileCount = Object.keys(settings.pluginProfiles).length;
		const disabledCount = Object.values(settings.pluginProfiles)
			.filter((profile) => profile.enabled === false).length;
		const profileSummary = profileCount === 0
			? "尚未设置，所有插件跟随全局开关。"
			: `已为 ${profileCount} 个插件覆盖设置（停用 ${disabledCount} 个），优先于全局设置。`;
		const rules = createSection("翻译规则", "按插件覆盖设置，逐条保留原文", "filter");
		const profileRow = new Setting(rules)
			.setName("插件级规则")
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
		new Setting(rules)
			.setName("不翻译名单")
			.setDesc(`共 ${this.plugin.getGlobalSkips().length} 条原文保持原样。`)
			.addButton((btn) =>
				btn.setButtonText("编辑名单").onClick(
					() => new SkipListModal(this.app, this.plugin, () => this.refreshPreservingScroll()).open()
				)
			);
		new Setting(rules)
			.setName("用户创建的内容")
			.setDesc(
				settings.protectUserContent
					? `模板名、预设名、选项名、标签等用户命名的文字保持原文；当前保护 ${settings.userContentSelectors.length} 类区域。`
					: "已关闭：用户命名的文字也可能被翻译。"
			)
			.addToggle((toggle) =>
				toggle.setValue(settings.protectUserContent).onChange(async (value) => {
					settings.protectUserContent = value;
					this.plugin.applyUserContentSettings();
					await this.plugin.saveSettings();
					this.refreshPreservingScroll();
				})
			)
			.addButton((btn) =>
				btn.setButtonText("编辑范围").onClick(
					() => new UserContentModal(this.app, this.plugin, () => this.refreshPreservingScroll()).open()
				)
			);

		const behavior = createSection("悬浮球与快捷入口", "显示、点击动作与外观", "mouse-pointer-2");
		new Setting(behavior)
			.setName("显示悬浮球")
			.setDesc("轻点执行下方动作，长按更多操作；拖动可移动位置。")
			.addToggle((toggle) =>
				toggle.setValue(settings.showInModalButton).onChange(async (value) => {
					settings.showInModalButton = value;
					await this.plugin.saveSettings();
					this.plugin.updateFab();
				})
			);

		new Setting(behavior)
			.setName("轻点悬浮球")
			.setDesc("选择轻点悬浮球时执行的动作；长按始终打开功能菜单。")
			.addDropdown((dropdown) => {
				for (const action of FAB_TAP_ACTIONS) {
					dropdown.addOption(action.id, action.label);
				}
				dropdown.setValue(settings.fabTapAction).onChange(async (value) => {
					settings.fabTapAction = value as FabTapAction;
					await this.plugin.saveSettings();
				});
			});

		const presetLabel = FAB_PRESETS.find((preset) => preset.id === settings.fabPreset)?.label ?? "强调色";
		const sizeLabel = FAB_SIZES.find((size) => size.id === settings.fabSize)?.label ?? "中";
		new Setting(behavior)
			.setName("悬浮球外观")
			.setDesc(`${presetLabel} · ${sizeLabel} · 不透明度 ${Math.round(settings.fabOpacity * 100)}%`)
			.addButton((btn) =>
				btn.setButtonText("调整外观").onClick(
					() => new FabAppearanceModal(this.app, this.plugin, () => this.refreshPreservingScroll()).open()
				)
			);

		const data = createSection("缓存与备份", "译文缓存与配置备份", "database");
		new Setting(data)
			.setName("译文缓存")
			.setDesc(`共 ${this.plugin.cache.count()} 条，按插件与语言分文件保存；可搜索修正、按语言或按插件清理。`)
			.addButton((btn) =>
				btn.setButtonText("管理缓存").onClick(
					() =>
						new TranslationCacheModal(this.app, this.plugin, () =>
							this.refreshPreservingScroll()
						).open()
				)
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

export class ApiManagerModal extends Modal {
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

	/** 卡片是否展开：沿用上次状态；从未记录时仅当前启用的接口默认展开。 */
	private isExpanded(id: string, isActive: boolean): boolean {
		const saved = this.plugin.settings.apiCardExpanded?.[id];
		return typeof saved === "boolean" ? saved : isActive;
	}

	/** 展开状态属于界面偏好：只写数据文件，不触发页面重扫。 */
	private rememberExpanded(id: string, expanded: boolean): void {
		const map = this.plugin.settings.apiCardExpanded;
		if (!map || map[id] === expanded) return;
		map[id] = expanded;
		void this.plugin.saveData(this.plugin.settings);
	}

	private cardClass(isActive: boolean, isCollapsed: boolean): string {
		return ["st-api-card", isActive ? "is-active" : "", isCollapsed ? "is-collapsed" : ""]
			.filter(Boolean)
			.join(" ");
	}

	/** 生成卡片头部：折叠箭头、名称、激活徽标与右侧操作区。 */
	private buildCardHeader(
		card: HTMLElement,
		options: {
			id: string;
			name: string;
			isActive: boolean;
			isCollapsed: boolean;
			tag?: string;
			tagClass?: string;
		}
	): { actions: HTMLElement; nameEl: HTMLElement; tagEl: HTMLElement | null } {
		const { id, name, isActive, isCollapsed, tag, tagClass } = options;
		const header = card.createDiv({
			cls: "st-api-card-header",
			attr: {
				role: "button",
				tabindex: "0",
				"aria-expanded": isCollapsed ? "false" : "true",
				"aria-label": `${name}（点击展开或收起）`,
			},
		});
		const chevron = header.createSpan({ cls: "st-api-card-chevron" });
		setIcon(chevron, "chevron-right");
		const main = header.createDiv({ cls: "st-api-card-main" });
		const titleRow = main.createDiv({ cls: "st-api-card-title-row" });
		const nameEl = titleRow.createSpan({ cls: "st-api-card-name", text: name });
		const tagEl = tag
			? titleRow.createSpan({
				cls: `st-api-tag${tagClass ? ` ${tagClass}` : ""}`,
				text: tag,
			})
			: null;
		if (isActive) titleRow.createSpan({ cls: "st-api-badge", text: "使用中" });

		const toggleCollapse = () => {
			const nowCollapsed = !card.classList.contains("is-collapsed");
			this.rememberExpanded(id, !nowCollapsed);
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
		return { actions, nameEl, tagEl };
	}

	/** 在卡片操作区放入启用开关，阻止点击事件冒泡到头部折叠逻辑。 */
	private addCardToggle(
		actions: HTMLElement,
		isActive: boolean,
		onChange: (value: boolean) => Promise<void>
	): ToggleComponent {
		const toggleHost = actions.createDiv({ cls: "st-api-card-toggle" });
		const toggle = new ToggleComponent(toggleHost);
		toggle.setValue(isActive).onChange(async (value) => {
			await onChange(value);
		});
		toggleHost.addEventListener("click", (ev) => ev.stopPropagation());
		toggleHost.addEventListener("pointerdown", (ev) => ev.stopPropagation());
		return toggle;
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
			const isCollapsed = !this.isExpanded(provider.id, isActive);
			const card = list.createDiv({ cls: this.cardClass(isActive, isCollapsed) });
			modalSkipContent(card);
			const { actions } = this.buildCardHeader(card, {
				id: provider.id,
				name: provider.name,
				isActive,
				isCollapsed,
				tag: "免费",
				tagClass: "is-free",
			});

			this.addCardToggle(actions, isActive, async (value) => {
				if (
					value &&
					provider.id === FREE_PROVIDER_IDS.deepl &&
					!this.plugin.getSecret(DEEPL_API_KEY_SECRET)
				) {
					new Notice("请先展开并填写 DeepL API Key");
					this.render();
					return;
				}
				settings.activeApiId = value ? provider.id : null;
				if (value) settings.apiCardExpanded[provider.id] = true;
				await this.plugin.saveSettings();
				this.render();
			});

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
				text.setPlaceholder("留空表示匿名调用").setValue(
					this.plugin.getSecret(LIBRE_API_KEY_SECRET)
				);
				this.saveOnBlur(
					text.inputEl,
					() => this.plugin.getSecret(LIBRE_API_KEY_SECRET),
					(value) => this.plugin.setSecret(LIBRE_API_KEY_SECRET, value)
				);
			});
	}

	private renderDeepLConfig(card: HTMLElement): void {
		const config = card.createDiv({ cls: "st-api-card-config" });
		new Setting(config)
			.setName("API Key")
			.setDesc("在 DeepL 账户的 API 页面获取；免费版 Key 以 :fx 结尾，将自动使用免费接口域名。")
			.addText((text) => {
				text.inputEl.type = "password";
				text.setPlaceholder("xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx:fx").setValue(
					this.plugin.getSecret(DEEPL_API_KEY_SECRET)
				);
				this.saveOnBlur(
					text.inputEl,
					() => this.plugin.getSecret(DEEPL_API_KEY_SECRET),
					(value) => this.plugin.setSecret(DEEPL_API_KEY_SECRET, value)
				);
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

		// 顶部：预设下拉占满剩余宽度，「添加」按钮始终可点，点击时再校验是否已选预设；
		// 直接读取下拉当前值，避免依赖 change 回调导致选完预设仍无法添加。
		const top = contentEl.createDiv({ cls: "st-api-toolbar st-api-add-toolbar" });
		const addSetting = new Setting(top).setName("添加接口").setClass("st-api-add");
		let presetDropdown: DropdownComponent | null = null;
		addSetting.addDropdown((dd) => {
			presetDropdown = dd;
			dd.addOption("", "选择预设");
			for (const p of API_PRESETS) dd.addOption(p.name, p.name);
			dd.addOption("__blank__", "空白接口");
		});
		addSetting.addButton((btn) => {
			btn
				.setButtonText("添加")
				.setCta()
				.onClick(async () => {
					const selected = presetDropdown?.selectEl?.value ?? "";
					const entry = createApiEntryFromSelection(selected);
					if (!entry) {
						new Notice("请先选择预设或「空白接口」");
						return;
					}
					const previousActive = settings.activeApiId;
					settings.apis.push(entry);
					if (!settings.activeApiId) settings.activeApiId = entry.id;
					settings.apiCardExpanded ??= {};
					settings.apiCardExpanded[entry.id] = true;
					try {
						await this.plugin.saveSettings();
					} catch (error) {
						settings.apis = settings.apis.filter((api) => api.id !== entry.id);
						settings.activeApiId = previousActive;
						delete settings.apiCardExpanded[entry.id];
						new Notice(`添加接口失败：${error instanceof Error ? error.message : String(error)}`);
						return;
					}
					new Notice(`已添加「${entry.name}」`);
					this.render();
				});
		});

		this.renderFreeProviders(contentEl);
		contentEl.createEl("p", {
			cls: "st-hint",
			text: "同时最多启用一个接口；全部关闭时回退 MyMemory 免费通道。API Key 保存在 Obsidian 钥匙串，不写入插件数据文件。",
		});

		if (settings.apis.length === 0) {
			const empty = contentEl.createDiv({ cls: "st-api-empty" });
			empty.createEl("p", { text: "还没有自定义接口，添加预设后会显示在这里。" });
		} else {
			// 接口列表：沿用上次的展开/收起状态；从未记录时仅当前启用的接口默认展开。
			contentEl.createDiv({ cls: "st-api-section-label", text: "自定义接口" });
			const list = contentEl.createDiv({ cls: "st-list st-api-custom-list" });
			settings.apis.forEach((api) => {
				const isActive = api.id === settings.activeApiId;
				const isCollapsed = !this.isExpanded(api.id, isActive);
				const card = list.createDiv({ cls: this.cardClass(isActive, isCollapsed) });
				modalSkipContent(card);
				const { actions, nameEl: title, tagEl } = this.buildCardHeader(card, {
					id: api.id,
					name: api.name,
					isActive,
					isCollapsed,
					tag: api.model || "自定义",
					tagClass: "is-custom",
				});

				this.addCardToggle(actions, isActive, async (value) => {
					settings.activeApiId = value ? api.id : null;
					if (value) settings.apiCardExpanded[api.id] = true;
					await this.plugin.saveSettings();
					this.render();
				});

				// 删除按钮始终可用：即使只剩一个自定义接口也能删除并回退自动通道。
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
					const previousSecretIds = this.plugin.captureApiSecretIds();
					settings.apis = settings.apis.filter((a) => a.id !== api.id);
					this.plugin.reconcileApiSecretIds(previousSecretIds);
					delete settings.apiCardExpanded[api.id];
					if (settings.activeApiId === api.id) settings.activeApiId = null;
					await this.plugin.saveSettings();
					new Notice("已删除接口");
					this.render();
				});

				const body = card.createDiv({ cls: "st-api-card-body" });
				const summary = body.createDiv({
					cls: "st-api-card-summary",
					text: api.baseUrl || "未设置接口地址",
				});

				new Setting(body).setName("名称").addText((t) => {
					t.setValue(api.name);
					this.saveOnBlur(t.inputEl, () => api.name, (value) => {
						const previousSecretIds = this.plugin.captureApiSecretIds();
						api.name = value || "未命名接口";
						this.plugin.reconcileApiSecretIds(previousSecretIds);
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
				const keySetting = new Setting(body)
					.setName("API Key")
					.setDesc("留空时仅本地模型地址（如 Ollama）会尝试无 Key 调用，其余回退免费通道");
				keySetting.addText((t) => {
					keyInput = t.inputEl;
					keyInput.type = "password";
					t.setPlaceholder("sk-...").setValue(this.plugin.getApiKey(api));
					this.saveOnBlur(
						keyInput,
						() => this.plugin.getApiKey(api),
						(value) => this.plugin.setApiKey(api, value)
					);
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
							const previousSecretIds = this.plugin.captureApiSecretIds();
							api.model = value;
							this.plugin.reconcileApiSecretIds(previousSecretIds);
							if (tagEl) tagEl.textContent = api.model || "自定义";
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
		}

		// 测试：紧凑横排，始终可以验证当前生效的通道（含自动回退免费通道）。
		const activeLabel = this.plugin.getActiveServiceLabel();
		const testCard = contentEl.createDiv({ cls: "st-api-toolbar st-api-test" });
		new Setting(testCard)
			.setName("测试当前接口")
			.setDesc(
				settings.activeApiId
					? `「${activeLabel}」连通性验证`
					: "未启用指定接口，将测试默认回退的免费通道"
			)
			.addButton((button) =>
				button.setButtonText("测试").onClick(async () => {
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
		this.titleEl.setText("插件级规则");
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
		if ((profile.disabledControls?.length ?? 0) > 0) {
			parts.push(`不翻译控件 ${profile.disabledControls!.length} 个`);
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
			.setDesc("同时控制替换翻译与自动翻译，保留各插件的忽略名单与不翻译控件。")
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

	/** 展开后的插件级规则：翻译概况、专属忽略名单与不翻译的控件。 */
	private renderDetails(details: HTMLElement, id: string, profile: PluginProfile): void {
		const save = () => this.plugin.savePluginProfile(id, profile);

		this.renderStats(details, id, profile);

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
			.setName("不翻译的控件")
			.setDesc("在页面上用悬浮球菜单「选择控件是否翻译」点选添加；每行一条规则（如 setting:标题、button:按钮文字），删除行即恢复翻译。")
			.addTextArea((area) => {
				area.inputEl.rows = 4;
				area.setValue((profile.disabledControls ?? []).join("\n"));
				area.inputEl.addEventListener("blur", async () => {
					profile.disabledControls = normalizeControlRules(
						area.getValue().split(/\r?\n/)
					);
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

class FabAppearanceModal extends Modal {
	private readonly _afterClose?: () => void;
	private readonly plugin: SettingsPageTranslator;

	constructor(app: App, plugin: SettingsPageTranslator, onClose?: () => void) {
		super(app);
		this.plugin = plugin;
		this._afterClose = onClose;
	}

	onOpen(): void {
		this.titleEl.setText("悬浮球外观");
		this.modalEl.addClass("st-fab-appearance-modal");
		modalSkipContent(this.contentEl);

		const settings = this.plugin.settings;
		const { contentEl } = this;

		const previewWrap = contentEl.createDiv({ cls: "st-fab-preview-wrap" });
		const preview = previewWrap.createDiv({
			cls: `st-fab st-fab-preview is-medium st-fab--${settings.fabPreset}`,
		});
		preview.style.position = "static";
		preview.dataset.state = "idle";
		const previewToggle = preview.createEl("button", { cls: "st-fab-toggle" });
		previewToggle.type = "button";
		previewToggle.tabIndex = -1;

		const syncPreview = () => {
			preview.classList.remove("is-small", "is-medium", "is-large");
			preview.classList.add(`is-${settings.fabSize}`);
			for (const preset of FAB_PRESETS) {
				preview.classList.toggle(`st-fab--${preset.id}`, preset.id === settings.fabPreset);
			}
			for (const shape of FAB_SHAPES) {
				preview.classList.toggle(`is-${shape.id}`, shape.id === settings.fabShape);
			}
			preview.style.setProperty("--st-fab-opacity", String(settings.fabOpacity));
			preview.style.setProperty("--st-fab-custom", settings.fabColor);
			preview.style.setProperty("--st-fab-custom-fg", fabContrastColor(settings.fabColor));
		};
		syncPreview();

		const presetField = contentEl.createDiv({ cls: "st-fab-preset-field" });
		presetField.createDiv({ cls: "st-fab-field-label", text: "外观模式" });
		const presetGrid = presetField.createDiv({ cls: "st-fab-preset-grid" });
		const presetButtons: HTMLButtonElement[] = [];
		const presetBalls: HTMLElement[] = [];
		const syncPresetButtons = () => {
			for (const button of presetButtons) {
				const active = button.dataset.preset === settings.fabPreset;
				button.classList.toggle("is-active", active);
				button.setAttribute("aria-pressed", active ? "true" : "false");
			}
		};
		for (const preset of FAB_PRESETS) {
			const button = presetGrid.createEl("button", {
				cls: "st-fab-preset-card",
				attr: {
					type: "button",
					"aria-label": `外观模式：${preset.label}（${preset.desc}）`,
					"aria-pressed": "false",
				},
			});
			button.dataset.preset = preset.id;
			const stage = button.createDiv({ cls: "st-fab-preset-stage" });
			const ball = stage.createSpan({ cls: `st-fab-preset-ball st-fab--${preset.id}` });
			presetBalls.push(ball);
			button.createDiv({ cls: "st-fab-preset-name", text: preset.label });
			button.createDiv({ cls: "st-fab-preset-desc", text: preset.desc });
			button.addEventListener("click", async () => {
				settings.fabPreset = preset.id;
				await this.plugin.saveSettings();
				syncPresetButtons();
				syncCustomUI();
				syncPreview();
				this.plugin.updateFab();
			});
			presetButtons.push(button);
		}
		syncPresetButtons();

		// 自定义主色：仅在选择「自定义」时展开，快捷色板 + 任意取色。
		const customField = contentEl.createDiv({ cls: "st-fab-custom-field" });
		customField.createDiv({ cls: "st-fab-field-label", text: "自定义主色" });
		const customRow = customField.createDiv({ cls: "st-fab-custom-row" });
		const swatchWrap = customRow.createDiv({
			cls: "st-fab-swatch-wrap",
			attr: { role: "group", "aria-label": "快捷主色" },
		});
		const swatches: HTMLButtonElement[] = [];
		const colorInput = customRow.createEl("input", {
			cls: "st-fab-color-input",
			attr: { type: "color", "aria-label": "选择自定义主色" },
		});
		const colorValue = customRow.createSpan({ cls: "st-fab-color-value" });

		const syncCustomUI = () => {
			presetGrid.style.setProperty("--st-fab-custom", settings.fabColor);
			presetGrid.style.setProperty("--st-fab-custom-fg", fabContrastColor(settings.fabColor));
			customField.style.display = settings.fabPreset === "custom" ? "" : "none";
			colorInput.value = settings.fabColor;
			colorValue.textContent = settings.fabColor.toUpperCase();
			for (const swatch of swatches) {
				const active = swatch.dataset.color === settings.fabColor;
				swatch.classList.toggle("is-active", active);
				swatch.setAttribute("aria-pressed", active ? "true" : "false");
			}
			// 自定义预设卡片里的预览球同步显示当前主色。
			for (const ball of presetBalls) {
				if (!ball.classList.contains("st-fab--custom")) continue;
				ball.style.setProperty("--st-fab-custom", settings.fabColor);
				ball.style.setProperty("--st-fab-custom-fg", fabContrastColor(settings.fabColor));
			}
		};
		const applyCustomColor = (value: string) => {
			settings.fabColor = value.toLowerCase();
			settings.fabPreset = "custom";
			syncCustomUI();
			syncPresetButtons();
			syncPreview();
			this.plugin.updateFab();
		};
		for (const color of FAB_COLORS) {
			const swatch = swatchWrap.createEl("button", {
				cls: "st-fab-swatch",
				attr: {
					type: "button",
					"aria-label": `自定义主色：${color.label}`,
					"aria-pressed": "false",
					title: color.label,
				},
			});
			swatch.dataset.color = color.value;
			swatch.style.setProperty("--st-swatch-color", color.value);
			swatch.addEventListener("click", async () => {
				applyCustomColor(color.value);
				await this.plugin.saveSettings();
			});
			swatches.push(swatch);
		}
		colorInput.addEventListener("input", () => {
			applyCustomColor(colorInput.value);
		});
		colorInput.addEventListener("change", async () => {
			await this.plugin.saveSettings();
		});
		syncCustomUI();

		const sizeSetting = new Setting(contentEl)
			.setName("大小")
			.setDesc("三档缩放；移动端会自动放大触控面积。");
		const sizeSeg = sizeSetting.controlEl.createDiv({
			cls: "st-fab-seg",
			attr: { role: "group", "aria-label": "悬浮球大小" },
		});
		const sizeButtons: HTMLButtonElement[] = [];
		const syncSizeButtons = () => {
			for (const button of sizeButtons) {
				const active = button.dataset.size === settings.fabSize;
				button.classList.toggle("is-active", active);
				button.setAttribute("aria-pressed", active ? "true" : "false");
			}
		};
		for (const size of FAB_SIZES) {
			const button = sizeSeg.createEl("button", {
				cls: "st-fab-seg-btn",
				text: size.label,
				attr: { type: "button", "aria-pressed": "false" },
			});
			button.dataset.size = size.id;
			button.addEventListener("click", async () => {
				settings.fabSize = size.id;
				await this.plugin.saveSettings();
				syncSizeButtons();
				syncPreview();
				this.plugin.updateFab();
			});
			sizeButtons.push(button);
		}
		syncSizeButtons();

		const shapeSetting = new Setting(contentEl)
			.setName("形态")
			.setDesc("圆形省空间；胶囊显示「翻译」文字，移动端更容易点按。");
		const shapeSeg = shapeSetting.controlEl.createDiv({
			cls: "st-fab-seg",
			attr: { role: "group", "aria-label": "悬浮球形态" },
		});
		const shapeButtons: HTMLButtonElement[] = [];
		const syncShapeButtons = () => {
			for (const button of shapeButtons) {
				const active = button.dataset.shape === settings.fabShape;
				button.classList.toggle("is-active", active);
				button.setAttribute("aria-pressed", active ? "true" : "false");
			}
		};
		for (const shape of FAB_SHAPES) {
			const button = shapeSeg.createEl("button", {
				cls: "st-fab-seg-btn",
				text: shape.label,
				attr: { type: "button", "aria-pressed": "false" },
			});
			button.dataset.shape = shape.id;
			button.addEventListener("click", async () => {
				settings.fabShape = shape.id;
				await this.plugin.saveSettings();
				syncShapeButtons();
				syncPreview();
				this.plugin.updateFab();
			});
			shapeButtons.push(button);
		}
		syncShapeButtons();

		new Setting(contentEl)
			.setName("不透明度")
			.setDesc("最低 30%；悬停或展开时会自动恢复完全不透明。")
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

		const footer = contentEl.createDiv({ cls: "st-fab-appearance-footer" });
		footer.createSpan({ cls: "st-fab-appearance-tip", text: "拖动可调整位置；移动端推荐胶囊形态，更易点按。" });
		footer
			.createEl("button", { text: "重置位置", attr: { type: "button" } })
			.addEventListener("click", () => {
				this.plugin.resetFabPosition();
				new Notice("位置已重置，下次打开设置页时生效");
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
   用户创建的内容：保护范围选择器 Modal
   ============================================================ */

class UserContentModal extends Modal {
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
		this.titleEl.setText("用户创建的内容");
		this.modalEl.addClass("st-skip-modal");
		modalSkipContent(this.contentEl);
		const { contentEl } = this;

		contentEl.createEl("p", {
			text: "每行一个 CSS 选择器，命中的区域视为用户创建的名称（如模板名、预设名、选项名），保持原文不翻译。",
			cls: "st-hint",
		});

		const textarea = contentEl.createEl("textarea", {
			cls: "st-user-content-textarea",
			attr: { rows: "10", spellcheck: "false", placeholder: ".choiceListItemName" },
		});
		textarea.value = this.plugin.settings.userContentSelectors.join("\n");

		const footer = contentEl.createDiv({ cls: "st-rule-footer" });
		footer
			.createEl("button", { text: "恢复默认" })
			.addEventListener("click", () => {
				textarea.value = DEFAULT_USER_CONTENT_SELECTORS.join("\n");
			});
		footer.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
		footer.createEl("button", { text: "保存", cls: "mod-cta" }).addEventListener("click", async () => {
			const lines = textarea.value
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter(Boolean);
			const valid: string[] = [];
			const invalid: string[] = [];
			for (const selector of Array.from(new Set(lines))) {
				try {
					document.createDocumentFragment().querySelector(selector);
					valid.push(selector);
				} catch {
					invalid.push(selector);
				}
			}
			this.plugin.settings.userContentSelectors = valid;
			this.plugin.applyUserContentSettings();
			await this.plugin.saveSettings();
			new Notice(
				invalid.length > 0
					? `已保存 ${valid.length} 条；忽略 ${invalid.length} 条无效选择器`
					: `已保存 ${valid.length} 条用户内容区域`
			);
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
	apis: Array<ApiEntry & { apiKey?: string }>;
	activeApiId: string | null;
	pluginProfiles: Record<string, PluginProfile>;
	skip: string[];
	targetLang?: string;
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
			.setDesc("默认关闭。开启后会从 Obsidian 钥匙串读取密钥并写入备份文件，请妥善保管。")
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
			text: "导入采用合并方式：同 ID 接口会更新，备份里未包含或为空的 API Key 保留钥匙串中的原值；忽略名单和译文缓存会合并，不会清空现有数据。目标语言属于本机偏好，不会被备份覆盖。",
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
				apiKey: this.includeKeys ? this.plugin.getApiKey(api) : "",
			})),
			activeApiId: settings.activeApiId,
			pluginProfiles: JSON.parse(JSON.stringify(settings.pluginProfiles)) as Record<string, PluginProfile>,
			skip: this.plugin.getGlobalSkips(),
			targetLang: settings.targetLang,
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
		const previousSecretIds = this.plugin.captureApiSecretIds();
		const existing = new Map(settings.apis.map((api) => [api.id, api]));
		const pendingKeys: Array<{ entry: ApiEntry; key: string }> = [];
		let apiCount = 0;
		if (Array.isArray(parsed.apis)) {
			for (const raw of parsed.apis) {
				if (!raw || typeof raw !== "object") continue;
				const id = typeof raw.id === "string" && raw.id ? raw.id : uid();
				const previous = existing.get(id);
				const entry: ApiEntry = {
					id,
					name: typeof raw.name === "string" && raw.name ? raw.name : "未命名接口",
					baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl : "",
					model: typeof raw.model === "string" ? raw.model : "",
					extraPrompt: typeof raw.extraPrompt === "string" ? raw.extraPrompt : "",
				};
				let key = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
				// 备份未包含 Key 时沿用该接口本地已有密钥（名称可能随备份变化，后续随 ID 迁移）。
				if (!key && previous) key = this.plugin.getApiKey(previous);
				pendingKeys.push({ entry, key });
				existing.set(id, entry);
				apiCount += 1;
			}
		}
		settings.apis = Array.from(existing.values());
		this.plugin.reconcileApiSecretIds(previousSecretIds);
		for (const { entry, key } of pendingKeys) {
			if (key) this.plugin.setApiKey(entry, key);
		}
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
		if (typeof parsed.autoTranslate === "boolean") settings.autoTranslate = parsed.autoTranslate;
		const cacheResult = parsed.cache
			? await this.plugin.cache.importEntries(parsed.cache, parsed.owners)
			: { imported: 0, skipped: 0 };
		await this.plugin.saveSettings();
		await this.plugin.cache.flush();
		const skippedNote = cacheResult.skipped > 0
			? `，已跳过 ${cacheResult.skipped} 条超长或超额数据`
			: "";
		new Notice(`导入完成：${apiCount} 个接口，${cacheResult.imported} 条缓存有新增或更新${skippedNote}`);
	}
}

/* ============================================================
   缓存管理 Modal：搜索编辑、按语言 / 插件 / 未安装插件清理
   ============================================================ */

class TranslationCacheModal extends Modal {
	private lang = "";
	private query = "";
	private listEl!: HTMLElement;
	private countEl!: HTMLElement;
	private langSelect!: HTMLSelectElement;
	private ownersEl!: HTMLElement;
	private ownersBlock!: HTMLDetailsElement;
	private orphanBtn!: HTMLButtonElement;

	constructor(
		app: App,
		private readonly plugin: SettingsPageTranslator,
		private readonly afterClose?: () => void
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText("缓存管理");
		this.modalEl.addClass("st-cache-modal");
		modalSkipContent(this.contentEl);
		const { contentEl } = this;

		this.lang = this.plugin.getTargetLang();
		this.query = "";

		const toolbar = contentEl.createDiv({ cls: "st-cache-toolbar" });
		this.langSelect = toolbar.createEl("select", {
			cls: "st-cache-lang",
			attr: { "aria-label": "选择查看的目标语言" },
		});
		this.langSelect.addEventListener("change", () => {
			this.lang = this.langSelect.value;
			this.renderSummary();
			this.renderList();
		});
		const search = new SearchComponent(toolbar);
		search.setPlaceholder("搜索原文或译文…");
		search.onChange((value) => {
			this.query = value.trim().toLowerCase();
			this.renderList();
		});

		this.countEl = contentEl.createDiv({ cls: "st-hint" });

		const actions = contentEl.createDiv({ cls: "st-cache-actions" });
		const clearLangBtn = actions.createEl("button", {
			text: "清理此语言",
			cls: "mod-warning st-cache-clear-btn",
		});
		clearLangBtn.type = "button";
		clearLangBtn.title = "删除当前所选目标语言的全部缓存（含通用缓存）";
		this.armConfirm(clearLangBtn, async () => {
			const removed = await this.plugin.cache.clearLanguage(this.lang);
			new Notice(`已清理「${this.lang}」${removed} 条缓存`);
			this.renderAll();
		});

		this.orphanBtn = actions.createEl("button", {
			text: "清理未安装插件",
			cls: "mod-warning st-cache-clear-btn",
		});
		this.orphanBtn.type = "button";
		this.orphanBtn.title = "删除已卸载或已移除插件的残留缓存（所有语言）";
		this.armConfirm(this.orphanBtn, async () => {
			const owners = this.getOrphanOwners();
			let removed = 0;
			for (const owner of owners) removed += await this.plugin.cache.clearOwner(owner);
			new Notice(`已清理 ${owners.length} 个未安装插件的 ${removed} 条缓存`);
			this.renderAll();
		});

		const clearAllBtn = actions.createEl("button", {
			text: "清空全部",
			cls: "mod-warning st-cache-clear-btn",
		});
		clearAllBtn.type = "button";
		this.armConfirm(clearAllBtn, async () => {
			await this.plugin.cache.clear();
			new Notice("翻译缓存已清空");
			this.renderAll();
		});

		this.ownersBlock = contentEl.createEl("details", { cls: "st-cache-owners" });
		this.ownersBlock.createEl("summary", {
			cls: "st-cache-owners-summary",
			text: "按插件查看",
		});
		this.ownersEl = this.ownersBlock.createDiv({ cls: "st-cache-owner-list" });

		contentEl.createDiv({
			cls: "st-hint",
			text: `每个插件每种语言保存为独立文件；最多保留 ${CACHE_MAX_ENTRIES.toLocaleString()} 条，超过 ${CACHE_TTL_DAYS} 天未使用的译文会自动清理，并在下次需要时重新翻译。`,
		});
		this.listEl = contentEl.createDiv({ cls: "st-cache-list" });
		this.renderAll();
	}

	onClose(): void {
		this.contentEl.empty();
		this.afterClose?.();
	}

	/** 危险操作二次确认：第一次点击变为「再点一次确认」，3 秒内再次点击才执行。 */
	private armConfirm(btn: HTMLButtonElement, run: () => Promise<void>): void {
		let timer: number | null = null;
		let armed = false;
		const label = () => btn.dataset.label ?? btn.textContent ?? "";
		btn.addEventListener("click", async () => {
			if (!armed) {
				armed = true;
				btn.dataset.label = btn.dataset.label ?? btn.textContent ?? "";
				btn.textContent = "再点一次确认";
				btn.classList.add("is-armed");
				if (timer !== null) window.clearTimeout(timer);
				timer = window.setTimeout(() => {
					timer = null;
					armed = false;
					btn.classList.remove("is-armed");
					btn.textContent = label();
				}, 3000);
				return;
			}
			if (timer !== null) window.clearTimeout(timer);
			armed = false;
			btn.disabled = true;
			btn.classList.remove("is-armed");
			try {
				await run();
			} finally {
				btn.disabled = false;
				btn.textContent = label();
			}
		});
	}

	private renderAll(): void {
		this.refreshLanguages();
		this.renderSummary();
		this.renderList();
	}

	private refreshLanguages(): void {
		const cache = this.plugin.cache;
		const langs = new Set<string>(cache.availableLanguages());
		langs.add(this.plugin.getTargetLang());
		if (this.lang) langs.add(this.lang);
		const sorted = Array.from(langs).sort((a, b) => a.localeCompare(b));
		this.langSelect.replaceChildren();
		for (const lang of sorted) this.langSelect.createEl("option", { text: lang, value: lang });
		if (!sorted.includes(this.lang)) this.lang = sorted[0] ?? this.plugin.getTargetLang();
		this.langSelect.value = this.lang;
	}

	private renderSummary(): void {
		this.renderOwners();
		const orphans = this.getOrphanOwners();
		const text = orphans.length > 0 ? `清理未安装插件（${orphans.length}）` : "清理未安装插件";
		this.orphanBtn.dataset.label = text;
		if (this.orphanBtn.textContent !== "再点一次确认") this.orphanBtn.textContent = text;
		this.orphanBtn.disabled = orphans.length === 0;
		this.orphanBtn.classList.toggle("is-empty", orphans.length === 0);
	}

	private renderOwners(): void {
		const cache = this.plugin.cache;
		const owners = cache.ownersFor(this.lang);
		this.ownersEl.replaceChildren();
		const summary = this.ownersBlock.querySelector("summary");
		if (summary) summary.textContent = `按插件查看（${owners.length}）`;
		if (owners.length === 0) {
			this.ownersEl.createEl("p", { text: "该语言下暂无按插件保存的译文。", cls: "st-hint" });
			return;
		}
		for (const { owner, count } of owners) {
			const row = this.ownersEl.createDiv({ cls: "st-cache-owner-row" });
			const installed = this.isInstalled(owner);
			const name = row.createSpan({
				cls: "st-cache-owner-name",
				text: `${this.ownerLabel(owner)}${installed ? "" : "（未安装）"}`,
			});
			name.title = owner === "_global" ? "未归属任何插件的通用缓存" : owner;
			row.createSpan({ cls: "st-cache-owner-count", text: `${count} 条` });
			const btn = row.createEl("button", { text: "清除", cls: "st-cache-owner-clear" });
			btn.type = "button";
			btn.title = `清除「${this.ownerLabel(owner)}」在「${this.lang}」下的译文`;
			this.armConfirm(btn, async () => {
				const removed = await cache.clearOwner(owner, this.lang);
				new Notice(`已清除 ${this.ownerLabel(owner)} 的 ${removed} 条缓存`);
				this.renderAll();
			});
		}
	}

	private renderList(): void {
		const all = this.plugin.cache.entriesWithOwner(this.lang);
		const entries = all
			.filter(({ original, translated }) =>
				!this.query || original.toLowerCase().includes(this.query) || translated.toLowerCase().includes(this.query)
			)
			.sort((a, b) => a.original.localeCompare(b.original) || a.owner.localeCompare(b.owner));
		this.listEl.empty();
		if (this.query) {
			this.countEl.textContent =
				entries.length > 100
					? `筛选结果 ${entries.length} 条，仅显示前 100 条；可继续搜索缩小范围。`
					: `筛选结果 ${entries.length} 条（该语言共 ${all.length} 条）。`;
		} else if (all.length === 0) {
			this.countEl.textContent = `「${this.lang}」暂无译文缓存。`;
		} else {
			this.countEl.textContent = `「${this.lang}」共 ${all.length} 条译文，按插件分别保存；修改后点击「保存」立即生效。`;
		}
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
					if (!(await this.plugin.cache.flush())) {
						new Notice("保存失败：本地缓存写入失败");
						return;
					}
					this.plugin.applyEditedTranslation(entry.original, this.lang, entry.owner);
					save.textContent = "已保存";
					window.setTimeout(() => { save.textContent = "保存"; }, 1200);
				} finally {
					save.disabled = false;
				}
			});
		}
	}

	private manifests(): Record<string, { name?: string }> | null {
		const plugins = (this.plugin.app as unknown as {
			plugins?: { manifests?: Record<string, { name?: string }> };
		}).plugins;
		const manifests = plugins?.manifests;
		return manifests && typeof manifests === "object" ? manifests : null;
	}

	private isInstalled(owner: string): boolean {
		if (owner === "_global") return true;
		const manifests = this.manifests();
		return !manifests || owner in manifests;
	}

	/** 缓存里存在、但当前 Obsidian 已没有对应插件的归属 ID。 */
	private getOrphanOwners(): string[] {
		const manifests = this.manifests();
		if (!manifests) return [];
		return this.plugin.cache
			.listOwners()
			.filter((owner) => owner !== "_global" && !(owner in manifests));
	}

	/** 缓存归属的展示名：优先插件名，无法识别时显示插件 ID。 */
	private ownerLabel(owner: string): string {
		if (owner === "_global") return "通用";
		const manifests = this.manifests();
		return manifests?.[owner]?.name || owner;
	}
}
