import { fork, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { lstat, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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

function fakeRenderer() {
	vi.mocked(platform).mockReturnValueOnce("darwin");
	const started = Promise.withResolvers<{ cwd: string; job: string }>();
	const controller = new AbortController();
	const events = new EventEmitter();
	const send = vi.fn((raw: string, callback?: (error: null) => void) => {
		const { job } = JSON.parse(raw);
		started.resolve({ cwd: String(vi.mocked(fork).mock.calls[0]?.[2]?.cwd), job });
		callback?.(null);
	});
	const child = Object.assign(events, { pid, send });
	vi.mocked(fork).mockReturnValueOnce(child as unknown as ChildProcess);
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
	const renderer = new ForkedRenderJobRenderer(entry, publish);
	const exit = (code: number | null = 0, signal: NodeJS.Signals | null = null) => {
		child.emit("exit", code, signal);
		child.emit("close", code, signal);
	};
	const message = (data: object) => child.emit("message", JSON.stringify(data));
	return { renderer, input, controller, child, started: started.promise, publish, message, exit, gone, signalGroup };
}

describe("forked render job renderer", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.mocked(fork).mockReset();
		vi.mocked(platform).mockReset();
		vi.useRealTimers();
	});

	it("does not fork when POSIX process groups are unavailable", async () => {
		vi.mocked(platform).mockReturnValueOnce("win32");
		const renderer = new ForkedRenderJobRenderer(entry, vi.fn());
		await expect(renderer.render({
			projectDirectory: tmpdir(), target, signal: new AbortController().signal,
			reportProgress() {}, beginPublication: () => true,
		})).rejects.toThrow("Render worker process groups are unavailable on this platform.");
		expect(fork).not.toHaveBeenCalled();
	});

	it("does not fork for a target outside the fixed output path", async () => {
		const { renderer, input } = fakeRenderer();
		await expect(renderer.render({ ...input, target: "videos/../out/intro.mp4" }))
			.rejects.toThrow("Invalid render target.");
		expect(fork).not.toHaveBeenCalled();
	});

	it("forwards current progress and publishes the verified artifact after clean exit", async () => {
		const { renderer, input, publish, started, message, gone, exit } = fakeRenderer();
		const result = renderer.render(input);
		const { cwd, job } = await started;
		expect(fork).toHaveBeenCalledWith(entry, [], {
			execPath: process.execPath, execArgv: [], detached: true, cwd,
			env: { PATH: "/usr/bin:/bin", LANG: "C", TMPDIR: cwd, TMP: cwd, TEMP: cwd },
			stdio: ["ignore", "ignore", "ignore", "ipc"],
		});
		const progress = { phase: "rendering", renderedFrames: 5, totalFrames: 10, percentage: 50 };
		message({ kind: "progress", job: "older-job", ...progress });
		message({ kind: "progress", job, ...progress });
		expect(input.reportProgress.mock.calls).toEqual([[progress]]);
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

	it("cancels a staged success before publication starts", async () => {
		const { renderer, input, controller, started, message, gone, exit, publish } = fakeRenderer();
		const result = renderer.render(input);
		const { cwd, job } = await started;
		await writeFile(join(cwd, "render.mp4"), "video");
		message({ kind: "success", job });
		const reason = new Error("Cancellation requested");
		input.beginPublication.mockImplementationOnce(() => {
			controller.abort(reason);
			return false;
		});
		gone();
		exit();
		await expect(result).rejects.toBe(reason);
		expect(publish).not.toHaveBeenCalled();
	});

	it.each([true, false])("preserves the publisher outcome after publication wins (success: %s)", async (success) => {
		const { renderer, input, controller, started, message, gone, exit, publish } = fakeRenderer();
		const failure = new Error("publication failed");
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
	});

	it("holds the queue past shutdown until exit, group disappearance and staging removal", async () => {
		vi.useFakeTimers();
		const { renderer, started, exit, gone, signalGroup } = fakeRenderer();
		const queue = new RenderJobQueue(tmpdir(), { renderer, id: () => "studio" }, { queued: 1, recent: 1 });
		queue.enqueue(target);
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
	});

	it("publishes a tiny worker's output over real fork IPC", async () => {
		if (!supported) return;
		const directory = await mkdtemp(join(tmpdir(), "mds worker's fixture-"));
		try {
			const stub = join(directory, "stub.mjs");
			await writeFile(stub, `
				import { writeFileSync } from "node:fs";
				process.once("message", (raw) => {
					const { job } = JSON.parse(raw);
					writeFileSync("render.mp4", "stub output");
					process.send(JSON.stringify({ kind: "success", job }), () => process.disconnect());
				});
			`);
			const publish = vi.fn(async () => target);
			const renderer = new ForkedRenderJobRenderer(pathToFileURL(stub), publish);
			await expect(renderer.render({
				projectDirectory: directory, target, signal: new AbortController().signal,
				reportProgress() {}, beginPublication: () => true,
			})).resolves.toBe(target);
			expect(publish).toHaveBeenCalledOnce();
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
});
