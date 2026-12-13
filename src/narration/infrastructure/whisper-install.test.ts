import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { voiceAlignInstallCommand } from "../interface/commands.js";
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
