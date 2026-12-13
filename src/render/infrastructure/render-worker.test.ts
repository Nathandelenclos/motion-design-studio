import childProcess, { type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RenderNetworkError } from "./render-network.js";
import { runRenderWorker } from "./render-worker.js";
import * as ipc from "./render-worker-ipc.js";
import * as groups from "./render-worker-process-group.js";

const job = "12345678-1234-1234-1234-123456789abc";
const keepRenderProcessesInWorkerGroup = groups.keepRenderProcessesInWorkerGroup;
const prepared = { errors: [], videos: [{
	id: "intro", codec: "gif" as const, title: "Intro",
	format: { width: 32, height: 32 }, fps: 30, durationInFrames: 30, scenes: [],
}] };
const prepare = vi.fn(async () => prepared);
const stageRender = vi.fn(stageArtifact);
const drain = vi.fn(async () => {});
let work: string;
let messages: unknown[];

async function stageArtifact() {
	const exportPath = join(work, "video.gif");
	await writeFile(exportPath, "fake media");
	return { exportPath, extension: "gif", loudnessWarning: undefined, durationSeconds: 1,
		sources: { paths: [], readStartedAt: 0 } };
}

function request(projectDirectory: string) {
	return JSON.stringify({ kind: "start", job, projectDirectory, videoSlug: "intro", format: "gif" });
}

function run() {
	return runRenderWorker(prepare, { stageRender });
}

beforeEach(async () => {
	vi.clearAllMocks();
	work = await mkdtemp(join(await realpath(tmpdir()), "mds-worker-test-"));
	messages = [];
	vi.spyOn(ipc, "waitForRenderWorkerRequest").mockResolvedValue(request(work));
	vi.spyOn(process, "cwd").mockReturnValue(work);
	vi.spyOn(process, "send").mockImplementation((raw, done) => {
		messages.push(ipc.readRenderWorkerMessage(raw, job));
		if (typeof done === "function") done(null);
		return true;
	});
	vi.spyOn(groups, "keepRenderProcessesInWorkerGroup").mockReturnValue({ drain, restore() {} });
});

afterEach(async () => {
	vi.restoreAllMocks();
	await rm(work, { recursive: true, force: true });
});

it("stages the artifact under the fixed worker filename before reporting success", async () => {
	await run();
	expect(messages.at(-1)).toEqual({ kind: "success" });
	expect(await readFile(join(work, "render.gif"), "utf8")).toBe("fake media");
});

it("keeps the worker running after success until child cleanup finishes", async () => {
	const cleanup = Promise.withResolvers<void>();
	drain.mockReturnValueOnce(cleanup.promise);
	const done = vi.fn();
	const task = run().then(done);
	try {
		await vi.waitFor(() => {
			expect(messages.at(-1)).toEqual({ kind: "success" });
			expect(drain).toHaveBeenCalled();
		});
		expect(await readFile(join(work, "render.gif"), "utf8")).toBe("fake media");
		expect(done).not.toHaveBeenCalled();
	} finally {
		cleanup.resolve();
		await task;
	}
	expect(drain).toHaveBeenCalledOnce();
});

it("drains a running child before exiting after an IPC disconnect", async () => {
	const disconnectError = new Error("IPC channel closed");
	const draining = Promise.withResolvers<void>();
	const group = keepRenderProcessesInWorkerGroup();
	vi.mocked(groups.keepRenderProcessesInWorkerGroup).mockReturnValueOnce({
		...group,
		drain: () => {
			draining.resolve();
			return group.drain();
		},
	});
	let child: ChildProcess | undefined;
	stageRender.mockImplementationOnce(async () => {
		child = childProcess.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
		await once(child, "spawn");
		process.rawListeners("disconnect").at(-1)?.();
		return stageArtifact();
	});
	vi.spyOn(process, "send").mockImplementation((raw, done) => {
		const message = ipc.readRenderWorkerMessage(raw, job);
		if (typeof done === "function") done(typeof message === "object" && message.kind === "progress" ? null : disconnectError);
		return true;
	});
	const settled = vi.fn();
	const task = run().catch(settled);
	try {
		await vi.waitFor(() => {
			expect(child?.pid).toBeDefined();
			expect(child?.exitCode).toBeNull();
			expect(child?.signalCode).toBeNull();
			expect(vi.mocked(process.send)).toHaveBeenLastCalledWith(JSON.stringify({ job, kind: "canceled" }), expect.any(Function));
		});
		await Promise.race([draining.promise, task]);
		expect(settled).not.toHaveBeenCalled();
	} finally {
		child?.kill("SIGKILL");
		try {
			await task;
		} finally {
			group.restore();
		}
	}
	expect(settled).toHaveBeenCalledWith(disconnectError);
});

it.each(["selectComposition() got cancelled", "renderMedia() got cancelled"])(
	"reports cancellation for an aborted Remotion call (%s)",
	async (message) => {
		stageRender.mockImplementationOnce(async () => {
			process.rawListeners("disconnect").at(-1)?.();
			throw new Error(message);
		});
		await run();
		expect(messages.at(-1)).toEqual({ kind: "canceled" });
	},
);

it("does not start rendering when the worker is canceled during preparation", async () => {
	prepare.mockImplementationOnce(async () => {
		process.rawListeners("disconnect").at(-1)?.();
		return prepared;
	});
	await run();
	expect(messages.at(-1)).toEqual({ kind: "canceled" });
	expect(stageRender).not.toHaveBeenCalled();
});

it("refuses a project directory whose real path differs from the request", async () => {
	const project = join(work, "project");
	await symlink(work, project, "junction");
	vi.mocked(ipc.waitForRenderWorkerRequest).mockResolvedValueOnce(request(project));
	await run();
	expect(messages.at(-1)).toEqual({ kind: "failure", code: "render-failed", frame: undefined });
	expect(prepare).not.toHaveBeenCalled();
});

it("reports a network refusal without the blocked origin", async () => {
	stageRender.mockRejectedValueOnce(new RenderNetworkError("https://private.example"));
	await run();
	expect(messages.at(-1)).toEqual({ kind: "failure", code: "network-refused", frame: undefined });
});

it.each([[-1, undefined], [3, 3], [3.5, undefined]])("only reports a valid failing frame (%s)", async (frame, expected) => {
	stageRender.mockRejectedValueOnce(Object.assign(new Error("private diagnostic"), { frame }));
	await run();
	expect(messages.at(-1)).toEqual({ kind: "failure", code: "render-failed", frame: expected });
});
