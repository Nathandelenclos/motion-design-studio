import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { Studio } from "../app.js";
import { studioClient } from "../client.js";

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["MacIntel", "⌘K"],
  ["Win32", "Ctrl K"],
  ["Linux x86_64", "Ctrl K"],
])("labels the command palette shortcut for %s", (platform, shortcut) => {
  vi.stubGlobal("navigator", { platform });
  vi.stubGlobal("location", { hash: "#project" });
  const html = renderToStaticMarkup(createElement(Studio, { client: studioClient("fixture") }));
  expect(html).toContain(`<kbd>${shortcut}</kbd>`);
});
