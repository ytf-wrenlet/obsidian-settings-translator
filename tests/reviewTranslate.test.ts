import { beforeEach, describe, expect, it, vi } from "vitest";

const translateTextsMock = vi.hoisted(() => vi.fn());
vi.mock("../src/translator", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/translator")>();
	return { ...actual, translateTexts: translateTextsMock };
});

import SettingsPageTranslator from "../src/main";
import { normalizeSettings } from "../src/settings";

/* eslint-disable @typescript-eslint/no-explicit-any */
function createPlugin(cacheEntries: Record<string, string> = {}): any {
	const plugin = Object.create(SettingsPageTranslator.prototype) as any;
	const cache = new Map<string, string>(Object.entries(cacheEntries));
	const appliedCalls: string[][] = [];
	const pluginState = {
		settings: normalizeSettings({ targetLang: "简体中文" }),
		cache: {
			activate: vi.fn(),
			get: vi.fn((text: string) => cache.get(text)),
			set: vi.fn((text: string, _lang: string, translated: string) => {
				cache.set(text, translated);
			}),
			flush: vi.fn(async () => true),
		},
		appliedCalls,
		inFlight: new Set<string>(),
		failureCounts: new Map<string, { count: number; at: number }>(),
		failureStreak: 0,
		cooldownUntil: 0,
		abortCurrent: null,
		activeLang: "简体中文",
		modalEl: null,
		running: false,
		stopping: false,
		autoPaused: false,
	};
	Object.assign(plugin, pluginState);
	plugin.getTargetLang = () => "简体中文";
	plugin.syncTargetLanguage = () => undefined;
	plugin.getContextPluginId = () => "dataview";
	plugin.getApiConfig = () => ({});
	plugin.currentTranslationContext = () => ({ pageTitle: "", pageHeading: "" });
	plugin.currentContextHint = () => "";
	plugin.isSkippedHere = () => false;
	plugin.classifyFailure = () => "other";
	plugin.extendCooldown = () => undefined;
	plugin.resetCooldown = () => undefined;
	plugin.clearFailure = () => undefined;
	plugin.applyTranslations = (texts: string[]) => {
		appliedCalls.push([...texts]);
	};
	return plugin;
}

beforeEach(() => {
	translateTextsMock.mockReset();
});

describe("选译批量翻译的进度与落盘", () => {
	it("逐批回调翻译进度，并在结束后显式写入缓存文件", async () => {
		translateTextsMock.mockImplementation(async (batch: string[]) => ({
			translations: batch.map((text) => `${text}-译`),
		}));
		const plugin = createPlugin();
		const progress: Array<[number, number]> = [];
		const result = await plugin.translateForReview(
			["Alpha", "Beta", "Gamma"],
			undefined,
			false,
			(done: number, total: number) => progress.push([done, total])
		);

		expect(result).toEqual({ done: 3, total: 3, cancelled: false });
		expect(progress).toEqual([
			[0, 3],
			[3, 3],
		]);
		expect(plugin.cache.set).toHaveBeenCalledTimes(3);
		expect(plugin.cache.flush).toHaveBeenCalledTimes(1);
		expect(plugin.appliedCalls).toEqual([["Alpha", "Beta", "Gamma"]]);
	});

	it("命中缓存的条目计入初始进度，只翻译剩余内容并落盘", async () => {
		translateTextsMock.mockImplementation(async (batch: string[]) => ({
			translations: batch.map((text) => `${text}-译`),
		}));
		const plugin = createPlugin({ Alpha: "阿尔法" });
		const progress: Array<[number, number]> = [];
		const result = await plugin.translateForReview(
			["Alpha", "Beta"],
			undefined,
			false,
			(done: number, total: number) => progress.push([done, total])
		);

		expect(result).toEqual({ done: 2, total: 2, cancelled: false });
		expect(progress).toEqual([
			[1, 2],
			[2, 2],
		]);
		expect(plugin.cache.set).toHaveBeenCalledTimes(1);
		expect(plugin.cache.set).toHaveBeenCalledWith("Beta", "简体中文", "Beta-译", "dataview");
		expect(plugin.cache.flush).toHaveBeenCalledTimes(1);
	});

	it("翻译失败时也会把已完成的译文落盘", async () => {
		translateTextsMock.mockRejectedValue(new Error("network down"));
		const plugin = createPlugin();
		await expect(plugin.translateForReview(["Alpha"], undefined, false, () => undefined)).rejects.toThrow(
			"network down"
		);
		expect(plugin.cache.flush).toHaveBeenCalledTimes(1);
	});
});
