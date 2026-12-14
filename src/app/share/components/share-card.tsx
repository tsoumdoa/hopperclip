import { writeClipboardText } from "../../utils/copy-xml";
import { Show, SignUpButton } from "@clerk/tanstack-react-start";
import { Link } from "@tanstack/react-router";
import {
	ArrowRight,
	Check,
	Clock,
	Copy,
	Link2Off,
	Loader2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { Edge } from "@xyflow/react";
import { GetSharedPost } from "@/types/types";
import { GhFlowView } from "../../components/gh-flow-view";
import type { GHNode } from "../../duckerweb/types/type";
import {
	isWorkerAbortError,
	normalizeGhXmlForClipboardInWorker,
} from "../../lib/gh-flow-worker";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/app/components/page-header";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";

function formatExpiry(dateStr: string) {
	const diffMs = new Date(dateStr).getTime() - Date.now();
	const diffHours = Math.ceil(diffMs / (1000 * 60 * 60));
	if (diffHours < 24) {
		return `${diffHours} hour${diffHours !== 1 ? "s" : ""}`;
	}
	const diffDays = Math.ceil(diffHours / 24);
	return `${diffDays} day${diffDays !== 1 ? "s" : ""}`;
}

export default function GhShareCard(props: {
	sharedPost: GetSharedPost;
	flowNodes: GHNode[];
	flowEdges: Edge[];
	flowLoading: boolean;
	flowError: string | null;
	decodedXml?: string;
}) {
	const [copied, setCopied] = useState(false);
	const [copying, setCopying] = useState(false);
	const copiedTimer = useRef<number | undefined>(undefined);
	const mountedRef = useRef(true);
	const decodedXmlRef = useRef(props.decodedXml);
	decodedXmlRef.current = props.decodedXml;
	const copyControllerRef = useRef<AbortController | null>(null);
	const normalizedCacheRef = useRef<{
		source: string;
		normalized: string;
	} | null>(null);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			window.clearTimeout(copiedTimer.current);
			copyControllerRef.current?.abort();
			copyControllerRef.current = null;
		};
	}, []);

	useEffect(() => {
		copyControllerRef.current?.abort();
		copyControllerRef.current = null;
		setCopying(false);
		if (
			normalizedCacheRef.current &&
			normalizedCacheRef.current.source !== props.decodedXml
		) {
			normalizedCacheRef.current = null;
		}
	}, [props.decodedXml]);

	const handleCopy = async () => {
		const sourceXml = props.decodedXml;
		if (!sourceXml || copying) return;

		copyControllerRef.current?.abort();
		const controller = new AbortController();
		copyControllerRef.current = controller;

		const cached =
			normalizedCacheRef.current?.source === sourceXml
				? normalizedCacheRef.current.normalized
				: null;

		try {
			if (cached !== null) {
				await navigator.clipboard.writeText(cached);
			} else {
				setCopying(true);
				await writeClipboardText(
					normalizeGhXmlForClipboardInWorker(sourceXml, {
						signal: controller.signal,
					}).then((normalized) => {
						if (
							controller.signal.aborted ||
							!mountedRef.current ||
							decodedXmlRef.current !== sourceXml
						)
							throw new DOMException("Copy cancelled", "AbortError");
						normalizedCacheRef.current = { source: sourceXml, normalized };
						return normalized;
					})
				);
			}

			if (!mountedRef.current || decodedXmlRef.current !== sourceXml) return;

			toast.success("Copied — paste into Grasshopper with Ctrl+V");
			setCopied(true);
			window.clearTimeout(copiedTimer.current);
			copiedTimer.current = window.setTimeout(() => setCopied(false), 2000);
		} catch (error) {
			if (
				!mountedRef.current ||
				decodedXmlRef.current !== sourceXml ||
				isWorkerAbortError(error)
			) {
				return;
			}
			toast.error("Failed to copy GhXml", {
				action: {
					label: "Retry",
					onClick: () => {
						void handleCopy();
					},
				},
			});
		} finally {
			if (copyControllerRef.current === controller) {
				copyControllerRef.current = null;
			}
			if (mountedRef.current) {
				setCopying(false);
			}
		}
	};

	if (!props.sharedPost) {
		return (
			<div className="bg-card flex w-full max-w-md flex-col items-center gap-3 rounded-2xl border border-white/[0.08] px-6 py-12 text-center">
				<div className="flex size-12 items-center justify-center rounded-full border border-white/10 bg-white/[0.03]">
					<Link2Off className="size-5 text-neutral-400" aria-hidden />
				</div>
				<h1 className="text-xl font-semibold">This link has expired</h1>
				<p className="text-sm text-neutral-400">
					Share links last up to 7 days, and can be revoked by their owner. Ask
					for a fresh link.
				</p>
				<div className="mt-3 flex flex-wrap items-center justify-center gap-2">
					<Button asChild>
						<Link to="/">Go to Hopper Clip</Link>
					</Button>
					<Button asChild variant="outline">
						<Link to="/duckerweb">Open DuckerWeb</Link>
					</Button>
				</div>
			</div>
		);
	}

	const { post, expiryDate } = props.sharedPost;
	const tags = post.tags ?? [];
	const copyDisabled = !props.decodedXml || copying;
	const copyPending = (!props.decodedXml && props.flowLoading) || copying;
	const CopyIcon = copyPending ? Loader2 : copied ? Check : Copy;

	return (
		<div className="flex w-full flex-col pb-6">
			<PageHeader
				title={post.name}
				description={
					<>
						{post.description && (
							<p className="max-w-2xl text-neutral-400">{post.description}</p>
						)}
						<div className="mt-2 flex flex-wrap items-center gap-2">
							{tags.map((tag) => (
								<span
									key={tag}
									className="inline-flex h-6 items-center rounded-md bg-white/[0.05] px-2 text-xs font-medium text-neutral-300 ring-1 ring-white/10 ring-inset"
								>
									{tag}
								</span>
							))}
							<span className="inline-flex items-center gap-1.5 text-xs">
								<span className="font-medium text-green-300/80">
									Shared snippet
								</span>
								<span aria-hidden>·</span>
								<Clock className="size-3.5" aria-hidden />
								Link expires in {formatExpiry(expiryDate)}
							</span>
						</div>
					</>
				}
				actions={
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								type="button"
								onClick={() => void handleCopy()}
								disabled={copyDisabled}
								className={cn(copied && "bg-green-300/15 text-green-300")}
							>
								<CopyIcon
									className={cn("size-4", copyPending && "animate-spin")}
									aria-hidden
								/>
								{copied ? "Copied" : "Copy GhXml"}
							</Button>
						</TooltipTrigger>
						<TooltipContent side="bottom">
							Then paste into Grasshopper with Ctrl+V
						</TooltipContent>
					</Tooltip>
				}
			/>

			<div className="h-[65vh] min-h-96 overflow-hidden rounded-xl border border-white/[0.08]">
				<GhFlowView
					nodes={props.flowNodes}
					edges={props.flowEdges}
					loading={props.flowLoading}
					errorMessage={props.flowError ?? undefined}
				/>
			</div>

			<Show when="signed-out">
				<div className="bg-card mt-4 flex flex-col items-start justify-between gap-4 rounded-xl border border-white/[0.08] px-5 py-4 sm:flex-row sm:items-center">
					<div>
						<p className="font-medium text-neutral-100">
							Keep your own Grasshopper snippets
						</p>
						<p className="text-sm text-neutral-500">
							Save, tag, and share definitions like this one.
						</p>
					</div>
					<SignUpButton mode="modal">
						<Button
							type="button"
							className="bg-white text-black hover:bg-neutral-200"
						>
							Get started
							<ArrowRight className="size-4" aria-hidden />
						</Button>
					</SignUpButton>
				</div>
			</Show>
		</div>
	);
}
