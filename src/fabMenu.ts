import { App, Modal } from "obsidian";
import type SettingsPageTranslator from "./main";

/** 首次使用说明；也可从悬浮球菜单再次打开。 */
export class UsageGuideModal extends Modal {
	constructor(
		app: App,
		private readonly plugin: SettingsPageTranslator
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText("使用说明");
		this.modalEl.setAttribute("data-st-skip", "");
		this.contentEl.setAttribute("data-st-skip", "");
		this.modalEl.addClass("st-guide-modal");
		this.contentEl.empty();

		const intro = this.contentEl.createDiv({ cls: "st-guide-intro" });
		intro.createEl("h3", { text: "插件界面翻译" });
		intro.createEl("p", {
			text: "把第三方插件的设置页、弹窗和提示翻译成你选择的语言；Obsidian 自带内容保持原文。",
		});

		const steps: Array<{ title: string; desc: string }> = [
			{
				title: "两个开关",
				desc: "「替换翻译内容」用本地缓存替换界面，不联网；「自动翻译」发现新内容时才调用接口，关闭后所有插件都不会自动联网。平时只开替换即可。",
			},
			{
				title: "悬浮球",
				desc: "轻点打开选译；长按弹出功能菜单。翻译时上方气泡会显示进度和正在翻译的原文，点击气泡即可立即停止。外观可在「调整外观」里改，也可交给 Style Settings 控制大小、颜色、图标、图片与透明度。",
			},
			{
				title: "插件独立规则",
				desc: "右侧开关同时控制替换翻译与自动翻译，支持批量启停；「译文详情」显示该插件的已翻译、未翻译、忽略数量，以及额外排除正则和专属忽略名单。",
			},
			{
				title: "选译",
				desc: "逐条编辑译文，失焦自动保存；点「忽略」即恢复原文并加入当前插件的忽略名单，点「恢复」可取消忽略。翻译中可随时点「停止」。",
			},
			{
				title: "识别规则",
				desc: "排除规则支持正则，用户内容选择器可保护自己命名的区域；已是目标语言的内容会自动跳过。",
			},
			{
				title: "翻译服务与数据",
				desc: "MyMemory、LibreTranslate（开源/可自建）、DeepL Free 与 AI 接口可切换；DeepL 需填写 API Key，AI 接口可用 Gemini、Groq 等免费额度预设。译文按语言分片缓存，备份默认不含 API Key。需要强制更新译文时，可用命令「重新翻译当前页面（忽略缓存）」。",
			},
		];
		const list = this.contentEl.createDiv({ cls: "st-guide-list" });
		steps.forEach((step, index) => {
			const row = list.createDiv({ cls: "st-guide-step" });
			row.createSpan({ cls: "st-guide-index", text: String(index + 1) });
			const text = row.createDiv({ cls: "st-guide-text" });
			text.createDiv({ cls: "st-guide-title", text: step.title });
			text.createDiv({ cls: "st-guide-desc", text: step.desc });
		});

		const footer = this.contentEl.createDiv({ cls: "st-guide-footer" });
		const settings = footer.createEl("button", { text: "打开插件设置" });
		settings.addEventListener("click", () => {
			this.close();
			this.plugin.openPluginSettings();
		});
		const done = footer.createEl("button", { text: "开始使用", cls: "mod-cta" });
		done.addEventListener("click", () => this.close());

		this.contentEl.createEl("p", {
			cls: "st-guide-ai",
			text: "本插件由 AI 辅助开发，经人工审阅与测试；与 Obsidian 官方无关联。",
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
