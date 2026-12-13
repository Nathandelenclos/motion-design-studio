import childProcess, { type ChildProcess, execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { keepRenderProcessesInWorkerGroup } from "./render-worker-process-group.js";

afterEach(() => vi.restoreAllMocks());

async function withDetachedChild(check: (pid: number, closed: Promise<unknown[]>) => void | Promise<void>) {
	if (process.platform !== "darwin" && process.platform !== "linux") {
		expect(["darwin", "linux"]).not.toContain(process.platform);
		return;
	}
	const group = keepRenderProcessesInWorkerGroup();
	const child = childProcess.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true });
	const closed = once(child, "close");
	try {
		await once(child, "spawn");
		if (child.pid === undefined) throw new Error("Missing child PID.");
		await check(child.pid, closed);
	} finally {
		child.kill("SIGKILL");
		group.restore();
		await closed;
	}
}

it("keeps a detached launch in the worker group", async () => {
	const groupId = (pid: number) => execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).trim();
	await withDetachedChild((pid) => {
		expect(groupId(pid)).toBe(groupId(process.pid));
	});
});

it.each(["SIGKILL", 9] as const)("redirects group signal %s to the tracked child", async (signal) => {
	await withDetachedChild(async (pid, closed) => {
		process.kill(-pid, signal);
		await expect(closed).resolves.toEqual([null, "SIGKILL"]);
	});
});

it.each(["SIGKILL", "SIGTERM", 9, undefined] as const)("refuses signal %s to an unknown group", (signal) => {
	const kill = vi.spyOn(process, "kill").mockReturnValue(true);
	const group = keepRenderProcessesInWorkerGroup();
	try {
		expect(() => process.kill(-321, signal)).toThrow("Refusing to signal an unverified render process group.");
		expect(kill).not.toHaveBeenCalled();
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
