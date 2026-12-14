import type { CaptureOptions, CaptureResult, PostHog } from "posthog-js";
import { scrubPostHogEvent } from "@/utils/scrub-posthog-event";

export const ALLOWLISTED_UTM_KEYS = [
	"utm_source",
	"utm_medium",
	"utm_campaign",
	"utm_content",
	"utm_term",
] as const;

type UtmKey = (typeof ALLOWLISTED_UTM_KEYS)[number];
type UtmMap = Partial<Record<UtmKey, string>>;

export type InitialPageAttribution = {
	url: string;
	pathname: string;
	referrer: string;
	referringDomain: string;
	utm: UtmMap;
	capturedAt: Date;
};

type QueuedEvent = {
	eventName: string;
	properties?: Record<string, unknown>;
	timestamp: Date;
	url: string;
	pathname: string;
};

export type PostHogLike = Pick<PostHog, "init" | "capture"> & {
	__loaded?: boolean;
};

type IdleDeadlineLike = { didTimeout: boolean; timeRemaining(): number };

export type PostHogWindowLike = {
	location: {
		href: string;
		origin: string;
		pathname: string;
		search: string;
	};
	requestIdleCallback?: (
		cb: (deadline: IdleDeadlineLike) => void,
		options?: { timeout?: number }
	) => number;
	cancelIdleCallback?: (id: number) => void;
	setTimeout: typeof setTimeout;
	clearTimeout: typeof clearTimeout;
};

export type PostHogDocumentLike = {
	referrer: string;
};

export type PostHogLoaderDeps = {
	loadSdk?: () => Promise<PostHogLike>;
	getConfig?: () =>
		| { key: string; host: string; debug: boolean }
		| Promise<{ key: string; host: string; debug: boolean }>;
	getWindow?: () => PostHogWindowLike | undefined;
	getDocument?: () => PostHogDocumentLike | undefined;
	now?: () => Date;
	idleTimeoutMs?: number;
	fallbackDelayMs?: number;
	maxQueuedEvents?: number;
};

const DEFAULT_IDLE_TIMEOUT_MS = 2_500;
const DEFAULT_FALLBACK_DELAY_MS = 1_500;
const DEFAULT_MAX_QUEUED_EVENTS = 50;

export function scrubUrlForAttribution(value: string, origin: string): string {
	try {
		const parsed = new URL(value, origin);
		parsed.search = "";
		parsed.hash = "";
		return parsed.toString();
	} catch {
		return value;
	}
}

export function scrubPathnameForAttribution(pathname: string): string {
	const q = pathname.indexOf("?");
	const h = pathname.indexOf("#");
	if (q === -1 && h === -1) {
		return pathname;
	}
	const cut = Math.min(
		q === -1 ? pathname.length : q,
		h === -1 ? pathname.length : h
	);
	return pathname.slice(0, cut);
}

export function extractAllowlistedUtms(search: string): UtmMap {
	const utm: UtmMap = {};
	if (!search) {
		return utm;
	}
	const params = new URLSearchParams(search);
	for (const key of ALLOWLISTED_UTM_KEYS) {
		const value = params.get(key);
		if (value !== null && value.length > 0) {
			utm[key] = value;
		}
	}
	return utm;
}

function getReferringDomain(referrer: string): string {
	if (!referrer) {
		return "";
	}
	try {
		return new URL(referrer).host;
	} catch {
		return "";
	}
}

function buildInitialAttributionSetOnce(
	attribution: InitialPageAttribution
): Record<string, string> {
	const setOnce: Record<string, string> = {
		$initial_current_url: attribution.url,
		$initial_pathname: attribution.pathname,
		$initial_referrer: attribution.referrer || "$direct",
		$initial_referring_domain: attribution.referringDomain || "$direct",
	};

	for (const key of ALLOWLISTED_UTM_KEYS) {
		const value = attribution.utm[key];
		if (value) {
			setOnce[`$initial_${key}`] = value;
		}
	}

	return setOnce;
}

export function createPostHogLoader(deps: PostHogLoaderDeps = {}) {
	const loadSdk =
		deps.loadSdk ??
		(async () => {
			const mod = await import("posthog-js");
			return mod.default;
		});
	const getConfig =
		deps.getConfig ??
		(async () => {
			const { env } = await import("@/env");
			return {
				key: env.VITE_POSTHOG_KEY,
				host: env.VITE_POSTHOG_HOST,
				debug: import.meta.env.DEV,
			};
		});
	const getWindow =
		deps.getWindow ??
		(() =>
			typeof window === "undefined"
				? undefined
				: (window as unknown as PostHogWindowLike));
	const getDocument =
		deps.getDocument ??
		(() => (typeof document === "undefined" ? undefined : document));
	const now = deps.now ?? (() => new Date());
	const idleTimeoutMs = deps.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
	const fallbackDelayMs = deps.fallbackDelayMs ?? DEFAULT_FALLBACK_DELAY_MS;
	const maxQueuedEvents = deps.maxQueuedEvents ?? DEFAULT_MAX_QUEUED_EVENTS;

	let client: PostHogLike | null = null;
	let loadPromise: Promise<PostHogLike | null> | null = null;
	let initialAttribution: InitialPageAttribution | null = null;
	let firstPageAttributionApplied = false;
	const pendingEvents: QueuedEvent[] = [];

	function captureInitialAttribution(): InitialPageAttribution | null {
		if (initialAttribution) {
			return initialAttribution;
		}
		const win = getWindow();
		if (!win) {
			return null;
		}
		const doc = getDocument();
		const rawReferrer = doc?.referrer ?? "";
		const referrer = rawReferrer
			? scrubUrlForAttribution(rawReferrer, win.location.origin)
			: "";

		initialAttribution = {
			url: scrubUrlForAttribution(win.location.href, win.location.origin),
			pathname: scrubPathnameForAttribution(win.location.pathname),
			referrer,
			referringDomain: getReferringDomain(rawReferrer),
			utm: extractAllowlistedUtms(win.location.search),
			capturedAt: now(),
		};

		return initialAttribution;
	}

	function beforeSend(event: CaptureResult | null): CaptureResult | null {
		if (!event) {
			return event;
		}

		// When PostHog loads on the same pathname after a query-stripping replaceState,
		// restore allowlisted initial UTMs on the first $pageview before final scrubbing.
		if (
			!firstPageAttributionApplied &&
			event.event === "$pageview" &&
			initialAttribution
		) {
			firstPageAttributionApplied = true;
			const props = (event.properties ?? {}) as Record<string, unknown>;
			const setOnce = (event.$set_once ?? {}) as Record<string, unknown>;
			let updatedProps = false;
			let updatedSetOnce = false;

			for (const key of ALLOWLISTED_UTM_KEYS) {
				const value = initialAttribution.utm[key];
				if (!value) {
					continue;
				}
				if (props[key] === undefined) {
					props[key] = value;
					updatedProps = true;
				}
				const initialKey = `$initial_${key}`;
				if (setOnce[initialKey] === undefined) {
					setOnce[initialKey] = value;
					updatedSetOnce = true;
				}
			}

			if (updatedProps) {
				event.properties = props;
			}
			if (updatedSetOnce) {
				event.$set_once = setOnce;
			}
		}

		return scrubPostHogEvent(event);
	}

	function flushQueuedEvents(ph: PostHogLike) {
		if (pendingEvents.length === 0) {
			return;
		}
		const win = getWindow();
		const currentPathname = win
			? scrubPathnameForAttribution(win.location.pathname)
			: null;
		const items = pendingEvents.splice(0, pendingEvents.length);

		for (const item of items) {
			const properties: Record<string, unknown> = {
				...item.properties,
			};
			if (currentPathname !== null && currentPathname !== item.pathname) {
				properties.$current_url = item.url;
				properties.$pathname = item.pathname;
			}
			const options: CaptureOptions = { timestamp: item.timestamp };
			ph.capture(item.eventName, properties, options);
		}
	}

	function ensureLoaded(): Promise<PostHogLike | null> {
		const win = getWindow();
		if (!win) {
			return Promise.resolve(null);
		}
		if (client) {
			return Promise.resolve(client);
		}
		if (loadPromise) {
			return loadPromise;
		}

		const attribution = captureInitialAttribution();

		loadPromise = loadSdk()
			.then(async (ph) => {
				if (!ph.__loaded) {
					const config = await getConfig();
					ph.init(config.key, {
						api_host: config.host,
						// SPA navigations (TanStack Router) use the History API.
						capture_pageview: "history_change",
						capture_pageleave: true,
						capture_exceptions: true,
						// Private snippet text can appear outside form inputs.
						disable_session_recording: true,
						autocapture: false,
						capture_dead_clicks: false,
						mask_all_text: true,
						debug: config.debug,
						before_send: beforeSend,
					});

					// If a SPA navigation or redirect happened before deferred PostHog
					// finished initializing, emit the missed landing $pageview first so
					// first-page URL, referrer, and allowlisted UTM attribution are preserved.
					const currentPathname = scrubPathnameForAttribution(
						win.location.pathname
					);
					if (attribution && currentPathname !== attribution.pathname) {
						firstPageAttributionApplied = true;
						ph.capture(
							"$pageview",
							{
								$current_url: attribution.url,
								$pathname: attribution.pathname,
								$referrer: attribution.referrer || "$direct",
								$referring_domain: attribution.referringDomain || "$direct",
								...attribution.utm,
								$set_once: buildInitialAttributionSetOnce(attribution),
							},
							{ timestamp: attribution.capturedAt }
						);
					}
				}

				client = ph;
				flushQueuedEvents(ph);
				return ph;
			})
			.catch(() => {
				loadPromise = null;
				return null;
			});

		return loadPromise;
	}

	function scheduleInit(): () => void {
		const win = getWindow();
		if (!win) {
			return () => {};
		}

		// Snapshot initial landing attribution synchronously at mount before any
		// client-side redirect (such as "/" -> "/ghcards") can mutate the URL.
		captureInitialAttribution();

		if (client || loadPromise) {
			return () => {};
		}

		let cancelled = false;
		const run = () => {
			if (cancelled) {
				return;
			}
			void ensureLoaded();
		};

		if (
			typeof win.requestIdleCallback === "function" &&
			typeof win.cancelIdleCallback === "function"
		) {
			const idleId = win.requestIdleCallback(run, { timeout: idleTimeoutMs });
			return () => {
				cancelled = true;
				win.cancelIdleCallback?.(idleId);
			};
		}

		const timeoutId = win.setTimeout(run, fallbackDelayMs);
		return () => {
			cancelled = true;
			win.clearTimeout(timeoutId);
		};
	}

	function captureEvent(
		eventName: string,
		properties?: Record<string, unknown>
	) {
		const win = getWindow();
		if (!win) {
			return;
		}

		if (client) {
			client.capture(eventName, properties);
			return;
		}

		captureInitialAttribution();

		if (pendingEvents.length >= maxQueuedEvents) {
			pendingEvents.shift();
		}

		pendingEvents.push({
			eventName,
			properties: properties ? { ...properties } : undefined,
			timestamp: now(),
			url: scrubUrlForAttribution(win.location.href, win.location.origin),
			pathname: scrubPathnameForAttribution(win.location.pathname),
		});

		void ensureLoaded();
	}

	return {
		captureInitialAttribution,
		scheduleInit,
		ensureLoaded,
		captureEvent,
	};
}

const sharedPostHogLoader = createPostHogLoader();

export function schedulePostHogInit(): () => void {
	return sharedPostHogLoader.scheduleInit();
}

export function ensurePostHogLoaded(): Promise<PostHogLike | null> {
	return sharedPostHogLoader.ensureLoaded();
}

export function capturePostHogEvent(
	eventName: string,
	properties?: Record<string, unknown>
) {
	sharedPostHogLoader.captureEvent(eventName, properties);
}
