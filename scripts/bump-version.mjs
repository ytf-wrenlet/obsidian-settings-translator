#!/usr/bin/env node
/**
 * 版本号原子升级工具。
 *
 * 用法：
 *   node scripts/bump-version.mjs patch            # 0.1.0 -> 0.1.1
 *   node scripts/bump-version.mjs minor            # 0.1.0 -> 0.2.0
 *   node scripts/bump-version.mjs major            # 0.1.0 -> 1.0.0
 *   node scripts/bump-version.mjs 1.2.3            # 精确指定
 *   node scripts/bump-version.mjs minor --dry-run  # 只打印不写盘
 *
 * 行为：
 *  1. 以 manifest.json 的 version 为单一事实源，按 semver 计算新版本。
 *  2. 原子更新「版本四件套」：manifest.json / package.json / package-lock.json / versions.json
 *     （versions.json 会新增 "新版本": minAppVersion 映射），避免出现加载版本与发布映射不一致。
 *  3. 若 CHANGELOG.md 存在 "## Unreleased" 段落，则将其重命名为 "## [新版本] - YYYY-MM-DD"；
 *     不存在时若提供了 --note，则在顶部插入一条新条目。
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const write = (p, data) => writeFileSync(p, JSON.stringify(data, null, "\t") + "\n");

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

function parseArgs(argv) {
	const args = argv.slice(2);
	const opts = { dryRun: false, note: null };
	const positional = [];
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a === "--dry-run") opts.dryRun = true;
		else if (a === "--note") opts.note = args[++i] ?? null;
		else if (a.startsWith("--note=")) opts.note = a.slice("--note=".length);
		else positional.push(a);
	}
	return { target: positional[0], opts };
}

function nextVersion(current, target) {
	const m = current.match(SEMVER);
	if (!m) throw new Error(`当前版本号格式非法: ${current}`);
	let [, major, minor, patch] = m.map(Number);
	if (SEMVER.test(target)) {
		return target;
	}
	switch (target) {
		case "patch":
			patch += 1;
			break;
		case "minor":
			minor += 1;
			patch = 0;
			break;
		case "major":
			major += 1;
			minor = 0;
			patch = 0;
			break;
		default:
			throw new Error(`未知的升级目标: ${target}（应为 patch/minor/major 或具体 x.y.z）`);
	}
	return `${major}.${minor}.${patch}`;
}

function today() {
	return new Date().toISOString().slice(0, 10);
}

/** 把 CHANGELOG 里的 "## Unreleased" 重命名为 "## [x.y.z] - YYYY-MM-DD"；返回是否发生改动。 */
function renameUnreleased(changelogPath, version) {
	if (!existsSync(changelogPath)) return false;
	let text = readFileSync(changelogPath, "utf8");
	const heading = `## [${version}] - ${today()}`;
	if (!/^##\s+Unreleased\s*$/m.test(text)) return false;
	text = text.replace(/^##\s+Unreleased\s*$/m, heading);
	return text;
}

function prependEntry(changelogPath, version, note) {
	const heading = `## [${version}] - ${today()}`;
	const body = note ? `\n${note.trim()}\n` : "";
	let text = existsSync(changelogPath) ? readFileSync(changelogPath, "utf8") : "";
	const header = text.match(/^# .*\n(?:.*\n)*?## /);
	if (header) {
		// 在第一个 "## " 之前插入
		const idx = text.indexOf("## ");
		text = text.slice(0, idx) + `${heading}\n${body}\n` + text.slice(idx);
	} else {
		text = `# Changelog\n\n${heading}\n${body}\n` + text;
	}
	return text;
}

function main() {
	const { target, opts } = parseArgs(process.argv);
	if (!target) {
		console.error("用法: node scripts/bump-version.mjs <patch|minor|major|x.y.z> [--dry-run] [--note text]");
		process.exit(1);
	}

	const manifestPath = join(ROOT, "manifest.json");
	const pkgPath = join(ROOT, "package.json");
	const lockPath = join(ROOT, "package-lock.json");
	const versionsPath = join(ROOT, "versions.json");
	const changelogPath = join(ROOT, "CHANGELOG.md");

	const manifest = read(manifestPath);
	const current = manifest.version;
	const newVersion = nextVersion(current, target);

	if (newVersion === current) {
		console.log(`版本未变化（${current}），无需更新。`);
		return;
	}

	const updates = [];

	// 1. manifest.json
	const nextManifest = { ...manifest, version: newVersion };
	updates.push([manifestPath, JSON.stringify(nextManifest, null, "\t") + "\n"]);

	// 2. package.json
	const pkg = read(pkgPath);
	updates.push([pkgPath, JSON.stringify({ ...pkg, version: newVersion }, null, "\t") + "\n"]);

	// 3. package-lock.json（若存在则同步顶层 version）
	if (existsSync(lockPath)) {
		const lock = read(lockPath);
		lock.version = newVersion;
		// packages[""].version 也同步
		if (lock.packages && lock.packages[""]) lock.packages[""].version = newVersion;
		updates.push([lockPath, JSON.stringify(lock, null, "\t") + "\n"]);
	}

	// 4. versions.json
	const versions = existsSync(versionsPath) ? read(versionsPath) : {};
	versions[newVersion] = manifest.minAppVersion ?? "1.0.0";
	updates.push([versionsPath, JSON.stringify(versions, null, "\t") + "\n"]);

	// 5. CHANGELOG.md
	let changelogText = renameUnreleased(changelogPath, newVersion);
	if (!changelogText && opts.note) {
		changelogText = prependEntry(changelogPath, newVersion, opts.note);
	}
	if (changelogText) updates.push([changelogPath, changelogText]);

	if (opts.dryRun) {
		console.log(`[dry-run] ${current} -> ${newVersion}`);
		for (const [p] of updates) console.log(`  将更新: ${p}`);
		return;
	}

	for (const [p, content] of updates) writeFileSync(p, content);
	console.log(`版本已升级: ${current} -> ${newVersion}`);
	for (const [p] of updates) console.log(`  ✓ ${p.replace(ROOT + "/", "")}`);
}

main();
