import { Suspense, useEffect, useMemo, type ReactNode } from "react";
import { useUser } from "@clerk/tanstack-react-start";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "@/lib/zod";
import AddGHCard from "@/app/components/add-gh-card";
import { GhPageFileDropLayer } from "@/app/components/gh-page-file-drop-layer";
import {
	GhCardsPageProvider,
	useGhCardsPageActions,
	useGhCardsPageState,
} from "@/app/ghcards/contexts/gh-cards-page-context";
import { Search } from "lucide-react";
import { PageHeader } from "@/app/components/page-header";
import { PageShell } from "@/app/components/page-shell";
import { useModifierKeyLabel } from "@/app/hooks/use-modifier-key-label";
import { Kbd } from "@/components/ui/kbd";
import GhCardDisplay from "@/app/ghcards/components/gh-card-display";
import { GhCardGridSkeleton } from "@/app/ghcards/components/gh-card-skeleton";
import { ShortcutHint } from "@/app/ghcards/components/shortcut-hint";
import { CardPreviewDropDown } from "@/app/ghcards/components/card-preview-drop-down";
import SortDropDown from "@/app/ghcards/components/sort-drop-down";
import UserTags from "@/app/ghcards/components/user-tags";
import {
	formatLibraryDescription,
	parseTagFilters,
} from "@/app/ghcards/lib/library-route-helpers";
import {
	markLibraryBeforeLoad,
	markLibraryMounted,
} from "@/app/lib/startup-timing";
import {
	SortOrderZenum,
	normalizeSortOrder,
	DEFAULT_SORT_ORDER,
} from "@/types/types";

const ghcardsSearchSchema = z.object({
	sort: z.preprocess(
		normalizeSortOrder,
		SortOrderZenum.optional().catch(DEFAULT_SORT_ORDER)
	),
	tagFilter: z.union([z.string(), z.array(z.string())]).optional(),
	tagFilterIsStale: z.string().optional(),
});

export const Route = createFileRoute("/_authed/ghcards")({
	validateSearch: ghcardsSearchSchema,
	beforeLoad: ({ search, cause, preload }) => {
		if (!preload && cause === "enter") {
			markLibraryBeforeLoad();
		}
		if (Array.isArray(search.tagFilter)) {
			throw redirect({ to: "/ghcards" });
		}
	},
	component: GhcardsPage,
});

function GhcardsPage() {
	const { userId } = Route.useRouteContext();
	const { user, isLoaded } = useUser();
	useEffect(() => {
		markLibraryMounted();
	}, []);

	return (
		<GhCardsPageProvider key={isLoaded ? (user?.id ?? "signed-out") : userId}>
			<GhcardsPageContent />
		</GhCardsPageProvider>
	);
}

function LibraryDescription() {
	const { user } = useUser();
	return formatLibraryDescription(user);
}

function GhcardsPageContent() {
	const search = Route.useSearch();
	const sortKey = search.sort ?? DEFAULT_SORT_ORDER;
	const tagFilterParam =
		typeof search.tagFilter === "string" ? search.tagFilter : undefined;
	const sanitizedTagFilter = useMemo(
		() => parseTagFilters(tagFilterParam),
		[tagFilterParam]
	);
	return (
		<GhCardsPageDropLayer>
			<PageShell footer={false} className="pb-24">
				<PageHeader
					title="Library"
					description={<LibraryDescription />}
					actions={
						<>
							<SearchButton />
							<SortDropDown />
							<CardPreviewDropDown />
							<AddGHCard />
						</>
					}
				/>
				<div className="pb-4">
					<UserTags />
				</div>
				<Suspense fallback={<GhCardGridSkeleton />}>
					<GhCardDisplay tagFilters={sanitizedTagFilter} sortOrder={sortKey} />
				</Suspense>
			</PageShell>
			<ShortcutHint />
		</GhCardsPageDropLayer>
	);
}

function SearchButton() {
	const { setSearchOpen } = useGhCardsPageActions();
	const mod = useModifierKeyLabel();
	return (
		<button
			type="button"
			onClick={() => setSearchOpen(true)}
			aria-label="Search cards"
			className="flex h-9 flex-1 items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-sm text-neutral-500 transition-colors hover:border-white/20 hover:text-neutral-300 md:w-64 md:flex-none"
		>
			<Search className="size-4 shrink-0" aria-hidden />
			<span className="flex-1 text-left">Search…</span>
			<span className="hidden items-center gap-0.5 sm:flex">
				<Kbd>{mod}</Kbd>
				<Kbd>K</Kbd>
			</span>
		</button>
	);
}

function GhCardsPageDropLayer({ children }: { children: ReactNode }) {
	const { addDialogOpen, hasEditingCards } = useGhCardsPageState();
	const { openAddDialog } = useGhCardsPageActions();

	return (
		<GhPageFileDropLayer
			enabled={!addDialogOpen && !hasEditingCards}
			onGhFileDrop={openAddDialog}
		>
			{children}
		</GhPageFileDropLayer>
	);
}
