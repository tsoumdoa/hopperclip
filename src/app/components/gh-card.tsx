import { Copy, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { InvalidValueDialog } from "./gh-card-dialog";
import { DateDisplay } from "./gh-card-date-display";
import { NormalButtons } from "./gh-card-normal-buttons";
import { EditButtons } from "./gh-card-edit-buttons";
import { NameDescriptionAndTags } from "./gh-card-body";
import { DropOverlay } from "./drop-overlay";
import useGhCardControl from "../hooks/use-gh-card-control";
import { useDropZone } from "../hooks/use-drop-zone";
import GhCardTags from "./gh-card-tags";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useIsBefore } from "../hooks/use-is-before";
import { useCardArrival } from "../hooks/use-card-arrival";
import { newCardExpiresAt } from "../utils/new-card";
import {
	useCardPreview,
	useGhCardsPageActions,
} from "@/app/ghcards/contexts/gh-cards-page-context";
import { useNearViewport } from "@/app/ghcards/hooks/use-near-viewport";
import type { ActiveScriptViewerRequest } from "@/app/ghcards/hooks/use-active-script-viewer";
import { GhPost } from "@/types/types";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { PREVIEW_VERSION } from "@/types/preview";
import { RecipePreview, ThumbnailPreview } from "./gh-card-preview";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";

export type GHCardProps = {
	cardInfo: GhPost;
	tagFilters?: string[];
	onOpenViewer?: (request: ActiveScriptViewerRequest) => void;
};

function areStringArraysEqual(
	a: readonly string[] | undefined,
	b: readonly string[] | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b || a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

export function areGhCardPropsEqual(
	prev: GHCardProps,
	next: GHCardProps
): boolean {
	if (prev.onOpenViewer !== next.onOpenViewer) return false;
	if (!areStringArraysEqual(prev.tagFilters, next.tagFilters)) return false;
	if (prev.cardInfo === next.cardInfo) return true;
	const a = prev.cardInfo;
	const b = next.cardInfo;
	return (
		a._id === b._id &&
		a.name === b.name &&
		a.description === b.description &&
		a.bucketUrl === b.bucketUrl &&
		a.dateCreated === b.dateCreated &&
		a.dateUpdated === b.dateUpdated &&
		a.usageCount === b.usageCount &&
		a.activeShareExpiresAt === b.activeShareExpiresAt &&
		areStringArraysEqual(a.tags, b.tags)
	);
}

const stopPropagation = (e: React.MouseEvent) => e.stopPropagation();

function GHCardInner(props: GHCardProps) {
	const {
		editMode,
		handleEdit,
		deletePost,
		setGhInfo,
		invalidInput,
		setInvalidInput,
		updating,
		deleting,
		deleted,
		setEditMode,
		removeTag,
		handleCancelEditMode,
		ghInfo,
		addTag,
		tag: inputTag,
		setTag: setInputTag,
		newXmlData,
		setNewXmlData,
		isValidXml,
		xmlError,
		setXmlError,
		handlePasteFromClipboard,
		handleFileSelected,
	} = useGhCardControl(props.cardInfo);

	const { isDragging, dragHandlers } = useDropZone(
		handleFileSelected,
		editMode
	);
	const { setCardEditing } = useGhCardsPageActions();
	const cardPreview = useCardPreview();

	const cardRef = useRef<HTMLDivElement>(null);
	const isNearViewport = useNearViewport(cardRef, {
		enabled: cardPreview !== "off" && !deleting && !deleted,
	});
	const shouldSubscribePreview = cardPreview !== "off" && isNearViewport;

	const preview = useQuery(
		api.previews.getPreview,
		shouldSubscribePreview ? { storageKey: props.cardInfo.bucketUrl } : "skip"
	);
	const resolvedPreview = preview;
	// Older digests are a subset of the current shape, so keep showing them
	// until the card is reopened or backfilled instead of going blank.
	const previewData =
		resolvedPreview === undefined
			? undefined
			: resolvedPreview &&
				  Number.isSafeInteger(resolvedPreview.version) &&
				  resolvedPreview.version >= 1 &&
				  resolvedPreview.version <= PREVIEW_VERSION
				? resolvedPreview.data
				: null;
	const hasCurrentPreview =
		resolvedPreview === undefined
			? undefined
			: resolvedPreview?.version === PREVIEW_VERSION;

	useEffect(() => {
		const cardId = props.cardInfo._id;
		setCardEditing(cardId, editMode);

		return () => {
			setCardEditing(cardId, false);
		};
	}, [editMode, props.cardInfo._id, setCardEditing]);

	const [openSharedDialog, setOpenSharedDialog] = useState(false);

	const hasActiveShare = useIsBefore(
		Date.parse(props.cardInfo.activeShareExpiresAt ?? "")
	);
	const isNew = useIsBefore(newCardExpiresAt(props.cardInfo) ?? Number.NaN);

	const isArriving = useCardArrival(props.cardInfo._id, cardRef);

	const handleShare = useCallback(() => {
		setOpenSharedDialog(true);
	}, []);

	const handleDismissInvalidInput = useCallback(() => {
		setInvalidInput(false);
	}, [setInvalidInput]);

	const handleEnterEditMode = useCallback(() => {
		setEditMode(true);
	}, [setEditMode]);

	const { onOpenViewer } = props;
	const handleCardClick = useCallback(() => {
		if (editMode) return;
		onOpenViewer?.({
			postId: props.cardInfo._id,
			bucketKey: props.cardInfo.bucketUrl,
			title: ghInfo.name,
			hasCurrentPreview,
			triggerElement: cardRef.current,
		});
	}, [
		editMode,
		onOpenViewer,
		props.cardInfo._id,
		props.cardInfo.bucketUrl,
		ghInfo.name,
		hasCurrentPreview,
	]);

	const handleCardKeyDown = useCallback(
		(e: React.KeyboardEvent<HTMLDivElement>) => {
			if (e.target !== e.currentTarget) return;
			if (e.key === "Enter" || e.key === " ") {
				e.preventDefault();
				handleCardClick();
			}
		},
		[handleCardClick]
	);

	if (deleting) {
		return (
			<div
				className="bg-card flex h-full min-h-40 w-full items-center justify-center gap-2 rounded-xl border border-red-500/20 p-4 text-sm text-neutral-400"
				role="status"
			>
				<Loader2 className="size-4 animate-spin" aria-hidden />
				Deleting…
			</div>
		);
	}

	// Removed from the grid immediately; the Convex query refetch confirms it.
	if (deleted) {
		return null;
	}

	const isEditing = editMode || updating;

	return (
		<div
			ref={cardRef}
			data-card-id={props.cardInfo._id}
			className={cn(
				"group bg-card focus-visible:ring-ring relative flex flex-col rounded-xl border p-4 transition-colors focus-visible:ring-2 focus-visible:outline-none",
				isEditing
					? "border-green-300/30 ring-1 ring-green-300/15"
					: "cursor-pointer border-white/[0.08] hover:border-white/20 hover:bg-neutral-900",
				updating && "pointer-events-none opacity-70",
				isArriving && !isEditing && "gh-card-arrive"
			)}
			role="button"
			tabIndex={editMode ? -1 : 0}
			aria-label={`Open ${ghInfo.name}`}
			onClick={handleCardClick}
			onKeyDown={handleCardKeyDown}
			{...dragHandlers}
		>
			{isDragging && <DropOverlay className="rounded-xl" />}
			<InvalidValueDialog
				open={invalidInput}
				setOpen={handleDismissInvalidInput}
			/>

			{!isEditing && cardPreview === "thumbnail" && (
				<ThumbnailPreview data={previewData} />
			)}
			{!isEditing && cardPreview === "recipe" && (
				<RecipePreview data={previewData} />
			)}
			<NameDescriptionAndTags
				editMode={editMode}
				setGhInfo={setGhInfo}
				ghInfo={ghInfo}
				titleAdornment={
					(isNew || hasActiveShare) && (
						<div className="flex shrink-0 items-center gap-1.5">
							{isNew && (
								<span
									className="inline-flex items-center rounded-full bg-sky-300/10 px-2 py-0.5 text-[11px] font-semibold text-sky-300 ring-1 ring-sky-300/30 ring-inset"
									title="Added in the last 7 days and not copied yet"
								>
									New
								</span>
							)}
							{hasActiveShare && (
								<button
									type="button"
									className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-green-300/10 px-2 py-0.5 text-[11px] font-semibold text-green-300 ring-1 ring-green-300/30 transition-colors ring-inset hover:bg-green-300/20"
									onClick={(e) => {
										e.stopPropagation();
										handleShare();
									}}
								>
									<span className="size-1.5 rounded-full bg-green-300" />
									Shared
								</button>
							)}
						</div>
					)
				}
				tagsSlot={
					ghInfo.tags.length > 0 && (
						<GhCardTags
							tags={ghInfo.tags}
							tagFilters={props.tagFilters}
							editMode={editMode}
							removeTag={removeTag}
						/>
					)
				}
				addTag={addTag}
				tag={inputTag}
				setTag={setInputTag}
				newXmlData={newXmlData}
				setNewXmlData={setNewXmlData}
				isValidXml={isValidXml}
				xmlError={xmlError}
				setXmlError={setXmlError}
				handlePasteFromClipboard={handlePasteFromClipboard}
				handleFileSelected={handleFileSelected}
			/>
			<div
				className="mt-4 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3"
				onClick={stopPropagation}
			>
				{!editMode && (
					<div className="flex items-center gap-1 text-xs text-neutral-500">
						<DateDisplay
							createdDate={props.cardInfo.dateCreated}
							lastModDate={props.cardInfo.dateUpdated}
						/>
						{(props.cardInfo.usageCount ?? 0) > 0 && (
							<Tooltip>
								<TooltipTrigger asChild>
									<span
										className="focus-visible:ring-ring inline-flex items-center gap-1 rounded focus-visible:ring-2 focus-visible:outline-none"
										tabIndex={0}
									>
										· <Copy className="size-3" aria-hidden />{" "}
										{props.cardInfo.usageCount}
									</span>
								</TooltipTrigger>
								<TooltipContent>
									Copied {props.cardInfo.usageCount}{" "}
									{props.cardInfo.usageCount === 1 ? "time" : "times"}
								</TooltipContent>
							</Tooltip>
						)}
					</div>
				)}
				{editMode ? (
					<EditButtons
						deletePost={() => deletePost()}
						handleEdit={(b) => handleEdit(b)}
						handleCancel={() => handleCancelEditMode()}
						ghInfo={{
							name: props.cardInfo.name!,
							description: props.cardInfo.description!,
							tags: props.cardInfo.tags ?? [],
						}}
					/>
				) : (
					<NormalButtons
						bucketId={props.cardInfo.bucketUrl}
						postId={props.cardInfo._id}
						setEditMode={handleEnterEditMode}
						openSharedDialog={openSharedDialog}
						setOpenSharedDialog={setOpenSharedDialog}
						handleShare={handleShare}
					/>
				)}
			</div>
		</div>
	);
}

const GHCard = memo(GHCardInner, areGhCardPropsEqual);

export default GHCard;
