import type { RenderJobProgress } from "../domain/render-job.js";

const phases = ["preparation", "bundling", "browser-download", "rendering", "encoding"] as const;
const maxMessageBytes = 8192;
type Progress = RenderJobProgress & { phase: (typeof phases)[number] };
export type RenderWorkerResult =
	| { kind: "success" | "canceled" }
	| { kind: "failure"; code: "render-failed" | "network-refused"; frame?: number };

export type RenderWorkerRequest = {
	kind: "start";
	job: string;
	projectDirectory: string;
	videoSlug: string;
	format: "gif" | "mp4";
};

export function encodeRenderWorkerRequest(request: RenderWorkerRequest): string {
	const message = JSON.stringify(request);
	if (Buffer.byteLength(message) > maxMessageBytes) throw new Error("Render worker input is too large.");
	return message;
}

export function readRenderWorkerMessage(raw: unknown, job: string):
	| RenderWorkerResult
	| { kind: "progress"; progress: Progress }
	| "stale"
	| "invalid" {
	if (typeof raw !== "string" || raw.length > maxMessageBytes || Buffer.byteLength(raw) > maxMessageBytes) return "invalid";
	let data: Record<string, unknown>;
	try {
		const value: unknown = JSON.parse(raw);
		if (!value || typeof value !== "object" || Array.isArray(value)) return "invalid";
		data = value as Record<string, unknown>;
	} catch {
		return "invalid";
	}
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
