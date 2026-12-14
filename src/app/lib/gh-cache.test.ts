import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GhClipboardNormalizationCache } from "./gh-clipboard-cache";
import {
	GH_CACHE_DATABASE,
	GH_CACHE_DB_VERSION,
	GH_CACHE_MAX_AGE,
	GhPayloadCache,
} from "./gh-payload-cache";
import { GhXmlClient, type GhDownload } from "./gh-xml-client";
import { compress } from "../utils/gzip";
import { normalizeGhXmlForClipboard } from "../utils/gh-xml";

const scope = JSON.stringify(["deployment", "alice"]);
const target = { postId: "card", bucketKey: "file-v1" };
const xml = "<Archive>test snippet</Archive>";
const bytes = () => new TextEncoder().encode(xml).buffer;

function fixture(budget = 25 * 1024 * 1024) {
	const factory = new IDBFactory();
	let now = Date.now();
	const makeCache = () =>
		new GhPayloadCache(
			() => factory,
			budget,
			() => now
		);
	const cache = makeCache();
	return {
		factory,
		cache,
		makeCache,
		advance: (ms: number) => {
			now += ms;
		},
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

async function lease(cache: GhPayloadCache) {
	const value = await cache.lease(scope);
	if (!value) throw new Error("Missing test cache lease");
	return value;
}

function reader(
	cache: GhPayloadCache,
	normalizeClipboard?: (xml: string) => string | Promise<string>
) {
	const descriptor: GhDownload = {
		...target,
		userId: "alice",
		downloadUrl: "https://storage.invalid/file",
	};
	const resolve = vi.fn(async () => descriptor as GhDownload | null);
	const download = vi.fn<typeof fetch>(async () => new Response(compress(xml)));
	const client = new GhXmlClient(
		"deployment",
		resolve,
		cache,
		download,
		normalizeClipboard
	);
	client.setUser("alice");
	return { client, resolve, download, descriptor };
}

async function waitForStored(cache: GhPayloadCache) {
	await vi.waitFor(async () => {
		expect(
			await cache.read(await lease(cache), target.postId, target.bucketKey)
		).not.toBeNull();
	});
}

beforeEach(() => vi.stubGlobal("IDBKeyRange", IDBKeyRange));
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("bounded persistent snippet cache", () => {
	test("keeps more than ten small files and reopens them from a new connection", async () => {
		const { cache, makeCache } = fixture(64 * 1024);
		await cache.activate(scope);
		const token = await lease(cache);
		for (let i = 0; i < 30; i++)
			expect(
				await cache.write(token, `card-${i}`, "key", bytes(), "hash")
			).toBe(true);
		cache.close();
		const reopened = makeCache();
		await reopened.activate(scope);
		for (let i = 0; i < 30; i++)
			expect(
				await reopened.read(await lease(reopened), `card-${i}`, "key")
			).not.toBeNull();
		reopened.close();
	});

	test("evicts by bytes and recency, and an oversized file does not empty the cache", async () => {
		const { cache, advance } = fixture(5500);
		await cache.activate(scope);
		const token = await lease(cache);
		const payload = new ArrayBuffer(1000);
		await cache.write(token, "a", "key", payload, "hash");
		advance(1);
		await cache.write(token, "b", "key", payload, "hash");
		advance(1);
		await cache.read(token, "a", "key");
		advance(1);
		await cache.write(token, "c", "key", payload, "hash");
		expect(await cache.read(token, "a", "key")).not.toBeNull();
		expect(await cache.read(token, "b", "key")).toBeNull();
		expect(await cache.read(token, "c", "key")).not.toBeNull();
		expect(
			await cache.write(token, "huge", "key", new ArrayBuffer(6000), "hash")
		).toBe(false);
		expect(await cache.read(token, "a", "key")).not.toBeNull();
		cache.close();
	});

	test("reads and duplicate writes cannot extend the seven-day expiry", async () => {
		const { cache, advance } = fixture();
		await cache.activate(scope);
		const token = await lease(cache);
		await cache.write(token, "card", "key", bytes(), "hash");
		advance(GH_CACHE_MAX_AGE - 1);
		expect(await cache.read(token, "card", "key")).not.toBeNull();
		await cache.write(token, "card", "key", bytes(), "hash");
		advance(1);
		expect(await cache.read(token, "card", "key")).toBeNull();
		cache.close();
	});

	test("expiry during a duplicate write frees space for the next file", async () => {
		const { cache, advance } = fixture(5500);
		await cache.activate(scope);
		const token = await lease(cache);
		const payload = new ArrayBuffer(1000);
		await cache.write(token, "a", "key", payload, "hash");
		advance(1);
		await cache.write(token, "b", "key", payload, "hash");
		advance(GH_CACHE_MAX_AGE - 1);
		await cache.write(token, "b", "key", payload, "hash");
		await cache.write(token, "c", "key", payload, "hash");
		expect(await cache.read(token, "a", "key")).toBeNull();
		expect(await cache.read(token, "b", "key")).not.toBeNull();
		expect(await cache.read(token, "c", "key")).not.toBeNull();
		cache.close();
	});

	test("transactions fence late writes across tabs, clears, and account switches", async () => {
		const { cache, makeCache } = fixture();
		const otherTab = makeCache();
		await cache.activate(scope);
		const stale = await lease(cache);
		await cache.write(stale, "card", "old", bytes(), "hash");
		await otherTab.invalidate(scope);
		expect(await cache.write(stale, "card", "old", bytes(), "hash")).toBe(
			false
		);
		expect(await cache.read(await lease(cache), "card", "old")).toBeNull();
		const beforeSwitch = await lease(cache);
		await otherTab.activate("bob");
		expect(await cache.lease(scope)).toBeNull();
		expect(
			await cache.write(beforeSwitch, "card", "old", bytes(), "hash")
		).toBe(false);
		await otherTab.activate(scope);
		expect(
			await cache.write(beforeSwitch, "card", "old", bytes(), "hash")
		).toBe(false);
		cache.close();
		otherTab.close();
	});

	test("concurrent writes obey the shared byte budget and replacement removes the old key", async () => {
		const { cache, makeCache } = fixture(5500);
		await cache.activate(scope);
		const token = await lease(cache);
		const otherTab = makeCache();
		await Promise.all(
			Array.from({ length: 12 }, (_, i) =>
				(i % 2 ? cache : otherTab).write(
					token,
					`card-${i}`,
					"key",
					new ArrayBuffer(1000),
					"hash"
				)
			)
		);
		const kept = await Promise.all(
			Array.from({ length: 12 }, (_, i) =>
				cache.read(token, `card-${i}`, "key")
			)
		);
		expect(kept.filter(Boolean)).toHaveLength(2);
		await cache.write(token, "replacement", "old", bytes(), "hash");
		await otherTab.write(token, "replacement", "new", bytes(), "hash");
		expect(await cache.read(token, "replacement", "old")).toBeNull();
		expect(await cache.read(token, "replacement", "new")).not.toBeNull();
		cache.close();
		otherTab.close();
	});
});

describe("verified cache reads", () => {
	test("cancels oversized download streams before reading the full body", async () => {
		const { cache } = fixture();
		const { client, download } = reader(cache);
		const chunk = new Uint8Array(1024 * 1024);
		const cancel = vi.fn();
		const pull = vi.fn((controller: ReadableStreamDefaultController) => {
			controller.enqueue(chunk);
			// The response would eventually end even if the byte limit failed.
			if (pull.mock.calls.length === 30) controller.close();
		});
		download.mockResolvedValueOnce(
			new Response(new ReadableStream({ pull, cancel }))
		);

		await expect(client.read(target)).rejects.toThrow("GhXml is too large");
		expect(cancel).toHaveBeenCalledOnce();
		expect(pull.mock.calls.length).toBeLessThan(30);
		cache.close();
	});

	test("the default browser transport preserves the fetch receiver on a cold read", async () => {
		const { cache } = fixture();
		const nativeFetch = vi.fn<typeof fetch>(async function (this: unknown) {
			if (this !== globalThis)
				throw new TypeError(
					"'fetch' called on an object that does not implement interface Window."
				);
			return new Response(compress(xml));
		});
		vi.stubGlobal("fetch", nativeFetch);
		const client = new GhXmlClient(
			"deployment",
			async () => ({
				...target,
				userId: "alice",
				downloadUrl: "https://storage.invalid/file",
			}),
			cache
		);
		client.setUser("alice");
		expect(
			await Promise.all([client.read(target), client.read(target)])
		).toEqual([xml, xml]);
		await waitForStored(cache);
		expect(await client.read(target)).toBe(xml);
		expect(nativeFetch).toHaveBeenCalledTimes(1);
		cache.close();
	});

	test("Copy and preview share a download; a reload still verifies online before reusing bytes", async () => {
		const { cache, makeCache } = fixture();
		const { client, resolve, download } = reader(cache);
		expect(
			await Promise.all([client.read(target), client.read(target)])
		).toEqual([xml, xml]);
		expect(download).toHaveBeenCalledTimes(1);
		expect(resolve).toHaveBeenCalledTimes(1);
		await waitForStored(cache);
		cache.close();
		const reloadedCache = makeCache();
		const reloaded = reader(reloadedCache);
		expect(await reloaded.client.read(target)).toBe(xml);
		expect(reloaded.resolve).toHaveBeenCalledTimes(1);
		expect(reloaded.download).not.toHaveBeenCalled();
		reloaded.resolve.mockRejectedValueOnce(new Error("Not authenticated"));
		await expect(reloaded.client.read(target)).rejects.toThrow(
			"Not authenticated"
		);
		expect(reloaded.download).not.toHaveBeenCalled();
		reloadedCache.close();
	});

	test("replacement and deletion cannot serve the previous cached file", async () => {
		const { cache } = fixture();
		const { client, resolve, descriptor, download } = reader(cache);
		await client.read(target);
		await waitForStored(cache);
		resolve.mockResolvedValueOnce({ ...descriptor, bucketKey: "file-v2" });
		await expect(client.read(target)).rejects.toThrow("changed");
		resolve.mockResolvedValueOnce(null);
		await expect(client.read(target)).rejects.toThrow("no longer available");
		expect(download).toHaveBeenCalledTimes(1);
		await vi.waitFor(async () =>
			expect(
				await cache.read(await lease(cache), target.postId, target.bucketKey)
			).toBeNull()
		);
		cache.close();
	});

	test.each(["clear", "replace", "signout"])(
		"a late download cannot finish after %s",
		async (operation) => {
			const { cache } = fixture();
			const { client, download } = reader(cache);
			const pending = deferred<Response>();
			download.mockImplementationOnce(() => pending.promise);
			const result = client.read(target);
			const rejected = expect(result).rejects.toMatchObject({
				name: "AbortError",
			});
			await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1));
			if (operation === "clear") await client.clear();
			if (operation === "replace") client.invalidate(target.postId);
			if (operation === "signout") client.setUser(null);
			pending.resolve(new Response(bytes()));
			await rejected;
			if (operation !== "signout")
				expect(
					await cache.read(await lease(cache), target.postId, target.bucketKey)
				).toBeNull();
			cache.close();
		}
	);

	test("a delayed cross-tab signout cancels pending work without overriding reauthentication", async () => {
		let deliver!: (data: unknown) => void;
		vi.stubGlobal(
			"BroadcastChannel",
			class {
				onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
				constructor() {
					deliver = (data) =>
						this.onmessage?.({ data } as MessageEvent<unknown>);
				}
				postMessage() {}
				close() {}
			}
		);
		const { cache } = fixture();
		const { client, resolve, download } = reader(cache);
		const disconnect = client.connect();
		client.setUser(null);
		client.setUser("alice");
		const pending = deferred<Response>();
		download.mockImplementationOnce(() => pending.promise);
		const cancelled = expect(
			client.read(target, "alice")
		).rejects.toMatchObject({ name: "AbortError" });
		await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1));
		deliver({ type: "signout", scope });
		pending.resolve(new Response(bytes()));
		await cancelled;
		expect(await client.read(target, "alice")).toBe(xml);
		expect(resolve).toHaveBeenCalledTimes(2);
		await waitForStored(cache);
		resolve.mockRejectedValueOnce(new Error("Not authenticated"));
		await expect(client.read(target, "alice")).rejects.toThrow(
			"Not authenticated"
		);
		disconnect();
	});

	test("an account switch during authorization cannot release the previous user's data", async () => {
		const { cache } = fixture();
		const { client, resolve, descriptor, download } = reader(cache);
		const pending = deferred<GhDownload | null>();
		resolve.mockImplementationOnce(() => pending.promise);
		const result = client.read(target);
		const rejected = expect(result).rejects.toMatchObject({
			name: "AbortError",
		});
		client.setUser("bob");
		pending.resolve(descriptor);
		await rejected;
		expect(download).not.toHaveBeenCalled();
		await expect(client.read(target)).rejects.toThrow("no longer available");
		cache.close();
	});

	test("unavailable and stalled storage fall back to the authorized download", async () => {
		const denied = new GhPayloadCache(() => {
			throw new DOMException("Denied", "SecurityError");
		});
		const first = reader(denied);
		expect(await first.client.read(target)).toBe(xml);

		const { cache } = fixture();
		const second = reader(cache);
		// Warm the cache first so the stalled peek truly exercises fallback on a warm entry.
		expect(await second.client.read(target)).toBe(xml);
		await waitForStored(cache);
		expect(second.download).toHaveBeenCalledTimes(1);

		vi.spyOn(cache, "peek").mockImplementationOnce(() => new Promise(() => {}));
		expect(await second.client.read(target)).toBe(xml);
		expect(second.download).toHaveBeenCalledTimes(2);
		cache.close();
	});

	test("corruption recovery cannot repopulate a cache cleared by another tab", async () => {
		const { cache, makeCache } = fixture();
		await cache.activate(scope);
		await cache.write(
			await lease(cache),
			target.postId,
			target.bucketKey,
			bytes(),
			"invalid-checksum"
		);
		const { client } = reader(cache);
		const otherCache = makeCache();
		const other = reader(otherCache);
		// Messaging is unavailable. The durable fence must be sufficient on its own.
		const pendingHash = deferred<ArrayBuffer>();
		const hashing = vi
			.spyOn(crypto.subtle, "digest")
			.mockResolvedValue(new ArrayBuffer(32))
			.mockImplementationOnce(() => pendingHash.promise);
		const result = client.read(target);
		await vi.waitFor(() => expect(hashing).toHaveBeenCalledTimes(1));
		await other.client.clear();
		pendingHash.resolve(new ArrayBuffer(32));
		expect(await result).toBe(xml);
		expect(
			await cache.read(await lease(cache), target.postId, target.bucketKey)
		).toBeNull();
		cache.close();
		otherCache.close();
	});

	test("a corrupt persisted payload is evicted and downloaded once", async () => {
		const { cache, factory } = fixture();
		const { client, download } = reader(cache);
		await client.read(target);
		await waitForStored(cache);
		await new Promise<void>((resolve, reject) => {
			const opening = factory.open(GH_CACHE_DATABASE, GH_CACHE_DB_VERSION);
			opening.onerror = () => reject(opening.error);
			opening.onsuccess = () => {
				const db = opening.result;
				const tx = db.transaction("files", "readwrite");
				const store = tx.objectStore("files");
				const get = store.get(
					JSON.stringify([scope, target.postId, target.bucketKey])
				);
				get.onsuccess = () =>
					store.put({
						...get.result,
						payload: new Uint8Array([1, 2, 3]).buffer,
					});
				tx.oncomplete = () => {
					db.close();
					resolve();
				};
				tx.onabort = () => {
					db.close();
					reject(tx.error);
				};
			};
		});
		expect(await client.read(target)).toBe(xml);
		expect(download).toHaveBeenCalledTimes(2);
		await waitForStored(cache);
		expect(await client.read(target)).toBe(xml);
		expect(download).toHaveBeenCalledTimes(2);
		cache.close();
	});
});

describe("warm performance, blob immutability, and race safety", () => {
	test("warm reads and touches never rewrite payload blobs while still updating LRU recency", async () => {
		const { cache, factory, advance } = fixture(5500);
		await cache.activate(scope);
		const token = await lease(cache);
		const payload = new ArrayBuffer(1000);
		await cache.write(token, "a", "key", payload, "hash-a");
		advance(1);
		await cache.write(token, "b", "key", payload, "hash-b");
		advance(1);

		// Intercept IDBObjectStore.put on the live database to count writes per store.
		const putsByStore: Record<string, number> = {};
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const opening = factory.open(GH_CACHE_DATABASE, GH_CACHE_DB_VERSION);
			opening.onerror = () => reject(opening.error);
			opening.onsuccess = () => resolve(opening.result);
		});
		const storeProto = Object.getPrototypeOf(
			db.transaction("files", "readonly").objectStore("files")
		) as IDBObjectStore;
		db.close();
		const originalPut = storeProto.put;
		vi.spyOn(storeProto, "put").mockImplementation(function (
			this: IDBObjectStore,
			...args: Parameters<IDBObjectStore["put"]>
		) {
			putsByStore[this.name] = (putsByStore[this.name] ?? 0) + 1;
			return originalPut.apply(this, args);
		});

		// Direct read updates entries metadata only, never rewriting `files` blob.
		expect(await cache.read(token, "a", "key")).not.toBeNull();
		expect(putsByStore.files ?? 0).toBe(0);
		expect(putsByStore.entries).toBe(1);

		// Readonly peek writes nothing at all.
		advance(1);
		const peeked = await cache.peek(scope, "a", "key");
		expect(peeked?.file).not.toBeNull();
		expect(putsByStore.files ?? 0).toBe(0);
		expect(putsByStore.entries).toBe(1);

		// Fenced touch updates entries metadata only, never rewriting `files` blob.
		expect(await cache.touch(token, "a", "key")).toBe(true);
		expect(putsByStore.files ?? 0).toBe(0);
		expect(putsByStore.entries).toBe(2);

		// Writing "c" evicts "b" (oldest lastUsedAt) and preserves "a" (touched).
		advance(1);
		await cache.write(token, "c", "key", payload, "hash-c");
		expect(putsByStore.files).toBe(1);
		expect(await cache.read(token, "a", "key")).not.toBeNull();
		expect(await cache.read(token, "b", "key")).toBeNull();
		expect(await cache.read(token, "c", "key")).not.toBeNull();
		cache.close();
	});

	test("upgrades a v1 database cleanly, bumps epoch to fence v1 leases, and resets bytes", async () => {
		const { factory, makeCache } = fixture(5500);
		// Seed a v1 schema with stale blob data and non-zero accounted bytes.
		await new Promise<void>((resolve, reject) => {
			const opening = factory.open(GH_CACHE_DATABASE, 1);
			opening.onupgradeneeded = () => {
				const db = opening.result;
				const files = db.createObjectStore("files", { keyPath: "key" });
				files.createIndex("post", ["scope", "postId"]);
				files.createIndex("lastUsedAt", "lastUsedAt");
				files.createIndex("storedAt", "storedAt");
				db.createObjectStore("meta", { keyPath: "id" });
			};
			opening.onerror = () => reject(opening.error);
			opening.onsuccess = () => {
				const db = opening.result;
				const tx = db.transaction(["files", "meta"], "readwrite");
				tx.objectStore("files").put({
					key: JSON.stringify([scope, "legacy", "k1"]),
					scope,
					postId: "legacy",
					bucketKey: "k1",
					storedAt: Date.now(),
					lastUsedAt: Date.now(),
					checksum: "hash",
					accountedBytes: 5000,
					payload: new ArrayBuffer(1000),
				});
				tx.objectStore("meta").put({
					id: "state",
					scope,
					epoch: 3,
					bytes: 5000,
				});
				tx.oncomplete = () => {
					db.close();
					resolve();
				};
				tx.onabort = () => {
					db.close();
					reject(tx.error);
				};
			};
		});

		const upgraded = makeCache();
		// Old v1 lease (epoch 3) is fenced after upgrade bumped epoch to 4.
		expect(
			await upgraded.write(
				{ scope, epoch: 3 },
				"stale",
				"k",
				new ArrayBuffer(1000),
				"hash"
			)
		).toBe(false);

		const currentLease = await lease(upgraded);
		expect(currentLease.epoch).toBe(4);
		expect(await upgraded.read(currentLease, "legacy", "k1")).toBeNull();

		// Full budget (5500) is available because bytes were reset to 0 on upgrade.
		expect(
			await upgraded.write(currentLease, "a", "k", new ArrayBuffer(1000), "h1")
		).toBe(true);
		expect(
			await upgraded.write(currentLease, "b", "k", new ArrayBuffer(1000), "h2")
		).toBe(true);
		expect(await upgraded.read(currentLease, "a", "k")).not.toBeNull();
		expect(await upgraded.read(currentLease, "b", "k")).not.toBeNull();
		upgraded.close();
	});

	test("overlaps only a readonly peek with pending server validation without mutating cache early", async () => {
		const { cache } = fixture();
		const { client, resolve, download, descriptor } = reader(cache);
		expect(await client.read(target)).toBe(xml);
		await waitForStored(cache);
		expect(download).toHaveBeenCalledTimes(1);

		const pendingResolve = deferred<GhDownload | null>();
		resolve.mockImplementationOnce(() => pendingResolve.promise);
		const peekSpy = vi.spyOn(cache, "peek");
		const touchSpy = vi.spyOn(cache, "touch");
		const digestSpy = vi.spyOn(crypto.subtle, "digest");

		const reading = client.read(target);

		// Only the local lookup may run while validation is pending.
		await vi.waitFor(() => {
			expect(peekSpy).toHaveBeenCalledTimes(1);
			expect(digestSpy).not.toHaveBeenCalled();
		});
		// No cache mutation before server validation passes.
		expect(touchSpy).not.toHaveBeenCalled();

		pendingResolve.resolve(descriptor);
		expect(await reading).toBe(xml);
		expect(download).toHaveBeenCalledTimes(1);
		await vi.waitFor(() => expect(touchSpy).toHaveBeenCalledTimes(1));
		cache.close();
	});

	test.each([
		["unauthenticated", "reject", "Not authenticated"],
		["deleted", "null", "no longer available"],
		["wrong-owner", "other-user", "no longer available"],
		["changed-version", "new-key", "changed"],
	] as const)(
		"overlapped warm read still enforces fresh server validation on %s",
		async (_label, mode, expectedError) => {
			const { cache } = fixture();
			const normalize = vi.fn((input: string) => input);
			const { client, resolve, download, descriptor } = reader(
				cache,
				normalize
			);
			expect(await client.read(target)).toBe(xml);
			await waitForStored(cache);

			const pendingResolve = deferred<GhDownload | null>();
			resolve.mockImplementationOnce(() => {
				if (mode === "reject")
					return pendingResolve.promise.then(() => {
						throw new Error("Not authenticated");
					});
				return pendingResolve.promise;
			});
			const touchSpy = vi.spyOn(cache, "touch");
			const peek = vi.spyOn(cache, "peek");
			const reading = client.readForClipboard(target);
			await vi.waitFor(() => expect(peek).toHaveBeenCalledOnce());
			await peek.mock.results[0].value;
			expect(normalize).not.toHaveBeenCalled();
			if (mode === "reject") pendingResolve.resolve(null);
			if (mode === "null") pendingResolve.resolve(null);
			if (mode === "other-user")
				pendingResolve.resolve({ ...descriptor, userId: "bob" });
			if (mode === "new-key")
				pendingResolve.resolve({ ...descriptor, bucketKey: "file-v2" });

			await expect(reading).rejects.toThrow(expectedError);
			expect(touchSpy).not.toHaveBeenCalled();
			expect(download).toHaveBeenCalledTimes(1);

			if (mode === "reject") {
				expect(normalize).not.toHaveBeenCalled();
				expect(await client.readForClipboard(target)).toBe(xml);
				expect(normalize).toHaveBeenCalledTimes(1);
			}
			cache.close();
		}
	);

	test.each(["signout", "switch", "clear", "invalidate"] as const)(
		"overlapped warm read cancels cleanly on %s even after local payload is ready",
		async (operation) => {
			const { cache } = fixture();
			const { client, resolve, download, descriptor } = reader(cache);
			expect(await client.read(target)).toBe(xml);
			await waitForStored(cache);

			const pendingResolve = deferred<GhDownload | null>();
			resolve.mockImplementationOnce(() => pendingResolve.promise);
			const touchSpy = vi.spyOn(cache, "touch");
			const peek = vi.spyOn(cache, "peek");

			const reading = client.read(target);
			const rejected = expect(reading).rejects.toMatchObject({
				name: "AbortError",
			});
			await vi.waitFor(() => expect(peek).toHaveBeenCalledOnce());
			await peek.mock.results[0].value;

			if (operation === "signout") client.setUser(null);
			if (operation === "switch") client.setUser("bob");
			if (operation === "clear") await client.clear();
			if (operation === "invalidate") client.invalidate(target.postId);

			pendingResolve.resolve(descriptor);
			await rejected;
			expect(touchSpy).not.toHaveBeenCalled();
			expect(download).toHaveBeenCalledTimes(1);
			cache.close();
		}
	);

	test("cross-tab clear during overlapped read fences touch without BroadcastChannel", async () => {
		const { cache, makeCache } = fixture();
		const { client, resolve, descriptor, download } = reader(cache);
		expect(await client.read(target)).toBe(xml);
		await waitForStored(cache);

		const otherCache = makeCache();
		const other = reader(otherCache);

		const pendingResolve = deferred<GhDownload | null>();
		resolve.mockImplementationOnce(() => pendingResolve.promise);
		const peek = vi.spyOn(cache, "peek");
		const touchSpy = vi.spyOn(cache, "touch");

		const reading = client.read(target);
		await vi.waitFor(() => expect(peek).toHaveBeenCalledOnce());
		await peek.mock.results[0].value;

		// Another tab clears storage before server validation completes.
		await other.client.clear();

		pendingResolve.resolve(descriptor);
		expect(await reading).toBe(xml);
		await vi.waitFor(() => expect(touchSpy).toHaveBeenCalledTimes(1));
		expect(await touchSpy.mock.results[0]!.value).toBe(false);
		expect(download).toHaveBeenCalledTimes(2);
		expect(
			await cache.read(await lease(cache), target.postId, target.bucketKey)
		).toBeNull();
		cache.close();
		otherCache.close();
	});

	test("expired and orphaned entries discovered during overlapped peek fall back to download", async () => {
		const { cache, factory, advance } = fixture();
		const { client, download } = reader(cache);
		expect(await client.read(target)).toBe(xml);
		await waitForStored(cache);
		expect(download).toHaveBeenCalledTimes(1);

		// Expire the entry; overlapped peek must fall back to network download.
		advance(GH_CACHE_MAX_AGE);
		expect(await client.read(target)).toBe(xml);
		expect(download).toHaveBeenCalledTimes(2);
		await waitForStored(cache);

		// Delete only the blob record to simulate an orphaned metadata entry.
		await new Promise<void>((resolve, reject) => {
			const opening = factory.open(GH_CACHE_DATABASE, GH_CACHE_DB_VERSION);
			opening.onerror = () => reject(opening.error);
			opening.onsuccess = () => {
				const db = opening.result;
				const tx = db.transaction("files", "readwrite");
				tx.objectStore("files").delete(
					JSON.stringify([scope, target.postId, target.bucketKey])
				);
				tx.oncomplete = () => {
					db.close();
					resolve();
				};
				tx.onabort = () => {
					db.close();
					reject(tx.error);
				};
			};
		});

		expect(await client.read(target)).toBe(xml);
		expect(download).toHaveBeenCalledTimes(3);
		await waitForStored(cache);
		expect(await client.read(target)).toBe(xml);
		expect(download).toHaveBeenCalledTimes(3);
		cache.close();
	});

	test("warm Copy waits for authorization, skips repeated normalization, and clears on invalidation", async () => {
		const definitionXml =
			'<Archive name="Root"><chunks count="2"><chunk name="Thumbnail"><items count="0"></items></chunk><chunk name="Definition"><items count="0"></items></chunk></chunks></Archive>';
		const expectedClipboardXml = normalizeGhXmlForClipboard(definitionXml);
		expect(expectedClipboardXml).not.toBe(definitionXml);
		expect(expectedClipboardXml).toContain('name="Clipboard"');

		const { cache } = fixture();
		const normalize = vi.fn((input: string) =>
			normalizeGhXmlForClipboard(input)
		);
		const { client, resolve, download, descriptor } = reader(cache, normalize);
		download.mockImplementation(
			async () => new Response(compress(definitionXml))
		);

		// Cold Copy downloads once and normalizes once.
		expect(await client.readForClipboard(target)).toBe(expectedClipboardXml);
		expect(download).toHaveBeenCalledTimes(1);
		expect(normalize).toHaveBeenCalledTimes(1);
		await waitForStored(cache);

		// Warm Copy #2 still verifies online but skips repeated XML normalization.
		expect(await client.readForClipboard(target)).toBe(expectedClipboardXml);
		expect(resolve).toHaveBeenCalledTimes(2);
		expect(download).toHaveBeenCalledTimes(1);
		expect(normalize).toHaveBeenCalledTimes(1);

		// Open still returns original un-normalized XML.
		expect(await client.read(target)).toBe(definitionXml);
		expect(download).toHaveBeenCalledTimes(1);

		// Clear forces re-download and re-normalization (and purges clipboard cache).
		await client.clear();
		expect(await client.read(target)).toBe(definitionXml);
		await waitForStored(cache);

		// Warm Copy after Open must await validation.
		const pendingResolve = deferred<GhDownload | null>();
		resolve.mockImplementationOnce(() => pendingResolve.promise);
		const copyReading = client.readForClipboard(target);
		expect(normalize).toHaveBeenCalledTimes(1);
		pendingResolve.resolve(descriptor);
		expect(await copyReading).toBe(expectedClipboardXml);

		// Next Copy hits clipboard cache again.
		expect(await client.readForClipboard(target)).toBe(expectedClipboardXml);
		expect(normalize).toHaveBeenCalledTimes(2);

		// Signout + sign-in purges in-memory clipboard cache.
		client.setUser(null);
		client.setUser("alice");
		expect(await client.readForClipboard(target)).toBe(expectedClipboardXml);
		expect(normalize).toHaveBeenCalledTimes(3);
		cache.close();
	});

	test("concurrent Open and Copy share a single server resolve and download", async () => {
		const definitionXml =
			'<Archive name="Root"><chunks count="1"><chunk name="Definition"><items count="0"></items></chunk></chunks></Archive>';
		const expectedClipboardXml = normalizeGhXmlForClipboard(definitionXml);
		const { cache } = fixture();
		const normalize = vi.fn((input: string) =>
			normalizeGhXmlForClipboard(input)
		);
		const { client, resolve, download } = reader(cache, normalize);
		download.mockImplementation(
			async () => new Response(compress(definitionXml))
		);

		const [opened, copied1, copied2] = await Promise.all([
			client.read(target),
			client.readForClipboard(target),
			client.readForClipboard(target),
		]);
		expect(opened).toBe(definitionXml);
		expect(copied1).toBe(expectedClipboardXml);
		expect(copied2).toBe(expectedClipboardXml);
		expect(resolve).toHaveBeenCalledTimes(1);
		expect(download).toHaveBeenCalledTimes(1);
		expect(normalize).toHaveBeenCalledTimes(1);
		cache.close();
	});

	test("cancellation during post-read async clipboard normalization aborts cleanly", async () => {
		const { cache } = fixture();
		const pendingNorm = deferred<string>();
		const normalize = vi.fn(() => pendingNorm.promise);
		const { client } = reader(cache, normalize);

		const openPromise = client.read(target);
		const copyPromise = client.readForClipboard(target);
		const copyRejected = expect(copyPromise).rejects.toMatchObject({
			name: "AbortError",
		});

		expect(await openPromise).toBe(xml);
		await vi.waitFor(() => expect(normalize).toHaveBeenCalledTimes(1));

		client.invalidate(target.postId);
		pendingNorm.resolve(xml);
		await copyRejected;
		cache.close();
	});

	test("clipboard normalization cache retains zero bytes for already-normalized XML and bounds transformed entries", () => {
		const normCache = new GhClipboardNormalizationCache(4, 40);
		const source = "<Archive>clipboard</Archive>";

		// Already-clipboard XML stores zero retained bytes.
		normCache.set(scope, 1, "p1", "b1", "h1", source, source);
		expect(normCache.retainedBytes).toBe(0);
		expect(normCache.get(scope, 1, "p1", "b1", "h1", source)).toBe(source);

		// Epoch mismatch evicts stale entry.
		expect(normCache.get(scope, 2, "p1", "b1", "h1", source)).toBeUndefined();
		expect(normCache.size).toBe(0);

		// Transformed entries respect byte budget and LRU order.
		normCache.set(scope, 1, "p1", "b1", "h1", "raw-1", "1234567890"); // 20 bytes
		normCache.set(scope, 1, "p2", "b2", "h2", "raw-2", "abcdefghij"); // 20 bytes
		expect(normCache.retainedBytes).toBe(40);
		// Touch p1 so p2 becomes oldest.
		expect(normCache.get(scope, 1, "p1", "b1", "h1", "raw-1")).toBe(
			"1234567890"
		);
		normCache.set(scope, 1, "p3", "b3", "h3", "raw-3", "ABCDEFGHIJ"); // 20 bytes -> evicts p2
		expect(normCache.get(scope, 1, "p1", "b1", "h1", "raw-1")).toBe(
			"1234567890"
		);
		expect(normCache.get(scope, 1, "p2", "b2", "h2", "raw-2")).toBeUndefined();
		expect(normCache.get(scope, 1, "p3", "b3", "h3", "raw-3")).toBe(
			"ABCDEFGHIJ"
		);

		// Oversized transformed XML is skipped without evicting existing entries.
		normCache.set(
			scope,
			1,
			"huge",
			"bh",
			"hh",
			"raw-huge",
			"x".repeat(30) // 60 bytes > 40 budget
		);
		expect(normCache.get(scope, 1, "p1", "b1", "h1", "raw-1")).toBe(
			"1234567890"
		);
		expect(normCache.get(scope, 1, "p3", "b3", "h3", "raw-3")).toBe(
			"ABCDEFGHIJ"
		);

		normCache.deletePost(scope, "p1");
		expect(normCache.get(scope, 1, "p1", "b1", "h1", "raw-1")).toBeUndefined();
		normCache.clear();
		expect(normCache.size).toBe(0);
		expect(normCache.retainedBytes).toBe(0);
	});
});
