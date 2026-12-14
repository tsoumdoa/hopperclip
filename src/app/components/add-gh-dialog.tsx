import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import type { AddGhDialogProps } from "@/types/gh-card";
import type { Edge } from "@xyflow/react";
import { useMutation, useQuery } from "convex/react";
import type { ParsedGrasshopper } from "parser/src/types";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api as convex } from "../../../convex/_generated/api";
import type { GHNode } from "../duckerweb/types/type";
import { useDropZone } from "../hooks/use-drop-zone";
import { useNativeGhXmlPaste } from "../hooks/use-native-gh-xml-paste";
import { useSavePreview } from "../hooks/use-save-preview";
import { useValidateNameDescriptionAndTags } from "../hooks/use-validate-name-and-description";
import {
	compressGhXmlInWorker,
	computeFlowData,
	isWorkerAbortError,
	parseGhXmlInWorker,
} from "../lib/gh-flow-worker";
import { UploadError, uploadCompressedXml } from "../utils/upload";
import AddGhTagDisplay, { AvailableGhTagDisplay } from "./add-gh-tag-display";
import { DropOverlay } from "./drop-overlay";
import {
	GhCardXmlPaste,
	shouldAutoFillGhCardName,
	useXmlPasteHandler,
} from "./gh-card-xml-paste";
import { GhFlowView } from "./gh-flow-view";

type AddDialogTab = "details" | "flow";

type CachedFlowPreview = {
	xml: string;
	nodes: GHNode[];
	edges: Edge[];
	parsed?: ParsedGrasshopper;
};

export function AddGhDialog(props: AddGhDialogProps) {
	const userTags = useQuery(convex.ghCard.getUserTags, {});
	const savePreview = useSavePreview();
	const addGhCard = useMutation(convex.ghCard.addPost);
	const [addError, setAddError] = useState("");
	const [xmlData, setXmlData] = useState<string>();
	const [isValidXml, setIsValidXml] = useState(false);
	const [activeTab, setActiveTab] = useState<AddDialogTab>("details");
	const [flowPreview, setFlowPreview] = useState<CachedFlowPreview | null>(
		null
	);
	const flowPreviewRef = useRef<CachedFlowPreview | null>(null);
	flowPreviewRef.current = flowPreview;
	const [flowLoading, setFlowLoading] = useState(false);
	const [flowError, setFlowError] = useState<string | null>(null);
	const autoFilledNameRef = useRef<string | null>(null);
	const currentNameRef = useRef("");
	const {
		name,
		setName,
		description,
		setDescription,
		isValid,
		tag,
		tags,
		setTag,
		setTags,
		handleAddTag,
		deleteTag,
		onTagValueChange,
		availableTags,
	} = useValidateNameDescriptionAndTags(setAddError, userTags ?? []);

	const autoFillName = (candidate: string) => {
		if (
			candidate.length > 0 &&
			shouldAutoFillGhCardName(
				currentNameRef.current,
				autoFilledNameRef.current
			)
		) {
			currentNameRef.current = candidate;
			setName(candidate);
			autoFilledNameRef.current = candidate;
		}
	};

	const handleNameChange = (value: string) => {
		currentNameRef.current = value;
		autoFilledNameRef.current = null;
		setName(value);
	};

	const {
		handlePasteFromClipboard,
		handlePastedText,
		handleFileSelected,
		invalidatePendingImport,
	} = useXmlPasteHandler(setXmlData, setIsValidXml, setAddError, {
		onScriptNickName: autoFillName,
		onFilePicked: autoFillName,
	});
	useNativeGhXmlPaste({
		enabled: props.open && !props.adding,
		onPasteText: handlePastedText,
		allowValidGhXmlInEditable: true,
	});

	const { isDragging, dragHandlers } = useDropZone(
		handleFileSelected,
		props.open
	);

	const consumedInitialFileRef = useRef<File | null>(null);
	const consumedInitialXmlRef = useRef<string | null>(null);

	useEffect(() => {
		if (!props.open) {
			consumedInitialFileRef.current = null;
			consumedInitialXmlRef.current = null;
			setActiveTab("details");
			setFlowPreview(null);
			setFlowLoading(false);
			setFlowError(null);
			currentNameRef.current = "";
			autoFilledNameRef.current = null;
			setName("");
		}
	}, [props.open, setName]);

	useEffect(() => {
		if (!props.open || !xmlData || !isValidXml) {
			setFlowPreview(null);
			setFlowLoading(false);
			setFlowError(null);
			if (!isValidXml && activeTab === "flow") {
				setActiveTab("details");
			}
			return;
		}

		const cached = flowPreviewRef.current;
		if (cached && cached.xml !== xmlData) {
			setFlowPreview(null);
			setFlowError(null);
		}

		if (activeTab !== "flow") {
			setFlowLoading(false);
			return;
		}

		if (cached?.xml === xmlData) {
			setFlowLoading(false);
			setFlowError(null);
			return;
		}

		let cancelled = false;
		const controller = new AbortController();
		setFlowLoading(true);
		setFlowError(null);

		void computeFlowData(xmlData, {
			includeParsed: true,
			signal: controller.signal,
		})
			.then((result) => {
				if (cancelled) return;
				setFlowPreview({
					xml: xmlData,
					nodes: result.nodes,
					edges: result.edges,
					parsed: result.parsed,
				});
			})
			.catch((error) => {
				if (cancelled || isWorkerAbortError(error)) return;
				setFlowPreview(null);
				setFlowError(
					error instanceof Error
						? error.message
						: "Failed to generate flow preview"
				);
			})
			.finally(() => {
				if (!cancelled) {
					setFlowLoading(false);
				}
			});

		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [props.open, activeTab, xmlData, isValidXml]);

	useEffect(() => {
		if (!props.open || !props.initialFile) return;
		if (consumedInitialFileRef.current === props.initialFile) return;

		consumedInitialFileRef.current = props.initialFile;
		void handleFileSelected(props.initialFile);
		props.onInitialFileConsumed?.();
	}, [
		props.open,
		props.initialFile,
		props.onInitialFileConsumed,
		handleFileSelected,
	]);

	useEffect(() => {
		if (!props.open || props.initialXml == null) return;
		if (consumedInitialXmlRef.current === props.initialXml) return;

		consumedInitialXmlRef.current = props.initialXml;
		handlePastedText(props.initialXml);
		props.onInitialXmlConsumed?.();
	}, [
		props.open,
		props.initialXml,
		props.onInitialXmlConsumed,
		handlePastedText,
	]);

	const handleClearPastedXml = () => {
		if (
			autoFilledNameRef.current !== null &&
			name === autoFilledNameRef.current
		) {
			currentNameRef.current = "";
			setName("");
		}
		autoFilledNameRef.current = null;
		setIsValidXml(false);
		setFlowPreview(null);
		setFlowError(null);
		setActiveTab("details");
	};

	const handleSubmit = async () => {
		if (isValidXml && isValid && xmlData) {
			const submittedXml = xmlData;
			const submittedName = name;
			const preParsed =
				flowPreview?.xml === submittedXml ? flowPreview.parsed : undefined;

			setAddError("");
			props.setAdding(true);
			try {
				const ghXmlZipped = await compressGhXmlInWorker(submittedXml);
				const storageKey = await uploadCompressedXml(ghXmlZipped);

				const postId = await addGhCard({
					name: submittedName,
					description: description,
					tags: tags,
					uid: storageKey,
				});

				// New storage key: no preview can exist yet. Reuse the worker parse
				// when available, or parse off the main thread so closing stays smooth.
				if (preParsed) {
					savePreview(storageKey, preParsed, false);
				} else {
					void parseGhXmlInWorker(submittedXml)
						.then((parsed) => savePreview(storageKey, parsed, false))
						.catch(() => {});
				}
				props.onCardAdded?.(postId);
				props.setAdding(false);
				props.setOpen(false);

				setXmlData(undefined);
				setIsValidXml(false);
				setFlowPreview(null);
				setFlowError(null);
				setTags([]);
				setName("");
				currentNameRef.current = "";
				setDescription("");
				autoFilledNameRef.current = null;
				toast.success(`"${submittedName}" added to your library`);
			} catch (error) {
				setAddError(
					error instanceof UploadError
						? error.message
						: "Failed to add card. Please try again."
				);
				props.setAdding(false);
			}
		}
	};

	const hasValues = name || description || tags.length > 0 || xmlData;

	const handleEscapeKeyDown = (e: Event) => {
		if (hasValues) {
			e.preventDefault();
		} else {
			invalidatePendingImport();
			props.setOpen(false);
		}
	};

	const handleCancel = () => {
		invalidatePendingImport();
		setName("");
		currentNameRef.current = "";
		setDescription("");
		setAddError("");
		setTags([]);
		setTag("");
		setXmlData(undefined);
		setIsValidXml(false);
		setFlowPreview(null);
		setFlowError(null);
		autoFilledNameRef.current = null;
		props.setOpen(false);
	};

	const activeFlowPreview =
		flowPreview && flowPreview.xml === xmlData ? flowPreview : null;

	return (
		<AlertDialog open={props.open}>
			<AlertDialogContent
				className="flex h-[min(44rem,calc(100dvh-2rem))] flex-col overflow-hidden sm:max-w-xl"
				onEscapeKeyDown={handleEscapeKeyDown}
				{...dragHandlers}
			>
				{isDragging && <DropOverlay className="rounded-lg" />}
				<AlertDialogHeader className="shrink-0">
					<AlertDialogTitle className="text-lg">
						{props.adding && addError.length === 0 ? "Adding…" : "New card"}
					</AlertDialogTitle>
				</AlertDialogHeader>

				<Tabs
					value={activeTab}
					onValueChange={(value) => setActiveTab(value as AddDialogTab)}
					className="min-h-0 flex-1 gap-4 overflow-hidden"
				>
					<TabsList aria-label="Add card views" className="shrink-0">
						<TabsTrigger value="details">Details</TabsTrigger>
						<TabsTrigger value="flow" disabled={!isValidXml}>
							Preview graph
						</TabsTrigger>
					</TabsList>

					<TabsContent
						value="details"
						className="mt-0 min-h-0 overflow-y-auto p-1 text-left"
					>
						<div className="flex flex-col gap-4">
							<GhCardXmlPaste
								xmlData={xmlData}
								setXmlData={setXmlData}
								isValidXml={isValidXml}
								xmlError={addError}
								setXmlError={setAddError}
								handlePasteFromClipboard={handlePasteFromClipboard}
								handleFileSelected={handleFileSelected}
								onClearPastedXml={handleClearPastedXml}
								pasteShortcutEnabled
							/>
							<label className="flex flex-col gap-1.5">
								<span className="flex items-baseline justify-between text-xs">
									<span className="font-medium text-neutral-400">Name</span>
									<span className="text-neutral-600 tabular-nums">
										{name.length || 0}/30
									</span>
								</span>
								<Input
									type="text"
									name="name"
									placeholder="NameOfGhCardInPascalCase"
									className="font-semibold"
									maxLength={30}
									value={name}
									onChange={(e) => handleNameChange(e.target.value)}
									disabled={props.adding}
									autoComplete="off"
								/>
							</label>
							<label className="flex flex-col gap-1.5">
								<span className="flex items-baseline justify-between text-xs">
									<span className="font-medium text-neutral-400">
										Description
									</span>
									<span className="text-neutral-600 tabular-nums">
										{description.length || 0}/150
									</span>
								</span>
								<Textarea
									name="description"
									placeholder="What does this definition do?"
									maxLength={150}
									value={description}
									onChange={(e) => setDescription(e.target.value)}
									disabled={props.adding}
									autoComplete="off"
								/>
							</label>
							<div className="flex flex-col gap-2">
								<span className="text-xs font-medium text-neutral-400">
									Tags
								</span>
								{tags.length > 0 && (
									<div className="flex flex-wrap items-center gap-1.5">
										{tags.map((tag, i) => (
											<AddGhTagDisplay
												key={`tag-${i}-${tag}`}
												tag={tag}
												handleDeleteTag={deleteTag}
											/>
										))}
									</div>
								)}
								<div className="flex w-full max-w-xs items-center gap-2">
									<Input
										type="text"
										name="tag"
										placeholder="Add a tag"
										maxLength={20}
										onChange={(e) => {
											onTagValueChange(e.target.value);
										}}
										autoComplete="off"
										disabled={props.adding}
										value={tag}
										onKeyDown={(e) => {
											if (e.key === "Enter" && tag.length > 0) {
												handleAddTag(tag);
											}
										}}
									/>
									<Button
										type="submit"
										variant="secondary"
										onClick={() => handleAddTag(tag)}
									>
										Add
									</Button>
								</div>
								{availableTags.length > 0 && (
									<div className="flex flex-wrap items-center gap-1.5">
										{availableTags.map((tag, i) => (
											<AvailableGhTagDisplay
												key={`availableTag-${i}-${tag}`}
												tag={tag}
												handleAddTag={handleAddTag}
											/>
										))}
									</div>
								)}
							</div>
						</div>
					</TabsContent>

					<TabsContent
						value="flow"
						className="mt-0 min-h-0 overflow-hidden rounded-lg border border-white/[0.06]"
					>
						<GhFlowView
							nodes={activeFlowPreview?.nodes ?? []}
							edges={activeFlowPreview?.edges ?? []}
							loading={flowLoading}
							errorMessage={flowError ?? undefined}
							emptyMessage={
								xmlData && isValidXml
									? "This script does not contain any flow data."
									: "Import valid Grasshopper XML to preview its flow."
							}
						/>
					</TabsContent>
				</Tabs>
				<AlertDialogFooter className="shrink-0">
					<AlertDialogCancel
						disabled={props.adding}
						onClick={() => handleCancel()}
					>
						Cancel
					</AlertDialogCancel>
					<AlertDialogAction
						onClick={() => void handleSubmit()}
						disabled={
							!isValid || props.adding || !isValidXml || xmlData === undefined
						}
					>
						{props.adding ? "Adding…" : "Add to library"}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
