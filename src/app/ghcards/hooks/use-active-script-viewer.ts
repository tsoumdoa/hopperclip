import { useCallback, useEffect, useRef, useState } from "react";
import type { Id } from "@convex/_generated/dataModel";

export type ActiveScriptViewerRequest = {
	postId: Id<"post">;
	bucketKey: string;
	title: string;
	hasCurrentPreview?: boolean;
	triggerElement?: HTMLElement | null;
};

export type ActiveScriptViewerState = {
	postId: Id<"post">;
	bucketKey: string;
	title: string;
	hasCurrentPreview?: boolean;
};

export function activeScriptViewerKey(
	viewer: Pick<ActiveScriptViewerState, "postId" | "bucketKey">
): string {
	return `${viewer.postId}:${viewer.bucketKey}`;
}

export function restoreViewerFocus(
	target: HTMLElement | null,
	postId: string | null,
	doc: Pick<Document, "querySelectorAll"> | undefined = typeof document !==
	"undefined"
		? document
		: undefined
): boolean {
	if (target && target.isConnected) {
		target.focus();
		return true;
	}
	if (postId && doc) {
		const fallback = Array.from(
			doc.querySelectorAll<HTMLElement>("[data-card-id]")
		).find((element) => element.getAttribute("data-card-id") === postId);
		if (fallback) {
			fallback.focus();
			return true;
		}
	}
	return false;
}

export function useActiveScriptViewer() {
	const [activeViewer, setActiveViewer] =
		useState<ActiveScriptViewerState | null>(null);
	const returnFocusRef = useRef<HTMLElement | null>(null);
	const lastPostIdRef = useRef<string | null>(null);
	const wasOpenRef = useRef(false);

	const openViewer = useCallback((request: ActiveScriptViewerRequest) => {
		const fallbackActive =
			typeof document !== "undefined" &&
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		returnFocusRef.current = request.triggerElement ?? fallbackActive;
		lastPostIdRef.current = request.postId;
		setActiveViewer({
			postId: request.postId,
			bucketKey: request.bucketKey,
			title: request.title,
			hasCurrentPreview: request.hasCurrentPreview,
		});
	}, []);

	const closeViewer = useCallback(() => {
		setActiveViewer(null);
	}, []);

	useEffect(() => {
		const isOpen = activeViewer !== null;
		if (wasOpenRef.current && !isOpen) {
			const target = returnFocusRef.current;
			const postId = lastPostIdRef.current;
			returnFocusRef.current = null;
			lastPostIdRef.current = null;
			restoreViewerFocus(target, postId);
		}
		wasOpenRef.current = isOpen;
	}, [activeViewer]);

	return {
		activeViewer,
		openViewer,
		closeViewer,
	};
}
