import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startStudio } from "../studio/server/start.js";
import { runStudio } from "./studio.js";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));
vi.mock("../studio/server/start.js", () => ({ startStudio: vi.fn() }));
vi.mock("node:process", async (importOriginal) => {
  const { default: process } = await importOriginal<{ default: typeof import("node:process") }>();
  return {
    default: { cwd: () => process.cwd(), platform: process.platform, on: vi.fn(), off: vi.fn() },
  };
});

const directories: string[] = [];
const launchToken = "fixture-launch-token";

afterEach(async () => {
  vi.resetAllMocks();
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("Studio CLI", () => {
  it.each([true, false])(
    "opens the start file with terminal output set to %s",
    async (stdoutIsTTY) => {
      const directory = await mkdtemp(join(tmpdir(), "mds-cli-studio-"));
      directories.push(directory);
      const startFile = join(directory, "start file.html");
      await writeFile(startFile, `http://127.0.0.1:3100/#${launchToken}`, { mode: 0o600 });
      const output = { log: vi.fn(), error: vi.fn() };
      const browser = Object.assign(new EventEmitter(), { unref: vi.fn() });
      vi.mocked(startStudio).mockResolvedValue({
        origin: "http://127.0.0.1:3100",
        startFile,
        close: vi.fn(async () => {}),
      });
      vi.mocked(spawn).mockReturnValue(browser as unknown as ReturnType<typeof spawn>);

      await expect(runStudio([], output, { project: directory, stdoutIsTTY })).resolves.toBe(0);
      const startUrl = pathToFileURL(startFile).href;
      expect(startStudio).toHaveBeenCalledWith(directory, undefined);
      expect(spawn).toHaveBeenCalledOnce();
      expect(vi.mocked(spawn).mock.calls[0]?.[1]).toContain(startUrl);
      expect(JSON.stringify(vi.mocked(spawn).mock.calls)).not.toContain(launchToken);
      expect(output.log.mock.calls).toEqual(stdoutIsTTY ? [[`Open Studio: ${startUrl}`]] : []);
      expect(JSON.stringify(output.log.mock.calls)).not.toContain(launchToken);
      expect(output.error).not.toHaveBeenCalled();
    },
  );

  it("prints help without launching the server", async () => {
    const output = { log: vi.fn(), error: vi.fn() };
    await expect(runStudio(["--help"], output)).resolves.toBe(0);
    expect(output.log).toHaveBeenCalledWith("Usage: motion-design-studio studio");
    expect(startStudio).not.toHaveBeenCalled();
  });

  it("returns usage status for unsupported arguments", async () => {
    const output = { log: vi.fn(), error: vi.fn() };
    await expect(runStudio(["--host"], output)).resolves.toBe(2);
    expect(output.error).toHaveBeenCalledWith(
      expect.stringContaining("Unsupported Studio arguments"),
    );
    expect(startStudio).not.toHaveBeenCalled();
  });

  it("returns a startup error without leaking the failure detail or opening a browser", async () => {
    const output = { log: vi.fn(), error: vi.fn() };
    vi.mocked(startStudio).mockRejectedValue(new Error(launchToken));
    await expect(runStudio([], output)).resolves.toBe(1);
    expect(output.error).toHaveBeenCalledWith(expect.stringContaining("Studio could not start"));
    expect(JSON.stringify(output.error.mock.calls)).not.toContain(launchToken);
    expect(spawn).not.toHaveBeenCalled();
  });
});
