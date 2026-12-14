import type { CaptureResult, PostHogConfig } from "posthog-js";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	createPostHogLoader,
	extractAllowlistedUtms,
	type PostHogLike,
	type PostHogWindowLike,
} from "./posthog-client";

function createFakeEnv(options: {
	href: string;
	referrer?: string;
	withIdleCallback?: boolean;
}) {
	const parsed = new URL(options.href);
	const idleCallbacks = new Map<number, () => void>();
	const timers = new Map<number, () => void>();
	let nextId = 1;

	const win: PostHogWindowLike = {
		location: {
			href: parsed.toString(),
			origin: parsed.origin,
			pathname: parsed.pathname,
			search: parsed.search,
		},
		requestIdleCallback:
			options.withIdleCallback === false
				? undefined
				: (cb) => {
						const id = nextId++;
						idleCallbacks.set(id, () =>
							cb({ didTimeout: false, timeRemaining: () => 50 })
						);
						return id;
					},
		cancelIdleCallback:
			options.withIdleCallback === false
				? undefined
				: (id) => {
						idleCallbacks.delete(id);
					},
		setTimeout: ((cb: () => void) => {
			const id = nextId++;
			timers.set(id, cb);
			return id as unknown as ReturnType<typeof setTimeout>;
		}) as unknown as typeof setTimeout,
		clearTimeout: ((id: ReturnType<typeof setTimeout>) => {
			timers.delete(id as unknown as number);
		}) as unknown as typeof clearTimeout,
	};

	const doc = { referrer: options.referrer ?? "" };

	return {
		win,
		doc,
		navigate(nextHref: string) {
			const next = new URL(nextHref);
			win.location.href = next.toString();
			win.location.origin = next.origin;
			win.location.pathname = next.pathname;
			win.location.search = next.search;
		},
		flushIdle() {
			for (const [id, cb] of Array.from(idleCallbacks.entries())) {
				idleCallbacks.delete(id);
				cb();
			}
		},
		flushTimers() {
			for (const [id, cb] of Array.from(timers.entries())) {
				timers.delete(id);
				cb();
			}
		},
		get pendingIdleCount() {
			return idleCallbacks.size;
		},
		get pendingTimerCount() {
			return timers.size;
		},
	};
}

function createFakePostHog() {
	let initConfig: Partial<PostHogConfig> | undefined;
	const captured: Array<{
		event: string;
		properties?: Record<string, unknown>;
		options?: unknown;
	}> = [];

	const instance: PostHogLike = {
		__loaded: false,
		init: vi.fn((_key: string, config?: Partial<PostHogConfig>) => {
			initConfig = config;
			instance.__loaded = true;
			return instance as never;
		}) as unknown as PostHogLike["init"],
		capture: vi.fn((event, properties, options) => {
			captured.push({
				event: String(event),
				properties: properties as Record<string, unknown> | undefined,
				options,
			});
			return undefined;
		}) as unknown as PostHogLike["capture"],
	};

	return {
		instance,
		captured,
		getInitConfig: () => initConfig,
	};
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("extractAllowlistedUtms", () => {
	test("keeps only allowlisted UTM parameters and drops sensitive query params", () => {
		expect(
			extractAllowlistedUtms(
				"?token=secret123&shareToken=abc&tagFilter=private&utm_source=github&utm_campaign=launch&utm_medium="
			)
		).toEqual({
			utm_source: "github",
			utm_campaign: "launch",
		});
	});
});

describe("createPostHogLoader", () => {
	test("defers SDK loading via requestIdleCallback, supports cleanup, and preserves privacy settings", async () => {
		const env = createFakeEnv({
			href: "https://hopperclip.com/share?token=super-secret#frag",
			referrer: "https://example.com/post?token=ref-secret",
		});
		vi.stubGlobal("window", env.win);
		const ph = createFakePostHog();
		const loadSdk = vi.fn(async () => ph.instance);

		const loader = createPostHogLoader({
			loadSdk,
			getConfig: () => ({
				key: "phc_test",
				host: "https://us.i.posthog.com",
				debug: false,
			}),
			getWindow: () => env.win,
			getDocument: () => env.doc,
		});

		// Cleanup cancels before idle fires (e.g. StrictMode remount).
		const cancelFirst = loader.scheduleInit();
		expect(env.pendingIdleCount).toBe(1);
		cancelFirst();
		expect(env.pendingIdleCount).toBe(0);
		expect(loadSdk).not.toHaveBeenCalled();

		// Second schedule fires when idle triggers.
		loader.scheduleInit();
		expect(loadSdk).not.toHaveBeenCalled();
		env.flushIdle();
		await loader.ensureLoaded();

		expect(loadSdk).toHaveBeenCalledTimes(1);
		expect(ph.instance.init).toHaveBeenCalledTimes(1);

		const config = ph.getInitConfig();
		expect(config).toMatchObject({
			api_host: "https://us.i.posthog.com",
			capture_pageview: "history_change",
			capture_pageleave: true,
			capture_exceptions: true,
			disable_session_recording: true,
			autocapture: false,
			capture_dead_clicks: false,
			mask_all_text: true,
			debug: false,
		});

		// Same pathname: no duplicate manual $pageview emitted.
		expect(ph.captured).toEqual([]);

		// before_send scrubs URLs and token properties.
		const beforeSend = config?.before_send as (
			event: CaptureResult | null
		) => CaptureResult | null;
		const scrubbed = beforeSend({
			event: "$pageview",
			properties: {
				$current_url: "https://hopperclip.com/share?token=super-secret#frag",
				$referrer: "https://example.com/post?token=ref-secret",
				shareToken: "super-secret",
			},
		} as unknown as CaptureResult);

		expect(scrubbed?.properties).toEqual({
			$current_url: "https://hopperclip.com/share",
			$referrer: "https://example.com/post",
			shareToken: "[redacted]",
		});
	});

	test("falls back to setTimeout when requestIdleCallback is unavailable", async () => {
		const env = createFakeEnv({
			href: "https://hopperclip.com/",
			withIdleCallback: false,
		});
		const ph = createFakePostHog();
		const loadSdk = vi.fn(async () => ph.instance);

		const loader = createPostHogLoader({
			loadSdk,
			getConfig: () => ({
				key: "phc_test",
				host: "https://us.i.posthog.com",
				debug: false,
			}),
			getWindow: () => env.win,
			getDocument: () => env.doc,
		});

		loader.scheduleInit();
		expect(env.pendingTimerCount).toBe(1);
		expect(loadSdk).not.toHaveBeenCalled();

		env.flushTimers();
		await loader.ensureLoaded();
		expect(loadSdk).toHaveBeenCalledTimes(1);
	});

	test("preserves scrubbed first-page attribution when SPA redirect happens before PostHog loads", async () => {
		const landingTime = new Date("2026-12-14T12:00:00.000Z");
		const env = createFakeEnv({
			href: "https://hopperclip.com/?utm_source=hn&utm_campaign=launch&token=secret#hash",
			referrer: "https://news.ycombinator.com/item?id=12345",
		});
		const ph = createFakePostHog();
		const loadSdk = vi.fn(async () => ph.instance);

		const loader = createPostHogLoader({
			loadSdk,
			getConfig: () => ({
				key: "phc_test",
				host: "https://us.i.posthog.com",
				debug: false,
			}),
			getWindow: () => env.win,
			getDocument: () => env.doc,
			now: () => landingTime,
		});

		loader.scheduleInit();

		// Signed-in redirect happens before idle fires.
		env.navigate("https://hopperclip.com/ghcards?tagFilter=voronoi");

		env.flushIdle();
		await loader.ensureLoaded();

		expect(ph.captured).toHaveLength(1);
		expect(ph.captured[0]).toEqual({
			event: "$pageview",
			properties: {
				$current_url: "https://hopperclip.com/",
				$pathname: "/",
				$referrer: "https://news.ycombinator.com/item",
				$referring_domain: "news.ycombinator.com",
				utm_source: "hn",
				utm_campaign: "launch",
				$set_once: {
					$initial_current_url: "https://hopperclip.com/",
					$initial_pathname: "/",
					$initial_referrer: "https://news.ycombinator.com/item",
					$initial_referring_domain: "news.ycombinator.com",
					$initial_utm_source: "hn",
					$initial_utm_campaign: "launch",
				},
			},
			options: { timestamp: landingTime },
		});
	});

	test("restores stripped allowlisted UTMs on first $pageview when pathname did not change", async () => {
		const env = createFakeEnv({
			href: "https://hopperclip.com/ghcards?utm_source=docs&token=secret",
		});
		vi.stubGlobal("window", env.win);
		const ph = createFakePostHog();
		const loader = createPostHogLoader({
			loadSdk: async () => ph.instance,
			getConfig: () => ({
				key: "phc_test",
				host: "https://us.i.posthog.com",
				debug: false,
			}),
			getWindow: () => env.win,
			getDocument: () => env.doc,
		});

		loader.scheduleInit();
		// Same pathname, query replaced before PostHog initialized.
		env.navigate("https://hopperclip.com/ghcards?sort=mostUsed");
		env.flushIdle();
		await loader.ensureLoaded();

		const beforeSend = ph.getInitConfig()?.before_send as (
			event: CaptureResult | null
		) => CaptureResult | null;
		const result = beforeSend({
			event: "$pageview",
			properties: {
				$current_url: "https://hopperclip.com/ghcards?sort=mostUsed",
			},
			$set_once: {},
		} as unknown as CaptureResult);

		expect(result?.properties).toEqual({
			$current_url: "https://hopperclip.com/ghcards",
			utm_source: "docs",
		});
		expect(result?.$set_once).toEqual({
			$initial_utm_source: "docs",
		});
	});

	test("queues manual events before load and flushes them in order once PostHog initializes", async () => {
		let tick = 0;
		const times = [
			new Date("2026-12-14T12:00:00.000Z"),
			new Date("2026-12-14T12:00:01.000Z"),
			new Date("2026-12-14T12:00:02.000Z"),
		];
		const env = createFakeEnv({
			href: "https://hopperclip.com/ghcards?tagFilter=secret",
		});
		const ph = createFakePostHog();
		let resolveSdk!: (client: PostHogLike) => void;
		const loadSdk = vi.fn(
			() =>
				new Promise<PostHogLike>((resolve) => {
					resolveSdk = resolve;
				})
		);

		const loader = createPostHogLoader({
			loadSdk,
			getConfig: () => ({
				key: "phc_test",
				host: "https://us.i.posthog.com",
				debug: false,
			}),
			getWindow: () => env.win,
			getDocument: () => env.doc,
			now: () => times[Math.min(tick++, times.length - 1)],
		});

		loader.captureEvent("user_pasted", {
			source: "clipboard",
			trigger: "shortcut",
		});
		loader.captureEvent("user_pasted", { source: "file", ext: "gh" });

		// Both events share a single SDK dynamic import.
		expect(loadSdk).toHaveBeenCalledTimes(1);
		expect(ph.captured).toHaveLength(0);

		resolveSdk(ph.instance);
		await loader.ensureLoaded();

		expect(ph.captured).toEqual([
			{
				event: "user_pasted",
				properties: { source: "clipboard", trigger: "shortcut" },
				options: { timestamp: times[1] },
			},
			{
				event: "user_pasted",
				properties: { source: "file", ext: "gh" },
				options: { timestamp: times[2] },
			},
		]);

		// Subsequent events capture directly without re-loading.
		loader.captureEvent("user_pasted", {
			source: "clipboard",
			trigger: "button",
		});
		expect(ph.captured).toHaveLength(3);
		expect(ph.captured[2]).toEqual({
			event: "user_pasted",
			properties: { source: "clipboard", trigger: "button" },
			options: undefined,
		});
		expect(loadSdk).toHaveBeenCalledTimes(1);
	});

	test("bounds queued events and recovers cleanly if loading fails transiently", async () => {
		const env = createFakeEnv({ href: "https://hopperclip.com/ghcards" });
		const ph = createFakePostHog();
		const loadSdk = vi
			.fn<() => Promise<PostHogLike>>()
			.mockRejectedValueOnce(new Error("blocked"))
			.mockResolvedValueOnce(ph.instance);

		const loader = createPostHogLoader({
			loadSdk,
			getConfig: () => ({
				key: "phc_test",
				host: "https://us.i.posthog.com",
				debug: false,
			}),
			getWindow: () => env.win,
			getDocument: () => env.doc,
			maxQueuedEvents: 2,
		});

		loader.captureEvent("evt_1");
		await loader.ensureLoaded();
		expect(ph.captured).toHaveLength(0);

		loader.captureEvent("evt_2");
		loader.captureEvent("evt_3");
		await loader.ensureLoaded();

		expect(ph.captured.map((entry) => entry.event)).toEqual(["evt_2", "evt_3"]);
	});
});
