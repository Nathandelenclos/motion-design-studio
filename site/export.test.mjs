import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { test } from "node:test";

const out = new URL("./out/", import.meta.url);

test("exports the index with prefixed links and styles", async () => {
  const page = await readFile(new URL("index.html", out), "utf8");
  const basePath = process.env.PAGES_BASE_PATH ?? "";
  assert.ok(page.includes(`href="${basePath}/getting-started/"`));
  assert.ok(page.includes(`href="${basePath}/_next/static/`));
  assert.equal(page.match(/href="#nd-page"/g)?.length, 1);
  assert.ok(page.includes('id="nd-page"'));
});

test("exports the documentation routes and the CLI reference", async () => {
  for (const route of [
    "getting-started", "concepts", "skills", "mcp", "providers",
    "providers/elevenlabs", "providers/openai", "license", "contributing",
  ]) {
    const page = await readFile(new URL(`${route}/index.html`, out), "utf8");
    assert.equal(page.match(/<h1(?:\s|>)/g)?.length, 1, route);
  }

  const cli = await readFile(new URL("cli/index.html", out), "utf8");
  assert.ok(cli.includes('id="init"'));
  assert.ok(cli.includes('id="render"'));
  assert.ok(cli.includes('id="voice"'));
  assert.ok(cli.includes('id="studio"'));
  assert.ok(cli.includes('id="mcp"'));
  const checkHeading = cli.indexOf('id="check"');
  assert.ok(checkHeading >= 0);
  const nextHeading = cli.indexOf("<h2", checkHeading);
  const checkSection = cli.slice(checkHeading, nextHeading < 0 ? undefined : nextHeading);
  assert.ok(checkSection.replace(/<[^>]*>/g, "").includes(
    "motion-design-studio check &lt;video&gt; [--json]",
  ));

  const guide = await readFile(new URL("getting-started/index.html", out), "utf8");
  assert.ok(guide.includes('id="render-an-mp4"'));
  assert.ok(guide.includes('id="open-the-studio"'));
});
