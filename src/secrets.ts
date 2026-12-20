import type { App } from "obsidian";

/** 接口密钥在 Obsidian 钥匙串（app.secretStorage）中的短前缀，便于在钥匙串里辨认。 */
const PREFIX = "spt";
export const LIBRE_API_KEY_SECRET = `${PREFIX}-libre`;
export const DEEPL_API_KEY_SECRET = `${PREFIX}-deepl`;

/** 转成钥匙串可用的可读片段：只保留小写字母、数字和横线，限制长度。 */
export function secretSlug(text: string, maxLength = 24): string {
	return text
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, maxLength)
		.replace(/-+$/g, "");
}

function apiSlug(api: { id: string; name?: string; model?: string }, maxLength = 24): string {
	return (
		secretSlug(api.name ?? "", maxLength) ||
		secretSlug(api.model ?? "", maxLength) ||
		secretSlug(api.id, maxLength) ||
		"default"
	);
}

/** 接口钥匙串 ID：优先接口名称，名称没有可用 ASCII 时用模型，再不行用接口 ID。 */
export function apiKeySecretId(api: { id: string; name?: string; model?: string }): string {
	return `${PREFIX}-${apiSlug(api)}`;
}

/** API Key 统一读写 Obsidian 钥匙串，不再写入插件数据 data.json。 */
export class SecretStore {
	constructor(private readonly app: App) {}

	get(id: string): string {
		try {
			return this.app.secretStorage?.getSecret(id)?.trim() ?? "";
		} catch {
			return "";
		}
	}

	set(id: string, value: string): void {
		const secret = value.trim();
		// 钥匙串没有 delete 接口，清空即写入空字符串。
		if (!secret && !this.get(id)) return;
		this.app.secretStorage?.setSecret(id, secret);
	}
}
