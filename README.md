# 插件界面翻译（Settings Page Translator）

一个用于 Obsidian 的第三方插件界面翻译工具。它可以翻译插件设置页、插件弹窗和 Style Settings 面板，并提供逐条编辑、忽略、批量翻译、按插件独立缓存等功能。

当前版本：**2.14.8**  
支持平台：桌面端与移动端  
最低 Obsidian 版本：1.4.0

## 功能特点

- **整页翻译**：翻译当前第三方插件设置页或弹窗。
- **选译模式**：列出当前页面原文，可搜索、筛选、逐条编辑译文，并批量翻译或重译选中内容。
- **悬浮球入口**：轻点打开选译，长按打开功能菜单；位置、大小、透明度、图标和背景均可调整。
- **自动翻译**：可选择打开页面后自动补译缺失内容，也可仅手动触发。
- **按插件独立规则**：每个插件可单独设置启用状态、自动翻译、忽略名单和额外排除规则。
- **按插件分文件缓存**：不同插件的译文完全隔离，缓存保存在各自文件中。
- **选译快照**：提取页面后立即保存清单，之后打开选译无需重新扫描；内容变化时可手动刷新。
- **忽略与恢复**：可忽略指定原文并恢复显示，支持全局名单与插件专属名单。
- **配置备份**：可导出或导入接口、插件规则、忽略名单、排除规则和译文缓存，API Key 是否包含由用户决定。
- **中断与重试**：翻译过程中可以停止，支持失败冷却、超时处理和明确的错误提示。

## 翻译接口

支持以下通道：

- 自定义 OpenAI 兼容接口：配置 Base URL、API Key 和模型名称。
- MyMemory：免费公共翻译服务，可填写邮箱提高额度。
- LibreTranslate：开源翻译服务，支持公共实例或自建实例。
- DeepL Free：使用以 `:fx` 结尾的 DeepL Free API Key。

可在「翻译接口管理」中启用、关闭、测试和调整接口。自动回退顺序以插件设置为准；鉴权失败不会静默降级为其他服务。

## 安装

### 手动安装

1. 下载最新 Release 中的 `main.js`、`manifest.json` 和 `styles.css`，或直接下载完整 ZIP。
2. 在库的 `.obsidian/plugins/` 下创建目录：

   ```text
   .obsidian/plugins/settings-page-translator/
   ```

3. 将上述三个文件放入该目录；使用 ZIP 时直接解压到插件目录。
4. 重启 Obsidian，在「设置 → 第三方插件」中启用「插件界面翻译」。

### 使用 BRAT 安装

1. 安装并启用 BRAT 插件。
2. 添加仓库：`https://github.com/ytf-wrenlet/obsidian-settings-translator`
3. 启用「插件界面翻译」。

## 使用方法

1. 打开任意第三方插件的设置页、插件弹窗或 Style Settings 面板。
2. 轻点悬浮球打开「选译」。
3. 勾选需要翻译的条目，点击「翻译选中」。
4. 可直接修改任意译文；输入框失焦后自动保存，并同步更新当前页面。
5. 页面内容变化后点击「刷新」重新提取；需要重新请求已有译文时使用「重译选中」。

长按悬浮球可使用「翻译当前页面」、打开插件设置、重置悬浮球位置、查看使用说明或关闭悬浮球。

## 数据与缓存位置

插件配置保存在 Obsidian 插件数据目录中。译文和选译快照默认保存在：

```text
.obsidian/settings-page-translator-cache/
├── index.json
├── plugins/
│   ├── <插件 ID>.json
│   └── _global.json
└── review/
    └── <插件 ID>.json
```

- 不同插件之间不共享译文；无法识别来源的内容进入 `_global`。
- 缓存超过 180 天未使用会自动清理，容量上限为 20,000 条。
- 选译快照有效期为 7 天，过期后自动重新提取。
- 备份文件会记录译文所属插件，导入后恢复到对应插件缓存。

## 隐私说明

- 翻译时，待翻译文本会发送到你启用的翻译服务；不启用的服务不会收到内容。
- API Key 仅保存在本地 Obsidian 插件数据中。
- 导出备份时默认不包含 API Key，只有主动开启「导出时包含 API Key」才会写入备份文件。
- 插件不会把配置或译文上传到本仓库或其他额外服务。

## 本地开发

建议使用 Node.js 20 或更高版本。

```bash
npm ci
npm run dev       # 监听构建
npm run build     # 类型检查与生产构建
npm test          # 运行测试
```

版本与打包：

```bash
npm run version:patch
npm run version:minor
npm run version:major
npm run release   # 构建并生成 dist/ 下的 ZIP
```

版本升级会同步更新 `manifest.json`、`package.json`、`package-lock.json` 和 `versions.json`。

## 仓库

https://github.com/ytf-wrenlet/obsidian-settings-translator

问题反馈请在 GitHub Issues 中提交，并附上 Obsidian 版本、设备类型、相关插件名称和复现步骤。

## License

MIT
