import {
	type Dispatch,
	type SetStateAction,
	useCallback,
	useDeferredValue,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { GhPost } from "@/types/types";
import {
	cardSearchOptions,
	computeSearchPendingState,
	fallbackSearchCards,
	getLoadedFuse,
	loadFuse,
	type FuseConstructor,
} from "./fuse-loader";

const EMPTY_CARDS: GhPost[] = [];

export default function useFilter(
	filterKeyword: string,
	setFilterKeyword: Dispatch<SetStateAction<string>>,
	ghCards: GhPost[] | undefined,
	onClearTagFilters: (() => void) | undefined,
	showFilterInput: boolean,
	setShowFilterInput: Dispatch<SetStateAction<boolean>>
) {
	const tagFiltersCleared = useRef(false);
	const mountedRef = useRef(true);
	const onClearTagFiltersRef = useRef(onClearTagFilters);
	onClearTagFiltersRef.current = onClearTagFilters;
	const showFilterInputRef = useRef(showFilterInput);
	showFilterInputRef.current = showFilterInput;

	const [FuseCtor, setFuseCtor] = useState<FuseConstructor | null>(() =>
		getLoadedFuse()
	);
	const [fuseFailed, setFuseFailed] = useState(false);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	const warmSearch = useCallback(() => {
		const loaded = getLoadedFuse();
		if (loaded) {
			setFuseCtor((current) => current ?? loaded);
			setFuseFailed(false);
			return;
		}
		void loadFuse().then(
			(ctor) => {
				if (!mountedRef.current) return;
				setFuseCtor(() => ctor);
				setFuseFailed(false);
			},
			() => {
				if (!mountedRef.current) return;
				setFuseFailed(true);
			}
		);
	}, []);

	const shouldWarm = showFilterInput || filterKeyword.length > 0;
	useEffect(() => {
		if (shouldWarm) {
			warmSearch();
		}
	}, [shouldWarm, warmSearch]);

	const deferredKeyword = useDeferredValue(filterKeyword);
	const deferredCards = useDeferredValue(ghCards);

	const index = useMemo(() => {
		if (
			!shouldWarm ||
			!FuseCtor ||
			!deferredCards ||
			deferredCards.length === 0
		) {
			return null;
		}
		return new FuseCtor(deferredCards, cardSearchOptions);
	}, [shouldWarm, FuseCtor, deferredCards]);

	// Must stay derived during render: syncing via an effect shows the empty
	// state for a frame after cards load.
	const filteredCards = useMemo(() => {
		if (!deferredCards || deferredCards.length === 0) return EMPTY_CARDS;
		if (deferredKeyword === "") return deferredCards;
		if (index) {
			return index.search(deferredKeyword).map(({ item }) => item);
		}
		if (fuseFailed) {
			return fallbackSearchCards(deferredCards, deferredKeyword);
		}
		return EMPTY_CARDS;
	}, [deferredCards, deferredKeyword, index, fuseFailed]);

	const { isSearchPending } = computeSearchPendingState({
		filterKeyword,
		deferredKeyword,
		ghCards,
		deferredCards,
		fuseLoaded: FuseCtor !== null,
		fuseFailed,
	});

	const matchCount =
		filterKeyword.length === 0 || isSearchPending ? null : filteredCards.length;

	const clearFilter = useCallback(() => {
		setFilterKeyword("");
		setShowFilterInput(false);
		tagFiltersCleared.current = false;
	}, [setFilterKeyword, setShowFilterInput]);

	const clearFilterRef = useRef(clearFilter);
	clearFilterRef.current = clearFilter;

	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			// Dialogs own their keyboard handling while open.
			if (
				e.defaultPrevented ||
				(e.target instanceof Element &&
					e.target.closest('[role="dialog"], [role="alertdialog"]'))
			)
				return;
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
				e.preventDefault();
				setShowFilterInput((prev) => !prev);
			}
			if (e.key === "Escape") {
				if (showFilterInputRef.current) {
					clearFilterRef.current();
				} else if (onClearTagFiltersRef.current && !tagFiltersCleared.current) {
					tagFiltersCleared.current = true;
					onClearTagFiltersRef.current();
				} else {
					clearFilterRef.current();
				}
			}
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => {
			window.removeEventListener("keydown", handleKeyDown);
		};
	}, [setShowFilterInput]);

	const handleFilter = useCallback(
		(e: React.ChangeEvent<HTMLInputElement>) => {
			setFilterKeyword(e.target.value.toLowerCase());
		},
		[setFilterKeyword]
	);

	return {
		filteredCards,
		handleFilter,
		filterKeyword,
		clearFilter,
		isSearchPending,
		matchCount,
	};
}
