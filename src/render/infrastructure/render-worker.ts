import { realpath, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { isProjectSlug } from "../../shared/index.js";
import type { PrepareVideoCompositionsUseCase } from "../application/use-cases/prepare-video-compositions.js";
import { requireVideoComposition } from "../application/use-cases/render-video.js";
import type { RemotionVideoRenderer } from "./remotion-video-renderer.js";
import { RenderNetworkError } from "./render-network.js";
import {
	createRenderWorkerSender, decodeRenderWorkerMessage, type RenderWorkerRequest, type RenderWorkerResult, waitForRenderWorkerRequest,
} from "./render-worker-ipc.js";
import { keepRenderProcessesInWorkerGroup } from "./render-worker-process-group.js";

export async function runRenderWorker(
	prepare: PrepareVideoCompositionsUseCase["execute"],
	renderer: Pick<RemotionVideoRenderer, "stageRender">,
) {
	const request = readRenderWorkerRequest(await waitForRenderWorkerRequest());
	const transmit = process.send?.bind(process);
	if (!request || !transmit || !process.connected) throw new Error("Invalid render worker start request.");

	const controller = new AbortController();
	const { signal } = controller;
	const stop = () => controller.abort();
	process.on("SIGTERM", stop);
	process.once("disconnect", stop);

	const group = keepRenderProcessesInWorkerGroup(signal);
	const delivered = Promise.withResolvers<void>();
	let progressPending = false;
	const send = createRenderWorkerSender(request.job, (raw, progress) => {
		if (progress) {
			if (progressPending || signal.aborted || !process.connected) return;
			progressPending = true;
			transmit(raw, () => { progressPending = false; });
		} else {
			transmit(raw, (error) => error ? delivered.reject(error) : delivered.resolve());
		}
	});

	try {
		let result: RenderWorkerResult;
		try {
			const { projectDirectory, videoSlug, format } = request;
			const work = process.cwd();
			send({ kind: "progress", progress: { phase: "preparation" } });
			if (await realpath(projectDirectory) !== projectDirectory) throw new Error("Invalid render project directory.");
			signal.throwIfAborted();
			const video = await requireVideoComposition(prepare, { projectDirectory, videoSlug, analyzeMusic: true });
			if ((video.codec === "gif" ? "gif" : "mp4") !== format) throw new Error("Render format changed.");
			signal.throwIfAborted();
			// Remotion roots its browser download cache at the nearest package.json.
			await writeFile(join(work, "package.json"), "{}", { flag: "wx" });
			signal.throwIfAborted();
			const { exportPath } = await renderer.stageRender({ projectDirectory, video }, work, {
				signal, report: (progress) => send({ kind: "progress", progress }),
			});
			signal.throwIfAborted();
			await rename(exportPath, join(work, `render.${format}`));
			result = { kind: "success" };
		} catch (error) {
			result = renderWorkerFailure(error, signal);
		}
		send(result);
		await delivered.promise;
	} finally {
		await group.drain();
		process.off("SIGTERM", stop);
		process.off("disconnect", stop);
	}
}

function renderWorkerFailure(error: unknown, signal: AbortSignal): RenderWorkerResult {
	if (signal.aborted && (error === signal.reason || (error instanceof Error &&
		(error.message === "selectComposition() got cancelled" || error.message === "renderMedia() got cancelled")))) {
		return { kind: "canceled" };
	}
	if (error instanceof RenderNetworkError) return { kind: "failure", code: "network-refused" };
	const frame = error instanceof Error && "frame" in error ? error.frame : undefined;
	return {
		kind: "failure", code: "render-failed",
		...(typeof frame === "number" && Number.isSafeInteger(frame) && frame >= 0 && { frame }),
	};
}

export function readRenderWorkerRequest(raw: unknown): RenderWorkerRequest | undefined {
	const data = decodeRenderWorkerMessage(raw);
	if (!data || Object.keys(data).length !== 5) return;
	const { kind, job, projectDirectory, videoSlug, format } = data;
	if (kind !== "start" || typeof job !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(job) ||
		typeof projectDirectory !== "string" || projectDirectory.includes("\0") ||
		!isAbsolute(projectDirectory) || resolve(projectDirectory) !== projectDirectory ||
		typeof videoSlug !== "string" || !isProjectSlug(videoSlug) ||
		(format !== "gif" && format !== "mp4")) return;
	return { kind, job, projectDirectory, videoSlug, format };
}
