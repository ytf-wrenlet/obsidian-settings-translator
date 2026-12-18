#!/usr/bin/env node
/**
 * 打包安装包：读取 manifest.json 的 version，把 main.js 与 manifest.json 打进
 * dist/settings-page-translator-<version>.zip（zip 内根目录为 settings-page-translator/）。
 *
 * 纯 Node 实现（zlib deflate + 自实现 CRC32 与 zip 结构），不依赖系统 zip 命令。
 */
import { readFileSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// ---- CRC32 ----
const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

// ---- 最小 zip 写入 ----
function dosTime(date) {
	return (
		((date.getHours() & 0x1f) << 11) |
		((date.getMinutes() & 0x3f) << 5) |
		((date.getSeconds() >> 1) & 0x1f)
	);
}
function dosDate(date) {
	return (
		(((date.getFullYear() - 1980) & 0x7f) << 9) |
		(((date.getMonth() + 1) & 0x0f) << 5) |
		(date.getDate() & 0x1f)
	);
}

function addFile(entries, name, data) {
	const nameBuf = Buffer.from(name, "utf8");
	const crc = crc32(data);
	const compressed = deflateRawSync(data);
	const method = 8; // deflate
	const date = new Date();
	const local = Buffer.alloc(30);
	local.writeUInt32LE(0x04034b50, 0);
	local.writeUInt16LE(20, 4); // version needed
	local.writeUInt16LE(0x0800, 6); // flags: UTF-8
	local.writeUInt16LE(method, 8);
	local.writeUInt16LE(dosTime(date), 10);
	local.writeUInt16LE(dosDate(date), 12);
	local.writeUInt32LE(crc, 14);
	local.writeUInt32LE(compressed.length, 18);
	local.writeUInt32LE(data.length, 22);
	local.writeUInt16LE(nameBuf.length, 26);
	local.writeUInt16LE(0, 28); // extra length

	const localHeader = Buffer.concat([local, nameBuf]);
	const fileData = Buffer.concat([localHeader, compressed]);

	entries.push({
		nameBuf,
		crc,
		method,
		date,
		compressedSize: compressed.length,
		uncompressedSize: data.length,
		localHeader,
		fileData,
	});
}

function buildZip(entries) {
	const chunks = [];
	let offset = 0;
	const central = [];
	for (const e of entries) {
		chunks.push(e.fileData);
		const cd = Buffer.alloc(46);
		cd.writeUInt32LE(0x02014b50, 0);
		cd.writeUInt16LE(20, 4); // version made by
		cd.writeUInt16LE(20, 6); // version needed
		cd.writeUInt16LE(0x0800, 8); // flags UTF-8
		cd.writeUInt16LE(e.method, 10);
		cd.writeUInt16LE(dosTime(e.date), 12);
		cd.writeUInt16LE(dosDate(e.date), 14);
		cd.writeUInt32LE(e.crc, 16);
		cd.writeUInt32LE(e.compressedSize, 20);
		cd.writeUInt32LE(e.uncompressedSize, 24);
		cd.writeUInt16LE(e.nameBuf.length, 28);
		cd.writeUInt16LE(0, 30); // extra
		cd.writeUInt16LE(0, 32); // comment
		cd.writeUInt16LE(0, 34); // disk number
		cd.writeUInt16LE(0, 36); // internal attrs
		cd.writeUInt32LE(0, 38); // external attrs
		cd.writeUInt32LE(offset, 42); // local header offset
		central.push(Buffer.concat([cd, e.nameBuf]));
		offset += e.fileData.length;
	}
	const centralBuf = Buffer.concat(central);
	const centralSize = centralBuf.length;
	const centralOffset = offset;

	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(0, 4); // disk
	end.writeUInt16LE(0, 6); // disk with central
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(centralSize, 12);
	end.writeUInt32LE(centralOffset, 16);
	end.writeUInt16LE(0, 20); // comment length

	return Buffer.concat([...chunks, centralBuf, end]);
}

function main() {
	const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
	const version = manifest.version;
	const pluginId = manifest.id;
	const folder = `${pluginId}/`;

	const files = ["main.js", "manifest.json"];
	// styles.css 为可选，存在时一并打包。
	if (existsSync(join(ROOT, "styles.css"))) files.push("styles.css");
	for (const f of files) {
		if (!existsSync(join(ROOT, f))) {
			console.error(`缺少文件: ${f}，请先运行 npm run build`);
			process.exit(1);
		}
	}

	const entries = [];
	for (const f of files) {
		const data = readFileSync(join(ROOT, f));
		addFile(entries, `${folder}${f}`, data);
	}

	const zip = buildZip(entries);
	const distDir = join(ROOT, "dist");
	mkdirSync(distDir, { recursive: true });
	const out = join(distDir, `${pluginId}-${version}.zip`);
	writeFileSync(out, zip);
	console.log(`已打包: ${out} (${(zip.length / 1024).toFixed(1)} KB, version ${version})`);
}

main();
