import { execFile, fork, type ChildProcess } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RenderJobQueue } from "../application/render-job-queue.js";
import { ForkedRenderJobRenderer } from "./forked-render-job-renderer.js";

vi.mock("node:child_process", { spy: true });
vi.mock("node:fs/promises", { spy: true });
vi.mock("node:os", { spy: true });

const target = "videos/intro/out/intro.mp4";
const entry = new URL("file:///packaged-render-worker.mjs");
const pid = 12345;
const supported = process.platform === "darwin" || process.platform === "linux";
const identityProbeError = Object.assign(new Error("Cannot read group identity"), { cmd: "/bin/ps" });

function fakeRenderer(system: "darwin" | "linux" = "darwin") {
	vi.mocked(platform).mockReturnValueOnce(system);
	const started = Promise.withResolvers<{ cwd: string; job: string }>();
	const controller = new AbortController();
	const events = new EventEmitter();
	const send = vi.fn((raw: string, callback?: (error: null) => void) => {
		const { job } = JSON.parse(raw);
		started.resolve({ cwd: String(vi.mocked(fork).mock.calls[0]?.[2]?.cwd), job });
		callback?.(null);
	});
	const child = Object.assign(events, {
		pid, send, connected: true,
		disconnect: vi.fn(() => {
			child.connected = false;
			child.emit("disconnect");
		}),
	});
	vi.mocked(fork).mockReturnValueOnce(child as unknown as ChildProcess);
	let startTime = "1";
	const replaceOwner = () => { startTime = "2"; };
	if (system === "linux") {
		vi.mocked(readFile).mockImplementation(async () =>
			`${pid} (worker ) with spaces) S ${process.pid} ${pid} ${"0 ".repeat(16)}${startTime} 0`,
		);
	} else {
		vi.mocked(execFile).mockImplementation((file, args, _options, callback) => {
			expect(file).toBe("/bin/ps");
			expect(args).toEqual(["-p", String(pid), "-o", "ppid=", "-o", "pgid=", "-o", "lstart="]);
			callback?.(null, `${process.pid} ${pid} Sun Dec 13 12:00:0${startTime} 2026\n`, "");
			return child as unknown as ChildProcess;
		});
	}
	let groupAlive = true;
	const signalGroup = vi.spyOn(process, "kill").mockImplementation((group) => {
		expect(group).toBe(-pid);
		if (!groupAlive) throw Object.assign(new Error(), { code: "ESRCH" });
		return true;
	});
	const gone = () => { groupAlive = false; };
	const publish = vi.fn(async () => target);
	const input = {
		projectDirectory: tmpdir(), target, signal: controller.signal,
		reportProgress: vi.fn(), beginPublication: vi.fn(() => !controller.signal.aborted),
	};
	const renderer = ForkedRenderJobRenderer.create(entry, publish);
	if (!renderer) throw new Error("The fake platform must support worker process groups.");
	const exit = (code: number | null = 0, signal: NodeJS.Signals | null = null) => {
		child.emit("exit", code, signal);
		child.emit("close", code, signal);
	};
	const message = (data: object) => child.emit("message", JSON.stringify(data));
	return { renderer, input, controller, child, started: started.promise, publish, message, exit, gone, signalGroup, replaceOwner };
}

describe("forked render job renderer", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		vi.mocked(execFile).mockReset();
		vi.mocked(fork).mockReset();
		vi.mocked(readFile).mockReset();
		vi.mocked(platform).mockReset();
		vi.useRealTimers();
	});

	it("does not offer an adapter when POSIX process groups are unavailable", () => {
		vi.mocked(platform).mockReturnValueOnce("win32");
		expect(ForkedRenderJobRenderer.create(entry, vi.fn())).toBeUndefined();
		expect(fork).not.toHaveBeenCalled();
	});

	it("does not fork for a target outside the fixed output path", async () => {
		const { renderer, input } = fakeRenderer();
		await expect(renderer.render({ ...input, target: "videos/../out/intro.mp4" }))
			.rejects.toThrow("Invalid render target.");
		expect(fork).not.toHaveBeenCalled();
	});

	it("forks the fixed worker with only the required environment and IPC", async () => {
		const { renderer, input, started, gone, exit } = fakeRenderer();
		const result = renderer.render(input);
		const { cwd } = await started;
		expect(fork).toHaveBeenCalledWith(entry, [], {
			execPath: process.execPath, execArgv: [], detached: true, cwd,
			env: {
				PATH: "/usr/bin:/bin", LANG: "C", TMPDIR: cwd, TMP: cwd, TEMP: cwd,
				NODE_OPTIONS: undefined, NODE_V8_COVERAGE: undefined,
			},
			stdio: ["ignore", "ignore", "ignore", "ipc"],
		});
		gone();
		exit(1);
		await expect(result).rejects.toThrow("The render worker did not complete.");
	});

	it("forwards progress only for the current job", async () => {
		const { renderer, input, started, message, gone, exit } = fakeRenderer();
		const result = renderer.render(input);
		const { job } = await started;
		const progress = { phase: "rendering", renderedFrames: 5, totalFrames: 10, percentage: 50 };
		message({ kind: "progress", job: "older-job", ...progress });
		message({ kind: "progress", job, ...progress });
		expect(input.reportProgress.mock.calls).toEqual([[progress]]);
		gone();
		exit(1);
		await expect(result).rejects.toThrow("The render worker did not complete.");
	});

	it("publishes the verified artifact only after clean exit", async () => {
		const { renderer, input, publish, started, message, gone, exit } = fakeRenderer();
		const result = renderer.render(input);
		const { cwd, job } = await started;
		const stagedFile = join(cwd, "render.mp4");
		await writeFile(stagedFile, "video");
		message({ kind: "success", job });
		expect(publish).not.toHaveBeenCalled();
		gone();
		exit();
		await expect(result).resolves.toBe(target);
		expect(publish).toHaveBeenCalledWith(expect.objectContaining({ stagedFile, target }));
		await expect(lstat(cwd)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("starts the worker after a transient group identity probe failure", async () => {
		const { renderer, input, child, started, gone, exit } = fakeRenderer();
		vi.mocked(execFile).mockImplementationOnce((_file, _args, _options, callback) => {
			callback?.(identityProbeError, "", "");
			return child as unknown as ChildProcess;
		});
		const result = renderer.render(input);
		const { cwd } = await started;
		expect(execFile).toHaveBeenCalledTimes(2);
		expect(child.send).toHaveBeenCalledOnce();
		expect(child.disconnect).not.toHaveBeenCalled();
		gone();
		exit(1);
		await expect(result).rejects.toThrow("The render worker did not complete.");
		await expect(lstat(cwd)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it.each([false, true])("disconnects an unverified worker and waits for group cleanup (canceled: %s)", async (cancel) => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const { renderer, input, controller, child, signalGroup, gone, publish } = fakeRenderer();
		const probing = Promise.withResolvers<void>();
		vi.mocked(execFile).mockImplementation((_file, _args, _options, callback) => {
			probing.resolve();
			callback?.(identityProbeError, "", "");
			return child as unknown as ChildProcess;
		});
		const result = renderer.render(input);
		const rejected = expect(result).rejects.toThrow("The render worker failed.");
		await probing.promise;
		const cwd = String(vi.mocked(fork).mock.calls[0]?.[2]?.cwd);
		if (cancel) controller.abort();
		await vi.advanceTimersByTimeAsync(100);
		expect(execFile).toHaveBeenCalledTimes(3);
		expect(child.send).not.toHaveBeenCalled();
		expect(child.disconnect).toHaveBeenCalledOnce();
		child.emit("exit", 1, null);
		await vi.advanceTimersByTimeAsync(50);
		expect(rm).not.toHaveBeenCalled();
		expect(signalGroup).toHaveBeenCalledWith(-pid, 0);
		expect(signalGroup.mock.calls.every(([, signal]) => signal === 0)).toBe(true);
		gone();
		await vi.advanceTimersByTimeAsync(50);
		await rejected;
		expect(publish).not.toHaveBeenCalled();
		await expect(lstat(cwd)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it.each(["malformed", "oversized", "duplicate", "crash", "symlink"])(
		"rejects %s without publishing",
		async (scenario) => {
			const { renderer, input, child, started, message, gone, exit, publish } = fakeRenderer();
			const result = renderer.render(input);
			const rejected = expect(result).rejects.toThrow();
			const { cwd, job } = await started;
			if (scenario === "malformed") message({ kind: "success", job, destination: "/other" });
			if (scenario === "oversized") child.emit("message", " ".repeat(20_000));
			if (scenario === "duplicate") message({ kind: "success", job });
			if (scenario === "symlink") await symlink(entry, join(cwd, "render.mp4"));
			message({ kind: "success", job });
			gone();
			exit(scenario === "crash" ? 1 : 0);
			await rejected;
			expect(publish).not.toHaveBeenCalled();
			await expect(lstat(cwd)).rejects.toMatchObject({ code: "ENOENT" });
		},
	);

	it("preserves the reported render failure when cancellation races it", async () => {
		const { renderer, input, controller, started, message, gone, exit } = fakeRenderer();
		const result = renderer.render(input);
		const rejected = expect(result).rejects.toMatchObject({ frame: 17, message: "The render failed." });
		const { job } = await started;
		message({ kind: "failure", job, code: "render-failed", frame: 17 });
		controller.abort();
		gone();
		exit(null, "SIGTERM");
		await rejected;
	});

	it("stops a stuck worker as soon as it reports a network refusal", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const { renderer, input, started, message, signalGroup, gone, exit, publish } = fakeRenderer();
		const result = renderer.render(input);
		const rejected = expect(result).rejects.toMatchObject({
			frame: 17, message: "The render was refused by the network policy.",
		});
		const { cwd, job } = await started;
		message({ kind: "failure", job, code: "network-refused", frame: 17 });
		await vi.advanceTimersByTimeAsync(0);
		expect(signalGroup).toHaveBeenCalledWith(-pid, "SIGTERM");
		expect(rm).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(5000);
		expect(signalGroup).toHaveBeenCalledWith(-pid, "SIGKILL");
		gone();
		exit(null, "SIGKILL");
		await vi.advanceTimersByTimeAsync(50);
		await rejected;
		expect(publish).not.toHaveBeenCalled();
		await expect(lstat(cwd)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it.each(["success", "canceled"])("stops a worker that stays alive after reporting %s", async (kind) => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const { renderer, input, started, message, signalGroup, gone, exit, publish } = fakeRenderer();
		const result = renderer.render(input);
		const rejected = expect(result).rejects.toThrow("The render worker failed.");
		const { cwd, job } = await started;
		await writeFile(join(cwd, "render.mp4"), "video");
		message({ kind, job });
		await vi.advanceTimersByTimeAsync(4999);
		expect(signalGroup).not.toHaveBeenCalledWith(-pid, "SIGTERM");
		await vi.advanceTimersByTimeAsync(1);
		expect(signalGroup).toHaveBeenCalledWith(-pid, "SIGTERM");
		expect(rm).not.toHaveBeenCalled();
		gone();
		exit();
		await vi.advanceTimersByTimeAsync(50);
		await rejected;
		expect(publish).not.toHaveBeenCalled();
		await expect(lstat(cwd)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it.each(["darwin", "linux"] as const)("suspends signals to a replaced group leader on %s", async (system) => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const { renderer, input, controller, started, signalGroup, replaceOwner, exit, gone } = fakeRenderer(system);
		const result = renderer.render(input);
		const reason = new Error("Cancellation requested");
		const rejected = expect(result).rejects.toBe(reason);
		const { cwd } = await started;
		controller.abort(reason);
		await vi.advanceTimersByTimeAsync(0);
		expect(signalGroup).toHaveBeenCalledWith(-pid, "SIGTERM");
		replaceOwner();
		await vi.advanceTimersByTimeAsync(5000);
		expect(signalGroup).not.toHaveBeenCalledWith(-pid, "SIGKILL");
		exit(null, "SIGTERM");
		await vi.advanceTimersByTimeAsync(100);
		expect(rm).not.toHaveBeenCalled();
		gone();
		await vi.advanceTimersByTimeAsync(50);
		await rejected;
		await expect(lstat(cwd)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("suspends all signals if a group remains after its leader exits", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const { renderer, input, started, message, signalGroup, exit, gone, publish } = fakeRenderer();
		const result = renderer.render(input);
		const { cwd, job } = await started;
		await writeFile(join(cwd, "render.mp4"), "video");
		message({ kind: "success", job });
		exit();
		await vi.advanceTimersByTimeAsync(5000);
		expect(signalGroup.mock.calls.every(([, signal]) => signal === 0)).toBe(true);
		expect(rm).not.toHaveBeenCalled();
		expect(publish).not.toHaveBeenCalled();
		gone();
		await vi.advanceTimersByTimeAsync(50);
		await expect(result).resolves.toBe(target);
	});

	it("cancels a staged success before publication starts", async () => {
		const { renderer, input, controller, started, message, gone, exit, publish } = fakeRenderer();
		const result = renderer.render(input);
		const { cwd, job } = await started;
		await writeFile(join(cwd, "render.mp4"), "video");
		message({ kind: "success", job });
		const reason = new Error("Cancellation requested");
		vi.mocked(rm).mockRejectedValueOnce(new Error("Transient cleanup failure"));
		input.beginPublication.mockImplementationOnce(() => {
			controller.abort(reason);
			return false;
		});
		gone();
		exit();
		await expect(result).rejects.toBe(reason);
		expect(publish).not.toHaveBeenCalled();
		await expect(lstat(cwd)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it.each([true, false])("preserves the publisher outcome after publication wins (success: %s)", async (success) => {
		const { renderer, input, controller, started, message, gone, exit, publish } = fakeRenderer();
		const failure = new Error("publication failed");
		vi.mocked(rm).mockRejectedValueOnce(new Error("Transient cleanup failure"));
		publish.mockImplementationOnce(async () => {
			controller.abort();
			if (!success) throw failure;
			return target;
		});
		const result = renderer.render(input);
		const checked = success ? expect(result).resolves.toBe(target) : expect(result).rejects.toBe(failure);
		const { cwd, job } = await started;
		await writeFile(join(cwd, "render.mp4"), "video");
		message({ kind: "success", job });
		gone();
		exit();
		await checked;
		expect(input.beginPublication).toHaveBeenCalledOnce();
		await expect(lstat(cwd)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("backs off staging removal retries up to five seconds without releasing the slot", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const { renderer, input, started, gone, exit } = fakeRenderer();
		const attempts: number[] = [];
		const removing = Promise.withResolvers<void>();
		for (let attempt = 0; attempt < 9; attempt++) {
			vi.mocked(rm).mockImplementationOnce(async () => {
				attempts.push(performance.now());
				removing.resolve();
				throw new Error("Transient cleanup failure");
			});
		}
		const result = renderer.render(input);
		const rejected = expect(result).rejects.toThrow("The render worker did not complete.");
		const { cwd } = await started;
		gone();
		exit(1);
		await removing.promise;
		await vi.advanceTimersByTimeAsync(16_349);
		expect(attempts).toEqual([0, 50, 150, 350, 750, 1550, 3150, 6350, 11350]);
		expect(rm).toHaveBeenCalledTimes(9);
		expect(await lstat(cwd)).toBeDefined();
		await vi.advanceTimersByTimeAsync(1);
		await rejected;
		expect(rm).toHaveBeenCalledTimes(10);
		await expect(lstat(cwd)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("holds the queue past shutdown until exit, group disappearance and staging removal", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const { renderer, started, exit, gone, signalGroup, publish } = fakeRenderer();
		const expected = {
			videoSlug: "intro",
			media: { path: target, revision: null, parents: [] },
			receipt: { path: "videos/intro/render-receipts/intro.mp4.json", revision: null, parents: [] },
		};
		const queue = new RenderJobQueue(tmpdir(), {
			renderer: { async render(input) { await renderer.render(input); } },
			publication: { prepare: async () => expected, verify: async () => {}, publish: vi.fn() },
			id: () => "studio",
		}, { queued: 1, recent: 1 });
		queue.enqueue(expected);
		const { cwd } = await started;
		const removing = Promise.withResolvers<void>();
		const removed = Promise.withResolvers<void>();
		const remove = vi.mocked(rm).getMockImplementation() ?? rm;
		vi.mocked(rm).mockImplementationOnce(async (path, options) => {
			removing.resolve();
			await removed.promise;
			await remove(path, options);
		});
		const stopped = queue.shutdown();
		await vi.advanceTimersByTimeAsync(0);
		expect(signalGroup).toHaveBeenCalledWith(-pid, "SIGTERM");
		await vi.advanceTimersByTimeAsync(4999);
		expect(signalGroup).not.toHaveBeenCalledWith(-pid, "SIGKILL");
		await vi.advanceTimersByTimeAsync(1);
		expect(signalGroup).toHaveBeenCalledWith(-pid, "SIGKILL");
		exit(null, "SIGKILL");
		expect(rm).not.toHaveBeenCalled();
		gone();
		await vi.advanceTimersByTimeAsync(5000);
		await removing.promise;
		await expect(stopped).resolves.toBe("cleanup-pending");
		expect(queue.snapshot().rendering?.state).toBe("cancel-requested");
		removed.resolve();
		await vi.waitFor(() => expect(queue.snapshot().recent[0]?.state).toBe("canceled"));
		await expect(lstat(cwd)).rejects.toMatchObject({ code: "ENOENT" });
		expect(publish).not.toHaveBeenCalled();
	});

	it("publishes a tiny worker's output over real fork IPC", async () => {
		if (!supported) return;
		const directory = await mkdtemp(join(tmpdir(), "mds worker's fixture-"));
		try {
			const stub = join(directory, "stub.mjs");
			const ipc = new URL("./render-worker-ipc.ts", import.meta.url);
			vi.stubEnv("NODE_OPTIONS", "--require=./must-not-load.cjs");
			vi.stubEnv("NODE_V8_COVERAGE", join(directory, "must-not-write-coverage"));
			vi.stubEnv("NODE_PATH", directory);
			vi.stubEnv("NODE_DEBUG", "child_process");
			await writeFile(stub, `
				import assert from "node:assert/strict";
				import { writeFileSync } from "node:fs";
				import { createRenderWorkerSender, waitForRenderWorkerRequest } from ${JSON.stringify(ipc.href)};
				const environmentKeys = Object.keys(process.env).filter(
					(key) => process.platform !== "darwin" || key !== "__CF_USER_TEXT_ENCODING",
				);
				assert.deepEqual(environmentKeys.sort(), ["LANG", "PATH", "TEMP", "TMP", "TMPDIR"]);
				assert.deepEqual(process.execArgv, []);
				const { job } = JSON.parse(await waitForRenderWorkerRequest());
				const send = createRenderWorkerSender(job, (message) => {
					process.send(message, () => process.disconnect());
				});
				writeFileSync("render.mp4", "stub output");
				send({ kind: "success" });
			`);
			const publish = vi.fn(async () => target);
			const renderer = ForkedRenderJobRenderer.create(pathToFileURL(stub), publish);
			if (!renderer) throw new Error("The host must support worker process groups.");
			await expect(renderer.render({
				projectDirectory: directory, target, signal: new AbortController().signal,
				reportProgress() {}, beginPublication: () => true,
			})).resolves.toBe(target);
			expect(publish).toHaveBeenCalledOnce();
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	it.each(["timeout", "disconnect"])("exits with an error when the first request is missing (%s)", async (scenario) => {
		const directory = await mkdtemp(join(tmpdir(), "mds worker without request-"));
		try {
			const stub = join(directory, "stub.mjs");
			const ipc = new URL("./render-worker-ipc.ts", import.meta.url);
			await writeFile(stub, `
				import { waitForRenderWorkerRequest } from ${JSON.stringify(ipc.href)};
				const request = waitForRenderWorkerRequest();
				process.send("waiting");
				await request;
			`);
			const child = fork(stub, [], { execArgv: [], env: {}, stdio: ["ignore", "ignore", "ignore", "ipc"] });
			try {
				const signal = AbortSignal.timeout(scenario === "timeout" ? 12_000 : 3_000);
				const exited = expect(once(child, "exit", { signal })).resolves.toEqual([1, null]);
				const waiting = once(child, "message", { signal }).then(([status]) => {
					expect(status).toBe("waiting");
					if (scenario === "disconnect") child.disconnect();
				});
				await Promise.all([waiting, exited]);
			} finally {
				if (child.exitCode === null && child.signalCode === null) child.kill();
			}
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}, 15_000);
});
