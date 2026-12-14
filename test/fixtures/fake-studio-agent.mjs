#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";

const mode = readFileSync("agent-mode.txt", "utf8").trim();
appendFileSync("agent-protocol.jsonl", JSON.stringify({ spawn: process.cwd(), env: Object.keys(process.env) }) + "\n");
const sessionId = "fake-session";
let stdoutBytes = 0;
const write = (value) => {
  const line = JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n";
  stdoutBytes += Buffer.byteLength(line);
  process.stdout.write(line);
};
const update = (update, id = sessionId) => write({ method: "session/update", params: { sessionId: id, update } });
const sendText = (text, id, messageId) => update({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } }, id);
let turn;
let promptCount = 0;
const permissionVariants = {
  "permission-read-multiple": { kind: "read", locations: [{ path: "tracked.txt" }, { path: "agent-mode.txt" }] },
  "permission-edit-extra": { rawInput: { path: "tracked.txt", diagnostics: "hidden payload" } },
  "permission-unknown-kind": { kind: "future-kind" },
  "permission-missing-kind": { kind: undefined },
  "permission-execute": { kind: "execute", locations: [], rawInput: { command: "git status --short" } },
  "permission-execute-cwd": { kind: "execute", locations: [], rawInput: { command: "git status --short", cwd: "another-directory" } },
  "permission-execute-location": { kind: "execute", locations: [{ path: "another-directory" }], rawInput: "git status --short" },
  "permission-execute-bidi": { kind: "execute", locations: [], rawInput: "git status \u202e--short" },
  "permission-fetch": { kind: "fetch", locations: [], rawInput: { url: "https://example.test/asset" } },
  "permission-fetch-credentials": { kind: "fetch", locations: [], rawInput: { url: "https://example-user:fixture@example.test/asset" } },
  "permission-fetch-scheme": { kind: "fetch", locations: [], rawInput: { url: "file:///tmp/fixture" } },
  "permission-search": { kind: "search", locations: [], rawInput: { pattern: "fixture" } },
  "permission-move": { kind: "move", rawInput: { source: "tracked.txt", destination: "moved.txt" } },
  "permission-move-missing-direction": { kind: "move", locations: [{ path: "tracked.txt" }, { path: "moved.txt" }] },
  "permission-display-title": { title: "x".repeat(4094) + " /" },
};
const holds = ["hold", "detached", "ignore-term"].includes(mode);
if (holds) {
  const ignore = mode === "ignore-term";
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { writeFileSync } from "node:fs";
    if (${ignore}) process.on("SIGTERM", () => writeFileSync("agent-child.term", "TERM"));
    setInterval(() => {}, 60000);
    writeFileSync("agent-child.pid", String(process.pid));
  `], { detached: mode !== "hold", stdio: "ignore" });
  child.unref();
}
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  appendFileSync("agent-protocol.jsonl", line + "\n");
  const { id, method } = message;
  if (method === "initialize") write({ id, result: { protocolVersion: 1 } });
  if (method === "session/new") write({ id, result: { sessionId } });
  if (method === "session/prompt") {
    turn = id;
    promptCount++;
    if (mode === "limit") {
      process.stderr.write("x".repeat(1024 * 1024 - stdoutBytes));
    } else if (holds) {
      sendText("Waiting for Stop.");
    } else if (mode === "turn-secret" || mode === "pending-secret") {
      const key = process.env.OPENAI_API_KEY ?? "";
      sendText(promptCount === 1 ? `Reply: ${key.slice(0, 7)}` : key.slice(7));
      if (mode === "turn-secret") write({ id, result: { stopReason: "end_turn" } });
    } else if (mode === "late-chunks") {
      if (promptCount === 1) {
        sendText("First reply.", sessionId, "first");
        write({ id, result: { stopReason: "end_turn" } });
        sendText("Idle late reply.", sessionId, "idle-late");
        sendText("Untagged idle reply.");
      } else {
        sendText("Late first reply.", sessionId, "first");
        sendText("Late idle reply.", sessionId, "idle-late");
        sendText("Second reply.", sessionId, "second");
        write({ id, result: { stopReason: "end_turn" } });
      }
    } else if (mode.startsWith("permission") || (mode === "studio-thread" && promptCount > 1)) {
      const toolCall = { title: "Edit scene", kind: "edit", locations: [{ path: "tracked.txt" }] };
      if (mode === "permission-incomplete") {
        delete toolCall.kind;
        delete toolCall.locations;
      } else if (mode === "permission-opaque") {
        delete toolCall.locations;
        toolCall.rawInput = { description: "Edit some files" };
      } else if (mode === "permission-long") {
        toolCall.locations = [
          { path: "a".repeat(1500) }, { path: "b".repeat(1500) }, { path: "last-file.txt" },
        ];
      } else if (mode === "permission-multiline") {
        delete toolCall.locations;
        toolCall.rawInput = { path: "tracked.txt", value: process.env.OPENAI_API_KEY };
      } else if (mode === "permission-path") {
        toolCall.locations = [{ path: "../outside.txt" }];
      } else if (mode === "permission-summary") {
        toolCall.locations = [{ path: `${process.cwd()}/tracked.txt` }];
        toolCall.rawInput = { path: "tracked.txt" };
        toolCall.rawOutput = "hidden payload";
      }
      const permission = { id: mode === "studio-thread" ? `studio-permission-${promptCount}` : "permit-fake", method: "session/request_permission", params: {
        sessionId, toolCall: { ...toolCall, ...permissionVariants[mode] },
        options: [
          { optionId: "allow", kind: "allow_once", name: "Allow once" },
          { optionId: mode === "permission-ambiguous" ? "allow" : "deny", kind: "reject_once", name: "Deny" },
        ],
      } };
      if (mode === "permission-id-budget") {
        for (let id = 0; id < 4096; id++) write({ id, method: "session/request_permission", params: null });
      }
      if (mode === "permission-pending-limit") {
        for (let id = 0; id < 16; id++) write({ ...permission, id });
      }
      write(permission);
      if (mode === "permission-duplicate-pending" || mode === "permission-duplicate-open-turn") write(permission);
      if (mode === "permission-duplicate-conflict") {
        write({ ...permission, params: {
          ...permission.params,
          options: permission.params.options.map((option) => ({
            ...option, optionId: option.optionId === "allow" ? "deny" : "allow",
          })),
        } });
      }
    } else {
      writeFileSync("tracked.txt", "Changed by fake agent\n");
      const key = process.env.OPENAI_API_KEY;
      if (key) {
        sendText(key.slice(0, 3));
        sendText(key.slice(3));
      }
      sendText(" <b>Agent output</b>");
      if (mode === "thread" || mode === "studio-thread") {
        sendText("foreign reply", "foreign-session");
        const step = { toolCallId: "edit-1", kind: "edit", status: "pending" };
        update({ sessionUpdate: "tool_call", ...step, title: `Edit ${process.cwd()}/tracked.txt`, rawInput: "hidden payload" });
        for (const [fields, id] of [
          [{ status: "completed" }, "foreign-session"],
          [{ toolCallId: "missing", status: "completed" }],
          [{ toolCallId: {}, status: "completed" }],
          [{ kind: "read", status: "completed" }],
          [{ status: "bogus" }],
          [{ status: "in_progress", rawOutput: "hidden payload" }],
          [{ status: "completed" }],
          [{ status: "in_progress" }],
        ]) update({ sessionUpdate: "tool_call_update", ...step, ...fields }, id);
        update({ sessionUpdate: "tool_call", ...step, kind: "other", title: "Unknown tool" });
        update({ sessionUpdate: "paid-approval", approval: "untrusted challenge" });
        sendText(` File: ${process.cwd().slice(0, 5)}`);
        sendText(`${process.cwd().slice(5)}/tracked.txt.`);
        const longLine = mode === "studio-thread" ? `\n${"a".repeat(900)}` : "";
        writeFileSync("tracked.txt", `Changed by fake agent\n${process.cwd()}/tracked.txt\n${key}${longLine}\n`);
        writeFileSync("untracked.txt", "New file\n");
        writeFileSync("untracked\nambiguous.txt", "New file\n");
      }
      write({ id, result: { stopReason: "end_turn" } });
    }
  }
  if (!method && (id === "permit-fake" || (mode === "studio-thread" && typeof id === "string" && id.startsWith("studio-permission-")))) {
    sendText(message.result?.outcome.optionId === "allow" ? "Permission accepted." : "Permission denied.");
    if (mode !== "permission-duplicate-open-turn") write({ id: turn, result: { stopReason: "end_turn" } });
  }
}
