import { once } from "node:events";
import type { RenderJobProgress } from "../domain/render-job.js";

const phases = ["preparation", "bundling", "browser-download", "rendering", "encoding"] as const;
const maxMessageBytes = 8192;
const progressIntervalMs = 100;
export type RenderWorkerProgress = RenderJobProgress & { phase: (typeof phases)[number] };
export type RenderWorkerResult =
	| { kind: "success" | "canceled" }
	| { kind: "failure"; code: "render-failed" | "network-refused"; frame?: number };
type WorkerMessage = RenderWorkerResult | { kind: "progress"; progress: RenderWorkerProgress };

export type RenderWorkerRequest = {
	kind: "start";
	job: string;
	projectDirectory: string;
	videoSlug: string;
	format: "gif" | "mp4";
};

export function encodeRenderWorkerRequest(request: RenderWorkerRequest): string {
	return encode(request, "Render worker input is too large.");
}

export async function waitForRenderWorkerRequest(): Promise<unknown> {
	if (!process.connected) throw new Error("Render worker IPC is disconnected.");
	const disconnected = new AbortController();
	const onDisconnect = () => disconnected.abort();
	process.once("disconnect", onDisconnect);
	try {
		const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(10_000)]);
		const [request] = await once(process, "message", { signal });
		return request;
	} finally {
		process.off("disconnect", onDisconnect);
	}
}

export function createRenderWorkerSender(job: string, send: (raw: string, progress: boolean) => void) {
	const startedPhases = new Set<RenderWorkerProgress["phase"]>();
	let nextProgressAt = 0;
	let finished = false;
	return (message: WorkerMessage) => {
		if (finished) return;
		if (message.kind === "progress") {
			const now = performance.now();
			const { phase, renderedFrames, totalFrames, percentage } = message.progress;
			if (now < nextProgressAt && startedPhases.has(phase)) return;
			startedPhases.add(phase);
			const raw = encode({ job, kind: message.kind, phase, renderedFrames, totalFrames, percentage }, "Render worker output is too large.");
			nextProgressAt = now + progressIntervalMs;
			send(raw, true);
		} else {
			const payload = message.kind === "failure"
				? { job, kind: message.kind, code: message.code, frame: message.frame }
				: { job, kind: message.kind };
			const raw = encode(payload, "Render worker output is too large.");
			finished = true;
			send(raw, false);
		}
	};
}

function encode(payload: object, sizeError: string): string {
	const message = JSON.stringify(payload);
	if (Buffer.byteLength(message) > maxMessageBytes) throw new Error(sizeError);
	return message;
}

export function decodeRenderWorkerMessage(raw: unknown): Record<string, unknown> | undefined {
	if (typeof raw !== "string" || raw.length > maxMessageBytes || Buffer.byteLength(raw) > maxMessageBytes) return;
	try {
		const value: unknown = JSON.parse(raw);
		if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
	} catch {
		return;
	}
}

export function readRenderWorkerMessage(raw: unknown, job: string): WorkerMessage | "stale" | "invalid" {
	const data = decodeRenderWorkerMessage(raw);
	if (!data) return "invalid";
	if (typeof data.job !== "string") return "invalid";
	if (data.job !== job) return "stale";

	const { kind, code, frame, renderedFrames, totalFrames, percentage } = data;
	const keys = Object.keys(data).filter((key) => key !== "kind" && key !== "job");
	if ((kind === "success" || kind === "canceled") && keys.length === 0) return { kind };
	if (kind === "failure" && (code === "render-failed" || code === "network-refused") &&
		keys.every((key) => key === "code" || key === "frame") && validFrame(frame)) {
		return { kind, code, frame };
	}

	const phase = phases.find((phase) => phase === data.phase);
	if (kind !== "progress" || !phase ||
		!keys.every((key) => ["phase", "renderedFrames", "totalFrames", "percentage"].includes(key)) ||
		!validFrame(renderedFrames) || !validFrame(totalFrames) ||
		(renderedFrames !== undefined && totalFrames !== undefined && renderedFrames > totalFrames) ||
		(percentage !== undefined && (typeof percentage !== "number" || !(percentage >= 0 && percentage <= 100)))) {
		return "invalid";
	}
	return { kind, progress: {
		phase,
		...(renderedFrames !== undefined && { renderedFrames }),
		...(totalFrames !== undefined && { totalFrames }),
		...(percentage !== undefined && { percentage }),
	} };
}

function validFrame(value: unknown): value is number | undefined {
	return value === undefined || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}
