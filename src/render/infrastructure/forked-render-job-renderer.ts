import { execFile, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { isProjectSlug } from "../../shared/index.js";
import { RenderJobError, type RenderJobRenderer } from "../application/ports/render-job-renderer.js";
import { renderOutputName } from "../domain/render-fingerprint.js";
import { encodeRenderWorkerRequest, readRenderWorkerMessage, type RenderWorkerResult } from "./render-worker-ipc.js";

type RenderInput = Parameters<RenderJobRenderer["render"]>[0];
type Publish = (input: { projectDirectory: string; target: string; stagedFile: string }) => Promise<string>;
type GroupPlatform = "darwin" | "linux";
const identityAttempts = 3;
const pollIntervalMs = 50;
const terminalExitMs = 5_000;
const stopGraceMs = 5_000;
const maxStagingRetryMs = 5_000;
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The fixed entry must await waitForRenderWorkerRequest before rendering and keep descendants
 * in the worker group. After the leader exits, ownership is unverifiable. A surviving group
 * keeps the slot and receives no further signals, including SIGKILL.
 * The Remotion entry PR must track Chromium's separate group through cleanup before enabling
 * this adapter in Studio.
 */
export class ForkedRenderJobRenderer implements RenderJobRenderer {
	private constructor(
		private readonly system: GroupPlatform,
		private readonly entry: URL,
		private readonly publish: Publish,
	) {}

	static create(entry: URL, publish: Publish): ForkedRenderJobRenderer | undefined {
		const system = platform();
		if (system === "darwin" || system === "linux") return new ForkedRenderJobRenderer(system, entry, publish);
	}

	async render({ projectDirectory, target, signal, reportProgress, beginPublication }: RenderInput): Promise<string> {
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
			await runWorker(this.system, this.entry, work, request, job, signal, reportProgress);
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
	system: GroupPlatform,
	entry: URL,
	work: string,
	request: string,
	job: string,
	signal: AbortSignal,
	reportProgress: RenderInput["reportProgress"],
) {
	const child = fork(entry, [], {
		execPath: process.execPath, execArgv: [], detached: true, cwd: work,
		// The allowlist also clears all other inherited Node settings, including NODE_PATH.
		env: {
			PATH: "/usr/bin:/bin", LANG: "C", TMPDIR: work, TMP: work, TEMP: work,
			NODE_OPTIONS: undefined, NODE_V8_COVERAGE: undefined,
		},
		stdio: ["ignore", "ignore", "ignore", "ipc"],
	});
	const pid = child.pid;
	const hasWorkerPid = pid !== undefined && pid > 1;
	let exited = false;
	const identity = hasWorkerPid ? captureGroupIdentity(system, pid, () => exited) : Promise.resolve(undefined);
	const signals = new Set<NodeJS.Signals>();
	const completion = Promise.withResolvers<number | null>();
	let stopping: Promise<void> | undefined;
	let exitTimer: ReturnType<typeof setTimeout> | undefined;
	let result: RenderWorkerResult | undefined;
	let failed = false;
	let canceledBySignal = false;
	let disconnectedBeforeStart = false;
	const stop = () => {
		clearTimeout(exitTimer);
		if (!hasWorkerPid) return;
		stopping ??= stopGroup(
			pid,
			async () => {
				const original = await identity;
				return original !== undefined && !exited && await readGroupIdentity(system, pid) === original;
			},
			() => exited,
			(sent) => { if (!exited && signal.aborted) signals.add(sent); },
		);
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
		else {
			result = message;
			if (message.kind === "failure") stop();
			else if (!exited && !stopping) exitTimer = setTimeout(fail, terminalExitMs);
		}
	});
	child.on("error", fail);
	child.once("exit", (code, exitSignal) => {
		exited = true;
		canceledBySignal = exitSignal !== null && signals.has(exitSignal);
		stop();
		// Node may omit close after the parent disconnects IPC locally.
		if (disconnectedBeforeStart) completion.resolve(code);
	});
	child.once("close", completion.resolve);
	signal.addEventListener("abort", stop, { once: true });
	try {
		if (!await identity) {
			fail();
			if (hasWorkerPid && !exited && child.connected) {
				disconnectedBeforeStart = true;
				child.disconnect();
			}
		} else if (!exited && !signal.aborted) {
			try {
				child.send(request, (error) => { if (error) fail(); });
			} catch {
				fail();
			}
		}
		const code = await completion.promise;
		stop();
		await stopping;
		if (result?.kind === "failure") {
			const message = result.code === "network-refused" ? "The render was refused by the network policy." : "The render failed.";
			throw new RenderJobError(message, result.frame);
		}
		if (failed || !exited) throw new RenderJobError("The render worker failed.");
		if (canceledBySignal || (code === 0 && result?.kind === "canceled")) signal.throwIfAborted();
		if (code !== 0 || result?.kind !== "success") throw new RenderJobError("The render worker did not complete.");
	} finally {
		signal.removeEventListener("abort", stop);
	}
}

async function captureGroupIdentity(system: GroupPlatform, pid: number, leaderExited: () => boolean) {
	for (let attempt = 1; attempt <= identityAttempts && !leaderExited(); attempt++) {
		const identity = await readGroupIdentity(system, pid);
		if (identity !== undefined) return identity;
		if (attempt < identityAttempts) await delay(pollIntervalMs);
	}
}

async function readGroupIdentity(system: GroupPlatform, pid: number): Promise<string | undefined> {
	try {
		if (system === "linux") {
			const stat = await readFile(`/proc/${pid}/stat`, "utf8");
			// The comm field can contain both spaces and closing parentheses.
			const commEnd = stat.lastIndexOf(") ");
			const fields = stat.slice(commEnd + 2).trim().split(/\s+/);
			const start = fields[19];
			if (commEnd >= 0 && fields[1] === String(process.pid) && fields[2] === String(pid) && start && /^\d+$/.test(start)) {
				return start;
			}
		} else {
			const output = await new Promise<string>((resolve, reject) => {
				execFile("/bin/ps", ["-p", String(pid), "-o", "ppid=", "-o", "pgid=", "-o", "lstart="], {
					env: { LC_ALL: "C", TZ: "UTC" }, timeout: 1_000, maxBuffer: 1024, encoding: "utf8",
				}, (error, stdout) => error ? reject(error) : resolve(stdout));
			});
			const [, parent, group, start] = /^(\d+)\s+(\d+)\s+([^\n]+)$/.exec(output.trim()) ?? [];
			if (parent === String(process.pid) && group === String(pid)) return start;
		}
	} catch {
		// A missing or unreadable leader cannot authorize a signal.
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

async function stopGroup(
	pid: number,
	stillOwned: () => Promise<boolean>,
	leaderExited: () => boolean,
	onSignal: (signal: NodeJS.Signals) => void,
) {
	let escalateAt: number | undefined;
	let killed = false;
	while (signalGroup(pid, 0) !== "gone") {
		const signal = escalateAt === undefined ? "SIGTERM" : performance.now() >= escalateAt ? "SIGKILL" : undefined;
		// Once the leader is reaped, a positive probe can also belong to a reused PGID.
		if (signal && !killed && !leaderExited() && await stillOwned() && !leaderExited()) {
			const state = signalGroup(pid, signal);
			if (state === "gone") return;
			if (state === "present") {
				onSignal(signal);
				if (signal === "SIGTERM") escalateAt = performance.now() + stopGraceMs;
				else killed = true;
			}
		}
		await delay(pollIntervalMs);
	}
}

async function removeStaging(work: string) {
	for (let retryMs = pollIntervalMs; ; retryMs = Math.min(retryMs * 2, maxStagingRetryMs)) {
		try {
			await rm(work, { recursive: true, force: true });
			return;
		} catch {
			await delay(retryMs);
		}
	}
}
