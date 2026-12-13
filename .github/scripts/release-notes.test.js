import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeRelease } from "./release-notes.js";

const notes = "### Features\n\n- Add a new command.\n";

test("a missing secret skips the provider", async ({ mock }) => {
  const request = mock.fn(async () => new Response(null, { status: 401 }));
  assert.equal(await summarizeRelease(notes, "", request), "");
  assert.equal(request.mock.callCount(), 0);
});

test("the Messages response supplies only its text blocks as the release summary", async () => {
  async function request(url, options) {
    const body = JSON.parse(options.body);
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    assert.equal(options.headers["x-api-key"], "test-key");
    assert.equal(body.tools, undefined);
    assert.deepEqual(body.thinking, { type: "between_tools" });
    assert.deepEqual(body.output_config, { effort: "low" });
    assert.equal(body.messages[0].content, notes);
    // Messages API envelope with representative blocks and redacted identifiers.
    return Response.json({
      id: "msg_fixture",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5-5",
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 47, output_tokens: 28 },
      content: [
        { type: "redacted_thinking", data: "fixture" },
        { type: "text", text: "The CLI can export MP4/GIF.", citations: null },
        { type: "text", text: "Use the render command.", citations: null },
      ],
    });
  }
  assert.equal(await summarizeRelease(notes, "test-key", request),
    "The CLI can export MP4/GIF. Use the render command.");
});

test("an unavailable provider leaves the raw notes as the fallback", async () => {
  assert.equal(await summarizeRelease(notes, "test-key", async () => {
    throw new Error("offline");
  }), "");
});

test("a response cannot add Markdown links or GitHub mentions", async () => {
  for (const text of ["[click](https://example.com)", "Notify @maintainer."]) {
    const request = async () => Response.json({
      stop_reason: "end_turn", content: [{ type: "text", text }],
    });
    assert.equal(await summarizeRelease(notes, "test-key", request), "");
  }
});

test("oversized release notes stay local", async ({ mock }) => {
  const request = mock.fn(async () => new Response(null, { status: 400 }));
  assert.equal(await summarizeRelease("x".repeat(12_001), "test-key", request), "");
  assert.equal(request.mock.callCount(), 0);
});
