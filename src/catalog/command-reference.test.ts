import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { runCli } from "../cli/run.js";
import { commandReference } from "./command-reference.js";

it("keeps the published CLI reference in sync with the command catalog", async () => {
  const page = await readFile(
    new URL("../../site/content/docs/cli.mdx", import.meta.url),
    "utf8",
  );

  expect(page, "Run node scripts/update-cli-reference.js to regenerate the page.").toBe(
    commandReference(),
  );
});

it("includes the Studio launcher documented by the CLI help", async () => {
  const output = { log: vi.fn(), error: vi.fn() };
  await expect(runCli(["--help"], output)).resolves.toBe(0);
  expect(output.log).toHaveBeenCalledWith(
    expect.stringContaining("  studio  Open the local Studio"),
  );
  await expect(runCli(["studio", "--help"], output)).resolves.toBe(0);
  expect(output.log).toHaveBeenLastCalledWith("Usage: motion-design-studio studio");
  expect(commandReference()).toContain(
    "## `studio`\n\nOpen the local Studio\n\n```sh\nmotion-design-studio studio\n```",
  );
});
