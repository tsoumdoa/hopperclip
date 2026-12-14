export const GH_CACHE_BUDGET = 25 * 1024 * 1024;
export const GH_CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
export const GH_CACHE_DATABASE = "hopperclip-gh-payloads-v1";
export const GH_CACHE_DB_VERSION = 2;

type CacheState = {
	id: "state";
	scope: string | null;
	epoch: number;
	bytes: number;
};

type CachedEntry = {
	key: string;
	scope: string;
	postId: string;
	bucketKey: string;
	storedAt: number;
	lastUsedAt: number;
	checksum: string;
	accountedBytes: number;
};

type CachedBlob = {
	key: string;
	payload: ArrayBuffer;
};

export type CachedFile = CachedEntry & {
	payload: ArrayBuffer;
};

export type CacheLease = { scope: string; epoch: number };

export type CachePeekResult = {
	lease: CacheLease;
	file: CachedFile | null;
	expired: boolean;
	orphan: boolean;
};

type StoreName = "entries" | "files" | "meta";

function cacheKey(scope: string, postId: string, bucketKey: string): string {
	return JSON.stringify([scope, postId, bucketKey]);
}

function isExpiredEntry(entry: CachedEntry, now: number): boolean {
	return entry.storedAt > now || now - entry.storedAt >= GH_CACHE_MAX_AGE;
}

function request<T>(value: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		value.onsuccess = () => resolve(value.result);
		value.onerror = () => reject(value.error);
	});
}

/** Disposable data only. All accounting and invalidation fences are transactional. */
export class GhPayloadCache {
	private connection: Promise<IDBDatabase> | undefined;

	constructor(
		private readonly factory: () => IDBFactory = () => indexedDB,
		private readonly budget = GH_CACHE_BUDGET,
		private readonly now = () => Date.now()
	) {}

	private open(): Promise<IDBDatabase> {
		if (this.connection) return this.connection;
		this.connection = new Promise<IDBDatabase>((resolve, reject) => {
			const opening = this.factory().open(
				GH_CACHE_DATABASE,
				GH_CACHE_DB_VERSION
			);
			let abandoned = false;
			const timer = setTimeout(() => {
				abandoned = true;
				reject(new Error("Local cache is unavailable"));
			}, 1000);
			opening.onupgradeneeded = (event) => {
				const db = opening.result;
				if (event.oldVersion < 2) {
					// v2 splits mutable LRU/expiry metadata (`entries`) from immutable blobs (`files`)
					// so cache hits never rewrite payloads. Cached data is disposable, so reset cleanly.
					if (db.objectStoreNames.contains("files")) {
						db.deleteObjectStore("files");
					}
					if (db.objectStoreNames.contains("entries")) {
						db.deleteObjectStore("entries");
					}
					db.createObjectStore("files", { keyPath: "key" });
					const entries = db.createObjectStore("entries", { keyPath: "key" });
					entries.createIndex("post", ["scope", "postId"]);
					entries.createIndex("lastUsedAt", "lastUsedAt");
					entries.createIndex("storedAt", "storedAt");
					if (!db.objectStoreNames.contains("meta")) {
						db.createObjectStore("meta", { keyPath: "id" });
					} else if (opening.transaction) {
						const meta = opening.transaction.objectStore("meta");
						const existing = meta.get("state");
						existing.onsuccess = () => {
							const state = existing.result as CacheState | undefined;
							if (!state) return;
							meta.put({
								...state,
								epoch: state.epoch + 1,
								bytes: 0,
							} satisfies CacheState);
						};
					}
				}
			};
			opening.onerror = () => {
				clearTimeout(timer);
				reject(opening.error);
			};
			opening.onsuccess = () => {
				clearTimeout(timer);
				const db = opening.result;
				if (abandoned) {
					db.close();
					return;
				}
				db.onversionchange = () => {
					db.close();
					this.connection = undefined;
				};
				db.onclose = () => {
					this.connection = undefined;
				};
				resolve(db);
			};
		}).catch((error) => {
			this.connection = undefined;
			throw error;
		});
		return this.connection;
	}

	private async transaction<T>(
		stores: readonly StoreName[],
		mode: IDBTransactionMode,
		action: (tx: IDBTransaction) => Promise<T>
	): Promise<T> {
		const db = await this.open();
		const tx = db.transaction([...stores], mode);
		return new Promise<T>((resolve, reject) => {
			let result: T;
			let failure: unknown;
			tx.oncomplete = () => resolve(result);
			tx.onabort = () =>
				reject(failure ?? tx.error ?? new Error("Cache transaction aborted"));
			tx.onerror = () => {
				/* onabort handles request errors. */
			};
			void action(tx).then(
				(value) => {
					result = value;
				},
				(error) => {
					failure = error;
					try {
						tx.abort();
					} catch {
						reject(error);
					}
				}
			);
		});
	}

	private async state(meta: IDBObjectStore): Promise<CacheState> {
		return (
			(await request<CacheState | undefined>(meta.get("state"))) ?? {
				id: "state",
				scope: null,
				epoch: 0,
				bytes: 0,
			}
		);
	}

	private async remove(
		cursorRequest: IDBRequest<IDBCursorWithValue | null>,
		files: IDBObjectStore,
		state: CacheState,
		until = () => false
	): Promise<void> {
		let cursor = await request(cursorRequest);
		while (cursor && !until()) {
			const entry = cursor.value as CachedEntry;
			state.bytes = Math.max(0, state.bytes - entry.accountedBytes);
			await request(cursor.delete());
			await request(files.delete(entry.key));
			cursor.continue();
			cursor = await request(cursorRequest);
		}
	}

	async activate(scope: string | null): Promise<void> {
		await this.transaction(
			["entries", "files", "meta"],
			"readwrite",
			async (tx) => {
				const entries = tx.objectStore("entries");
				const files = tx.objectStore("files");
				const meta = tx.objectStore("meta");
				const state = await this.state(meta);
				if (state.scope !== scope) {
					await request(entries.clear());
					await request(files.clear());
					state.scope = scope;
					state.epoch++;
					state.bytes = 0;
				} else {
					await this.remove(
						entries
							.index("storedAt")
							.openCursor(
								IDBKeyRange.upperBound(this.now() - GH_CACHE_MAX_AGE)
							),
						files,
						state
					);
				}
				await request(meta.put(state));
			}
		);
	}

	async lease(scope: string): Promise<CacheLease | null> {
		return this.transaction(["meta"], "readonly", async (tx) => {
			const state = await this.state(tx.objectStore("meta"));
			return state.scope === scope ? { scope, epoch: state.epoch } : null;
		});
	}

	/**
	 * Side-effect-free readonly lookup that returns both the active lease and
	 * cached payload (if present and unexpired) in a single transaction.
	 */
	async peek(
		scope: string,
		postId: string,
		bucketKey: string
	): Promise<CachePeekResult | null> {
		return this.transaction(
			["entries", "files", "meta"],
			"readonly",
			async (tx) => {
				const state = await this.state(tx.objectStore("meta"));
				if (state.scope !== scope) return null;
				const lease: CacheLease = { scope, epoch: state.epoch };
				const key = cacheKey(scope, postId, bucketKey);
				const entry = await request<CachedEntry | undefined>(
					tx.objectStore("entries").get(key)
				);
				if (!entry) {
					return { lease, file: null, expired: false, orphan: false };
				}
				if (isExpiredEntry(entry, this.now())) {
					return { lease, file: null, expired: true, orphan: false };
				}
				const blob = await request<CachedBlob | undefined>(
					tx.objectStore("files").get(key)
				);
				if (!blob) {
					return { lease, file: null, expired: false, orphan: true };
				}
				return {
					lease,
					file: { ...entry, payload: blob.payload },
					expired: false,
					orphan: false,
				};
			}
		);
	}

	/** Updates LRU metadata only without reading or rewriting the payload blob. */
	async touch(
		lease: CacheLease,
		postId: string,
		bucketKey: string
	): Promise<boolean> {
		return this.transaction(["entries", "meta"], "readwrite", async (tx) => {
			const meta = tx.objectStore("meta");
			const state = await this.state(meta);
			if (state.scope !== lease.scope || state.epoch !== lease.epoch)
				return false;
			const entries = tx.objectStore("entries");
			const key = cacheKey(lease.scope, postId, bucketKey);
			const entry = await request<CachedEntry | undefined>(entries.get(key));
			if (!entry) return false;
			const now = this.now();
			if (isExpiredEntry(entry, now)) return false;
			if (entry.lastUsedAt !== now) {
				entry.lastUsedAt = now;
				await request(entries.put(entry));
			}
			return true;
		});
	}

	/** Fenced cleanup for an expired or orphaned entry discovered during a readonly peek. */
	async evictExpired(
		lease: CacheLease,
		postId: string,
		bucketKey: string
	): Promise<boolean> {
		return this.transaction(
			["entries", "files", "meta"],
			"readwrite",
			async (tx) => {
				const meta = tx.objectStore("meta");
				const state = await this.state(meta);
				if (state.scope !== lease.scope || state.epoch !== lease.epoch)
					return false;
				const entries = tx.objectStore("entries");
				const files = tx.objectStore("files");
				const key = cacheKey(lease.scope, postId, bucketKey);
				const entry = await request<CachedEntry | undefined>(entries.get(key));
				if (!entry) return false;
				const expired = isExpiredEntry(entry, this.now());
				const hasBlob =
					!expired && (await request(files.getKey(key))) !== undefined;
				if (!expired && hasBlob) return false;
				await request(entries.delete(key));
				await request(files.delete(key));
				state.bytes = Math.max(0, state.bytes - entry.accountedBytes);
				await request(meta.put(state));
				return true;
			}
		);
	}

	async read(
		lease: CacheLease,
		postId: string,
		bucketKey: string
	): Promise<CachedFile | null> {
		return this.transaction(
			["entries", "files", "meta"],
			"readwrite",
			async (tx) => {
				const entries = tx.objectStore("entries");
				const files = tx.objectStore("files");
				const meta = tx.objectStore("meta");
				const state = await this.state(meta);
				if (state.scope !== lease.scope || state.epoch !== lease.epoch)
					return null;
				const key = cacheKey(lease.scope, postId, bucketKey);
				const entry = await request<CachedEntry | undefined>(entries.get(key));
				if (!entry) return null;
				const now = this.now();
				if (isExpiredEntry(entry, now)) {
					await request(entries.delete(key));
					await request(files.delete(key));
					state.bytes = Math.max(0, state.bytes - entry.accountedBytes);
					await request(meta.put(state));
					return null;
				}
				const blob = await request<CachedBlob | undefined>(files.get(key));
				if (!blob) {
					await request(entries.delete(key));
					state.bytes = Math.max(0, state.bytes - entry.accountedBytes);
					await request(meta.put(state));
					return null;
				}
				if (entry.lastUsedAt !== now) {
					entry.lastUsedAt = now;
					await request(entries.put(entry));
				}
				return { ...entry, payload: blob.payload };
			}
		);
	}

	async write(
		lease: CacheLease,
		postId: string,
		bucketKey: string,
		payload: ArrayBuffer,
		checksum: string
	): Promise<boolean> {
		const now = this.now();
		const metadata = {
			key: cacheKey(lease.scope, postId, bucketKey),
			scope: lease.scope,
			postId,
			bucketKey,
			checksum,
			storedAt: now,
			lastUsedAt: now,
		};
		const accountedBytes =
			payload.byteLength +
			new TextEncoder().encode(JSON.stringify(metadata)).byteLength +
			1024;
		if (accountedBytes > this.budget) return false;
		return this.transaction(
			["entries", "files", "meta"],
			"readwrite",
			async (tx) => {
				const entries = tx.objectStore("entries");
				const files = tx.objectStore("files");
				const meta = tx.objectStore("meta");
				const state = await this.state(meta);
				if (state.scope !== lease.scope || state.epoch !== lease.epoch)
					return false;
				const currentNow = this.now();
				await this.remove(
					entries
						.index("storedAt")
						.openCursor(IDBKeyRange.upperBound(currentNow - GH_CACHE_MAX_AGE)),
					files,
					state
				);
				// A concurrent tab may have already saved this version. Do not extend its TTL.
				const existing = await request<CachedEntry | undefined>(
					entries.get(metadata.key)
				);
				if (existing) {
					const usable =
						!isExpiredEntry(existing, currentNow) &&
						(await request(files.getKey(metadata.key))) !== undefined;
					if (usable) {
						await request(meta.put(state));
						return true;
					}
					await request(entries.delete(metadata.key));
					await request(files.delete(metadata.key));
					state.bytes = Math.max(0, state.bytes - existing.accountedBytes);
				}
				await this.remove(
					entries
						.index("post")
						.openCursor(IDBKeyRange.only([lease.scope, postId])),
					files,
					state
				);
				await this.remove(
					entries.index("lastUsedAt").openCursor(),
					files,
					state,
					() => state.bytes + accountedBytes <= this.budget
				);
				await request(
					entries.put({ ...metadata, accountedBytes } satisfies CachedEntry)
				);
				await request(
					files.put({ key: metadata.key, payload } satisfies CachedBlob)
				);
				state.bytes += accountedBytes;
				await request(meta.put(state));
				return true;
			}
		);
	}

	async invalidate(
		scope: string,
		postId?: string,
		expectedEpoch?: number
	): Promise<CacheLease | null> {
		return this.transaction(
			["entries", "files", "meta"],
			"readwrite",
			async (tx) => {
				const entries = tx.objectStore("entries");
				const files = tx.objectStore("files");
				const meta = tx.objectStore("meta");
				const state = await this.state(meta);
				if (
					state.scope !== scope ||
					(expectedEpoch !== undefined && state.epoch !== expectedEpoch)
				)
					return null;
				state.epoch++;
				if (postId) {
					await this.remove(
						entries.index("post").openCursor(IDBKeyRange.only([scope, postId])),
						files,
						state
					);
				} else {
					await request(entries.clear());
					await request(files.clear());
					state.bytes = 0;
				}
				await request(meta.put(state));
				return { scope, epoch: state.epoch };
			}
		);
	}

	close(): void {
		void this.connection?.then(
			(db) => db.close(),
			() => {}
		);
		this.connection = undefined;
	}
}

/** A slow/blocked browser store must not hold up an online download. */
export async function tryCache<T>(
	operation: Promise<T>,
	timeout = 100
): Promise<T | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			operation.catch(() => null),
			new Promise<null>((resolve) => {
				timer = setTimeout(() => resolve(null), timeout);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}
