import { type RefObject, useEffect, useState } from "react";

export const DEFAULT_NEAR_VIEWPORT_ROOT_MARGIN = "400px 0px";

type NearViewportListener = (isNear: boolean) => void;

type ObserverPoolEntry = {
	observer: IntersectionObserver;
	listeners: Map<Element, Set<NearViewportListener>>;
};

const observerPool = new Map<string, ObserverPoolEntry>();

function getOrCreatePoolEntry(rootMargin: string): ObserverPoolEntry {
	const existing = observerPool.get(rootMargin);
	if (existing) return existing;

	const listeners = new Map<Element, Set<NearViewportListener>>();
	const observer = new IntersectionObserver(
		(entries) => {
			for (const entry of entries) {
				const elementListeners = listeners.get(entry.target);
				if (!elementListeners) continue;
				for (const listener of Array.from(elementListeners)) {
					listener(entry.isIntersecting);
				}
			}
		},
		{ rootMargin }
	);

	const poolEntry: ObserverPoolEntry = { observer, listeners };
	observerPool.set(rootMargin, poolEntry);
	return poolEntry;
}

/**
 * Observes whether `element` is within `rootMargin` of the viewport using a
 * shared IntersectionObserver per rootMargin. Automatically disconnects the
 * observer once the last target is unobserved.
 */
export function observeNearViewport(
	element: Element,
	rootMargin: string,
	onChange: NearViewportListener
): () => void {
	if (typeof IntersectionObserver === "undefined") {
		onChange(true);
		return () => {};
	}

	const poolEntry = getOrCreatePoolEntry(rootMargin);
	let elementListeners = poolEntry.listeners.get(element);
	if (!elementListeners) {
		elementListeners = new Set();
		poolEntry.listeners.set(element, elementListeners);
		poolEntry.observer.observe(element);
	}
	elementListeners.add(onChange);

	return () => {
		const currentListeners = poolEntry.listeners.get(element);
		if (!currentListeners) return;
		currentListeners.delete(onChange);
		if (currentListeners.size === 0) {
			poolEntry.observer.unobserve(element);
			poolEntry.listeners.delete(element);
		}
		if (poolEntry.listeners.size === 0) {
			poolEntry.observer.disconnect();
			observerPool.delete(rootMargin);
		}
	};
}

export function getNearViewportPoolSizeForTests(): number {
	return observerPool.size;
}

export function useNearViewport(
	ref: RefObject<Element | null>,
	options?: {
		enabled?: boolean;
		rootMargin?: string;
	}
): boolean {
	const enabled = options?.enabled ?? true;
	const rootMargin = options?.rootMargin ?? DEFAULT_NEAR_VIEWPORT_ROOT_MARGIN;
	const [isNear, setIsNear] = useState(() => {
		if (!enabled) return false;
		return (
			typeof window !== "undefined" &&
			typeof IntersectionObserver === "undefined"
		);
	});

	useEffect(() => {
		if (!enabled) {
			setIsNear(false);
			return;
		}
		const element = ref.current;
		if (!element) {
			setIsNear(false);
			return;
		}
		return observeNearViewport(element, rootMargin, setIsNear);
	}, [enabled, ref, rootMargin]);

	return enabled && isNear;
}
