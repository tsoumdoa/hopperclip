import { MAX_COMPRESSED_GH_XML_BYTES } from "@/types/types";
import { GhClipboardNormalizationCache } from "./gh-clipboard-cache";
import {
	GhPayloadCache,
	tryCache,
	type CacheLease,
	type CachePeekResult,
} from "./gh-payload-cache";

export type GhXmlTarget = { postId: string; bucketKey: string };
export type GhDownload = GhXmlTarget & { userId: string; downloadUrl: string };
type ResolveDownload = (
	postId: string,
	signal: AbortSignal
) => Promise<GhDownload | null>;
type NormalizeClipboard = (
	xml: string,
	signal?: AbortSignal
) => string | Promise<string>;

type ReadOutcome = {
	xml: string;
	fromHit: boolean;
	checksum?: string;
	epoch?: number;
	persisted?: Promise<{ hash: string; epoch: number } | null>;
};

type Inflight = {
	postId: string;
	controller: AbortController;
	promise: Promise<ReadOutcome>;
	clipboardPromise?: Promise<string>;
};

export function cancelledGhRead(): DOMException {
	return new DOMException("Snippet read cancelled", "AbortError");
}

export function isCancelledGhRead(error: unknown): boolean {
	return error instanceof Error && error.name === "AbortError";
}

async function checksum(payload: ArrayBuffer): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", payload);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0")
	).join("");
}

async function decode(payload: ArrayBuffer): Promise<string> {
	if (payload.byteLength > MAX_COMPRESSED_GH_XML_BYTES)
		throw new Error("GhXml download is too large");
	const { decompress } = await import("../utils/gzip");
	return new TextDecoder("utf-8", { fatal: true }).decode(
		await decompress(payload)
	);
}

async function defaultNormalizeClipboard(
	xml: string,
	signal?: AbortSignal
): Promise<string> {
	if (signal?.aborted) throw cancelledGhRead();
	if (xml.length >= 100_000) {
		const { normalizeGhXmlForClipboardInWorker } =
			await import("./gh-flow-worker");
		try {
			return await normalizeGhXmlForClipboardInWorker(xml, { signal });
		} catch (error) {
			if (signal?.aborted || isCancelledGhRead(error)) throw cancelledGhRead();
			/* A worker chunk may be unavailable. */
		}
	}
	if (signal?.aborted) throw cancelledGhRead();
	const { normalizeGhXmlForClipboard } = await import("../utils/gh-xml");
	return normalizeGhXmlForClipboard(xml);
}

/** Shared by preview and Copy, but never by public share links. */
export class GhXmlClient {
	private userId: string | null = null;
	private scope: string | null = null;
	private ready: Promise<void> = Promise.resolve();
	private inflight = new Map<string, Inflight>();
	private activeControllers = new Map<AbortController, string>();
	private clipboardCache = new GhClipboardNormalizationCache();
	private globalVersion = 0;
	private postVersions = new Map<string, number>();
	private channel: BroadcastChannel | undefined;

	constructor(
		private readonly deployment: string,
		private readonly resolve: ResolveDownload,
		private readonly cache = new GhPayloadCache(),
		private readonly download: typeof fetch = (input, init) =>
			globalThis.fetch(input, init),
		private readonly normalizeClipboard: NormalizeClipboard = defaultNormalizeClipboard
	) {}

	connect(): () => void {
		try {
			this.channel = new BroadcastChannel("hopperclip-gh-cache");
			this.channel.onmessage = (event: MessageEvent<unknown>) => {
				const message = event.data;
				if (
					!message ||
					typeof message !== "object" ||
					!("scope" in message) ||
					message.scope !== this.scope ||
					!("type" in message)
				)
					return;
				if (
					message.type === "invalidate" &&
					"postId" in message &&
					typeof message.postId === "string"
				) {
					this.bumpPostVersion(message.postId);
					this.cancel(message.postId);
					if (this.scope) {
						this.clipboardCache.deletePost(this.scope, message.postId);
					}
				} else if (message.type === "clear" || message.type === "signout") {
					// Clerk owns identity. A delayed signout message may arrive after sign-in.
					this.bumpGlobalVersion();
					this.cancel();
					this.clipboardCache.clear();
				}
			};
		} catch {
			/* Some private browsing environments disable messaging/storage. */
		}
		return () => {
			this.bumpGlobalVersion();
			this.cancel();
			this.clipboardCache.clear();
			this.channel?.close();
			this.channel = undefined;
			this.cache.close();
		};
	}

	setUser(userId: string | null): void {
		const scope = userId ? JSON.stringify([this.deployment, userId]) : null;
		if (this.userId === userId && this.scope === scope && userId !== null)
			return;
		const previous = this.scope;
		this.bumpGlobalVersion();
		this.cancel();
		this.clipboardCache.clear();
		this.userId = userId;
		this.scope = scope;
		if (previous) this.broadcast("signout", previous);
		// Serialize account transitions; failed persistence never disables online reads.
		this.ready = this.ready
			.then(() => this.cache.activate(scope))
			.catch(() => {});
	}

	private broadcast(
		type: "clear" | "signout" | "invalidate",
		scope: string,
		postId?: string
	): void {
		try {
			this.channel?.postMessage({ type, scope, postId });
		} catch {
			/* best effort */
		}
	}

	private cancel(postId?: string): void {
		for (const [controller, controllerPostId] of this.activeControllers) {
			if (postId && postId !== controllerPostId) continue;
			controller.abort();
			this.activeControllers.delete(controller);
		}
		for (const [key, request] of this.inflight) {
			if (postId && postId !== request.postId) continue;
			request.controller.abort();
			this.inflight.delete(key);
		}
	}

	private bumpGlobalVersion(): void {
		this.globalVersion++;
		this.postVersions.clear();
	}

	private bumpPostVersion(postId: string): void {
		this.postVersions.set(postId, (this.postVersions.get(postId) ?? 0) + 1);
	}

	/** Called only for confirmed content changes/deletes, never a failed edit. */
	invalidate(postId: string): void {
		const scope = this.scope;
		if (!scope) return;
		this.bumpPostVersion(postId);
		this.cancel(postId);
		this.clipboardCache.deletePost(scope, postId);
		this.broadcast("invalidate", scope, postId);
		void this.ready
			.then(() => this.cache.invalidate(scope, postId))
			.catch(() => {});
	}

	async clear(): Promise<void> {
		const scope = this.scope;
		if (!scope) return;
		this.bumpGlobalVersion();
		this.cancel();
		this.clipboardCache.clear();
		this.broadcast("clear", scope);
		await this.ready;
		await this.cache.invalidate(scope);
	}

	read(target: GhXmlTarget, expectedUserId = this.userId): Promise<string> {
		return this.startOrJoin(target, expectedUserId, false);
	}

	readForClipboard(
		target: GhXmlTarget,
		expectedUserId = this.userId
	): Promise<string> {
		return this.startOrJoin(target, expectedUserId, true);
	}

	private startOrJoin(
		target: GhXmlTarget,
		expectedUserId: string | null,
		forClipboard: boolean
	): Promise<string> {
		const scope = this.scope;
		const userId = this.userId;
		if (expectedUserId !== userId) return Promise.reject(cancelledGhRead());
		if (!scope || !userId)
			return Promise.reject(new Error("Please sign in to open this snippet"));
		const key = JSON.stringify([scope, target.postId, target.bucketKey]);
		let inflight = this.inflight.get(key);
		if (!inflight) {
			inflight = this.createInflight(key, scope, userId, target);
			this.inflight.set(key, inflight);
		}
		if (!forClipboard) {
			return inflight.promise.then((outcome) => outcome.xml);
		}
		return this.attachClipboard(inflight, scope, target);
	}

	private createInflight(
		key: string,
		scope: string,
		userId: string,
		target: GhXmlTarget
	): Inflight {
		const controller = new AbortController();
		this.activeControllers.set(controller, target.postId);
		const startedGlobal = this.globalVersion;
		const startedPost = this.postVersions.get(target.postId) ?? 0;
		const isCurrent = () =>
			!controller.signal.aborted &&
			this.scope === scope &&
			this.globalVersion === startedGlobal &&
			(this.postVersions.get(target.postId) ?? 0) === startedPost;
		const assertCurrent = () => {
			if (!isCurrent()) throw cancelledGhRead();
		};
		const ready = this.ready;

		// Kick off mandatory fresh server ownership/version validation first.
		const resolvePromise = this.resolve(target.postId, controller.signal);

		// Overlap side-effect-free readonly IDB peek with server validation.
		const peekPromise: Promise<CachePeekResult | null> = ready
			.then(() => {
				if (!isCurrent()) return null;
				return this.cache.peek(scope, target.postId, target.bucketKey);
			})
			.catch(() => null);

		const promise = (async (): Promise<ReadOutcome> => {
			const file = await resolvePromise;
			assertCurrent();
			if (!file || file.userId !== userId || file.postId !== target.postId) {
				this.invalidate(target.postId);
				throw new Error("This snippet is no longer available");
			}
			if (file.bucketKey !== target.bucketKey) {
				this.invalidate(target.postId);
				throw new Error(
					"This snippet changed. Open it again to load the latest version."
				);
			}

			// Bound only the IndexedDB peek wait after server validation finishes.
			const peeked = await tryCache(peekPromise);
			assertCurrent();
			let lease: CacheLease | null = peeked?.lease ?? null;
			if (peeked?.file) {
				const cached = peeked.file;
				try {
					const digest = await checksum(cached.payload);
					assertCurrent();
					if (digest !== cached.checksum) throw new Error("Invalid local copy");
					const valid = await tryCache(
						this.cache.touch(peeked.lease, target.postId, file.bucketKey)
					);
					assertCurrent();
					if (valid) {
						const xml = await decode(cached.payload);
						assertCurrent();
						return {
							xml,
							fromHit: true,
							checksum: digest,
							epoch: peeked.lease.epoch,
						};
					}
					// A clear, expiry or storage timeout makes this read network-only.
					lease = null;
				} catch {
					assertCurrent();
					lease = await tryCache(
						this.cache.invalidate(scope, target.postId, peeked.lease.epoch)
					);
				}
			} else if (peeked && (peeked.expired || peeked.orphan)) {
				void this.cache
					.evictExpired(peeked.lease, target.postId, file.bucketKey)
					.catch(() => {});
			}
			assertCurrent();
			const response = await this.download(file.downloadUrl, {
				cache: "no-store",
				signal: AbortSignal.any([
					controller.signal,
					AbortSignal.timeout(120_000),
				]),
				headers: {
					"Content-Encoding": "gzip",
					"Content-Type": "application/gzip",
				},
			});
			if (!response.ok)
				throw new Error("Could not download this snippet. Please try again.");
			const { readGhDownload } = await import("../utils/gzip");
			const payload = await readGhDownload(response);
			const xml = await decode(payload);
			assertCurrent();
			let persisted:
				Promise<{ hash: string; epoch: number } | null> | undefined;
			if (lease) {
				const writeLease = lease;
				persisted = checksum(payload)
					.then(async (hash) => {
						if (!isCurrent()) return null;
						const wrote = await this.cache.write(
							writeLease,
							target.postId,
							file.bucketKey,
							payload,
							hash
						);
						return wrote ? { hash, epoch: writeLease.epoch } : null;
					})
					.catch(() => null);
			}
			return { xml, fromHit: false, persisted };
		})().finally(() => {
			this.activeControllers.delete(controller);
			if (this.inflight.get(key)?.controller === controller)
				this.inflight.delete(key);
		});

		return {
			postId: target.postId,
			controller,
			promise,
		};
	}

	private attachClipboard(
		inflight: Inflight,
		scope: string,
		target: GhXmlTarget
	): Promise<string> {
		if (inflight.clipboardPromise) return inflight.clipboardPromise;
		const clipController = new AbortController();
		this.activeControllers.set(clipController, target.postId);
		const startedGlobal = this.globalVersion;
		const startedPost = this.postVersions.get(target.postId) ?? 0;
		const isCurrent = () =>
			!inflight.controller.signal.aborted &&
			!clipController.signal.aborted &&
			this.scope === scope &&
			this.globalVersion === startedGlobal &&
			(this.postVersions.get(target.postId) ?? 0) === startedPost;
		const assertCurrent = () => {
			if (!isCurrent()) throw cancelledGhRead();
		};
		const clipSignal = AbortSignal.any([
			inflight.controller.signal,
			clipController.signal,
		]);
		const clipboardPromise = (async () => {
			const outcome = await inflight.promise;
			assertCurrent();
			if (
				outcome.fromHit &&
				outcome.checksum !== undefined &&
				outcome.epoch !== undefined
			) {
				const cached = this.clipboardCache.get(
					scope,
					outcome.epoch,
					target.postId,
					target.bucketKey,
					outcome.checksum,
					outcome.xml
				);
				const normalized =
					cached ?? (await this.normalizeClipboard(outcome.xml, clipSignal));
				assertCurrent();
				this.clipboardCache.set(
					scope,
					outcome.epoch,
					target.postId,
					target.bucketKey,
					outcome.checksum,
					outcome.xml,
					normalized
				);
				return normalized;
			}

			const normalized = await this.normalizeClipboard(outcome.xml, clipSignal);
			assertCurrent();
			if (outcome.persisted) {
				void outcome.persisted
					.then((saved) => {
						if (!saved || !isCurrent()) return;
						this.clipboardCache.set(
							scope,
							saved.epoch,
							target.postId,
							target.bucketKey,
							saved.hash,
							outcome.xml,
							normalized
						);
					})
					.catch(() => {});
			}
			return normalized;
		})().finally(() => {
			this.activeControllers.delete(clipController);
		});
		inflight.clipboardPromise = clipboardPromise;
		return clipboardPromise;
	}
}
