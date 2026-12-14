import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import GHCard from "@/app/components/gh-card";
import {
	useCardPreview,
	useGhCardsPageActions,
	useSearchOpen,
} from "@/app/ghcards/contexts/gh-cards-page-context";
import useFilter from "../hooks/use-filter";
import Filter from "./filter";
import { FileUp, Plus, SearchX, Tags, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api as convex } from "../../../../convex/_generated/api";
import { usePaginatedQuery, useQuery } from "convex/react";
import {
	Component,
	lazy,
	Suspense,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ReactNode,
} from "react";
import { toast } from "sonner";
import { useInfiniteScroll } from "../hooks/use-infinite-scroll";
import { type GhPost, SortOrder } from "@/types/types";
import useTagFilters from "../hooks/use-tag-filters";
import {
	cardGridClass,
	GhCardGridSkeleton,
	GhCardSkeleton,
} from "./gh-card-skeleton";
import { useModifierKeyLabel } from "@/app/hooks/use-modifier-key-label";
import { Kbd } from "@/components/ui/kbd";
import { deriveLibraryDisplayState } from "../hooks/library-display-state";
import {
	activeScriptViewerKey,
	useActiveScriptViewer,
} from "../hooks/use-active-script-viewer";
import type { Id } from "@convex/_generated/dataModel";

const PAGE_SIZE = 24;
const EMPTY_TAGS: string[] = [];

type ActiveMetricsViewerProps = {
	postId: Id<"post">;
	bucketKey: string;
	title: string;
	hasCurrentPreview?: boolean;
	onClose: () => void;
};

const LazyMetricsViewer = lazy(async () => {
	const [{ MetricsDialog }, { useScriptMetrics }] = await Promise.all([
		import("@/app/components/metrics-dialog"),
		import("@/app/hooks/use-script-metrics"),
	]);

	function ActiveMetricsViewer(props: ActiveMetricsViewerProps) {
		const { metrics, nodes, edges, loading, error, loadMetrics } =
			useScriptMetrics();
		const [loadStarted, setLoadStarted] = useState(false);
		const hasCurrentPreviewRef = useRef(props.hasCurrentPreview);
		hasCurrentPreviewRef.current = props.hasCurrentPreview;

		useEffect(() => {
			setLoadStarted(true);
			void loadMetrics(
				{
					postId: props.postId,
					bucketKey: props.bucketKey,
				},
				hasCurrentPreviewRef.current
			);
		}, [props.postId, props.bucketKey, loadMetrics]);

		const handleOpenChange = useCallback(
			(open: boolean) => {
				if (!open) {
					props.onClose();
				}
			},
			[props.onClose]
		);

		const effectiveLoading =
			loading || (!loadStarted && !error && !metrics && nodes.length === 0);

		return (
			<MetricsDialog
				title={props.title}
				open={true}
				setOpen={handleOpenChange}
				metrics={metrics}
				nodes={nodes}
				edges={edges}
				loading={effectiveLoading}
				error={error}
			/>
		);
	}

	return { default: ActiveMetricsViewer };
});

class MetricsViewerErrorBoundary extends Component<
	{ onError: () => void; children: ReactNode },
	{ hasError: boolean }
> {
	state = { hasError: false };

	static getDerivedStateFromError() {
		return { hasError: true };
	}

	componentDidCatch() {
		this.props.onError();
	}

	render() {
		if (this.state.hasError) return null;
		return this.props.children;
	}
}

function MetricsViewerFallback(props: { title: string; onClose: () => void }) {
	return (
		<Dialog
			open={true}
			onOpenChange={(open) => {
				if (!open) props.onClose();
			}}
		>
			<DialogContent
				className="flex h-[88vh] w-[94vw] max-w-[94vw] flex-col gap-0 overflow-hidden p-0 xl:max-w-7xl"
				aria-describedby={undefined}
				onPointerDownOutside={(e) => e.preventDefault()}
			>
				<DialogHeader className="flex flex-row items-center gap-3 space-y-0 border-b border-white/[0.06] py-3 pr-14 pl-5">
					<DialogTitle className="min-w-0 truncate text-base">
						{props.title}
					</DialogTitle>
				</DialogHeader>
				<div className="flex min-h-0 flex-1 items-center justify-center">
					<span className="text-neutral-400">Loading flow...</span>
				</div>
			</DialogContent>
		</Dialog>
	);
}

function EmptyState(props: {
	icon: LucideIcon;
	title: string;
	description: string;
	action?: { label: string; onClick: () => void; primary?: boolean };
	children?: React.ReactNode;
}) {
	const Icon = props.icon;
	return (
		<div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-white/10 px-6 py-20 text-center">
			<div className="flex size-12 items-center justify-center rounded-full border border-white/10 bg-white/[0.03]">
				<Icon className="size-5 text-neutral-400" aria-hidden />
			</div>
			<p className="text-lg font-semibold text-neutral-100">{props.title}</p>
			<p className="max-w-md text-sm text-neutral-500">{props.description}</p>
			{props.action && (
				<Button
					type="button"
					variant={props.action.primary ? "default" : "outline"}
					className="mt-2"
					onClick={props.action.onClick}
				>
					{props.action.primary && (
						<Plus className="size-4" strokeWidth={2.5} aria-hidden />
					)}
					{props.action.label}
				</Button>
			)}
			{props.children}
		</div>
	);
}

export default function GHCardDisplay(props: {
	tagFilters?: string[];
	sortOrder: SortOrder;
}) {
	const { openAddDialog, setSearchOpen } = useGhCardsPageActions();
	const searchOpen = useSearchOpen();
	const cardPreview = useCardPreview();
	const mod = useModifierKeyLabel();
	const [filterKeyword, setFilterKeyword] = useState("");
	const [visible, setVisible] = useState(PAGE_SIZE);
	const hasSearchKeyword = filterKeyword.length > 0;

	const tagKey = JSON.stringify(props.tagFilters ?? EMPTY_TAGS);
	const stableTagFilters = props.tagFilters?.length
		? props.tagFilters
		: undefined;
	const queryArgs = useMemo(
		() => ({ tags: stableTagFilters, sortOrder: props.sortOrder }),
		[stableTagFilters, props.sortOrder]
	);
	const queryKey = `${props.sortOrder}\0${tagKey}`;

	// Warm the search corpus on search intent (opening search or typing), and
	// keep listPage subscribed across search transitions so results stay intact.
	const shouldLoadSearchCorpus = searchOpen || hasSearchKeyword;
	const ghCards = useQuery(
		convex.ghCard.getAll,
		shouldLoadSearchCorpus ? queryArgs : "skip"
	);
	const page = usePaginatedQuery(convex.ghCard.listPage, queryArgs, {
		initialNumItems: PAGE_SIZE,
	});

	const { removeSearchParam } = useTagFilters();
	const {
		filteredCards,
		handleFilter,
		clearFilter,
		isSearchPending,
		matchCount,
	} = useFilter(
		filterKeyword,
		setFilterKeyword,
		ghCards,
		removeSearchParam,
		searchOpen,
		setSearchOpen
	);

	const lastSettledRef = useRef<{ queryKey: string; cards: GhPost[] } | null>(
		null
	);
	useEffect(() => {
		if (!hasSearchKeyword) {
			lastSettledRef.current = null;
			return;
		}
		if (!isSearchPending) {
			lastSettledRef.current = { queryKey, cards: filteredCards };
		} else if (lastSettledRef.current?.queryKey !== queryKey) {
			lastSettledRef.current = null;
		}
	}, [hasSearchKeyword, isSearchPending, queryKey, filteredCards]);

	const lastSettledSearchCards =
		lastSettledRef.current?.queryKey === queryKey
			? lastSettledRef.current.cards
			: null;

	const { cards, isLoading, canLoadMore, exhausted, showLoadingMoreSkeletons } =
		deriveLibraryDisplayState({
			hasSearchKeyword,
			isSearchPending,
			filteredCards,
			visible,
			pageResults: page.results,
			pageStatus: page.status,
			lastSettledSearchCards,
		});

	const pageLoadMoreRef = useRef(page.loadMore);
	pageLoadMoreRef.current = page.loadMore;
	const loadMore = useCallback(() => {
		if (hasSearchKeyword) setVisible((count) => count + PAGE_SIZE);
		else pageLoadMoreRef.current(PAGE_SIZE);
	}, [hasSearchKeyword]);
	const sentinel = useInfiniteScroll({ canLoadMore, loadMore });

	const handleDismissSearch = useCallback(
		() => setSearchOpen(false),
		[setSearchOpen]
	);
	const handleOpenAddDialog = useCallback(
		() => openAddDialog(),
		[openAddDialog]
	);

	const { activeViewer, openViewer, closeViewer } = useActiveScriptViewer();
	const handleViewerLoadError = useCallback(() => {
		closeViewer();
		toast.error("Failed to open script viewer. Please try again.");
	}, [closeViewer]);
	const liveActiveCard = useMemo(() => {
		if (!activeViewer) return undefined;
		return (
			cards.find((card) => card._id === activeViewer.postId) ??
			page.results.find((card) => card._id === activeViewer.postId)
		);
	}, [activeViewer, cards, page.results]);
	useEffect(() => {
		if (activeViewer && !liveActiveCard && !isLoading && !isSearchPending)
			closeViewer();
	}, [activeViewer, liveActiveCard, isLoading, isSearchPending, closeViewer]);
	const activeViewerTitle = liveActiveCard?.name ?? activeViewer?.title ?? "";
	const activeViewerBucketKey =
		liveActiveCard?.bucketUrl ?? activeViewer?.bucketKey ?? "";
	const activeViewerHasCurrentPreview =
		liveActiveCard && liveActiveCard.bucketUrl !== activeViewer?.bucketKey
			? undefined
			: activeViewer?.hasCurrentPreview;
	const activeViewerKey = activeViewer
		? activeScriptViewerKey({
				postId: activeViewer.postId,
				bucketKey: activeViewerBucketKey,
			})
		: null;

	const hasTagFilters = (stableTagFilters?.length ?? 0) > 0;
	const firstMount = useRef(true);
	useEffect(() => {
		if (firstMount.current) {
			firstMount.current = false;
			return;
		}
		window.scrollTo(0, 0);
	}, [props.sortOrder, tagKey]);
	useEffect(() => {
		setVisible(PAGE_SIZE);
	}, [filterKeyword, props.sortOrder, tagKey]);

	const renderCards = () => {
		if (isLoading) {
			return <GhCardGridSkeleton preview={cardPreview} />;
		}

		if (cards.length === 0 && exhausted) {
			if (hasSearchKeyword) {
				return (
					<EmptyState
						icon={SearchX}
						title={`No results for "${filterKeyword}"`}
						description="Try a different keyword, or clear the search to see all your cards."
						action={{ label: "Clear search", onClick: clearFilter }}
					/>
				);
			}
			if (hasTagFilters) {
				return (
					<EmptyState
						icon={Tags}
						title="No cards match the selected tags"
						description="Try selecting different tags, or clear the tag filters to see all your cards."
						action={{ label: "Clear tag filters", onClick: removeSearchParam }}
					/>
				);
			}
			return (
				<EmptyState
					icon={FileUp}
					title="Start your snippet library"
					description="Save the Grasshopper definitions you reuse. Drop a .gh or .ghx file anywhere on this page, or copy components in Grasshopper and paste them here."
					action={{
						label: "Add your first card",
						onClick: handleOpenAddDialog,
						primary: true,
					}}
				>
					<p className="mt-1 flex items-center gap-1.5 text-xs text-neutral-500">
						or press <Kbd>{mod}</Kbd>
						<Kbd>V</Kbd> to paste GhXml
					</p>
				</EmptyState>
			);
		}

		return (
			<div className={cardGridClass}>
				{cards.map((item) => (
					<GHCard
						key={item._id}
						cardInfo={item}
						tagFilters={stableTagFilters}
						onOpenViewer={openViewer}
					/>
				))}
				{showLoadingMoreSkeletons &&
					Array.from({ length: 4 }, (_, i) => (
						<GhCardSkeleton key={`skeleton-${i}`} preview={cardPreview} />
					))}
			</div>
		);
	};

	return (
		<>
			<Filter
				showFilter={searchOpen}
				handleFilterAction={handleFilter}
				prevFilter={filterKeyword}
				matchCount={matchCount}
				isPending={isSearchPending}
				onDismiss={handleDismissSearch}
				onClear={clearFilter}
			/>
			{hasSearchKeyword && (
				<div className="flex items-center gap-2 pb-4 text-sm">
					<span className="text-neutral-500 tabular-nums">
						{isSearchPending || matchCount === null
							? "Searching for"
							: `${matchCount} ${matchCount === 1 ? "result" : "results"} for`}
					</span>
					<span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] py-0.5 pr-1 pl-2.5 font-medium text-neutral-100">
						{filterKeyword}
						<button
							type="button"
							aria-label="Clear search"
							className="rounded-full p-0.5 text-neutral-400 transition-colors hover:bg-white/10 hover:text-white"
							onClick={clearFilter}
						>
							<X className="size-3.5" aria-hidden />
						</button>
					</span>
				</div>
			)}
			{renderCards()}
			{cards.length > 0 && (
				<p className="sr-only" aria-live="polite">
					Showing {cards.length} cards
				</p>
			)}
			<div ref={sentinel} />
			{canLoadMore && (
				<div className="flex justify-center pt-6">
					<Button type="button" variant="outline" onClick={loadMore}>
						Load more
					</Button>
				</div>
			)}
			{activeViewer && liveActiveCard && activeViewerKey && (
				<MetricsViewerErrorBoundary
					key={`boundary:${activeViewerKey}`}
					onError={handleViewerLoadError}
				>
					<Suspense
						fallback={
							<MetricsViewerFallback
								title={activeViewerTitle}
								onClose={closeViewer}
							/>
						}
					>
						<LazyMetricsViewer
							key={activeViewerKey}
							postId={activeViewer.postId}
							bucketKey={activeViewerBucketKey}
							title={activeViewerTitle}
							hasCurrentPreview={activeViewerHasCurrentPreview}
							onClose={closeViewer}
						/>
					</Suspense>
				</MetricsViewerErrorBoundary>
			)}
		</>
	);
}
