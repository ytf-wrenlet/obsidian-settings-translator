import { Menu, Notice, Platform, Plugin, debounce } from "obsidian";
import { TranslationCache } from "./cache";
import { UsageGuideModal } from "./fabMenu";
import { TranslationReviewModal } from "./reviewModal";
import {
	ADDITIONAL_EXCLUDE_PATTERNS,
	DEFAULT_SETTINGS,
	DEFAULT_USER_CONTENT_SELECTORS,
	PluginProfile,
	PluginSettings,
	SettingsTranslatorSettingTab,
	normalizeSettings,
} from "./settings";
import {
	ApiConfig,
	TranslationAborted,
	TranslationContext,
	FREE_PROVIDER_IDS,
	isProtectedTerm,
	looksTranslated,
	translateTexts,
} from "./translator";
import { buildSegmentRequest, splitSegmentTranslation } from "./segments";

const SKIP_TAGS = new Set([
	"SCRIPT",
	"STYLE",
	"CODE",
	"PRE",
	"KBD",
	"INPUT",
	"TEXTAREA",
	"SELECT",
	"OPTION",
	"SVG",
	"PATH",
	"NOSCRIPT",
]);

/** 失败记录保留时长：超过一小时的失败不再参与跳过判断。 */
const FAILURE_RECORD_TTL_MS = 60 * 60 * 1000;
/** 失败记录最大条数，超出后淘汰最早记录。 */
const FAILURE_RECORD_LIMIT = 500;
/** 选译清单快照的有效期：过期后重新提取一次，避免长期显示过时内容。 */
const REVIEW_SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** 下拉选项 / 自绘列表项的显示文本目标（<option>、<optgroup label>、role="option"）。 */
interface OptionTarget {
	el: HTMLElement;
	kind: "option-text" | "optgroup-label" | "aria-option";
}

/** 一个待翻译的文本节点及其采集时的原文。 */
interface TextSlot {
	node: Text;
	/** 采集时的原文（已 trim），写回前用于校验节点未被外部改写。 */
	original: string;
}

/** 同一块内的多个文本节点；单段时只含一个节点。 */
type TextGroups = TextSlot[][];

/** 文本采集模式：自动翻译可按块合并，选译保持逐节点。 */
type CollectMode = "auto" | "review";

interface FabStatus {
	state: "idle" | "running" | "success" | "error";
	done: number;
	total: number;
	message?: string;
	/** 当前正在翻译的原文片段，让用户知道进度对应哪段内容。 */
	preview?: string;
}

/**
 * 自动翻译总闸：全局关闭时任何插件都不自动联网，手动翻译与选译不受影响；
 * 全局开启时，插件可以单独关闭自己的自动翻译。
 */
export function resolveAutoTranslate(
	globalAuto: boolean,
	override: boolean | undefined
): boolean {
	if (!globalAuto) return false;
	return override ?? true;
}

/** 单个插件的翻译概况，用于设置页的「译文详情」。 */
export interface PluginTranslationStats {
	lang: string;
	/** 缓存里标记为来自该插件的译文条数。 */
	cached: number;
	/** 该插件专属忽略条数。 */
	skipped: number;
	/** 该插件额外排除正则条数。 */
	excludeRules: number;
	/** 当前页面正是该插件时提供的实时统计，否则为 null。 */
	live: {
		total: number;
		translated: number;
		pending: number;
		skipped: number;
	} | null;
}

/** 选译清单条目。 */
export interface ReviewString {
	text: string;
	cached?: string;
	skipped?: boolean;
	kind?: "text" | "option";
}

export default class SettingsPageTranslator extends Plugin {
	settings: PluginSettings = { ...DEFAULT_SETTINGS };
	cache!: TranslationCache;

	private bodyObserver: MutationObserver | null = null;
	private modalObserver: MutationObserver | null = null;
	private modalEl: HTMLElement | null = null;
	private reviewModal: TranslationReviewModal | null = null;
	private fabEl: HTMLElement | null = null;
	/** 拖动悬浮球结束后短暂屏蔽按钮 click，避免误触发翻译。 */
	private fabSuppressClickUntil = 0;
	private fabStatus: FabStatus = { state: "idle", done: 0, total: 0 };
	private fabStatusTimer: number | null = null;
	/** 文本节点 -> 处理时的内容；内容被外部改写后需要重新收集。 */
	private handledTextByNode = new WeakMap<Text, string>();
	/** 已被翻译的文本节点 -> 其原文，用于「忽略」时把界面恢复成原文。 */
	private originalByNode = new WeakMap<Text, string>();
	private inFlight = new Set<string>();
	/** 自动扫描中连续失败的条目（lang+原文）及最近失败时间，用于跳过失控条目并定期清理。 */
	private failureCounts = new Map<string, { count: number; at: number }>();
	/** 连续失败批次数量，用于计算指数退避的冷却时长。 */
	private failureStreak = 0;
	/** 已安装插件清单中的作者和版本号，默认不翻译。 */
	private pluginMetadata = new Set<string>();
	private scanToken: { cancelled: boolean } | null = null;
	/** 当前请求的中断函数；点击停止时立刻结束等待，不必等接口返回。 */
	private abortCurrent: (() => void) | null = null;
	/** 鉴权失败后暂停自动翻译，避免用错误 Key 反复请求。 */
	private autoPaused = false;
	/** 已请求停止，等待在途批次结束。 */
	private stopping = false;
	private scheduleScan!: () => void;
	private scheduleCacheScan!: () => void;
	/** 观察器新增的节点根，用于增量回填缓存，避免整页重扫。 */
	private pendingAddedRoots = new Set<HTMLElement>();
	private addedRootsTimer: number | null = null;
	/** 同步缓存回填进行中，避免观察者被自身写入触发重复扫描。 */
	private applyingCachePass = false;
	/** 回填期间又来了新的 DOM 变化：结束后需要再补跑一次。 */
	private cachePassDirty = false;
	private scheduleNoticeScan!: () => void;
	/** Notice 提示条翻译进行中标记，防止重入。 */
	private noticeRunning = false;
	/** Notice 翻译的中断标记与在途请求。 */
	private noticeCancelled = false;
	private noticeAbort: (() => void) | null = null;
	/** 手动派发悬浮球 click 时用于绕过 window 捕获拦截。 */
	private fabBypassClick = false;
	private running = false;
	private cooldownUntil = 0;
	/** 接口失败后的自动重试定时器。 */
	private retryTimer: number | null = null;
	/** 自动翻译失败提示的节流时间。 */
	private lastFailureNoticeAt = 0;
	/** 当前页面已应用的翻译语言，用于切换目标语言时恢复原文。 */
	private activeLang = "";
	/** 忽略/编辑名单等操作后短暂抑制网络扫描，避免观察者补发整页翻译导致移动端卡死。 */
	private suppressNetworkScanUntil = 0;
	private excludeCache: { key: string; regexps: RegExp[] } | null = null;
	private userContentCache: { key: string; selector: string } | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.cache = new TranslationCache(this);
		await this.cache.load();
		this.restoreIgnoredStrings();
		this.refreshPluginMetadata();
		// 退出应用前落盘，避免最后 1 秒内的译文丢失导致下次重新请求。
		this.registerDomEvent(window, "beforeunload", () => void this.cache.flush());
		// 页面被移入往返缓存/关闭时再补一次，尽量缩短未落盘窗口。
		this.registerDomEvent(window, "pagehide", () => void this.cache.flush());
		// 移动端切到后台/页面隐藏时也尽量落盘。
		this.registerDomEvent(document, "visibilitychange", () => {
			if (document.visibilityState === "hidden") void this.cache.flush();
		});

		this.addSettingTab(new SettingsTranslatorSettingTab(this.app, this));

		this.addCommand({
			id: "translate-settings-page",
			name: "翻译当前第三方插件页面",
			callback: () => void this.scan(true),
		});

		this.addCommand({
			id: "retranslate-settings-page",
			name: "重新翻译当前页面（忽略缓存）",
			callback: () => void this.scan(true, true, true),
		});

		this.addCommand({
			id: "clear-translation-cache",
			name: "清空翻译缓存",
			callback: async () => {
				await this.cache.clear();
				new Notice("翻译缓存已清空");
			},
		});

		this.addCommand({
			id: "review-settings-strings",
			name: "打开选译：翻译并编辑当前内容",
			callback: () => this.openReview(),
		});

		this.addCommand({
			id: "show-settings-fab",
			name: "开启悬浮球",
			callback: () => void this.setFabEnabled(true),
		});

		// 轻点悬浮球：在文档捕获阶段处理，确保这次点击不会继续传播并把刚打开的选译弹窗立即关闭。
		this.registerDomEvent(
			document,
			"click",
			(ev) => {
				const target = ev.target as Element | null;
				if (!target?.closest(".st-fab-toggle")) return;
				const fab = this.fabEl;
				if (!fab || !fab.contains(target)) return;
				ev.stopImmediatePropagation();
				ev.preventDefault();
				if (Date.now() < this.fabSuppressClickUntil) return;
				this.openReview();
			},
			true
		);

		this.scheduleScan = debounce(() => void this.scan(false), 200, true);
		this.scheduleCacheScan = debounce(() => void this.scan(false, false), 90, true);
		this.scheduleNoticeScan = debounce(() => void this.scanNotices(), 150, true);

		// 移动端底部菜单会把悬浮球上的点击判定为「点击外部」而关闭；
		// 在 window 捕获阶段拦住指针按下事件，保留随后的 click 交互。
		for (const type of ["pointerdown", "mousedown", "touchstart"] as const) {
			this.registerDomEvent(
				window,
				type,
				(ev) => {
					if (!this.isMobilePopupOpen()) return;
					const fab = this.fabEl;
					if (!fab || !fab.contains(ev.target as Node)) return;
					ev.stopImmediatePropagation();
				},
				true
			);
		}
		// 有些菜单在 click 阶段关闭；拦下后手动在目标按钮上补发一次不冒泡的 click。
		this.registerDomEvent(
			window,
			"click",
			(ev) => {
				if (this.fabBypassClick) return;
				if (!this.isMobilePopupOpen()) return;
				const fab = this.fabEl;
				const target = ev.target as Node | null;
				if (!fab || !target || !fab.contains(target)) return;
				ev.stopImmediatePropagation();
				this.fabBypassClick = true;
				try {
					(target as HTMLElement).dispatchEvent(
						new MouseEvent("click", { bubbles: false, cancelable: true })
					);
				} finally {
					this.fabBypassClick = false;
				}
			},
			true
		);
		// 横竖屏/窗口尺寸变化时，按保存的相对位置重新放置悬浮球。
		this.registerDomEvent(window, "resize", () => this.applyFabPosition());
		this.app.workspace.onLayoutReady(() => {
			this.watchSettingsModal();
			void this.scanNotices();
			if (!this.settings.guideSeen) {
				this.settings.guideSeen = true;
				void this.saveData(this.settings);
				new UsageGuideModal(this.app, this).open();
			}
		});
	}

	onunload(): void {
		this.bodyObserver?.disconnect();
		this.modalObserver?.disconnect();
		this.reviewModal?.close();
		this.reviewModal = null;
		this.fabEl?.remove();
		this.fabEl = null;
		if (this.fabStatusTimer !== null) window.clearTimeout(this.fabStatusTimer);
		if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
		if (this.addedRootsTimer !== null) window.clearTimeout(this.addedRootsTimer);
		this.abortCurrent?.();
		void this.cache.flush();
	}

	async loadSettings(): Promise<void> {
		this.settings = normalizeSettings(
			Object.assign({}, DEFAULT_SETTINGS, await this.loadData())
		);
		// 升级时把新增的内置排除规则补入一次；之后用户删掉的规则不会被再次加回。
		const rulesVersion = this.settings.excludeRulesVersion ?? 0;
		if (rulesVersion < 2) {
			const existing = new Set(this.settings.excludePatterns);
			for (const pattern of ADDITIONAL_EXCLUDE_PATTERNS) {
				if (!existing.has(pattern)) this.settings.excludePatterns.push(pattern);
			}
			this.settings.excludeRulesVersion = 2;
			await this.saveData(this.settings);
		}
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.scheduleScan();
	}

	/**
	 * 把保存在插件数据里的忽略名单恢复进缓存。
	 * 缓存文件可能被清理或因版本升级重建，忽略名单放在这里才能跨版本保留。
	 */
	private restoreIgnoredStrings(): void {
		// 旧版曾把插件专属忽略合并进全局名单，这里拆回各自的作用域。
		const profileSkips = new Set<string>();
		for (const profile of Object.values(this.settings.pluginProfiles)) {
			for (const text of profile.skip ?? []) profileSkips.add(text);
		}
		// data.json 是唯一持久化来源；缓存里的全局名单只用于旧版本迁移。
		const globalSkips = new Set(
			[...(this.settings.ignoredStrings ?? []), ...this.cache.listSkips()]
				.filter((text) => !profileSkips.has(text))
		);
		this.cache.replaceSkips(Array.from(globalSkips));
		const next = Array.from(globalSkips).sort((a, b) => a.localeCompare(b));
		if (next.join("\n") !== (this.settings.ignoredStrings ?? []).join("\n")) {
			this.settings.ignoredStrings = next;
			void this.saveData(this.settings);
		}
	}

	getApiConfig(): ApiConfig {
		const activeId = this.settings.activeApiId;
		if (activeId === FREE_PROVIDER_IDS.mymemory) {
			return {
				baseUrl: "",
				apiKey: "",
				model: "",
				extraPrompt: "",
				glossary: this.settings.glossary,
				provider: "mymemory",
			};
		}
		if (activeId === FREE_PROVIDER_IDS.libretranslate) {
			return {
				baseUrl: "",
				apiKey: "",
				model: "",
				extraPrompt: "",
				glossary: this.settings.glossary,
				provider: "libretranslate",
				libreEndpoint: this.settings.libreEndpoint,
				libreApiKey: this.settings.libreApiKey,
			};
		}
		if (activeId === FREE_PROVIDER_IDS.deepl) {
			return {
				baseUrl: "",
				apiKey: "",
				model: "",
				extraPrompt: "",
				glossary: this.settings.glossary,
				provider: "deepl",
				deeplApiKey: this.settings.deeplApiKey,
			};
		}
		const active = this.settings.apis.find((a) => a.id === activeId);
		if (!active) {
			return {
				baseUrl: "",
				apiKey: "",
				model: "",
				extraPrompt: "",
				glossary: this.settings.glossary,
			};
		}
		return {
			baseUrl: active.baseUrl.trim().replace(/\/+$/, ""),
			apiKey: active.apiKey.trim(),
			model: active.model.trim(),
			extraPrompt: active.extraPrompt.trim(),
			glossary: this.settings.glossary,
			allowKeyless: this.settings.allowKeylessApi,
			provider: "ai",
		};
	}

	getActiveServiceLabel(): string {
		if (this.settings.activeApiId === FREE_PROVIDER_IDS.mymemory) return "MyMemory 免费接口";
		if (this.settings.activeApiId === FREE_PROVIDER_IDS.libretranslate) return "LibreTranslate 开源接口";
		if (this.settings.activeApiId === FREE_PROVIDER_IDS.deepl) return "DeepL Free";
		const active = this.settings.apis.find((a) => a.id === this.settings.activeApiId);
		if (active) return `${active.name} · ${active.model}`;
		return "自动选择（AI → MyMemory）";
	}

	listConfigurablePlugins(): Array<{ id: string; name: string; version?: string }> {
		const appAny = this.app as unknown as {
			plugins?: { manifests?: Record<string, { name?: string; version?: string }> };
		};
		return Object.entries(appAny.plugins?.manifests ?? {})
			.filter(([id]) => id !== this.manifest.id)
			.map(([id, manifest]) => ({ id, name: manifest.name || id, version: manifest.version }))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	getPluginProfile(id: string): PluginProfile {
		const profile = this.settings.pluginProfiles[id];
		return {
			enabled: profile?.enabled,
			autoTranslate: profile?.autoTranslate,
			skip: [...(profile?.skip ?? [])],
			excludePatterns: [...(profile?.excludePatterns ?? [])],
		};
	}

	/**
	 * 某个插件的翻译概况。
	 * 已缓存条数来自缓存里的来源标注；只有当前页面正是该插件时，才能统计未翻译数量。
	 */
	getPluginTranslationStats(pluginId: string): PluginTranslationStats {
		const profile = this.settings.pluginProfiles[pluginId];
		const lang = this.getTargetLang();
		return {
			lang,
			cached: this.cache.countByOwner(lang, pluginId),
			skipped: profile?.skip?.length ?? 0,
			excludeRules: profile?.excludePatterns?.length ?? 0,
			live: this.countPageStrings(pluginId, lang),
		};
	}

	/** 统计当前页面上的原文条数；页面不属于该插件时返回 null。 */
	private countPageStrings(
		pluginId: string,
		lang: string
	): PluginTranslationStats["live"] {
		const root = this.modalEl;
		if (!root || !root.isConnected) return null;
		if (this.getContextPluginId(root) !== pluginId) return null;
		let total = 0;
		let translated = 0;
		let pending = 0;
		let skipped = 0;
		const count = (text: string, handled: boolean) => {
			total += 1;
			if (this.isSkippedHere(text)) skipped += 1;
			else if (handled || this.cache.isTranslation(lang, text)) translated += 1;
			else pending += 1;
		};

		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		let current: Node | null = walker.nextNode();
		while (current) {
			const node = current as Text;
			current = walker.nextNode();
			const value = (node.nodeValue ?? "").trim();
			if (!value) continue;
			const parent = node.parentElement;
			if (!parent) continue;
			if (SKIP_TAGS.has(parent.tagName.toUpperCase())) continue;
			if (parent.closest("[contenteditable='true']")) continue;
			if (this.isUserContent(parent)) continue;
			if (parent.closest("[data-st-skip]")) continue;
			if (this.isMetadataElement(parent)) continue;
			if (this.isExcluded(value)) continue;
			count(value, this.isHandledNode(node));
		}

		for (const el of Array.from(
			root.querySelectorAll<HTMLElement>("option, optgroup[label], [role='option']")
		)) {
			if (el.closest("[data-st-skip]")) continue;
			if (this.isMetadataElement(el)) continue;
			const tag = el.tagName.toUpperCase();
			const value = (
				tag === "OPTGROUP" ? (el as HTMLOptGroupElement).label : el.textContent ?? ""
			).trim();
			if (!value || this.isExcluded(value)) continue;
			count(value, el.hasAttribute("data-st-option"));
		}

		return { total, translated, pending, skipped };
	}

	async savePluginProfile(id: string, profile: PluginProfile, rescan = true): Promise<void> {
		const skip = Array.from(new Set(profile.skip.map((x) => x.trim()).filter(Boolean))).sort();
		const excludePatterns = Array.from(
			new Set((profile.excludePatterns ?? []).map((x) => x.trim()).filter(Boolean))
		);
		const clean: PluginProfile = {
			enabled: typeof profile.enabled === "boolean" ? profile.enabled : undefined,
			autoTranslate: typeof profile.autoTranslate === "boolean" ? profile.autoTranslate : undefined,
			skip,
			excludePatterns,
		};
		const isEmpty =
			clean.enabled === undefined &&
			clean.autoTranslate === undefined &&
			skip.length === 0 &&
			excludePatterns.length === 0;
		if (isEmpty) delete this.settings.pluginProfiles[id];
		else this.settings.pluginProfiles[id] = clean;
		if (rescan) await this.saveSettings();
		else await this.saveData(this.settings);
	}

	/** 批量启停全部插件，保留各自的排除规则与忽略名单。 */
	async setAllPluginsEnabled(enabled: boolean): Promise<void> {
		for (const plugin of this.listConfigurablePlugins()) {
			const profile = this.getPluginProfile(plugin.id);
			profile.enabled = enabled;
			profile.autoTranslate = enabled;
			await this.savePluginProfile(plugin.id, profile, false);
		}
		await this.saveSettings();
	}

	/** 清除所有插件的独立规则，恢复为跟随全局。 */
	async clearAllPluginProfiles(): Promise<void> {
		this.settings.pluginProfiles = {};
		await this.saveSettings();
	}

	/** 从普通插件弹窗识别归属；只有唯一可靠匹配时才应用插件独立规则。 */
	private inferModalPluginId(
		root: HTMLElement,
		manifests: Record<string, { name?: string }>
	): string | null {
		const normalize = (value: string) => value.toLowerCase().replace(/[\s_\-—–·:：]+/g, "");
		const resolve = (value: string): string | null => {
			const candidate = value.trim();
			if (!candidate) return null;
			if (manifests[candidate]) return candidate;
			const matches = Object.entries(manifests)
				.filter(([, manifest]) => normalize(manifest.name ?? "") === normalize(candidate))
				.map(([id]) => id);
			return matches.length === 1 ? matches[0] : null;
		};

		const cached = root.getAttribute("data-st-plugin-id");
		if (cached && manifests[cached]) return cached;
		const marked = [
			root,
			...Array.from(root.querySelectorAll<HTMLElement>(
				"[data-plugin-id], [data-plugin-slug], [data-st-plugin-id]"
			)),
		];
		for (const el of marked) {
			const value = el.getAttribute("data-st-plugin-id") ??
				el.getAttribute("data-plugin-id") ?? el.getAttribute("data-plugin-slug");
			const id = value ? resolve(value) : null;
			if (id) {
				root.setAttribute("data-st-plugin-id", id);
				return id;
			}
		}

		const title = root.querySelector<HTMLElement>(".modal-title")?.textContent?.trim() ?? "";
		if (!title) return null;
		const matches = Object.entries(manifests).filter(([, manifest]) => {
			const name = manifest.name?.trim() ?? "";
			if (!name) return false;
			return normalize(title) === normalize(name) ||
				new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[-—–·:：]`, "i").test(title);
		});
		if (matches.length !== 1) return null;
		const id = matches[0][0];
		root.setAttribute("data-st-plugin-id", id);
		return id;
	}

	private getContextPluginId(root: HTMLElement | null = this.modalEl): string | null {
		const appAny = this.app as unknown as {
			setting?: { lastTabId?: string };
			plugins?: { manifests?: Record<string, { name?: string }> };
		};
		if (root?.matches('.style-settings-container, .workspace-leaf-content[data-type="style-settings"]')) {
			return "style-settings";
		}
		// 普通插件对话框不能沿用上一个设置页签，改为从 DOM 标识或标题保守识别。
		if (root && !SettingsPageTranslator.isSettingsRoot(root)) {
			return this.inferModalPluginId(root, appAny.plugins?.manifests ?? {});
		}
		const activeId = appAny.setting?.lastTabId;
		if (activeId && appAny.plugins?.manifests && activeId in appAny.plugins.manifests) {
			return activeId;
		}
		return null;
	}

	/** 「第三方插件」设置页只翻译插件描述，其他内置控件保持原文。 */
	private isCommunityPluginsRoot(root: HTMLElement): boolean {
		if (!SettingsPageTranslator.isSettingsRoot(root)) return false;
		const appAny = this.app as unknown as { setting?: { lastTabId?: string } };
		return appAny.setting?.lastTabId === "community-plugins" ||
			root.querySelector(SettingsPageTranslator.COMMUNITY_MARKER_SELECTOR) !== null;
	}

	/** 只允许第三方插件设置页、插件弹窗和 Style Settings 进入翻译流程。 */
	private isThirdPartyRoot(root: HTMLElement): boolean {
		if (root.matches('.style-settings-container, .workspace-leaf-content[data-type="style-settings"]')) return true;
		if (root.matches(SettingsPageTranslator.MOBILE_POPUP_SELECTOR)) return true;
		if (this.isCommunityPluginsRoot(root)) return true;
		if (root.matches(".modal-container") && !SettingsPageTranslator.isSettingsRoot(root)) return true;
		return SettingsPageTranslator.isSettingsRoot(root) && this.getContextPluginId(root) !== null;
	}

	/** 插件描述列表使用更保守的提示词，避免把插件名、作者和版本号一起改掉。 */
	private currentTranslationContext(): TranslationContext {
		return this.modalEl && this.isCommunityPluginsRoot(this.modalEl)
			? "descriptions"
			: "settings";
	}

	/** 给模型的页面上下文提示，用于统一插件名等术语。 */
	private currentContextHint(): string | undefined {
		const id = this.getContextPluginId();
		if (!id) return undefined;
		const manifests = (this.app as unknown as {
			plugins?: { manifests?: Record<string, { name?: string }> };
		}).plugins?.manifests;
		const name = manifests?.[id]?.name;
		return name ? `${name}（${id}）插件设置页` : id;
	}

	getTargetLang(): string {
		return this.settings.targetLang || "简体中文";
	}

	private isEnabledHere(): boolean {
		const id = this.getContextPluginId();
		const override = id ? this.settings.pluginProfiles[id]?.enabled : undefined;
		return override ?? this.settings.enabled;
	}

	/** 自动联网翻译是否对当前插件生效；插件可单独覆盖全局开关。 */
	private isAutoEnabledHere(): boolean {
		const id = this.getContextPluginId();
		const override = id ? this.settings.pluginProfiles[id]?.autoTranslate : undefined;
		return resolveAutoTranslate(this.settings.autoTranslate, override);
	}

	private isSkippedHere(text: string, owner?: string | null): boolean {
		if (this.cache.isSkipped(text)) return true;
		const id = owner === undefined ? this.getContextPluginId() : owner;
		return !!(id && this.settings.pluginProfiles[id]?.skip.includes(text));
	}

	openReview(): void {
		// 选译弹窗始终只保留一个实例，重复点击不会叠加新窗口。
		if (this.reviewModal) return;
		// 设置页可能刚打开而观察器尚未同步，这里先补齐目标根，选译才能立即命中快照。
		if (!this.modalEl || !this.modalEl.isConnected) this.syncModal();
		const live = this.modalEl;
		if (!live) {
			new Notice("请先打开设置页、插件弹窗或 Style Settings 面板。");
			return;
		}
		const modal = new TranslationReviewModal(this.app, this, this.getContextPluginId(live), () => {
			this.reviewModal = null;
		});
		this.reviewModal = modal;
		// 打开前先让原输入框失焦，避免关闭弹窗时 Obsidian 把焦点还给它并重新唤起键盘。
		const active = document.activeElement as HTMLElement | null;
		if (active?.matches("input, textarea, [contenteditable]:not([contenteditable='false'])")) {
			active.blur();
		}
		modal.open();
	}

	/** 悬浮球 / 命令入口：立即翻译当前页面。 */
	translateCurrentPage(): void {
		void this.scan(true);
	}

	/** 长按悬浮球打开功能菜单；移动端由 Obsidian 渲染为底部 .menu 面板。 */
	openFabActions(position?: { x: number; y: number }): void {
		const menu = new Menu();
		menu.addItem((item) =>
			item.setTitle("打开选译").setIcon("pencil").onClick(() => this.openReview())
		);
		menu.addItem((item) =>
			item.setTitle("翻译当前页面").setIcon("languages").onClick(() => this.translateCurrentPage())
		);
		if (this.running) {
			menu.addItem((item) =>
				item.setTitle("停止翻译").setIcon("square").onClick(() => this.cancelScan())
			);
		}
		menu.addSeparator();
		menu.addItem((item) =>
			item.setTitle("插件设置").setIcon("settings").onClick(() => this.openPluginSettings())
		);
		menu.addItem((item) =>
			item.setTitle("重置悬浮球位置").setIcon("rotate-ccw").onClick(() => this.resetFabPosition())
		);
		menu.addItem((item) =>
			item.setTitle("使用说明").setIcon("help-circle").onClick(() => this.openUsageGuide())
		);
		menu.addSeparator();
		menu.addItem((item) =>
			item.setTitle("关闭悬浮球").setIcon("eye-off").onClick(() => void this.setFabEnabled(false))
		);
		const pos = position ?? { x: window.innerWidth - 16, y: window.innerHeight - 16 };
		menu.showAtPosition(pos);
	}

	openUsageGuide(): void {
		new UsageGuideModal(this.app, this).open();
	}

	/** 打开本插件的设置页。 */
	openPluginSettings(): void {
		const setting = (this.app as unknown as {
			setting?: { open: () => void; openTabById?: (id: string) => void };
		}).setting;
		setting?.open();
		setting?.openTabById?.(this.manifest.id);
	}

	isTranslating(): boolean {
		return this.running;
	}

	/** 需要处理的根容器：设置弹窗、插件对话框或 Style Settings 面板。 */
	private static readonly ROOT_SELECTOR =
		'.modal-container, .style-settings-container, .workspace-leaf-content[data-type="style-settings"]';

	/**
	 * 移动端底部弹出菜单 / 插件浮层。
	 * 这类菜单直接挂在 body 上，不在 .modal-container 内，需要单独识别才能翻译。
	 */
	private static readonly MOBILE_POPUP_SELECTOR =
		'.menu, .menu-container';

	/** 「第三方插件」页面的特征类名，用于识别该设置页签。 */
	private static readonly COMMUNITY_MARKER_SELECTOR =
		'.community-plugin-desc, .community-item-desc, .community-plugin-description, .community-item-description';

	/** 只有控件类上下文里的 2 字母短文本（On/Off/OK 等）才值得翻译。 */
	private static readonly SHORT_TEXT_SELECTOR =
		'button, label, .setting-item, .setting-item-name, .setting-item-description, ' +
		'.setting-item-control, .checkbox-container, .dropdown, .menu-item, .modal-title, ' +
		'.clickable-icon, [role="option"], [role="menuitem"], [role="button"], [role="tab"], ' +
		'.st-settings-section-title';

	/** 块级文本单元：同一块内被行内标签切开的句子会合并成一句翻译。 */
	private static readonly BLOCK_SELECTOR =
		'p, li, h1, h2, h3, h4, h5, h6, dd, dt, td, th, label, button, ' +
		'.setting-item-name, .setting-item-description, .setting-item-control, ' +
		'.menu-item, .modal-title, .st-settings-section-title, ' +
		'.community-plugin-desc, .community-item-desc, .community-plugin-description, ' +
		'.community-item-description';

	/** 「第三方插件」列表里插件描述的容器；不同 Obsidian 版本与布局类名不同。 */
	private static readonly COMMUNITY_DESC_SELECTOR =
		'.community-plugin-desc, .community-item-desc, .community-plugin-description, ' +
		'.community-item-description, .setting-item-description, [class*="desc"]';

	/** 命令面板不属于设置页，仅用于排除，避免被当作普通弹窗翻译。 */
	private static isCommandPalette(el: HTMLElement | null): boolean {
		if (!el) return false;
		return el.matches(".prompt") || !!el.querySelector(".prompt-input");
	}

	/** 当前是否有可见的命令面板 / 输入型浮层。 */
	private static hasCommandPalette(): boolean {
		return Array.from(document.querySelectorAll<HTMLElement>(".prompt"))
			.some((el) => el.isConnected && el.getClientRects().length > 0);
	}

	private static isSettingsRoot(el: HTMLElement): boolean {
		return el.matches(
			'.mod-settings, .style-settings-container, .workspace-leaf-content[data-type="style-settings"]'
		) || !!el.querySelector(".modal.mod-settings, .vertical-tab-content");
	}

	/** 当前是否有可见的移动端底部菜单 / 浮层。 */
	private isMobilePopupOpen(): boolean {
		if (!Platform.isMobile) return false;
		if (this.modalEl?.matches(SettingsPageTranslator.MOBILE_POPUP_SELECTOR)) return true;
		return Array.from(
			document.querySelectorAll<HTMLElement>(SettingsPageTranslator.MOBILE_POPUP_SELECTOR)
		).some((el) => el.isConnected && el.getClientRects().length > 0);
	}

	/** 优先翻译最上层可见对话框；本插件自身弹窗通过 data-st-skip 整体排除。 */
	private resolveRoot(): HTMLElement | null {
		// 命令面板等输入型浮层打开时，不把背后的设置页当作翻译目标，也不显示悬浮球。
		if (SettingsPageTranslator.hasCommandPalette()) return null;
		// 移动端底部菜单通常叠在设置页之上，优先作为翻译目标。
		if (Platform.isMobile) {
			const popups = Array.from(
				document.querySelectorAll<HTMLElement>(SettingsPageTranslator.MOBILE_POPUP_SELECTOR)
			)
				.filter((el) => el.isConnected && el.getClientRects().length > 0)
				.filter((el) => !el.closest("[data-st-skip]"));
			const topPopup = popups[popups.length - 1];
			if (topPopup) return topPopup;
		}
		const modals = Array.from(document.querySelectorAll<HTMLElement>(".modal-container"))
			.filter((el) => el.isConnected && el.getClientRects().length > 0)
			.filter((el) => !el.querySelector(".modal[data-st-skip]"))
			.filter((el) => !SettingsPageTranslator.isCommandPalette(el));
		const topModal = modals[modals.length - 1];
		if (topModal) return topModal;
		return (
			document.querySelector<HTMLElement>(".style-settings-container") ??
			document.querySelector<HTMLElement>('.workspace-leaf-content[data-type="style-settings"]')
		);
	}

	/** 监听设置弹窗 / Style Settings 面板的打开与关闭，打开后对其内容做增量翻译。 */
	private watchSettingsModal(): void {
		this.bodyObserver = new MutationObserver((records) => {
			let needSync = false;
			let noticeChanged = false;
			for (const record of records) {
				const nodes = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
				// 命令面板的开关也要触发同步，用于隐藏 / 恢复悬浮球。
				if (nodes.some((node) => this.containsRoot(node) || this.containsPalette(node))) needSync = true;
				if (
					nodes.some((node) => this.containsNotice(node)) ||
					(record.target instanceof HTMLElement && record.target.closest(".notice"))
				) {
					noticeChanged = true;
				}
			}
			if (needSync) this.syncModal();
			if (noticeChanged) this.scheduleNoticeScan();
		});
		this.bodyObserver.observe(document.body, { childList: true, subtree: true });
		this.syncModal();
	}

	private containsRoot(node: Node): boolean {
		if (!(node instanceof HTMLElement)) return false;
		const selector = SettingsPageTranslator.ROOT_SELECTOR;
		if (node.matches(selector) || node.querySelector(selector) !== null) return true;
		if (!Platform.isMobile) return false;
		const popup = SettingsPageTranslator.MOBILE_POPUP_SELECTOR;
		return node.matches(popup) || node.querySelector(popup) !== null;
	}

	private containsPalette(node: Node): boolean {
		if (!(node instanceof HTMLElement)) return false;
		return node.matches(".prompt") || node.querySelector(".prompt") !== null;
	}

	private containsNotice(node: Node): boolean {
		if (!(node instanceof HTMLElement)) return false;
		return node.matches(".notice, .notice-container") || node.querySelector(".notice") !== null;
	}

	private syncModal(): void {
		this.refreshPluginMetadata();
		const modal = this.resolveRoot();
		if (modal === this.modalEl) return;

		this.modalObserver?.disconnect();
		this.modalObserver = null;
		this.modalEl = modal;

		if (!modal) {
			this.unmountFab();
			return;
		}

		this.modalObserver = new MutationObserver((records) => {
			this.updateFab();
			// 新增节点先记录子树，稍后只对这些子树回填缓存，避免整页重扫。
			let added = false;
			for (const record of records) {
				for (const node of Array.from(record.addedNodes)) {
					const el = node instanceof HTMLElement ? node : node.parentElement;
					if (!el) continue;
					if (this.modalEl && this.modalEl.contains(el)) {
						this.pendingAddedRoots.add(el);
						added = true;
					}
				}
			}
			if (added) this.flushAddedRoots();
			// 合并短时间内的连续渲染，避免每次 DOM 变化都遍历整棵设置页。
			else this.scheduleCacheScan();
			// 忽略/编辑名单等操作后的抑制窗口内，不补发整页网络翻译。
			if (Date.now() >= this.suppressNetworkScanUntil) this.scheduleScan();
		});
		this.modalObserver.observe(modal, {
			childList: true,
			subtree: true,
			characterData: true,
		});
		this.updateFab();
		this.applyCachedNow();
		this.scheduleScan();
	}

	/** 增量回填：只处理观察器新增的子树，新增很多时退回整页回填。 */
	private flushAddedRoots(): void {
		if (this.addedRootsTimer !== null) return;
		this.addedRootsTimer = window.setTimeout(() => {
			this.addedRootsTimer = null;
			const roots = Array.from(this.pendingAddedRoots).filter((el) => el.isConnected);
			this.pendingAddedRoots.clear();
			if (roots.length === 0) return;
			if (roots.length > 20) {
				this.applyCachedNow();
				return;
			}
			this.applyCachedToRoots(roots);
		}, 0);
	}

	/** 只对给定子树套用缓存译文（不联网），用于动态渲染的设置项。 */
	private applyCachedToRoots(roots: HTMLElement[]): void {
		const lang = this.getTargetLang();
		this.syncTargetLanguage(lang);
		const applyCached = this.isEnabledHere();
		for (const root of roots) {
			if (!root.isConnected) continue;
			this.revertUserContent(root);
			const { textJobs, optionJobs } = this.collectTextJobs(root, lang, "auto");
			textJobs.forEach((groups, original) => {
				const cached = this.cache.get(original, lang);
				if (cached && applyCached) this.applyTextJobs(groups, cached);
			});
			optionJobs.forEach((targets, original) => {
				const cached = this.cache.get(original, lang);
				if (cached && applyCached) this.applyOptions(targets, cached);
			});
		}
	}

	/** 立即执行一次仅缓存的回填（不发起网络请求），用于首次渲染前去闪烁。 */
	private applyCachedNow(): void {
		if (this.applyingCachePass) {
			// 回填期间新增的节点不能丢：结束后再补跑一次。
			this.cachePassDirty = true;
			return;
		}
		this.applyingCachePass = true;
		void this.scan(false, false).finally(() => {
			this.applyingCachePass = false;
			if (this.cachePassDirty) {
				this.cachePassDirty = false;
				this.applyCachedNow();
			}
		});
	}

	private readonly fabStorageKey = "st-fab-position";

	private loadFabPosition(): { x: number; y: number } | null {
		try {
			const raw = localStorage.getItem(this.fabStorageKey);
			if (!raw) return null;
			const pos = JSON.parse(raw) as { x: number; y: number };
			if (typeof pos.x === "number" && typeof pos.y === "number") return pos;
		} catch {
			/* ignore */
		}
		return null;
	}

	private saveFabPosition(x: number, y: number): void {
		try {
			localStorage.setItem(this.fabStorageKey, JSON.stringify({ x, y }));
		} catch {
			/* ignore */
		}
	}

	/** 按保存的相对位置（占视口比例）定位悬浮球，并限制在可视区内。 */
	private applyFabPosition(): void {
		const fab = this.fabEl;
		if (!fab) return;
		const pos = this.loadFabPosition();
		if (!pos) {
			// 未拖动过：走 CSS 默认（右下角 + 安全区），清除内联定位。
			fab.style.left = "";
			fab.style.top = "";
			fab.style.right = "";
			fab.style.bottom = "";
			return;
		}
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		const rect = fab.getBoundingClientRect();
		const w = rect.width || 100;
		const h = rect.height || 46;
		const buffer = 12;
		const maxX = Math.max(buffer, vw - w - buffer);
		const maxY = Math.max(buffer, vh - h - buffer);
		const left = Math.min(Math.max(buffer, pos.x * vw), maxX);
		const top = Math.min(Math.max(buffer, pos.y * vh), maxY);
		fab.style.left = `${left}px`;
		fab.style.top = `${top}px`;
		fab.style.right = "auto";
		fab.style.bottom = "auto";
	}

	/**
	 * 悬浮球：轻点直接打开选译，长按弹出功能菜单；可拖动，位置保存在本地。
	 */
	private mountFab(): void {
		if (!this.fabEl) {
			const fab = document.createElement("div");
			fab.className = "st-fab";
			fab.setAttribute("data-st-skip", "");
			fab.dataset.state = "idle";
			fab.style.display = "none";

			const status = document.createElement("div");
			status.className = "st-fab-status";
			status.style.display = "none";
			status.createSpan({ cls: "st-fab-status-text" });
			const preview = status.createSpan({ cls: "st-fab-status-preview" });
			const track = preview.createSpan({ cls: "st-fab-status-preview-track" });
			track.createSpan({ cls: "st-fab-preview-chunk" });
			track.createSpan({ cls: "st-fab-preview-chunk", attr: { "aria-hidden": "true" } });
			preview.style.display = "none";
			status.addEventListener("click", () => {
				if (this.fabStatus.state !== "running") return;
				this.cancelScan();
			});

			const toggle = document.createElement("button");
			toggle.type = "button";
			toggle.className = "st-fab-toggle";
			toggle.setAttribute("aria-label", "打开选译");
			// 图标由 CSS 变量 --st-fab-icon 提供，便于 Style Settings 直接替换。

			fab.append(status, toggle);
			// 阻止事件冒泡到弹窗背景，避免点击悬浮球被 Obsidian 当作「点击弹窗外部」而关闭弹窗。
			for (const type of ["pointerdown", "mousedown", "touchstart", "click"]) {
				fab.addEventListener(type, (ev) => ev.stopPropagation());
			}
			document.body.appendChild(fab);
			this.fabEl = fab;
			this.attachFabDrag(fab);
		}

		const fab = this.fabEl;
		// 弹窗场景把悬浮球挂进 modal-container，进一步确保点击悬浮球不会关闭插件弹窗。
		const host = this.modalEl?.matches(".modal-container") ? this.modalEl : document.body;
		if (fab.parentElement !== host) host.appendChild(fab);
		fab.style.display = "block";
		this.applyFabAppearance();
		this.applyFabPosition();
		this.renderFabStatus();
	}

	private setFabStatus(
		state: FabStatus["state"],
		done = 0,
		total = 0,
		message?: string,
		preview?: string
	): void {
		this.fabStatus = { state, done, total, message, preview };
		if (this.fabStatusTimer !== null) {
			window.clearTimeout(this.fabStatusTimer);
			this.fabStatusTimer = null;
		}
		if (state === "success") {
			this.fabStatusTimer = window.setTimeout(() => this.setFabStatus("idle"), 4000);
		}
		this.renderFabStatus();
	}

	private renderFabStatus(): void {
		const fab = this.fabEl;
		if (!fab) return;
		const { state, done, total, message, preview } = this.fabStatus;
		fab.dataset.state = state;
		fab.classList.toggle("is-translating", state === "running");
		fab.classList.toggle("is-success", state === "success");
		fab.classList.toggle("is-error", state === "error");

		const statusEl = fab.querySelector<HTMLElement>(".st-fab-status");
		const textEl = statusEl?.querySelector<HTMLElement>(".st-fab-status-text");
		const previewEl = statusEl?.querySelector<HTMLElement>(".st-fab-status-preview");
		if (statusEl && textEl && previewEl) {
			statusEl.style.display = state === "idle" ? "none" : "flex";
			const text =
				state === "running"
					? this.stopping
						? "正在停止…"
						: message ?? `正在翻译：${done}/${total} 条（点击停止）`
					: state === "success" ? (message ?? `翻译完成：${done} 条`) :
					state === "error" ? `翻译失败：${message ?? "未知错误"}，可点击重试` : "";
			// 悬浮球挂在弹窗内，重复写文本会再次触发观察器，仅在变化时更新。
			if (textEl.textContent !== text) textEl.textContent = text;
			const previewText = state === "running" && !this.stopping ? this.fabPreviewText(preview) : "";
			const showPreview = previewText.length > 0;
			previewEl.style.display = showPreview ? "block" : "none";
			const chunks = previewEl.querySelectorAll<HTMLElement>(".st-fab-preview-chunk");
			if (showPreview && chunks.length === 2) {
				if (chunks[0].textContent !== previewText) {
					chunks[0].textContent = previewText;
					chunks[1].textContent = previewText;
				}
				// 文本较长时改为横向滚动，避免被截断看不全。
				const scrolling = previewText.length > 20;
				previewEl.classList.toggle("is-scrolling", scrolling);
				const track = previewEl.firstElementChild as HTMLElement | null;
				if (track) {
					track.style.animationDuration = scrolling
						? `${Math.min(26, Math.max(6, previewText.length * 0.34))}s`
						: "";
				}
			}
			statusEl.classList.toggle("is-cancelable", state === "running");
			statusEl.classList.toggle("has-preview", showPreview);
		}
		this.syncFabImage();
	}

	/** 配置了背景图片（插件内或 Style Settings）时隐藏文字图标。 */
	private syncFabImage(): void {
		const fab = this.fabEl;
		if (!fab) return;
		const image = getComputedStyle(fab).getPropertyValue("--st-fab-image").trim();
		fab.classList.toggle("has-image", !!image && image !== "none");
	}

	/** 悬浮球上显示的当前原文预览：压缩空白并截断，避免气泡过长。 */
	private fabPreviewText(preview?: string): string {
		const value = (preview ?? "").replace(/\s+/g, " ").trim();
		if (!value) return "";
		return value.length > 60 ? `${value.slice(0, 60)}…` : value;
	}

	/** 靠右时向左展开、靠左时向右展开，避免状态气泡超出屏幕。 */
	private updateFabOrientation(): void {
		const fab = this.fabEl;
		if (!fab) return;
		const rect = fab.getBoundingClientRect();
		fab.classList.toggle("is-flip", rect.left + rect.width / 2 < window.innerWidth / 2);
	}

	/** Style Settings 保存过同名变量时返回 true，此时外部设置优先。 */
	private hasExternalFabVar(name: string): boolean {
		const body = document.body;
		if (!body) return false;
		return getComputedStyle(body).getPropertyValue(name).trim() !== "";
	}

	/** 应用尺寸、样式与不透明度。样式由 styles.css 里的 st-fab--xxx class 驱动。 */
	private applyFabAppearance(): void {
		const fab = this.fabEl;
		if (!fab) return;
		const { fabSize, fabOpacity, activeStyleId, fabIcon, fabImage, fabColor } = this.settings;
		// 交给 Style Settings 时不再写内联样式；在 Style Settings 里保存过的变量同样优先，
		// 这样调整大小、不透明度等滑块时能立即生效。
		const custom = this.settings.fabUseStyleSettings === true;
		const externalSize = custom || this.hasExternalFabVar("--st-fab-size");
		const externalOpacity = custom || this.hasExternalFabVar("--st-fab-opacity");
		const externalBg = custom || this.hasExternalFabVar("--st-fab-bg");
		const externalIcon = custom || this.hasExternalFabVar("--st-fab-icon");
		const externalImage = custom || this.hasExternalFabVar("--st-fab-image");
		fab.classList.toggle("is-small", !externalSize && fabSize === "small");
		fab.classList.toggle("is-medium", !externalSize && fabSize === "medium");
		fab.classList.toggle("is-large", !externalSize && fabSize === "large");
		fab.style.removeProperty("--st-fab-opacity");
		if (!externalOpacity) fab.style.setProperty("--st-fab-opacity", String(fabOpacity));
		fab.style.removeProperty("--st-fab-icon");
		if (!externalIcon && fabIcon.trim()) fab.style.setProperty("--st-fab-icon", JSON.stringify(fabIcon.trim()));
		fab.style.removeProperty("--st-fab-image");
		if (!externalImage && fabImage.trim()) {
			fab.style.setProperty("--st-fab-image", `url("${fabImage.trim().replace(/"/g, '\\"')}")`);
		}
		fab.style.removeProperty("--st-fab-bg");
		if (!externalBg && fabColor.trim()) fab.style.setProperty("--st-fab-bg", fabColor.trim());
		fab.classList.toggle("st-fab--accent", activeStyleId === "accent");
		fab.classList.toggle("st-fab--glass", activeStyleId === "glass");
		fab.classList.toggle("st-fab--outline", activeStyleId === "outline");
		this.syncFabImage();
	}

	/** 清除记住的位置，让悬浮球回到默认的右下角。 */
	resetFabPosition(): void {
		try {
			localStorage.removeItem(this.fabStorageKey);
		} catch {
			/* ignore */
		}
		this.applyFabPosition();
	}

	private unmountFab(): void {
		const fab = this.fabEl;
		if (!fab) return;
		fab.classList.remove("is-open");
		fab.style.display = "none";
	}

	private attachFabDrag(fab: HTMLElement): void {
		let startX = 0;
		let startY = 0;
		let origLeft = 0;
		let origTop = 0;
		let dragging = false;
		let longPressed = false;
		let tapOnToggle = false;
		let longPressTimer: number | null = null;
		const cancelLongPress = () => {
			if (longPressTimer !== null) window.clearTimeout(longPressTimer);
			longPressTimer = null;
		};

		const onMove = (ev: PointerEvent) => {
			const dx = ev.clientX - startX;
			const dy = ev.clientY - startY;
			if (!dragging && Math.hypot(dx, dy) < 5) return;
			cancelLongPress();
			dragging = true;
			const vw = window.innerWidth;
			const vh = window.innerHeight;
			const w = fab.offsetWidth;
			const h = fab.offsetHeight;
			const buffer = 12;
			const maxX = Math.max(buffer, vw - w - buffer);
			const maxY = Math.max(buffer, vh - h - buffer);
			const left = Math.min(Math.max(buffer, origLeft + dx), maxX);
			const top = Math.min(Math.max(buffer, origTop + dy), maxY);
			fab.style.left = `${left}px`;
			fab.style.top = `${top}px`;
			fab.style.right = "auto";
			fab.style.bottom = "auto";
		};
		const onUp = (ev: PointerEvent) => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
			cancelLongPress();
			if (longPressed) {
				this.fabSuppressClickUntil = Date.now() + 500;
			} else if (dragging) {
				this.fabSuppressClickUntil = Date.now() + 300;
				const rect = fab.getBoundingClientRect();
				this.saveFabPosition(rect.left / window.innerWidth, rect.top / window.innerHeight);
				this.updateFabOrientation();
			} else if (ev.type === "pointerup") {
				// 轻点交给随后的 click 处理，避免在 pointerup 阶段打开弹窗后又被本次点击关闭。
				this.fabSuppressClickUntil = 0;
				if (tapOnToggle) {
					const tappedAt = Date.now();
					// 极少数 WebView 会吞掉 click，延迟补一次兜底。
					window.setTimeout(() => {
						if (this.reviewModal) return;
						if (this.fabSuppressClickUntil > tappedAt) return;
						if (!this.fabEl?.isConnected) return;
						this.openReview();
					}, 500);
				}
			}
			dragging = false;
			longPressed = false;
		};
		fab.addEventListener("pointerdown", (ev) => {
			const active = document.activeElement as HTMLElement | null;
			if (active?.matches("input, textarea, [contenteditable]:not([contenteditable='false'])")) active.blur();
			tapOnToggle = !!(ev.target as Element | null)?.closest(".st-fab-toggle");
			// 阻止悬浮球按钮获得焦点，避免手机弹出软键盘。
			ev.preventDefault();
			startX = ev.clientX;
			startY = ev.clientY;
			const rect = fab.getBoundingClientRect();
			origLeft = rect.left;
			origTop = rect.top;
			dragging = false;
			longPressed = false;
			cancelLongPress();
			longPressTimer = window.setTimeout(() => {
				longPressTimer = null;
				longPressed = true;
				this.fabSuppressClickUntil = Date.now() + 500;
				this.openFabActions({ x: startX, y: startY });
			}, 550);
			window.addEventListener("pointermove", onMove);
			window.addEventListener("pointerup", onUp);
			window.addEventListener("pointercancel", onUp);
		});
		fab.addEventListener("contextmenu", (ev) => ev.preventDefault());
	}

	/** 保存悬浮球开关，并立即更新显示状态。 */
	async setFabEnabled(enabled: boolean): Promise<void> {
		this.settings.showInModalButton = enabled;
		if (enabled) this.updateFab();
		else this.unmountFab();
		await this.saveSettings();
		new Notice(
			enabled
				? "悬浮球已开启，将在设置页和插件弹窗显示"
				: "悬浮球已关闭，可通过命令面板「开启悬浮球」重新开启"
		);
	}

	/** 设置页、Style Settings 面板和其他插件对话框打开时显示悬浮球。 */
	updateFab(): void {
		const root = this.modalEl;
		const isDialog = root?.matches(".modal-container") ?? false;
		const isPopup = !!root && root.matches(SettingsPageTranslator.MOBILE_POPUP_SELECTOR);
		// 本插件自己的设置页不需要悬浮球，避免遮挡设置项。
		const ownSettings = !!root?.querySelector(".st-settings");
		if (
			!this.settings.showInModalButton || !root || !root.isConnected ||
			ownSettings ||
			SettingsPageTranslator.isCommandPalette(root) ||
			(!SettingsPageTranslator.isSettingsRoot(root) && !isDialog && !isPopup)
		) {
			this.unmountFab();
			return;
		}
		this.mountFab();
	}

	private refreshPluginMetadata(): void {
		this.pluginMetadata.clear();
		const appAny = this.app as unknown as {
			plugins?: { manifests?: Record<string, { name?: string; author?: string; version?: string }> };
		};
		const add = (value?: string) => {
			const text = value?.trim();
			if (text) this.pluginMetadata.add(text.toLowerCase());
		};
		const manifests = Object.values(appAny.plugins?.manifests ?? {});
		for (const manifest of manifests) {
			const author = manifest.author?.trim();
			const version = manifest.version?.trim();
			add(author);
			add(version);
			if (author) {
				add(`By ${author}`);
				add(`Author: ${author}`);
				add(`作者：${author}`);
			}
			if (version) {
				add(`v${version}`);
				add(`Version ${version}`);
				add(`Version: ${version}`);
				add(`版本：${version}`);
			}
		}
	}

	private isMetadataElement(el: HTMLElement): boolean {
		for (let current: HTMLElement | null = el; current; current = current.parentElement) {
			const className = typeof current.className === "string" ? current.className : "";
			if (/(?:^|[\s_-])(author|version)(?=$|[\s_-])/i.test(className)) return true;
			if (current.matches(".modal-container, .workspace-leaf-content")) break;
		}
		return false;
	}

	private isTranslatable(
		text: string,
		lang: string,
		parent?: Element | null,
		owner?: string | null
	): boolean {
		const value = text.trim();
		if (this.isExcluded(value)) return false;
		const letterCount = value.match(/\p{L}/gu)?.length ?? 0;
		// 一到两个字符（如 A、OK、AI）默认不翻译；按钮、标签等控件里的短文本仍可翻译。
		if (letterCount < 3) {
			if (letterCount < 2 || !parent) return false;
			if (!parent.closest(SettingsPageTranslator.SHORT_TEXT_SELECTOR)) return false;
		}
		// 纯模型名、文件扩展名、缩写等专业名词保持原文。
		if (isProtectedTerm(value)) return false;
		if (/^https?:\/\//i.test(value)) return false;
		if (/^[\w.-]+\.(png|jpe?g|gif|svg|css|js|json|md)$/i.test(value)) return false;
		// 版本号、作者及已安装插件清单中的元数据默认保留原文。
		if (/^(?:(?:version|ver\.?|v|版本(?:号)?)\s*[:：]?\s*)?\d+(?:\.\d+){1,3}(?:[-+][\w.-]+)?$/i.test(value)) return false;
		if (/^(?:by|author(?:ed\s+by)?|written\s+by|developed\s+by|作者)\s*[:：]?\s+\S.{0,120}$/i.test(value)) return false;
		if (this.pluginMetadata.has(value.toLowerCase())) return false;
		// 已是缓存中的译文，不再二次翻译（覆盖非中日韩目标语言的场景）。
		if (this.cache.isTranslation(lang, value, owner)) return false;
		return !looksTranslated(value, lang);
	}

	/** 编译后的正则排除规则；设置变化后自动重建，并叠加当前插件的专属规则。 */
	private getExcludeRegexps(): RegExp[] {
		const id = this.getContextPluginId();
		const pluginPatterns = id ? this.settings.pluginProfiles[id]?.excludePatterns ?? [] : [];
		const patterns = [...(this.settings.excludePatterns ?? []), ...pluginPatterns];
		const key = patterns.join("\n");
		if (this.excludeCache?.key === key) return this.excludeCache.regexps;
		const regexps: RegExp[] = [];
		for (const pattern of patterns) {
			if (!pattern.trim()) continue;
			try {
				regexps.push(new RegExp(pattern, "i"));
			} catch {
				/* 无效规则在编辑时已拦截，这里直接忽略 */
			}
		}
		this.excludeCache = { key, regexps };
		return regexps;
	}

	/** 是否命中排除规则；同时尝试去掉外层括号后匹配。 */
	private isExcluded(text: string): boolean {
		const value = text.trim();
		if (!value) return false;
		const candidates = [value];
		const stripped = value
			.replace(/^[（(\[【]\s*/, "")
			.replace(/\s*[）)\]】]$/, "");
		if (stripped !== value) candidates.push(stripped);
		return this.getExcludeRegexps().some((regexp) =>
			candidates.some((candidate) => regexp.test(candidate))
		);
	}

	/** 用户内容选择器：逐条校验，非法项忽略；用户清空时不排除任何区域。 */
	private getUserContentSelector(): string {
		const list = this.settings.userContentSelectors ?? [];
		const key = list.join("\n");
		if (this.userContentCache?.key === key) return this.userContentCache.selector;
		const valid: string[] = [];
		for (const raw of list) {
			const selector = raw.trim();
			if (!selector) continue;
			try {
				document.createDocumentFragment().querySelector(selector);
				valid.push(selector);
			} catch {
				// 非法选择器在编辑时已提示，这里直接忽略，避免整页扫描中断。
			}
		}
		const selector = valid.length > 0
			? valid.join(", ")
			: key.trim() === ""
				? ""
				: DEFAULT_USER_CONTENT_SELECTORS.join(", ");
		this.userContentCache = { key, selector };
		return selector;
	}

	private isUserContent(el: Element): boolean {
		const selector = this.getUserContentSelector();
		return selector !== "" && el.closest(selector) !== null;
	}

	/** 同一原文在不同目标语言下要分开记录，避免切换语言时把旧结果写回。 */
	private jobKey(text: string, lang: string): string {
		return `${lang}\u0000${text}`;
	}


	/** 排除规则变化后：恢复被排除内容为原文，并按缓存重新同步页面。 */
	reapplyExclusions(): void {
		if (!this.modalEl || !this.modalEl.isConnected) {
			this.scheduleScan();
			return;
		}
		this.revertSkipped(this.modalEl);
		this.suppressNetworkScanUntil = Date.now() + 1500;
		void this.scan(false, false);
	}

	/**
	 * 目标语言变化时，把页面上已有的旧译文恢复为原文，
	 * 避免把旧语言的译文当作原文再次翻译。
	 */
	private syncTargetLanguage(lang: string): void {
		if (this.activeLang === lang) return;
		// 切换目标语言时中断正在进行的提示条翻译，避免旧语言译文写回界面。
		this.cancelNoticeTranslation();
		const hadPrevious = this.activeLang !== "";
		this.activeLang = lang;
		this.handledTextByNode = new WeakMap();
		if (!hadPrevious) return;
		const root = this.modalEl;
		if (!root || !root.isConnected) return;
		this.restoreTranslatedText(root);
		this.restoreTranslatedOptions(root);
	}

	private restoreTranslatedText(root: HTMLElement): void {
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		let current: Node | null = walker.nextNode();
		while (current) {
			const node = current as Text;
			current = walker.nextNode();
			const original = this.originalByNode.get(node);
			if (original === undefined) continue;
			const value = node.nodeValue ?? "";
			const leading = value.match(/^\s*/)?.[0] ?? "";
			const trailing = value.match(/\s*$/)?.[0] ?? "";
			const next = `${leading}${original}${trailing}`;
			if (next !== value) node.nodeValue = next;
		}
	}

	private restoreTranslatedOptions(root: HTMLElement): void {
		for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-st-orig-option]"))) {
			const original = el.getAttribute("data-st-orig-option") ?? "";
			if (!original) continue;
			if (el.tagName.toUpperCase() === "OPTGROUP") {
				const cur = (el as HTMLOptGroupElement).label;
				if (cur !== original) (el as HTMLOptGroupElement).label = original;
			} else {
				const cur = (el.textContent ?? "").trim();
				if (cur !== original) el.textContent = original;
			}
			el.removeAttribute("data-st-option");
			el.removeAttribute("data-st-orig-option");
		}
	}

	/** 节点当前内容是否已被处理（已翻译或已判定不翻译）。 */
	private isHandledNode(node: Text): boolean {
		const handled = this.handledTextByNode.get(node);
		return handled !== undefined && handled === (node.nodeValue ?? "");
	}

	/** 写入单个文本节点；节点已被外部改写或已断开时跳过。返回是否真正改变了 DOM。 */
	private writeTextSlot(slot: TextSlot, text: string): boolean {
		const node = slot.node;
		if (!node.isConnected) return false;
		const current = node.nodeValue ?? "";
		if (current.trim() !== slot.original) return false;
		const leading = current.match(/^\s*/)?.[0] ?? "";
		const trailing = current.match(/\s*$/)?.[0] ?? "";
		const next = `${leading}${text}${trailing}`;
		const changed = next !== current;
		if (changed) node.nodeValue = next;
		this.originalByNode.set(node, slot.original);
		this.handledTextByNode.set(node, next);
		return changed;
	}

	/** 把整块译文按分段占位符拆回各文本节点。 */
	private applyTextGroup(group: TextSlot[], translated: string): boolean {
		if (group.length === 0) return false;
		if (group.length === 1) {
			return this.writeTextSlot(group[0], translated);
		}
		const parts = splitSegmentTranslation(translated, group.length);
		if (!parts) {
			// 分段占位符丢失：整段写入首个节点、其余留空，至少保证句子完整可读。
			console.warn("[settings-page-translator] 分段占位符丢失，已整段写入首个节点", translated);
			let changed = this.writeTextSlot(group[0], translated);
			for (let index = 1; index < group.length; index++) {
				changed = this.writeTextSlot(group[index], "") || changed;
			}
			return changed;
		}
		let changed = false;
		group.forEach((slot, index) => {
			changed = this.writeTextSlot(slot, parts[index]) || changed;
		});
		return changed;
	}

	private applyTextJobs(groups: TextGroups | undefined, translated: string): boolean {
		if (!groups) return false;
		let changed = false;
		for (const group of groups) changed = this.applyTextGroup(group, translated) || changed;
		return changed;
	}

	/** 翻译下拉选项 / 自绘列表项的显示文本（<option> / <optgroup label> / role="option"）。 */
	private applyOptions(targets: OptionTarget[], translated: string): boolean {
		let changed = false;
		for (const t of targets) {
			if (!t.el.isConnected) continue;
			const el = t.el;
			const origMark = `data-st-orig-option`;
			if (!el.hasAttribute(origMark)) {
				const original = this.readOptionText(t);
				if (original) el.setAttribute(origMark, original);
			}
			changed = this.writeOptionText(t, translated) || changed;
			el.setAttribute(`data-st-option`, "1");
		}
		return changed;
	}

	private readOptionText(t: OptionTarget): string {
		switch (t.kind) {
			case "optgroup-label":
				return (t.el as HTMLOptGroupElement).label ?? "";
			case "option-text":
			case "aria-option":
				return (t.el.textContent ?? "").trim();
		}
	}

	private writeOptionText(t: OptionTarget, next: string): boolean {
		switch (t.kind) {
			case "optgroup-label": {
				const el = t.el as HTMLOptGroupElement;
				if (el.label !== next) {
					el.label = next;
					return true;
				}
				return false;
			}
			case "option-text":
			case "aria-option":
				if ((t.el.textContent ?? "").trim() !== next) {
					t.el.textContent = next;
					return true;
				}
				return false;
		}
	}

	private chunk(items: string[], maxItems: number, maxChars: number): string[][] {
		const chunks: string[][] = [];
		let current: string[] = [];
		let size = 0;
		for (const item of items) {
			if (current.length >= maxItems || (size > 0 && size + item.length > maxChars)) {
				chunks.push(current);
				current = [];
				size = 0;
			}
			current.push(item);
			size += item.length;
		}
		if (current.length > 0) chunks.push(current);
		return chunks;
	}

	/** 找文本节点所属的块级容器；找不到时按单节点处理。 */
	private findTextBlock(parent: HTMLElement): HTMLElement | null {
		const block = parent.closest(SettingsPageTranslator.BLOCK_SELECTOR);
		return block instanceof HTMLElement ? block : null;
	}

	/**
	 * 同一块内的多段文本是否可以合并成一句翻译。
	 * 只合并纯行内结构（如加粗、链接），含表单控件或换行时保持逐节点。
	 */
	private canMergeBlock(block: HTMLElement, slots: TextSlot[], lang: string): boolean {
		if (slots.length < 2) return false;
		const total = slots.reduce((sum, slot) => sum + slot.original.length, 0);
		if (total > 400) return false;
		if (block.querySelector("input, textarea, select, br, svg, img, video, canvas, [data-st-skip], [contenteditable='true']")) {
			return false;
		}
		return slots.every(
			(slot) =>
				/\p{L}/u.test(slot.original) &&
				!this.isExcluded(slot.original) &&
				!looksTranslated(slot.original, lang) &&
				!this.cache.isTranslation(lang, slot.original)
		);
	}

	private addTextGroup(
		jobs: Map<string, TextGroups>,
		key: string,
		group: TextSlot[]
	): void {
		const groups = jobs.get(key);
		if (groups) groups.push(group);
		else jobs.set(key, [group]);
	}

	/**
	 * 统一的文本采集：自动翻译与选译共用同一套遍历与过滤。
	 * auto 模式会按块合并被行内标签切开的句子；review 模式保持逐节点，便于逐条编辑。
	 */
	private collectTextJobs(
		root: HTMLElement,
		lang: string,
		mode: CollectMode,
		owner?: string | null
	): {
		textJobs: Map<string, TextGroups>;
		optionJobs: Map<string, OptionTarget[]>;
		visible: Set<string>;
	} {
		const pluginId = owner === undefined ? this.getContextPluginId(root) : owner;
		this.cache.activate(pluginId);
		const textJobs = new Map<string, TextGroups>();
		const optionJobs = new Map<string, OptionTarget[]>();
		const visible = new Set<string>();
		const loose = mode === "review";
		const communityOnly = !loose && this.isCommunityPluginsRoot(root);

		// 先按块归集候选节点，再决定整块翻译还是逐节点翻译。
		const slotsByBlock = new Map<HTMLElement, TextSlot[]>();
		const blocksInOrder: HTMLElement[] = [];

		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		let current: Node | null = walker.nextNode();
		while (current) {
			const node = current as Text;
			current = walker.nextNode();

			const raw = node.nodeValue ?? "";
			const value = raw.trim();
			if (!value) continue;
			const parent = node.parentElement;
			if (!parent) continue;
			if (SKIP_TAGS.has(parent.tagName.toUpperCase())) continue;
			// 输入区域不参与匹配，避免把用户输入当成正文。
			if (parent.closest("[contenteditable='true']")) continue;
			// 用户创建的项目名保持原文，避免翻译后与原意不符。
			if (this.isUserContent(parent)) continue;
			if (parent.closest("[data-st-skip]")) continue;

			if (loose) {
				visible.add(value);
				// 选译不清洗规则，只跳过已经写入的译文。
				if (this.cache.isTranslation(lang, value, pluginId)) continue;
			} else {
				if (this.isHandledNode(node)) continue;
				if (this.isMetadataElement(parent)) continue;
				// 第三方插件列表只保留描述文本。
				if (communityOnly && !parent.closest(SettingsPageTranslator.COMMUNITY_DESC_SELECTOR)) continue;
				// 用户标记为「不翻译」的原文：记录当前内容，后续扫描不再重复处理。
				if (this.isSkippedHere(value, pluginId)) {
					this.handledTextByNode.set(node, raw);
					continue;
				}
			}

			const block = this.findTextBlock(parent);
			if (!block) {
				this.addTextGroup(textJobs, value, [{ node, original: value }]);
				continue;
			}
			const list = slotsByBlock.get(block);
			if (list) list.push({ node, original: value });
			else {
				slotsByBlock.set(block, [{ node, original: value }]);
				blocksInOrder.push(block);
			}
		}

		for (const block of blocksInOrder) {
			const slots = slotsByBlock.get(block) ?? [];
			if (loose || !this.canMergeBlock(block, slots, lang)) {
				for (const slot of slots) {
					// 逐节点模式仍套用自动翻译的可译性规则。
					if (!loose && !this.isTranslatable(slot.original, lang, slot.node.parentElement, pluginId)) continue;
					this.addTextGroup(textJobs, slot.original, [slot]);
				}
				continue;
			}
			// 整块合并：用 {Bn} 占位符保留分段，译后按段回填到各节点。
			const request = buildSegmentRequest(slots.map((slot) => slot.original));
			// 选译按单节点保存译文，自动模式则按整块保存。整块缓存不存在、但任一分段
			// 已在选译中翻译时，改回逐节点查询，避免重新打开页面后整段仍是原文。
			const hasMergedTranslation = !!this.cache.get(request, lang, pluginId);
			const hasSeparateTranslation = slots.some(
				(slot) => !!this.cache.get(slot.original, lang, pluginId)
			);
			if (!hasMergedTranslation && hasSeparateTranslation) {
				for (const slot of slots) {
					if (!this.isTranslatable(slot.original, lang, slot.node.parentElement, pluginId)) continue;
					this.addTextGroup(textJobs, slot.original, [slot]);
				}
				continue;
			}
			this.addTextGroup(textJobs, request, slots);
		}

		if (communityOnly) return { textJobs, optionJobs, visible };

		// 下拉选项：原生 <select> 的 <option>、<optgroup label>，以及 ARIA 自绘列表的 role="option"。
		// TreeWalker 被 SKIP_TAGS 里的 SELECT/OPTION 挡住了，所以单独 query 一次。
		const optElems = root.querySelectorAll<HTMLElement>(
			loose
				? "option, optgroup[label], [role='option']"
				: "option:not([data-st-option]):not([data-st-skip]), optgroup[label]:not([data-st-option]):not([data-st-skip]), [role='option']:not([data-st-option]):not([data-st-skip])"
		);
		for (const el of Array.from(optElems)) {
			if (el.closest("[data-st-skip]")) continue;
			if (!loose && this.isMetadataElement(el)) continue;
			let original: string;
			let kind: OptionTarget["kind"];
			const tag = el.tagName.toUpperCase();
			if (tag === "OPTGROUP") {
				original = (el as HTMLOptGroupElement).label.trim();
				kind = "optgroup-label";
			} else if (tag === "OPTION") {
				original = (el.textContent ?? "").trim();
				kind = "option-text";
			} else {
				original = (el.textContent ?? "").trim();
				kind = "aria-option";
			}
			if (!original) continue;
			if (loose) {
				visible.add(original);
				if (this.cache.isTranslation(lang, original, pluginId)) continue;
			} else if (!this.isTranslatable(original, lang, el, pluginId)) {
				// 不可翻（太短 / 已是译文 / 被忽略）：也打标记，避免下一轮反复扫描。
				if (this.isSkippedHere(original, pluginId)) el.setAttribute("data-st-option", "1");
				continue;
			}
			const list = optionJobs.get(original);
			if (list) list.push({ el, kind });
			else optionJobs.set(original, [{ el, kind }]);
		}

		return { textJobs, optionJobs, visible };
	}

	/**
	 * 把命中忽略列表的已翻译内容恢复为原文：
	 * 文本节点靠 originalByNode 找回原文，下拉选项靠 data-st-orig-option 找回原文。
	 * 恢复后清除「已处理」标记，交由统一采集依据忽略状态重新决策。
	 */
	private revertSkipped(root: HTMLElement): boolean {
		let changed = false;
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		let n: Node | null = walker.nextNode();
		while (n) {
			const node = n as Text;
			n = walker.nextNode();
			const original = this.originalByNode.get(node);
			if (!original || !(this.isSkippedHere(original) || this.isExcluded(original))) continue;
			const cur = node.nodeValue ?? "";
			const leading = cur.match(/^\s*/)?.[0] ?? "";
			const trailing = cur.match(/\s*$/)?.[0] ?? "";
			const next = `${leading}${original}${trailing}`;
			// 值未变就不写 DOM，避免触发 MutationObserver 形成反馈循环。
			if (next !== cur) {
				node.nodeValue = next;
				changed = true;
			}
			this.handledTextByNode.delete(node);
		}

		// 下拉选项 / 自绘列表项的原文恢复
		for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-st-orig-option]"))) {
			const original = el.getAttribute("data-st-orig-option") ?? "";
			if (!original || !(this.isSkippedHere(original) || this.isExcluded(original))) continue;
			if (el.tagName.toUpperCase() === "OPTGROUP") {
				const cur = (el as HTMLOptGroupElement).label;
				if (cur !== original) {
					(el as HTMLOptGroupElement).label = original;
					changed = true;
				}
			} else {
				const cur = (el.textContent ?? "").trim();
				if (cur !== original) {
					el.textContent = original;
					changed = true;
				}
			}
			el.removeAttribute("data-st-option");
			el.removeAttribute("data-st-orig-option");
		}
		return changed;
	}

	/** 用户命名的项目名一旦被旧缓存翻译过，恢复成原文并停止后续翻译。 */
	private revertUserContent(root: HTMLElement): boolean {
		const selector = this.getUserContentSelector();
		if (!selector) return false;
		let changed = false;
		const hosts = root.querySelectorAll<HTMLElement>(selector);
		for (const host of Array.from(hosts)) {
			const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
			let n: Node | null = walker.nextNode();
			while (n) {
				const node = n as Text;
				n = walker.nextNode();
				const original = this.originalByNode.get(node);
				if (original === undefined) continue;
				const cur = node.nodeValue ?? "";
				const leading = cur.match(/^\s*/)?.[0] ?? "";
				const trailing = cur.match(/\s*$/)?.[0] ?? "";
				const next = `${leading}${original}${trailing}`;
				if (next !== cur) {
					node.nodeValue = next;
					changed = true;
				}
				this.originalByNode.delete(node);
				this.handledTextByNode.set(node, original);
			}
		}
		return changed;
	}

	/**
	 * 选译清单：列出当前页面中所有可手动编辑的条目。
	 * 与自动翻译不同，这里不套用可翻译性筛选，短文本、作者/版本号等也可编辑。
	 * 分片遍历并在片间让出主线程，避免内容较多时打开弹窗后长时间无法操作。
	 */
	async collectPageStrings(
		onProgress?: (scanned: number) => void,
		isCancelled?: () => boolean,
		force = false
	): Promise<ReviewString[] | null> {
		if (!this.modalEl || !this.modalEl.isConnected) this.syncModal();
		const root = this.modalEl;
		if (!root) return null;
		const lang = this.getTargetLang();
		this.syncTargetLanguage(lang);
		const owner = this.getContextPluginId(root) ?? null;
		this.cache.activate(owner);

		// 同一页面、同一目标语言且结构/规则未变时，直接复用上次提取的清单；
		// 译文与忽略状态每次都会重新读取，因此编辑后无需重扫整个页面。
		const signature = this.reviewSignature(root, lang);
		if (!force) {
			const snapshot = this.snapshotItems(owner, lang, signature);
			if (snapshot) {
				onProgress?.(0);
				return snapshot;
			}
		}

		const yieldToUi = () => new Promise<void>((resolve) => window.setTimeout(resolve, 0));

		const texts = new Map<string, ReviewString>();
		const options = new Map<string, ReviewString>();
		const visible = new Set<string>();

		let scanned = 0;
		let sinceYield = 0;
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		let current: Node | null = walker.nextNode();
		while (current) {
			const node = current as Text;
			current = walker.nextNode();
			scanned += 1;

			const value = (node.nodeValue ?? "").trim();
			const parent = node.parentElement;
			if (
				value &&
				parent &&
				!SKIP_TAGS.has(parent.tagName.toUpperCase()) &&
				// 输入区域不参与匹配，避免把用户输入当成正文。
				!parent.closest("[contenteditable='true']") &&
				// 用户创建的项目名保持原文，避免翻译后与原意不符。
				!this.isUserContent(parent) &&
				!parent.closest("[data-st-skip]")
			) {
				visible.add(value);
				// 选译不清洗规则，只跳过已经写入的译文。
				if (!this.cache.isTranslation(lang, value)) {
					texts.set(value, { text: value, cached: this.cache.get(value, lang), kind: "text" });
				}
			}

			sinceYield += 1;
			if (sinceYield >= 300) {
				sinceYield = 0;
				onProgress?.(scanned);
				await yieldToUi();
				if (isCancelled?.()) return null;
			}
		}

		// 下拉选项：原生 <select> 的 <option>、<optgroup label>，以及 ARIA 自绘列表的 role="option"。
		// TreeWalker 被 SKIP_TAGS 里的 SELECT/OPTION 挡住了，所以单独 query 一次。
		const optElems = Array.from(
			root.querySelectorAll<HTMLElement>("option, optgroup[label], [role='option']")
		);
		for (let index = 0; index < optElems.length; index += 1) {
			const el = optElems[index];
			if (!el.closest("[data-st-skip]")) {
				const tag = el.tagName.toUpperCase();
				const original = tag === "OPTGROUP"
					? (el as HTMLOptGroupElement).label.trim()
					: (el.textContent ?? "").trim();
				if (original) {
					visible.add(original);
					if (!this.cache.isTranslation(lang, original, owner) && !options.has(original)) {
						options.set(original, {
							text: original,
							cached: this.cache.get(original, lang, owner),
							kind: "option",
						});
					}
				}
			}
			if (index > 0 && index % 100 === 0) {
				await yieldToUi();
				if (isCancelled?.()) return null;
			}
		}

		const result = new Map<string, ReviewString>();
		for (const text of texts.keys()) {
			if (!/\p{L}/u.test(text)) continue;
			if (looksTranslated(text, lang)) continue;
			result.set(text, texts.get(text)!);
		}
		for (const text of options.keys()) {
			if (!/\p{L}/u.test(text)) continue;
			if (looksTranslated(text, lang)) continue;
			if (!result.has(text)) result.set(text, options.get(text)!);
		}
		// 页面当前显示的是译文时，把对应的原文也列出来，便于继续修改。
		for (const [original, translated] of this.cache.entriesFor(lang, owner)) {
			if (!translated || !visible.has(translated)) continue;
			if (result.has(original)) continue;
			result.set(original, { text: original, cached: translated, kind: "text" });
		}

		// 忽略列表里出现在当前页的条目也要列出，便于取消忽略。
		const profileSkips = owner ? this.settings.pluginProfiles[owner]?.skip ?? [] : [];
		for (const skipText of [...this.cache.listSkips(), ...profileSkips]) {
			if (result.has(skipText)) continue;
			const translated = this.cache.get(skipText, lang, owner);
			if (visible.has(skipText) || (translated && visible.has(translated))) {
				result.set(skipText, { text: skipText, cached: translated, kind: "text" });
			}
		}

		onProgress?.(scanned);
		const items = Array.from(result.values())
			.filter((item) => !this.isExcluded(item.text))
			.map((item) => ({ ...item, skipped: this.isSkippedHere(item.text, owner) }))
			.sort((a, b) => a.text.localeCompare(b.text));
		// 提取完成立即保存页面清单，下次打开选译无需重新遍历整个页面。
		void this.cache.saveReviewSnapshot(owner ?? "", {
			signature,
			savedAt: Date.now(),
			items: items.map((item) => ({
				text: item.text,
				kind: item.kind === "option" ? "option" : "text",
			})),
		});
		return items;
	}

	/** 同步返回上次提取的清单；没有可用快照时返回 null，供弹窗直接渲染。 */
	peekReviewStrings(): ReviewString[] | null {
		const root = this.modalEl;
		if (!root || !root.isConnected) return null;
		const lang = this.getTargetLang();
		const owner = this.getContextPluginId(root) ?? null;
		return this.snapshotItems(owner, lang, this.reviewSignature(root, lang));
	}

	/** 从内存快照还原清单，并补上最新的译文与忽略状态。 */
	private snapshotItems(
		owner: string | null,
		lang: string,
		signature: string
	): ReviewString[] | null {
		const saved = this.cache.getReviewSnapshot(owner ?? "");
		if (!saved || saved.signature !== signature) return null;
		if (Date.now() - saved.savedAt > REVIEW_SNAPSHOT_TTL_MS) return null;
		return saved.items.map((item) => ({
			text: item.text,
			kind: item.kind,
			cached: this.cache.get(item.text, lang, owner),
			skipped: this.isSkippedHere(item.text, owner),
		}));
	}

	/** 选译快照的失效条件：目标语言、所属插件、页面结构、排除规则、用户内容选择器。 */
	private reviewSignature(root: HTMLElement, lang: string): string {
		const pluginId = this.getContextPluginId(root) ?? "";
		const profile = pluginId ? this.settings.pluginProfiles[pluginId] : undefined;
		return JSON.stringify([
			lang,
			pluginId,
			this.reviewPageKey(root),
			this.settings.excludePatterns,
			profile?.excludePatterns ?? [],
			this.settings.userContentSelectors,
		]);
	}

	/**
	 * 页面身份：同一插件的不同对话框也需要区分，避免复用成别的页面清单。
	 * 只读取结构（标签、类名、控件数量），不读取任何可见文字，
	 * 因此页面被翻译后身份保持不变，不会因为标题变成中文而重新采集。
	 */
	private reviewPageKey(root: HTMLElement): string {
		const parts = [
			root.getAttribute("data-type") ?? "",
			root.classList.contains("modal-container") ? "modal" : "panel",
		];
		const items = Array.from(root.querySelectorAll<HTMLElement>(".setting-item"));
		if (items.length === 0) {
			parts.push(
				String(root.querySelectorAll("option, optgroup[label], [role='option']").length),
				String(root.querySelectorAll("input, textarea, select, button").length)
			);
		} else {
			for (const el of items.slice(0, 60)) {
				parts.push(
					el.className,
					String(el.querySelectorAll("input").length),
					String(el.querySelectorAll("select").length),
					String(el.querySelectorAll("textarea").length),
					String(el.querySelectorAll("button").length)
				);
			}
			if (items.length > 60) parts.push(String(items.length));
		}
		return parts.join("|");
	}

	/**
	 * 标记或取消某原文的「不翻译」，并立即同步当前设置页：
	 * 忽略 -> 恢复原文；取消忽略 -> 用缓存回填或重新翻译。
	 */
	setSkipped(text: string, skipped: boolean, owner?: string | null): void {
		const value = text.trim();
		if (!value) return;
		const pluginId = owner === undefined ? this.getContextPluginId() : owner;
		if (pluginId) {
			// 插件设置页里的「选译 → 忽略」默认写入该插件的专属规则。
			const profile = this.getPluginProfile(pluginId);
			const rules = new Set(profile.skip);
			if (skipped) rules.add(value);
			else rules.delete(value);
			profile.skip = Array.from(rules);
			void this.savePluginProfile(pluginId, profile, false);
		}
		// 插件页面只写该插件的专属名单；其他页面才使用全局忽略名单。
		if (!pluginId) {
			const ignored = new Set(this.settings.ignoredStrings ?? []);
			if (skipped) {
				ignored.add(value);
				this.cache.addSkip(value);
			} else {
				ignored.delete(value);
				this.cache.removeSkip(value);
			}
			this.settings.ignoredStrings = Array.from(ignored).sort((a, b) => a.localeCompare(b));
			void this.saveData(this.settings);
		}
		if (this.modalEl && this.modalEl.isConnected) {
			this.revertSkipped(this.modalEl);
			if (skipped) {
				// 忽略：只做缓存级回填与标记，绝不触发整页网络翻译。
				// 否则移动端接口慢时 running 会长时间阻塞，表现为卡死。
				this.suppressNetworkScanUntil = Date.now() + 1500;
				void this.scan(false, false);
			} else {
				// 取消忽略：调度一次扫描，让该项重新回填译文（有缓存）或重新翻译。
				this.scheduleScan();
			}
		}
	}

	/** 整体替换忽略列表（设置页文本域编辑用），并立即同步当前设置页。 */
	getGlobalSkips(): string[] {
		return [...(this.settings.ignoredStrings ?? [])].sort((a, b) => a.localeCompare(b));
	}

	applySkipList(texts: string[]): void {
		this.cache.replaceSkips(texts);
		// 同步写回插件数据，更新插件或重建缓存后忽略名单仍然保留。
		this.settings.ignoredStrings = Array.from(
			new Set(texts.map((text) => text.trim()).filter(Boolean))
		).sort((a, b) => a.localeCompare(b));
		void this.saveData(this.settings);
		if (this.modalEl && this.modalEl.isConnected) {
			this.revertSkipped(this.modalEl);
			// 编辑名单只做缓存级同步，绝不在每次按键时触发整页网络翻译。
			this.suppressNetworkScanUntil = Date.now() + 1500;
			void this.scan(false, false);
		}
	}

	/** 人工编辑缓存后，立即更新当前页面中已经显示的对应译文。 */
	applyEditedTranslation(original: string, lang: string, owner?: string | null): void {
		const root = this.modalEl;
		if (!root || !root.isConnected || lang !== this.getTargetLang()) return;
		const translated = this.cache.get(original, lang, owner);
		if (!translated) return;

		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		let current: Node | null = walker.nextNode();
		while (current) {
			const node = current as Text;
			current = walker.nextNode();
			if (this.originalByNode.get(node) !== original) continue;
			const value = node.nodeValue ?? "";
			const leading = value.match(/^\s*/)?.[0] ?? "";
			const trailing = value.match(/\s*$/)?.[0] ?? "";
			const next = `${leading}${translated}${trailing}`;
			if (next !== value) node.nodeValue = next;
			this.handledTextByNode.set(node, next);
		}
		for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-st-orig-option]"))) {
			if (el.getAttribute("data-st-orig-option") !== original) continue;
			const kind: OptionTarget["kind"] = el.tagName === "OPTGROUP"
				? "optgroup-label" : el.tagName === "OPTION" ? "option-text" : "aria-option";
			this.writeOptionText({ el, kind }, translated);
		}

		// 同时覆盖当前页里尚未翻译的同类节点。
		this.applyTranslations([original], owner);
	}

	/** 只把指定原文的缓存译文回填到当前页面，供手动清单模式使用。 */
	private applyTranslations(texts: string[], owner?: string | null): void {
		const root = this.modalEl;
		if (!root || !root.isConnected) return;
		const lang = this.getTargetLang();
		const wanted = new Set(texts);
		const { textJobs, optionJobs } = this.collectTextJobs(root, lang, "review", owner);

		textJobs.forEach((groups, original) => {
			if (!wanted.has(original)) return;
			const cached = this.cache.get(original, lang, owner);
			if (cached) this.applyTextJobs(groups, cached);
		});
		optionJobs.forEach((targets, original) => {
			if (!wanted.has(original)) return;
			const cached = this.cache.get(original, lang, owner);
			if (cached) this.applyOptions(targets, cached);
		});
	}

	/** 按清单里选中的内容翻译，写入缓存后立即回填；支持中途停止并保留已完成结果。 */
	async translateForReview(
		texts: string[],
		token?: { cancelled: boolean },
		force = false
	): Promise<{ done: number; total: number; cancelled: boolean }> {
		if (this.running) throw new Error("另一轮翻译正在进行，请稍后再试");
		// 选译是用户显式选择，短文本（On/Off/OK 等）也允许翻译；
		// 命中排除规则或已经是目标语言的内容不再发送。
		const eligible = texts.filter(
			(text) =>
				!this.isExcluded(text) &&
				/\p{L}/u.test(text) &&
				!looksTranslated(text, this.getTargetLang()) &&
				// 已忽略的条目不参与批量翻译，只有「重译」才明确覆盖。
				(force || !this.isSkippedHere(text))
		);
		if (eligible.length === 0) return { done: 0, total: texts.length, cancelled: false };
		texts = eligible;

		const lang = this.getTargetLang();
		this.syncTargetLanguage(lang);
		const ownerId = this.getContextPluginId();
		this.cache.activate(ownerId);
		const cfg = this.getApiConfig();
		const context = this.currentTranslationContext();
		const contextHint = this.currentContextHint();
		const shouldStop = () => token?.cancelled === true;
		let applied = 0;

		// 非重译模式下，已有缓存的直接回填，不再发请求。
		const cachedTexts = force ? [] : texts.filter((text) => this.cache.get(text, lang, ownerId));
		if (cachedTexts.length > 0) {
			this.applyTranslations(cachedTexts, ownerId);
			applied += cachedTexts.length;
		}
		const pendingTexts = force ? texts : texts.filter((text) => !this.cache.get(text, lang, ownerId));
		if (pendingTexts.length === 0) {
			return { done: applied, total: texts.length, cancelled: false };
		}

		this.running = true;
		this.stopping = false;
		let cancelled = false;
		// 手动翻译是用户的明确意图：清零失败计数，跳过条目限制。
		this.clearFailure(pendingTexts, lang);
		try {
			for (const batch of this.chunk(pendingTexts, 30, 2400)) {
				if (shouldStop()) {
					cancelled = true;
					break;
				}
				batch.forEach((text) => this.inFlight.add(this.jobKey(text, lang)));
				try {
					const { translations } = await this.withCancel(
						translateTexts(batch, lang, cfg, shouldStop, context, contextHint)
					);
					batch.forEach((original, index) => {
						const translated = translations[index] || original;
						this.cache.set(original, lang, translated, ownerId);
						if (translated !== original) applied += 1;
					});
					this.clearFailure(batch, lang);
					this.resetCooldown();
				} catch (error) {
					if (error instanceof TranslationAborted) {
						cancelled = true;
						break;
					}
					const message = error instanceof Error ? error.message : String(error);
					if (this.classifyFailure(message) === "auth") this.autoPaused = true;
					throw error;
				} finally {
					batch.forEach((text) => this.inFlight.delete(this.jobKey(text, lang)));
				}
			}
		} catch (error) {
			if (!(error instanceof TranslationAborted)) {
				const message = error instanceof Error ? error.message : String(error);
				const kind = this.classifyFailure(message);
				if (kind === "auth") this.autoPaused = true;
				else this.extendCooldown(kind === "timeout" ? 10000 : kind === "rate" ? 60000 : 30000);
			}
			throw error;
		} finally {
			this.running = false;
			this.stopping = false;
		}

		// 即使中途停止，也把已经写入缓存的条目回填到界面。
		this.applyTranslations(pendingTexts, ownerId);
		return { done: applied, total: texts.length, cancelled };
	}

	/** 中断悬浮球发起的整页翻译；同时在途请求会立即结束等待。 */
	cancelScan(): void {
		if (this.scanToken) this.scanToken.cancelled = true;
		this.abortCurrent?.();
		this.cancelNoticeTranslation();
		this.stopping = true;
		// 立即反馈，避免用户以为点击没生效。
		if (this.fabStatus.state === "running") {
			this.setFabStatus("running", this.fabStatus.done, this.fabStatus.total);
		}
	}

	/** 中断正在进行的提示条翻译（点击停止或切换目标语言时）。 */
	private cancelNoticeTranslation(): void {
		if (!this.noticeRunning) return;
		this.noticeCancelled = true;
		this.noticeAbort?.();
	}

	/** 让进行中的请求可以被「停止」立刻打断，不必等待接口返回。 */
	private withCancel<T>(promise: Promise<T>, kind: "scan" | "notice" = "scan"): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			let settled = false;
			const setSlot = (fn: (() => void) | null) => {
				if (kind === "scan") this.abortCurrent = fn;
				else this.noticeAbort = fn;
			};
			const finish = () => {
				settled = true;
				const current = kind === "scan" ? this.abortCurrent : this.noticeAbort;
				if (current === abort) setSlot(null);
			};
			const abort = () => {
				if (settled) return;
				finish();
				reject(new TranslationAborted());
			};
			setSlot(abort);
			promise.then(
				(value) => {
					if (settled) return;
					finish();
					resolve(value);
				},
				(error) => {
					if (settled) return;
					finish();
					reject(error);
				}
			);
		});
	}

	/**
	 * 翻译 Notice 气泡提示：先应用缓存译文，只有「自动翻译」开启时才联网。
	 * 失败只记录日志并进入冷却，绝不再弹提示，避免循环触发。
	 */
	private async scanNotices(): Promise<void> {
		if (!this.settings.enabled && !this.settings.autoTranslate) return;
		const lang = this.getTargetLang();
		const pending = new Map<string, TextGroups>();
		for (const el of Array.from(document.querySelectorAll<HTMLElement>(".notice"))) {
			if (el.closest("[data-st-skip]")) continue;
			const { textJobs } = this.collectTextJobs(el, lang, "auto");
			textJobs.forEach((groups, original) => {
				const cached = this.cache.get(original, lang);
				if (cached) {
					// 「替换翻译内容」关闭时不改写提示条界面。
					if (this.settings.enabled) this.applyTextJobs(groups, cached);
				} else {
					const list = pending.get(original);
					if (list) list.push(...groups);
					else pending.set(original, [...groups]);
				}
			});
		}
		if (!this.settings.autoTranslate || pending.size === 0 || this.noticeRunning) return;
		if (this.autoPaused || Date.now() < this.cooldownUntil) return;

		this.noticeRunning = true;
		this.noticeCancelled = false;
		try {
			const originals = Array.from(pending.keys());
			const { translations } = await this.withCancel(
				translateTexts(
					originals,
					lang,
					this.getApiConfig(),
					() => this.noticeCancelled
				),
				"notice"
			);
			// 被停止或目标语言已切换时不再写回，避免旧语言覆盖界面。
			if (this.noticeCancelled || this.getTargetLang() !== lang) return;
			originals.forEach((original, index) => {
				const translated = translations[index] || original;
				this.cache.set(original, lang, translated);
				this.applyTextJobs(pending.get(original), translated);
			});
		} catch (error) {
			if (error instanceof TranslationAborted) return;
			console.error("[settings-page-translator] Notice 翻译失败", error);
			const message = error instanceof Error ? error.message : String(error);
			const kind = this.classifyFailure(message);
			if (kind === "auth") this.autoPaused = true;
			else this.extendCooldown(kind === "timeout" ? 10000 : kind === "rate" ? 60000 : 30000);
		} finally {
			this.noticeRunning = false;
			this.noticeCancelled = false;
			this.noticeAbort = null;
		}
	}

	/** 记录一批条目的失败次数；连续失败 3 次的条目在自动扫描中被跳过。 */
	private recordFailure(texts: string[], lang: string): void {
		const now = Date.now();
		this.pruneFailureCounts(now);
		for (const text of texts) {
			const key = this.jobKey(text, lang);
			const previous = this.failureCounts.get(key);
			this.failureCounts.set(key, { count: (previous?.count ?? 0) + 1, at: now });
		}
	}

	private clearFailure(texts: string[], lang: string): void {
		for (const text of texts) this.failureCounts.delete(this.jobKey(text, lang));
	}

	/** 失败记录只保留最近一小时，并限制总条数，避免长期运行持续累积。 */
	private pruneFailureCounts(now = Date.now()): void {
		for (const [key, record] of this.failureCounts) {
			if (now - record.at > FAILURE_RECORD_TTL_MS) this.failureCounts.delete(key);
		}
		if (this.failureCounts.size <= FAILURE_RECORD_LIMIT) return;
		const sorted = Array.from(this.failureCounts.entries()).sort((a, b) => a[1].at - b[1].at);
		const overflow = this.failureCounts.size - FAILURE_RECORD_LIMIT;
		for (let index = 0; index < overflow; index += 1) {
			this.failureCounts.delete(sorted[index][0]);
		}
	}

	/** 按连续失败次数做指数退避：基础 30 秒，随失败次数翻倍，最长 5 分钟。 */
	private extendCooldown(baseMs = 30000): void {
		this.failureStreak = Math.min(this.failureStreak + 1, 5);
		const delay = Math.min(baseMs * 2 ** (this.failureStreak - 1), 300000);
		this.cooldownUntil = Date.now() + delay;
		this.scheduleCooldownRetry();
	}

	/** 把接口错误分为鉴权、限流、超时和其他，分别采取不同策略。 */
	private classifyFailure(message: string): "auth" | "rate" | "timeout" | "other" {
		const usingFree = this.settings.activeApiId === FREE_PROVIDER_IDS.mymemory ||
			this.settings.activeApiId === FREE_PROVIDER_IDS.libretranslate ||
			this.settings.activeApiId === FREE_PROVIDER_IDS.deepl;
		if (!usingFree && (/\b(401|403)\b/.test(message) || /invalid\s*api\s*key|unauthor|鉴权|密钥无效/i.test(message))) {
			return "auth";
		}
		if (/\b(429|503)\b/.test(message) || /rate\s*limit|too\s*many\s*requests|quota|额度|限流/i.test(message)) {
			return "rate";
		}
		if (/超时|timeout|timed\s*out/i.test(message)) return "timeout";
		return "other";
	}

	/** 把底层网络错误转换成用户可以直接处理的提示。 */
	private formatFailureMessage(message: string): string {
		if (/quota|额度/i.test(message)) return message;
		if (/鉴权失败|API (?:401|403)\b/i.test(message)) {
			return "接口鉴权失败：请检查 API Key 是否正确，以及该 Key 是否有对应模型的权限。";
		}
		if (/API 404\b/i.test(message)) {
			return "接口地址不存在（404）：请检查 Base URL，例如是否缺少 /v1。";
		}
		if (/API 400\b/i.test(message)) {
			return "接口拒绝了请求（400）：请检查模型名称与接口地址是否正确。";
		}
		if (/API 429\b/i.test(message)) {
			return "接口请求过于频繁（429）：请稍后再试，或在接口管理中更换服务。";
		}
		if (/API 5\d\d\b/i.test(message)) {
			return "接口服务暂时异常（5xx）：请稍后重试。";
		}
		if (/failed\s*to\s*fetch|network|socket|connect|err_|无法连接/i.test(message)) {
			return "无法连接翻译接口，请检查网络、接口地址或代理设置。";
		}
		return message.length > 220 ? `${message.slice(0, 217)}…` : message;
	}

	private resetCooldown(): void {
		this.failureStreak = 0;
		this.cooldownUntil = 0;
		if (this.retryTimer !== null) {
			window.clearTimeout(this.retryTimer);
			this.retryTimer = null;
		}
	}

	/** 冷却结束后自动补一次整页扫描；页面已关闭则跳过。 */
	private scheduleCooldownRetry(): void {
		if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
		const delay = Math.max(0, this.cooldownUntil - Date.now()) + 100;
		this.retryTimer = window.setTimeout(() => {
			this.retryTimer = null;
			if (Date.now() < this.cooldownUntil) return;
			if (!this.modalEl || !this.modalEl.isConnected) return;
			void this.scan(false);
		}, delay);
	}

	private async scan(manual: boolean, network = true, force = false): Promise<void> {
		if (!this.modalEl || !this.modalEl.isConnected) this.syncModal();
		const root = this.modalEl;
		if (!root) {
			if (manual) {
				new Notice("请先打开设置页、插件弹窗或 Style Settings 面板。");
				this.setFabStatus("error", 0, 0, "未打开可翻译页面");
			}
			return;
		}
		if (!this.isThirdPartyRoot(root)) {
			if (manual) {
				new Notice("Obsidian 自带内容不自动翻译，可用「选译」手动编辑。");
				this.setFabStatus("error", 0, 0, "非第三方插件页面");
			}
			return;
		}
		const replaceEnabled = this.isEnabledHere();
		const autoEnabled = this.isAutoEnabledHere();
		// 替换与自动翻译都关闭时，只有手动「翻译」/「选译」才会继续。
		if (!replaceEnabled && !autoEnabled && !manual) return;
		// 接口鉴权失败后暂停自动翻译，避免用无效 Key 反复请求；手动翻译会解除暂停。
		if (manual) this.autoPaused = false;
		else if (this.autoPaused) return;
		// 手动翻译始终允许联网；自动扫描仅在打开「自动翻译」时联网。
		const allowNetwork = manual || (network && autoEnabled);
		// 「替换翻译内容」控制是否把缓存译文写回界面；「自动翻译」只负责补译缺失内容。
		const applyCached = manual || replaceEnabled;

		if (allowNetwork && this.running) {
			if (manual) new Notice("正在翻译当前页面，请稍候或点击悬浮球上的「停止」。");
			return;
		}
		// 接口失败后短暂冷却，避免界面变化触发大量无效请求。
		if (allowNetwork && !manual && Date.now() < this.cooldownUntil) return;

		const lang = this.getTargetLang();
		this.syncTargetLanguage(lang);
		// 记录本轮是否真正改写了界面，用于决定是否需要补扫，避免无变化时空转。
		let changed = false;
		// 先把命中忽略列表的已译文恢复为原文，再决定哪些需要翻译。
		changed = this.revertSkipped(root) || changed;
		// 用户创建的项目名恢复原文，并跳过后续翻译。
		changed = this.revertUserContent(root) || changed;
		// 强制重新翻译：先把页面恢复成原文，再跳过缓存重新请求。
		if (force) {
			this.restoreTranslatedText(root);
			this.restoreTranslatedOptions(root);
		}
		const context = this.currentTranslationContext();
		const contextHint = this.currentContextHint();
		const ownerId = this.getContextPluginId(root) ?? undefined;
		const { textJobs, optionJobs } = this.collectTextJobs(root, lang, "auto");

		const pending = new Set<string>();
		/** 自动扫描时跳过早已连续失败的条目，避免每次界面变化都重复失败请求。 */
		const shouldRetry = (text: string): boolean => {
			if (manual) return true;
			const key = this.jobKey(text, lang);
			return (this.failureCounts.get(key)?.count ?? 0) < 3;
		};
		textJobs.forEach((groups, original) => {
			const cached = force ? undefined : this.cache.get(original, lang);
			if (cached) {
				// 已有缓存就不再重复请求，是否显示由「替换翻译内容」决定。
				if (applyCached && this.applyTextJobs(groups, cached)) changed = true;
				return;
			}
			if (this.inFlight.has(this.jobKey(original, lang))) return;
			if (!shouldRetry(original)) return;
			pending.add(original);
		});
		optionJobs.forEach((targets, original) => {
			const cached = force ? undefined : this.cache.get(original, lang);
			if (cached) {
				if (applyCached && this.applyOptions(targets, cached)) changed = true;
				return;
			}
			if (this.inFlight.has(this.jobKey(original, lang))) return;
			if (!shouldRetry(original)) return;
			pending.add(original);
		});

		if (pending.size === 0 || !allowNetwork) {
			if (manual) this.setFabStatus("success", 0, 0, "没有待翻译内容");
			return;
		}

		// 忽略缓存重译时先删除这些原文的旧译文，避免失败后又被旧缓存覆盖。
		if (force) await this.cache.removeMany(Array.from(pending), lang);

		const total = pending.size;
		let completed = 0;
		let failed = false;
		let cancelled = false;
		const token = { cancelled: false };
		this.scanToken = token;
		this.stopping = false;
		this.setFabStatus("running", 0, total);
		this.running = true;
		try {
			const cfg = this.getApiConfig();
			for (const batch of this.chunk(Array.from(pending), 30, 2400)) {
				if (token.cancelled) {
					cancelled = true;
					break;
				}
				batch.forEach((text) => this.inFlight.add(this.jobKey(text, lang)));
				// 在悬浮球上显示当前批次的原文，便于判断正在翻译哪一段。
				this.setFabStatus("running", completed, total, undefined, batch[0]);
				try {
					const { translations, provider } = await this.withCancel(
						translateTexts(
							batch,
							lang,
							cfg,
							() => token.cancelled,
							context,
							contextHint
						)
					);
					console.debug(
						`[settings-page-translator] ${batch.length} 条文本由 ${provider} 通道翻译`
					);
					// 请求期间可能已切换目标语言：缓存按原语言写入，但不再回填到当前界面。
					const stillCurrent = this.getTargetLang() === lang;
					batch.forEach((original, index) => {
						const translated = translations[index] || original;
						// 原文与译文相同的条目也写入缓存，避免每次渲染都重复请求。
						this.cache.set(original, lang, translated, ownerId);
						if (!stillCurrent) return;

						if (this.applyTextJobs(textJobs.get(original), translated)) changed = true;
						const optTargets = optionJobs.get(original);
						if (optTargets && this.applyOptions(optTargets, translated)) changed = true;
					});
					this.clearFailure(batch, lang);
					this.resetCooldown();
					completed += batch.length;
					this.setFabStatus("running", completed, total);
				} catch (error) {
					if (error instanceof TranslationAborted) {
						cancelled = true;
						break;
					}
					const message = error instanceof Error ? error.message : String(error);
					const displayMessage = this.formatFailureMessage(message);
					console.error("[settings-page-translator] 翻译失败", error);
					const kind = this.classifyFailure(message);
					// 鉴权失败与接口配置错误重试也不会成功，直接暂停自动翻译。
					const configError = /\bAPI (?:400|404)\b/i.test(message);
					failed = true;
					if (kind === "auth" || configError) {
						this.autoPaused = true;
						const reason = kind === "auth" ? "接口鉴权失败" : "接口配置有误";
						this.setFabStatus("error", completed, total, `${reason}，已暂停自动翻译`);
						new Notice(`${reason}：已暂停自动翻译，请检查接口设置后手动翻译一次恢复。`);
					} else {
						// 自动扫描：按条记录失败次数并指数退避，避免整页反复重扫。
						if (!manual) this.recordFailure(batch, lang);
						const quotaHit = /quota|额度/i.test(message);
						this.extendCooldown(
							quotaHit ? 10 * 60 * 1000 : kind === "timeout" ? 10000 : kind === "rate" ? 60000 : 30000
						);
						const retryIn = Math.max(1, Math.round((this.cooldownUntil - Date.now()) / 1000));
						this.setFabStatus("error", completed, total, displayMessage);
						if (manual) {
							new Notice(`翻译失败：${displayMessage}`);
						} else if (Date.now() - this.lastFailureNoticeAt > 30000) {
							this.lastFailureNoticeAt = Date.now();
							new Notice(`翻译失败：${displayMessage}（${retryIn} 秒后自动重试）`);
						}
					}
					break;
				} finally {
					batch.forEach((text) => this.inFlight.delete(this.jobKey(text, lang)));
				}
			}
		} finally {
			this.running = false;
			this.stopping = false;
			if (this.scanToken === token) this.scanToken = null;
		}
		if (cancelled) {
			// 用户主动停止后短暂抑制自动扫描，避免观察器立刻又重新发起翻译。
			this.suppressNetworkScanUntil = Date.now() + 2000;
			this.setFabStatus("success", completed, total, `已中断翻译，完成 ${completed} 条`);
			new Notice(`已中断翻译，完成 ${completed} 条`);
		} else if (!failed) {
			this.setFabStatus("success", completed, total);
		}

		// 本轮译文先落盘，避免防抖窗口内退出应用导致最后一批丢失。
		await this.cache.flush();
		// 翻译期间界面可能新增了文本节点，再扫一遍以命中刚写入的缓存；
		// 只有本轮确实改写了界面才补扫，避免无变化时反复空转。
		if (!cancelled && changed) this.scheduleScan();
	}
}
