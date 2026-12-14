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

const detail = { route: "ghcards" };
export function isLibraryPathname(pathname?: string) {
	return pathname === "/ghcards" || pathname === "/ghcards/";
}

// Timing data stays in the local Performance timeline. A missing mark or
// restricted browser API must never interrupt navigation.
export function markLibraryAuthStart() {
	try {
		for (const name of Object.values(LIBRARY_TIMING_MARKS))
			performance.clearMarks(name);
		performance.mark(LIBRARY_TIMING_MARKS.authStart);
	} catch {}
}
export function markLibraryAuthEnd() {
	try {
		performance.mark(LIBRARY_TIMING_MARKS.authEnd);
		performance.measure(LIBRARY_TIMING_MEASURES.auth, {
			start: LIBRARY_TIMING_MARKS.authStart,
			end: LIBRARY_TIMING_MARKS.authEnd,
			detail: { ...detail, authSource: "server" },
		});
	} catch {}
}
export function markLibraryBeforeLoad() {
	try {
		performance.mark(LIBRARY_TIMING_MARKS.beforeLoad);
	} catch {}
}
export function markLibraryMounted() {
	try {
		const { authStart, beforeLoad, mounted } = LIBRARY_TIMING_MARKS;
		performance.mark(mounted);
		const start = performance.getEntriesByName(authStart, "mark").length
			? authStart
			: beforeLoad;
		performance.measure(LIBRARY_TIMING_MEASURES.entry, {
			start,
			end: mounted,
			detail,
		});
		if (!recordedNavigationToMount) {
			recordedNavigationToMount = true;
			performance.measure(LIBRARY_TIMING_MEASURES.navigationToMount, {
				start: 0,
				end: mounted,
				detail,
			});
		}
	} catch {}
}
export function resetStartupTimingForTests() {
	recordedNavigationToMount = false;
	for (const name of Object.values(LIBRARY_TIMING_MARKS))
		performance.clearMarks(name);
	for (const name of Object.values(LIBRARY_TIMING_MEASURES))
		performance.clearMeasures(name);
}
