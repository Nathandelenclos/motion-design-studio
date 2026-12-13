import childProcess, { type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { keepRenderProcessesInWorkerGroup } from "./render-worker-process-group.js";

afterEach(() => vi.restoreAllMocks());

it("keeps Chromium in the worker group before it starts and redirects Remotion's group kill", async () => {
	const child = Object.assign(new EventEmitter(), { pid: 321, kill: vi.fn(() => true) });
	const spawn = vi.spyOn(childProcess, "spawn").mockReturnValue(child as unknown as ChildProcess);
	const kill = vi.spyOn(process, "kill").mockReturnValue(true);
	const group = keepRenderProcessesInWorkerGroup();
	try {
		childProcess.spawn("chromium", ["--headless"], { detached: true });
		expect(spawn).toHaveBeenCalledWith("chromium", ["--headless"], { detached: false });
		process.kill(-321, "SIGKILL");
		expect(kill).not.toHaveBeenCalled();
		expect(child.kill).toHaveBeenCalledWith("SIGKILL");
		child.emit("close");
		await group.drain();
	} finally {
		group.restore();
	}
});

it("keeps the worker alive until FFmpeg closes and blocks new launches during drain", async () => {
	const child = new EventEmitter() as ChildProcess;
	const spawn = vi.spyOn(childProcess, "spawn").mockReturnValue(child);
	const group = keepRenderProcessesInWorkerGroup();
	try {
		childProcess.spawn("ffmpeg", ["-version"]);
		expect(spawn).toHaveBeenCalledWith("ffmpeg", ["-version"]);
		const closed = vi.fn();
		const drain = group.drain().then(closed);
		await Promise.resolve();
		expect(closed).not.toHaveBeenCalled();
		expect(() => childProcess.spawn("ffmpeg", [])).toThrow();
		child.emit("close");
		await drain;
		expect(closed).toHaveBeenCalledOnce();
	} finally {
		group.restore();
	}
});

it("does not start a child after cancellation during browser launch", () => {
	const spawn = vi.spyOn(childProcess, "spawn");
	const signal = AbortSignal.abort(new Error("Canceled by Studio"));
	const group = keepRenderProcessesInWorkerGroup(signal);
	try {
		expect(() => childProcess.spawn("chromium", { detached: true })).toThrow(signal.reason);
		expect(spawn).not.toHaveBeenCalled();
	} finally {
		group.restore();
	}
});
