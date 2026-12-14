import { expect, it } from "vitest";
import { reviewChanges } from "./agent-session.js";

it("omits absolute, traversing and mismatched Git paths", () => {
  const before = { staged: "", unstaged: "", status: [] };
  const names = ["/tmp/outside.txt", "../outside.txt", "a/../outside.txt", "C:\\outside.txt"];
  const after = {
    staged: [...names.map((path) => `diff --git a/${path} b/${path}\n`), "diff --git a/one b/two\n"].join(""),
    unstaged: "",
    status: names.map((path) => `?? ${path}`),
  };
  const identity = (text: string) => text;
  expect(reviewChanges(before, after, { redact: identity, display: identity })).toEqual({
    priorEdits: false, uncertain: true, staged: { files: [], omitted: true }, unstaged: null, untracked: [],
  });
});

it.each(["+", "-"])("omits diff lines containing a credential across %s lines", (change) => {
  const before = { staged: "", unstaged: "", status: [] };
  const patch = [
    "diff --git a/tracked.txt b/tracked.txt",
    "--- a/tracked.txt",
    "+++ b/tracked.txt",
    "@@ -1,2 +1,2 @@",
    `${change}fixture-first`,
    `${change === "+" ? "-" : "+"}replacement`,
    " fixture-second",
    "",
  ].join("\n");
  const redact = (text: string) => text.replaceAll("fixture-first\nfixture-second", "[redacted]");
  const result = reviewChanges(before, { ...before, staged: patch }, { redact, display: redact });
  expect(result.staged?.files[0]).toMatchObject({ path: "tracked.txt", lines: null });
});
