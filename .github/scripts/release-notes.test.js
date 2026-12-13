import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeRelease } from "./release-notes.js";

const notes = "### Features\n\n- Add a new command.\n";

test("a missing secret skips the provider", async () => {
  const request = () => assert.fail("The provider must not be called");
  assert.equal(await summarizeRelease(notes, "", request), "");
});

test("a provider response supplies a single plain-text summary", async () => {
  async function request(url, options) {
    const body = JSON.parse(options.body);
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    assert.equal(options.headers["x-api-key"], "test-key");
    assert.equal(body.tools, undefined);
    assert.equal(body.messages[0].content, notes);
    return Response.json({
      stop_reason: "end_turn",
      content: [{ type: "text", text: "The CLI gains a new command." }],
    });
  }
  assert.equal(await summarizeRelease(notes, "test-key", request), "The CLI gains a new command.");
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

test("oversized release notes stay local", async () => {
  const request = () => assert.fail("The provider must not be called");
  assert.equal(await summarizeRelease("x".repeat(12_001), "test-key", request), "");
});
