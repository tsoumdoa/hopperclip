import { afterEach, expect, test, vi } from "vitest";
import {
	getNearViewportPoolSizeForTests,
	observeNearViewport,
} from "./use-near-viewport";

type FakeObserverRecord = {
	rootMargin?: string;
	callback: IntersectionObserverCallback;
	observed: Set<Element>;
	disconnect: ReturnType<typeof vi.fn<() => void>>;
	unobserve: ReturnType<typeof vi.fn<(el: Element) => void>>;
	observe: ReturnType<typeof vi.fn<(el: Element) => void>>;
};

function installFakeIntersectionObserver() {
	const instances: FakeObserverRecord[] = [];
	class FakeIntersectionObserver {
		private record: FakeObserverRecord;
		constructor(
			callback: IntersectionObserverCallback,
			options?: IntersectionObserverInit
		) {
			const observed = new Set<Element>();
			this.record = {
				rootMargin: options?.rootMargin,
				callback,
				observed,
				observe: vi.fn((el: Element) => {
					observed.add(el);
				}),
				unobserve: vi.fn((el: Element) => {
					observed.delete(el);
				}),
				disconnect: vi.fn(() => {
					observed.clear();
				}),
			};
			instances.push(this.record);
		}
		observe(el: Element) {
			this.record.observe(el);
		}
		unobserve(el: Element) {
			this.record.unobserve(el);
		}
		disconnect() {
			this.record.disconnect();
		}
	}
	vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
	return instances;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

test("shares one pooled IntersectionObserver per rootMargin and disconnects when empty", () => {
	const instances = installFakeIntersectionObserver();
	const el1 = {} as Element;
	const el2 = {} as Element;
	const onEl1 = vi.fn();
	const onEl2 = vi.fn();

	const stop1 = observeNearViewport(el1, "400px 0px", onEl1);
	const stop2 = observeNearViewport(el2, "400px 0px", onEl2);

	expect(instances).toHaveLength(1);
	expect(instances[0].rootMargin).toBe("400px 0px");
	expect(instances[0].observe).toHaveBeenCalledTimes(2);
	expect(getNearViewportPoolSizeForTests()).toBe(1);

	instances[0].callback(
		[
			{ target: el1, isIntersecting: true } as IntersectionObserverEntry,
			{ target: el2, isIntersecting: false } as IntersectionObserverEntry,
		],
		{} as IntersectionObserver
	);
	expect(onEl1).toHaveBeenCalledWith(true);
	expect(onEl2).toHaveBeenCalledWith(false);

	stop1();
	expect(instances[0].unobserve).toHaveBeenCalledWith(el1);
	expect(instances[0].disconnect).not.toHaveBeenCalled();
	expect(getNearViewportPoolSizeForTests()).toBe(1);

	stop2();
	expect(instances[0].unobserve).toHaveBeenCalledWith(el2);
	expect(instances[0].disconnect).toHaveBeenCalledOnce();
	expect(getNearViewportPoolSizeForTests()).toBe(0);
});

test("falls back to near-viewport=true when IntersectionObserver is unavailable", () => {
	vi.stubGlobal("IntersectionObserver", undefined);
	const onChange = vi.fn();
	const stop = observeNearViewport({} as Element, "400px 0px", onChange);
	expect(onChange).toHaveBeenCalledWith(true);
	stop();
});
