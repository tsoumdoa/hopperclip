import {
	executeGhFlowWorkerTaskAsync,
	type GhFlowWorkerRequest,
	type GhFlowWorkerResponse,
} from "./gh-flow-worker-tasks";

interface WorkerScope {
	addEventListener(
		type: "message",
		listener: (event: MessageEvent<GhFlowWorkerRequest>) => void
	): void;
	postMessage(message: GhFlowWorkerResponse, transfer?: Transferable[]): void;
}

const workerScope = globalThis as unknown as WorkerScope;

workerScope.addEventListener("message", async (event) => {
	const request = event.data;
	try {
		const result = await executeGhFlowWorkerTaskAsync(request);
		const response: GhFlowWorkerResponse = {
			id: request.id,
			ok: true,
			type: request.type,
			result,
		};

		if (request.type === "compress" && result instanceof Uint8Array) {
			const exact =
				result.byteOffset === 0 &&
				result.byteLength === result.buffer.byteLength
					? result
					: result.slice();
			workerScope.postMessage(
				{
					...response,
					result: exact,
				},
				[exact.buffer]
			);
			return;
		}

		workerScope.postMessage(response);
	} catch (error) {
		workerScope.postMessage({
			id: request.id,
			ok: false,
			error:
				error instanceof Error ? error.message : "Worker task execution failed",
		});
	}
});
