import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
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
