import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	isLibraryPathname,
	LIBRARY_TIMING_MARKS,
	LIBRARY_TIMING_MEASURES,
	markLibraryAuthEnd,
	markLibraryAuthStart,
	markLibraryBeforeLoad,
	markLibraryMounted,
	resetStartupTimingForTests,
} from "./startup-timing";

beforeEach(() => {
	resetStartupTimingForTests();
});

afterEach(() => {
	vi.unstubAllGlobals();
	resetStartupTimingForTests();
});

describe("startup-timing", () => {
	test("matches library pathnames without depending on query strings", () => {
		expect(isLibraryPathname("/ghcards")).toBe(true);
		expect(isLibraryPathname("/ghcards/")).toBe(true);
		expect(isLibraryPathname("/")).toBe(false);
		expect(isLibraryPathname("/user-profile")).toBe(false);
		expect(isLibraryPathname(undefined)).toBe(false);
	});

	test("records privacy-safe auth, route-entry, and initial navigation-to-mount measures", () => {
		markLibraryAuthStart();
		markLibraryAuthEnd("clerk-client");
		markLibraryBeforeLoad();
		markLibraryMounted();

		const authMeasures = performance.getEntriesByName(
			LIBRARY_TIMING_MEASURES.auth,
			"measure"
		);
		const entryMeasures = performance.getEntriesByName(
			LIBRARY_TIMING_MEASURES.entry,
			"measure"
		);
		const navMeasures = performance.getEntriesByName(
			LIBRARY_TIMING_MEASURES.navigationToMount,
			"measure"
		);

		expect(authMeasures).toHaveLength(1);
		expect(entryMeasures).toHaveLength(1);
		expect(navMeasures).toHaveLength(1);

		expect((authMeasures[0] as PerformanceMeasure).detail).toEqual({
			route: "ghcards",
			authSource: "clerk-client",
		});
		expect((entryMeasures[0] as PerformanceMeasure).detail).toEqual({
			route: "ghcards",
		});
		expect((navMeasures[0] as PerformanceMeasure).detail).toEqual({
			route: "ghcards",
		});

		// Re-entering library records a fresh entry measure but does not duplicate navigation-to-mount.
		markLibraryAuthStart();
		markLibraryAuthEnd("handoff-cache");
		markLibraryMounted();

		expect(
			performance.getEntriesByName(LIBRARY_TIMING_MEASURES.entry, "measure")
		).toHaveLength(2);
		expect(
			performance.getEntriesByName(
				LIBRARY_TIMING_MEASURES.navigationToMount,
				"measure"
			)
		).toHaveLength(1);
	});

	test("measures from before-load when mounted without an auth-start mark", () => {
		markLibraryBeforeLoad();
		markLibraryMounted();

		expect(
			performance.getEntriesByName(LIBRARY_TIMING_MARKS.beforeLoad, "mark")
		).toHaveLength(1);
		expect(
			performance.getEntriesByName(LIBRARY_TIMING_MEASURES.entry, "measure")
		).toHaveLength(1);
	});

	test("does not throw when performance APIs are unavailable or throw", () => {
		vi.stubGlobal("performance", {
			mark: () => {
				throw new Error("denied");
			},
			measure: () => {
				throw new Error("denied");
			},
			clearMarks: () => {
				throw new Error("denied");
			},
			getEntriesByName: () => {
				throw new Error("denied");
			},
		});

		expect(() => {
			markLibraryAuthStart();
			markLibraryAuthEnd("server");
			markLibraryBeforeLoad();
			markLibraryMounted();
		}).not.toThrow();
	});
});
