import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { runRenderWorker } from "./render-worker.js";
import * as ipc from "./render-worker-ipc.js";
import * as groups from "./render-worker-process-group.js";

it("returns a scoped artifact and holds the worker through child cleanup", async () => {
	const work = await mkdtemp(join(await realpath(tmpdir()), "mds-worker-test-"));
	const job = "12345678-1234-1234-1234-123456789abc";
	vi.spyOn(ipc, "waitForRenderWorkerRequest").mockResolvedValue(JSON.stringify({
		kind: "start", job, projectDirectory: work, videoSlug: "intro", format: "gif",
	}));
	vi.spyOn(process, "cwd").mockReturnValue(work);
	const send = vi.spyOn(process, "send").mockImplementation((_raw, done) => {
		if (typeof done === "function") done(null);
		return true;
	});
	const cleanup = Promise.withResolvers<void>();
	const drain = vi.fn(() => cleanup.promise);
	vi.spyOn(groups, "keepRenderProcessesInWorkerGroup").mockReturnValue({ drain, restore() {} });
	const stageRender = vi.fn(async () => {
		const exportPath = join(work, "video.gif");
		await writeFile(exportPath, "fake media");
		return { exportPath, extension: "gif", loudnessWarning: undefined, durationSeconds: 1,
			sources: { paths: [], readStartedAt: 0 } };
	});
	const done = vi.fn();
	const task = runRenderWorker(async () => ({ errors: [], videos: [{ id: "intro", codec: "gif", title: "Intro",
		format: { width: 32, height: 32 }, fps: 30, durationInFrames: 30, scenes: [] }] }), { stageRender }).then(done);
	try {
		await vi.waitFor(() => expect(drain).toHaveBeenCalledOnce());
		expect(send.mock.calls.map(([raw]) => ipc.readRenderWorkerMessage(raw, job))).toContainEqual({ kind: "success" });
		expect(await readFile(join(work, "render.gif"), "utf8")).toBe("fake media");
		expect(done).not.toHaveBeenCalled();
	} finally {
		cleanup.resolve();
		await task.finally(async () => {
			vi.restoreAllMocks();
			await rm(work, { recursive: true, force: true });
		});
	}
});
