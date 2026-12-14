import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@convex/_generated/dataModel";
import type { GhPost } from "@/types/types";
import {
	cardSearchOptions,
	computeSearchPendingState,
	fallbackSearchCards,
	getLoadedFuse,
	loadFuse,
	resetFuseLoaderForTests,
} from "./fuse-loader";
import { formatFilterMatchStatus } from "../components/filter";

function makePost(
	overrides: Omit<Partial<GhPost>, "_id"> & { _id: string; name: string }
): GhPost {
	return {
		_id: overrides._id as Id<"post">,
		_creationTime: 1,
		name: overrides.name,
		description: overrides.description ?? "",
		dateCreated: "2026-01-01T00:00:00.000Z",
		dateUpdated: "2026-01-01T00:00:00.000Z",
		bucketUrl: overrides.bucketUrl ?? `key-${overrides._id}`,
		tags: overrides.tags ?? [],
		usageCount: overrides.usageCount ?? 0,
		activeShareExpiresAt: overrides.activeShareExpiresAt,
	};
}

afterEach(() => {
	resetFuseLoaderForTests();
});

test("loadFuse caches, deduplicates concurrent calls, and recovers after failure", async () => {
	expect(getLoadedFuse()).toBeNull();

	const failingImporter = vi.fn().mockRejectedValue(new Error("chunk failed"));
	await expect(loadFuse(failingImporter)).rejects.toThrow("chunk failed");
	expect(getLoadedFuse()).toBeNull();

	const realFuse = (await import("fuse.js")).default;
	let resolveImport!: (value: { default: typeof realFuse }) => void;
	const deferredImporter = vi.fn(
		() =>
			new Promise<{ default: typeof realFuse }>((resolve) => {
				resolveImport = resolve;
			})
	);

	const p1 = loadFuse(deferredImporter);
	const p2 = loadFuse(deferredImporter);
	expect(deferredImporter).toHaveBeenCalledOnce();

	resolveImport({ default: realFuse });
	const [ctor1, ctor2] = await Promise.all([p1, p2]);
	expect(ctor1).toBe(realFuse);
	expect(ctor2).toBe(realFuse);
	expect(getLoadedFuse()).toBe(realFuse);

	// Subsequent call hits cache without invoking importer again.
	const cached = await loadFuse(failingImporter);
	expect(cached).toBe(realFuse);
	expect(failingImporter).toHaveBeenCalledTimes(1);
});

test("lazy-loaded Fuse preserves Library sort order via shouldSort: false", async () => {
	const Fuse = await loadFuse();
	const cards = [
		makePost({ _id: "1", name: "FacadePanel", description: "Outer grid" }),
		makePost({ _id: "2", name: "Panel", description: "Exact match second" }),
	];
	const index = new Fuse(cards, cardSearchOptions);
	const matches = index.search("panel").map(({ item }) => item._id);
	expect(matches).toEqual(["1", "2"]);
});

test("fallbackSearchCards matches name, description, and tags while preserving order", () => {
	const cards = [
		makePost({ _id: "1", name: "LoftSurface", description: "Bridge curves" }),
		makePost({ _id: "2", name: "Grid", description: "Hexagonal panels" }),
		makePost({ _id: "3", name: "Attractor", tags: ["Paneling", "Mesh"] }),
	];
	expect(fallbackSearchCards(cards, "panel").map((c) => c._id)).toEqual([
		"2",
		"3",
	]);
	expect(fallbackSearchCards(cards, "bridge").map((c) => c._id)).toEqual(["1"]);
});

test("computeSearchPendingState reports pending until corpus, engine, and deferred values settle", () => {
	const cards = [makePost({ _id: "1", name: "Loft" })];

	expect(
		computeSearchPendingState({
			filterKeyword: "",
			deferredKeyword: "",
			ghCards: undefined,
			deferredCards: undefined,
			fuseLoaded: false,
			fuseFailed: false,
		}).isSearchPending
	).toBe(false);

	// Corpus still loading
	expect(
		computeSearchPendingState({
			filterKeyword: "lo",
			deferredKeyword: "lo",
			ghCards: undefined,
			deferredCards: undefined,
			fuseLoaded: true,
			fuseFailed: false,
		}).isSearchPending
	).toBe(true);

	// Fuse chunk still loading
	expect(
		computeSearchPendingState({
			filterKeyword: "lo",
			deferredKeyword: "lo",
			ghCards: cards,
			deferredCards: cards,
			fuseLoaded: false,
			fuseFailed: false,
		}).isSearchPending
	).toBe(true);

	// Deferred keyword lagging urgent input
	expect(
		computeSearchPendingState({
			filterKeyword: "lof",
			deferredKeyword: "lo",
			ghCards: cards,
			deferredCards: cards,
			fuseLoaded: true,
			fuseFailed: false,
		}).isSearchPending
	).toBe(true);

	// Empty corpus settles without waiting for Fuse
	const empty: GhPost[] = [];
	expect(
		computeSearchPendingState({
			filterKeyword: "lo",
			deferredKeyword: "lo",
			ghCards: empty,
			deferredCards: empty,
			fuseLoaded: false,
			fuseFailed: false,
		}).isSearchPending
	).toBe(false);

	// Fuse load failure settles via fallback
	expect(
		computeSearchPendingState({
			filterKeyword: "lo",
			deferredKeyword: "lo",
			ghCards: cards,
			deferredCards: cards,
			fuseLoaded: false,
			fuseFailed: true,
		}).isSearchPending
	).toBe(false);

	// Fully settled
	expect(
		computeSearchPendingState({
			filterKeyword: "lo",
			deferredKeyword: "lo",
			ghCards: cards,
			deferredCards: cards,
			fuseLoaded: true,
			fuseFailed: false,
		}).isSearchPending
	).toBe(false);
});

test("formatFilterMatchStatus shows pending copy instead of bogus 0 matches", () => {
	expect(formatFilterMatchStatus("", null, false)).toBe(
		"Type to filter your library"
	);
	expect(formatFilterMatchStatus("loft", null, true)).toBe("Searching…");
	expect(formatFilterMatchStatus("loft", 0, true)).toBe("Searching…");
	expect(formatFilterMatchStatus("loft", null, false)).toBe("Searching…");
	expect(formatFilterMatchStatus("loft", 0, false)).toBe("0 matches");
	expect(formatFilterMatchStatus("loft", 1, false)).toBe("1 match");
	expect(formatFilterMatchStatus("loft", 5, false)).toBe("5 matches");
});
