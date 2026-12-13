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

it.each([
  {
    name: "studio",
    description: "Open the local Studio",
    usage: "studio",
  },
  {
    name: "mcp",
    description: "Start a project MCP server over stdio",
    usage: "mcp [--project <dir>] [--allowlist <file>]",
  },
])("includes the $name launcher documented by the CLI help", async ({ name, description, usage }) => {
  const output = { log: vi.fn(), error: vi.fn() };
  await expect(runCli(["--help"], output)).resolves.toBe(0);
  expect(output.log).toHaveBeenCalledWith(
    expect.stringContaining(`  ${name}  ${description}`),
  );
  await expect(runCli([name, "--help"], output)).resolves.toBe(0);
  expect(output.log).toHaveBeenLastCalledWith(`Usage: motion-design-studio ${usage}`);
  expect(commandReference()).toContain(
    `## \`${name}\`\n\n${description}\n\n\`\`\`sh\nmotion-design-studio ${usage}\n\`\`\``,
  );
});
