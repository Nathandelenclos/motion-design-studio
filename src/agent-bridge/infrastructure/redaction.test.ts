import { expect, it } from "vitest";
import { secretRedaction } from "./redaction.js";

it.each([
  "At /Users/test/project then <b>literal</b>.",
  'At "/Users/test/project with spaces" then <b>literal</b>.',
  "At C:\\Users\\test\\project then <b>literal</b>.",
  "At file:///Users/test/project then <b>literal</b>.",
  "At \\\\server\\directory\\project then <b>literal</b>.",
])("masks a path across every split in %s", (source) => {
  const credential = "synthetic-credential\ncontinued";
  const text = `${credential}. ${source}`;
  const redaction = secretRedaction([credential]);
  const expected = "[redacted]. At [path] then <b>literal</b>.";
  expect(redaction.display(text)).toBe(expected);
  for (let split = 1; split < text.length; split++) {
    const chunks: string[] = [];
    const output = redaction.stream((chunk) => chunks.push(chunk));
    output.write(text.slice(0, split));
    output.write(text.slice(split));
    output.flush();
    expect(chunks.join(""), `split at ${split}`).toBe(expected);
  }
});

it("preserves markup, relative paths and web URLs while masking paths in JSON", () => {
  const { display } = secretRedaction([]);
  expect(display('{"file":"/Users/test/project","link":"https://example.test/a","relative":"src/file.ts"}'))
    .toBe('{"file":[path],"link":"https://example.test/a","relative":"src/file.ts"}');
});

it.each([
  ["**/Users/test/project**", "**[path]**"],
  ["</Users/test/project>", "<[path]>"],
  [String.raw`\"/Users/test/project\"`, "[path]"],
  [String.raw`{"file":"\/Users\/test\/project"}`, '{"file":[path]}'],
  [String.raw`{"message":"See \"/Users/test/my project\" now"}`, '{"message":"See [path] now"}'],
  [String.raw`{"message":"See:\"\/Users\/test\/my project\" now"}`, '{"message":"See:[path] now"}'],
  ["//server/share/project", "[path]"],
  ['"//server/share/my project"', "[path]"],
  [String.raw`\/\/server\/share\/project`, "[path]"],
  [String.raw`file:\/\/\/Users\/test\/project`, "[path]"],
  ["-I/Users/test/project", "-I[path]"],
  ["'/Users/test/project'", "[path]"],
  ["*/Users/test/project", "*[path]"],
  ["https://example.test/a", "https://example.test/a"],
  [String.raw`{"link":"https:\/\/example.test\/a"}`, String.raw`{"link":"https:\/\/example.test\/a"}`],
  ["<b>literal</b>", "<b>literal</b>"],
])("preserves the boundaries of %s in direct and streamed displays", (source, expected) => {
  const redaction = secretRedaction([]);
  expect(redaction.display(source)).toBe(expected);
  for (let split = 1; split < source.length; split++) {
    const chunks: string[] = [];
    const output = redaction.stream((chunk) => chunks.push(chunk));
    output.write(source.slice(0, split));
    output.write(source.slice(split));
    output.flush();
    expect(chunks.join(""), `split at ${split}`).toBe(expected);
  }
});
