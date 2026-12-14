export const GH_CLIPBOARD_CACHE_MAX_ENTRIES = 64;
export const GH_CLIPBOARD_CACHE_MAX_BYTES = 4 * 1024 * 1024;

type ClipboardCacheEntry =
	| {
			scope: string;
			postId: string;
			epoch: number;
			sameAsSource: true;
			bytes: 0;
	  }
	| {
			scope: string;
			postId: string;
			epoch: number;
			sameAsSource: false;
			normalized: string;
			bytes: number;
	  };

function clipboardCacheKey(
	scope: string,
	postId: string,
	bucketKey: string,
	checksum: string
): string {
	return JSON.stringify([scope, postId, bucketKey, checksum]);
}

/**
 * Bounded, epoch-fenced in-memory cache of clipboard-normalized GhXml.
 * Always gated behind fresh server ownership/version validation and verified payload checksums.
 * Already-normalized clipboard XML is recorded with zero retained payload bytes.
 */
export class GhClipboardNormalizationCache {
	private entries = new Map<string, ClipboardCacheEntry>();
	private bytes = 0;

	constructor(
		private readonly maxEntries = GH_CLIPBOARD_CACHE_MAX_ENTRIES,
		private readonly maxBytes = GH_CLIPBOARD_CACHE_MAX_BYTES
	) {}

	get(
		scope: string,
		epoch: number,
		postId: string,
		bucketKey: string,
		checksum: string,
		sourceXml: string
	): string | undefined {
		const key = clipboardCacheKey(scope, postId, bucketKey, checksum);
		const entry = this.entries.get(key);
		if (!entry) return undefined;
		if (entry.epoch !== epoch) {
			this.deleteKey(key, entry);
			return undefined;
		}
		// Refresh LRU order.
		this.entries.delete(key);
		this.entries.set(key, entry);
		return entry.sameAsSource ? sourceXml : entry.normalized;
	}

	set(
		scope: string,
		epoch: number,
		postId: string,
		bucketKey: string,
		checksum: string,
		sourceXml: string,
		normalizedXml: string
	): void {
		const key = clipboardCacheKey(scope, postId, bucketKey, checksum);
		const sameAsSource = normalizedXml === sourceXml;
		const bytes = sameAsSource ? 0 : normalizedXml.length * 2;
		if (bytes > this.maxBytes) return;

		const existing = this.entries.get(key);
		if (existing) this.deleteKey(key, existing);
		this.deletePost(scope, postId);

		while (this.entries.size > 0 && this.bytes + bytes > this.maxBytes) {
			this.evictOldest();
		}
		while (this.entries.size >= this.maxEntries && this.entries.size > 0) {
			this.evictOldest();
		}
		if (this.maxEntries <= 0) return;

		if (sameAsSource) {
			this.entries.set(key, {
				scope,
				postId,
				epoch,
				sameAsSource: true,
				bytes: 0,
			});
		} else {
			this.entries.set(key, {
				scope,
				postId,
				epoch,
				sameAsSource: false,
				normalized: normalizedXml,
				bytes,
			});
			this.bytes += bytes;
		}
	}

	deletePost(scope: string, postId: string): void {
		for (const [key, entry] of this.entries) {
			if (entry.scope === scope && entry.postId === postId) {
				this.deleteKey(key, entry);
			}
		}
	}

	clear(): void {
		this.entries.clear();
		this.bytes = 0;
	}

	get size(): number {
		return this.entries.size;
	}

	get retainedBytes(): number {
		return this.bytes;
	}

	private deleteKey(key: string, entry: ClipboardCacheEntry): void {
		this.entries.delete(key);
		this.bytes = Math.max(0, this.bytes - entry.bytes);
	}

	private evictOldest(): void {
		const oldest = this.entries.entries().next();
		if (oldest.done) return;
		this.deleteKey(oldest.value[0], oldest.value[1]);
	}
}
