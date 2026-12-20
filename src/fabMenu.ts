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
			text: "把第三方插件的设置页、弹窗、提示以及 Obsidian 命令面板翻译成你选择的语言；其它 Obsidian 自带内容保持原文。",
		});

		const steps: Array<{ title: string; desc: string }> = [
			{
				title: "两个开关",
				desc: "「替换翻译内容」用本地缓存显示译文，不联网；「自动翻译」发现新内容才请求接口。命令面板同样按这两个开关工作。",
			},
			{
				title: "悬浮球",
				desc: "轻点执行设定动作（默认打开选译），长按打开功能菜单。外观有强调色、毛玻璃、墨色与自定义主色四种模式，可调形态（圆形 / 胶囊 / 圆角）、大小和不透明度；胶囊形态在移动端更容易点按。",
			},
			{
				title: "翻译规则",
				desc: "按插件设置开关、自动翻译、忽略名单与不翻译控件；全局可维护不翻译名单，并默认保护用户创建的内容（模板名、预设名、选项名、标签等）。",
			},
			{
				title: "选译与控件选择",
				desc: "选译可逐条编辑译文，输入自动保存，底部显示进度，可忽略或重译。轻点页面控件即可切换是否翻译；旁侧工具条的「父级 / 子级」与可点击路径可调整范围，按住 ⋮⋮ 可拖动工具条。展开「细项」可逐条忽略或编辑控件内文字（Enter 保存、Esc 取消），也可只重译当前控件、打开只含该控件的译文编辑面板。Esc 或「完成」退出。",
			},
			{
				title: "接口与数据",
				desc: "支持 AI 接口、MyMemory、LibreTranslate 与 DeepL Free。API Key 保存在 Obsidian 钥匙串，不写入插件数据；译文按插件分文件保存在缓存目录，备份默认不含 API Key。",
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
