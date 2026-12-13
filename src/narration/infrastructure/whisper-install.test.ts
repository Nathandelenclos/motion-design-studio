import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { voiceAlignInstallCommand } from "../interface/commands.js";
import { withoutWhisperBuildProbe } from "./whisper-build.js";
import { verifyWhisperInstallation } from "./whisper-integrity.js";
import { installLocalWhisper } from "./whisper-cpp-word-aligner.js";

const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: run }));

it("removes staged files and leaves no executable installation after a model mismatch", async () => {
	const root = await mkdtemp(join(tmpdir(), "mds-whisper-test-"));
	const directory = join(root, "A workspace; $(unexpected) & quotes'");
	const fetcher = vi.fn(async () => new Response(new Uint8Array([0])));
	vi.stubGlobal("fetch", fetcher);
	run.mockImplementation((
		_node: string, args: string[], _options: unknown,
		callback: (error: Error | null, result?: unknown) => void,
	) => {
		const build = args[5];
		void mkdir(build).then(() => writeFile(
			join(build, process.platform === "win32" ? "main.exe" : "main"), "",
		)).then(() => callback(null, { stdout: "", stderr: "" }), callback);
	});
	const command = voiceAlignInstallCommand(({ configuration }) => installLocalWhisper(configuration ?? directory));
	try {
		await expect(command.run({}, { configuration: directory })).rejects.toMatchObject({
			code: "check-failed",
		});
		expect(fetcher).toHaveBeenCalledOnce();
		expect(run).toHaveBeenCalledOnce();
		const [node, args, options] = run.mock.calls[0];
		expect(node).toBe(process.execPath);
		expect(options.cwd).toContain(directory);
		expect(args.slice(0, 2)).toEqual(["--input-type=module", "-e"]);
		expect(args[2]).not.toContain("$(unexpected)");
		expect(args[5]).toContain(directory);
		expect(options.shell).toBeUndefined();
		expect(await readdir(directory)).toEqual([]);
	} finally {
		vi.unstubAllGlobals();
		await rm(root, { recursive: true, force: true });
	}
});

it("publishes an installation only after verifying the model and executable", async () => {
	const directory = await mkdtemp(join(tmpdir(), "mds-whisper-verified-"));
	const downloaded = "model";
	const executable = "executable";
	const digest = (data: string) => createHash("sha256").update(data).digest("hex");
	const integrity = {
		model: { bytes: downloaded.length, sha256: digest(downloaded) },
		windowsFiles: { "main.exe": digest(executable) },
	};
	vi.stubGlobal("fetch", async () => new Response(downloaded));
	run.mockImplementation((
		_node: string, args: string[], _options: unknown,
		callback: (error: Error | null, result?: unknown) => void,
	) => {
		const build = args[5];
		void mkdir(build).then(() => writeFile(
			join(build, process.platform === "win32" ? "main.exe" : "main"), executable,
		)).then(() => callback(null, { stdout: "", stderr: "" }), callback);
	});
	try {
		await installLocalWhisper(directory, undefined, integrity);
		const installed = join(directory, "whisper-1.5.5-base");
		expect(await readdir(directory)).toEqual(["whisper-1.5.5-base"]);
		await expect(verifyWhisperInstallation(installed, "ggml-base.bin", integrity)).resolves.toBe(true);
	} finally {
		vi.unstubAllGlobals();
		await rm(directory, { recursive: true, force: true });
	}
});

it("identifies the installation to move aside before repair", async () => {
	const directory = await mkdtemp(join(tmpdir(), "mds-whisper-repair-"));
	try {
		const installed = join(directory, "whisper-1.5.5-base");
		await mkdir(installed);
		const command = voiceAlignInstallCommand(() => installLocalWhisper(directory));
		await expect(command.run({}, {})).rejects.toMatchObject({
			code: "check-failed",
			message: expect.stringContaining(installed),
		});
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

it("removes the pinned Unix build's executable probe before compiling", () => {
	const makefile = "main: source.cpp\n\t$(CXX) source.cpp -o main\n\t./main -h\n\nbench: bench.cpp\n";
	expect(withoutWhisperBuildProbe(makefile)).toEqual(
		"main: source.cpp\n\t$(CXX) source.cpp -o main\n\nbench: bench.cpp\n",
	);
});

it("refuses an unexpected Unix build recipe instead of running it", () => {
	expect(() => withoutWhisperBuildProbe("main: source.cpp\n\t./main --help\n"))
		.toThrow("The pinned Whisper build recipe could not be verified.");
});
