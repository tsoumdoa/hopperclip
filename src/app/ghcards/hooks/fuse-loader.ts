import type FuseClass from "fuse.js";
import type { GhPost } from "@/types/types";

export type FuseConstructor = typeof FuseClass;
export type FuseImporter = () => Promise<{ default: FuseConstructor }>;

export const cardSearchOptions = {
	keys: ["name", "description", "tags"],
	// Keep the order supplied by the Library sort selector.
	shouldSort: false,
	threshold: 0.3,
	ignoreLocation: true,
};

let cachedFuse: FuseConstructor | null = null;
let pendingFusePromise: Promise<FuseConstructor> | null = null;

export function getLoadedFuse(): FuseConstructor | null {
	return cachedFuse;
}

export function loadFuse(
	importer: FuseImporter = () => import("fuse.js")
): Promise<FuseConstructor> {
	if (cachedFuse) return Promise.resolve(cachedFuse);
	if (!pendingFusePromise) {
		pendingFusePromise = importer()
			.then((mod) => {
				cachedFuse = mod.default;
				return cachedFuse;
			})
			.catch((error) => {
				pendingFusePromise = null;
				throw error;
			});
	}
	return pendingFusePromise;
}

export function resetFuseLoaderForTests() {
	cachedFuse = null;
	pendingFusePromise = null;
}

/**
 * Substring fallback used only if dynamically importing fuse.js fails, so
 * search never remains stuck in a pending state.
 */
export function fallbackSearchCards(
	cards: readonly GhPost[],
	keyword: string
): GhPost[] {
	const needle = keyword.trim().toLowerCase();
	if (needle.length === 0) return [...cards];
	return cards.filter((card) => {
		if (card.name.toLowerCase().includes(needle)) return true;
		if (card.description?.toLowerCase().includes(needle)) return true;
		return (
			card.tags?.some((tag) => tag.toLowerCase().includes(needle)) ?? false
		);
	});
}

export function computeSearchPendingState(params: {
	filterKeyword: string;
	deferredKeyword: string;
	ghCards: readonly GhPost[] | undefined;
	deferredCards: readonly GhPost[] | undefined;
	fuseLoaded: boolean;
	fuseFailed: boolean;
}): {
	isSearchPending: boolean;
} {
	const hasKeyword = params.filterKeyword.length > 0;
	if (!hasKeyword) {
		return { isSearchPending: false };
	}
	const corpusReady = params.ghCards !== undefined;
	const hasEmptyCorpus = corpusReady && params.ghCards!.length === 0;
	const engineReady = params.fuseLoaded || params.fuseFailed || hasEmptyCorpus;
	const deferredCaughtUp =
		params.deferredKeyword === params.filterKeyword &&
		params.deferredCards === params.ghCards;

	return {
		isSearchPending: !corpusReady || !engineReady || !deferredCaughtUp,
	};
}
