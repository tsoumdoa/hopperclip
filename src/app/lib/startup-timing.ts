export type RouteAuthSource =
	"clerk-client" | "ssr-bootstrap" | "handoff-cache" | "stay-match" | "server";

export const LIBRARY_TIMING_MARKS = {
	authStart: "hopperclip:library:auth-start",
	authEnd: "hopperclip:library:auth-end",
	beforeLoad: "hopperclip:library:before-load",
	mounted: "hopperclip:library:mounted",
} as const;

export const LIBRARY_TIMING_MEASURES = {
	auth: "hopperclip:library:auth",
	entry: "hopperclip:library:entry",
	navigationToMount: "hopperclip:library:navigation-to-mount",
} as const;

let recordedNavigationToMount = false;

function getPerformance(): Performance | null {
	if (typeof performance === "undefined") {
		return null;
	}
	return performance;
}

function safeMark(name: string, detail?: Record<string, string>) {
	const perf = getPerformance();
	if (!perf || typeof perf.mark !== "function") {
		return;
	}
	try {
		perf.mark(name, detail ? { detail } : undefined);
	} catch {
		// Performance APIs can be restricted or unsupported in some environments.
	}
}

function safeClearMarks(names: readonly string[]) {
	const perf = getPerformance();
	if (!perf || typeof perf.clearMarks !== "function") {
		return;
	}
	for (const name of names) {
		try {
			perf.clearMarks(name);
		} catch {
			// Ignore unsupported clearMarks calls.
		}
	}
}

function hasMark(name: string): boolean {
	const perf = getPerformance();
	if (!perf || typeof perf.getEntriesByName !== "function") {
		return false;
	}
	try {
		return perf.getEntriesByName(name, "mark").length > 0;
	} catch {
		return false;
	}
}

function safeMeasure(
	name: string,
	options: {
		start?: string | number;
		end?: string | number;
		detail?: Record<string, string>;
	}
) {
	const perf = getPerformance();
	if (!perf || typeof perf.measure !== "function") {
		return;
	}
	try {
		perf.measure(name, options);
	} catch {
		// Ignore missing marks or unsupported User Timing Level 3 options.
	}
}

export function isLibraryPathname(pathname: string | undefined): boolean {
	if (!pathname) {
		return false;
	}
	return pathname === "/ghcards" || pathname === "/ghcards/";
}

/**
 * Starts timing an authenticated route entry into the library.
 * Records only static route/source metadata — never user IDs, URLs, or queries.
 */
export function markLibraryAuthStart() {
	safeClearMarks([
		LIBRARY_TIMING_MARKS.authStart,
		LIBRARY_TIMING_MARKS.authEnd,
		LIBRARY_TIMING_MARKS.beforeLoad,
		LIBRARY_TIMING_MARKS.mounted,
	]);
	safeMark(LIBRARY_TIMING_MARKS.authStart, { route: "ghcards" });
}

export function markLibraryAuthEnd(authSource: RouteAuthSource) {
	safeMark(LIBRARY_TIMING_MARKS.authEnd, { route: "ghcards", authSource });
	if (hasMark(LIBRARY_TIMING_MARKS.authStart)) {
		safeMeasure(LIBRARY_TIMING_MEASURES.auth, {
			start: LIBRARY_TIMING_MARKS.authStart,
			end: LIBRARY_TIMING_MARKS.authEnd,
			detail: { route: "ghcards", authSource },
		});
	}
}

export function markLibraryBeforeLoad() {
	safeMark(LIBRARY_TIMING_MARKS.beforeLoad, { route: "ghcards" });
}

export function markLibraryMounted() {
	safeMark(LIBRARY_TIMING_MARKS.mounted, { route: "ghcards" });

	const entryStart = hasMark(LIBRARY_TIMING_MARKS.authStart)
		? LIBRARY_TIMING_MARKS.authStart
		: hasMark(LIBRARY_TIMING_MARKS.beforeLoad)
			? LIBRARY_TIMING_MARKS.beforeLoad
			: null;

	if (entryStart) {
		safeMeasure(LIBRARY_TIMING_MEASURES.entry, {
			start: entryStart,
			end: LIBRARY_TIMING_MARKS.mounted,
			detail: { route: "ghcards" },
		});
	}

	if (!recordedNavigationToMount) {
		recordedNavigationToMount = true;
		safeMeasure(LIBRARY_TIMING_MEASURES.navigationToMount, {
			start: 0,
			end: LIBRARY_TIMING_MARKS.mounted,
			detail: { route: "ghcards" },
		});
	}
}

export function resetStartupTimingForTests() {
	recordedNavigationToMount = false;
	safeClearMarks(Object.values(LIBRARY_TIMING_MARKS));
	const perf = getPerformance();
	if (perf && typeof perf.clearMeasures === "function") {
		for (const name of Object.values(LIBRARY_TIMING_MEASURES)) {
			try {
				perf.clearMeasures(name);
			} catch {
				// Ignore unsupported clearMeasures calls.
			}
		}
	}
}
