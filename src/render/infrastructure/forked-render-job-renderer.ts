import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { isProjectSlug } from "../../shared/index.js";
import { RenderJobError, type RenderJobRenderer } from "../application/ports/render-job-renderer.js";
import { renderOutputName } from "../domain/render-fingerprint.js";
import { encodeRenderWorkerRequest, readRenderWorkerMessage, type RenderWorkerResult } from "./render-worker-ipc.js";

type RenderInput = Parameters<RenderJobRenderer["render"]>[0];
type Publish = (input: { projectDirectory: string; target: string; stagedFile: string }) => Promise<string>;
const stopGraceMs = 5_000;
const poll = () => new Promise<void>((resolve) => setTimeout(resolve, 50));

/** The entry is fixed by the caller composing the adapter. It must keep descendants in the worker group. */
export class ForkedRenderJobRenderer implements RenderJobRenderer {
	constructor(private readonly entry: URL, private readonly publish: Publish) {}

	async render({ projectDirectory, target, signal, reportProgress, beginPublication }: RenderInput): Promise<string> {
		const system = platform();
		if (system !== "darwin" && system !== "linux") {
			throw new RenderJobError("Render worker process groups are unavailable on this platform.");
		}
		signal.throwIfAborted();
		const [videos, videoSlug, out, file, extra] = target.split("/", 5);
		const format = file?.endsWith(".gif") ? "gif" : "mp4";
		if (videos !== "videos" || !videoSlug || !isProjectSlug(videoSlug) || out !== "out" ||
			file !== renderOutputName(videoSlug, 1, format) || extra !== undefined) {
			throw new RenderJobError("Invalid render target.");
		}
		const root = await realpath(projectDirectory);
		const job = randomUUID();
		const request = encodeRenderWorkerRequest({ kind: "start", job, projectDirectory: root, videoSlug, format });
		const work = await mkdtemp(join(await realpath(tmpdir()), "mds-render-job-"));
		try {
			signal.throwIfAborted();
			await runWorker(this.entry, work, request, job, signal, reportProgress);
			const stagedFile = join(work, `render.${format}`);
			const staged = await lstat(stagedFile);
			if (!staged.isFile() || staged.size === 0 || staged.nlink !== 1 || await realpath(stagedFile) !== stagedFile) {
				throw new RenderJobError("Invalid staged render.");
			}
			signal.throwIfAborted();
			if (!beginPublication()) {
				signal.throwIfAborted();
				throw new RenderJobError("Publication was denied.");
			}
			return await this.publish({ projectDirectory: root, target, stagedFile });
		} finally {
			await removeStaging(work);
		}
	}
}

async function runWorker(
	entry: URL,
	work: string,
	request: string,
	job: string,
	signal: AbortSignal,
	reportProgress: RenderInput["reportProgress"],
) {
	const child = fork(entry, [], {
		execPath: process.execPath, execArgv: [], detached: true, cwd: work,
		env: { PATH: "/usr/bin:/bin", LANG: "C", TMPDIR: work, TMP: work, TEMP: work },
		stdio: ["ignore", "ignore", "ignore", "ipc"],
	});
	const signals = new Set<NodeJS.Signals>();
	let stopping: Promise<void> | undefined;
	let result: RenderWorkerResult | undefined;
	let failed = false;
	let exited = false;
	let canceledBySignal = false;
	const stop = () => {
		const pid = child.pid;
		if (pid !== undefined) stopping ??= stopGroup(pid, (sent) => {
			if (!exited && signal.aborted) signals.add(sent);
		});
	};
	const fail = () => {
		failed = true;
		stop();
	};
	child.on("message", (raw: unknown) => {
		const message = readRenderWorkerMessage(raw, job);
		if (message === "stale" || failed) return;
		if (message === "invalid") return fail();
		if (message.kind === "progress") {
			if (!result && !signal.aborted) reportProgress(message.progress);
		} else if (result) fail();
		else result = message;
	});
	child.on("error", fail);
	child.once("exit", (_code, exitSignal) => {
		exited = true;
		canceledBySignal = exitSignal !== null && signals.has(exitSignal);
		stop();
	});
	const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
	signal.addEventListener("abort", stop, { once: true });
	try {
		try {
			child.send(request, (error) => { if (error) fail(); });
		} catch {
			fail();
		}
		const code = await closed;
		stop();
		await stopping;
		if (failed || !exited) throw new RenderJobError("The render worker failed.");
		if (result?.kind === "failure") throw new RenderJobError("The render failed.", result.frame);
		if (canceledBySignal || (code === 0 && result?.kind === "canceled")) signal.throwIfAborted();
		if (code !== 0 || result?.kind !== "success") throw new RenderJobError("The render worker did not complete.");
	} finally {
		signal.removeEventListener("abort", stop);
	}
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0) {
	try {
		process.kill(-pid, signal);
		return "present";
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ESRCH" ? "gone" : "unknown";
	}
}

async function stopGroup(pid: number, onSignal: (signal: NodeJS.Signals) => void) {
	if (signalGroup(pid, 0) === "gone") return;
	const send = (signal: NodeJS.Signals) => {
		const state = signalGroup(pid, signal);
		if (state === "present") onSignal(signal);
		return state;
	};
	if (send("SIGTERM") === "gone") return;
	let gone = false;
	const escalation = setTimeout(() => { gone = send("SIGKILL") === "gone"; }, stopGraceMs);
	try {
		while (!gone && signalGroup(pid, 0) !== "gone") await poll();
	} finally {
		clearTimeout(escalation);
	}
}

async function removeStaging(work: string) {
	let failed = false;
	for (;;) {
		try {
			await rm(work, { recursive: true, force: true });
			break;
		} catch {
			failed = true;
			await poll();
		}
	}
	if (failed) throw new RenderJobError("Could not clean up the staged render.");
}
