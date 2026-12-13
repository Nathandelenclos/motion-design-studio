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
const sendText = (text) => write({ method: "session/update", params: {
  sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
} });
let turn;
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
    if (mode === "limit") {
      process.stderr.write("x".repeat(1024 * 1024 - stdoutBytes));
    } else if (holds) {
      sendText("Waiting for Stop.");
    } else if (mode.startsWith("permission")) {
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
      }
      write({ id: "permit-fake", method: "session/request_permission", params: {
        sessionId, toolCall,
        options: [
          { optionId: "allow", kind: "allow_once", name: "Allow once" },
          { optionId: mode === "permission-ambiguous" ? "allow" : "deny", kind: "reject_once", name: "Deny" },
        ],
      } });
    } else {
      writeFileSync("tracked.txt", "Changed by fake agent\n");
      if (process.env.OPENAI_API_KEY) {
        const key = process.env.OPENAI_API_KEY;
        sendText(key.slice(0, 3));
        sendText(key.slice(3));
      }
      sendText(" <b>Agent output</b>");
      write({ id, result: { stopReason: "end_turn" } });
    }
  }
  if (id === "permit-fake" && !method) {
    sendText(message.result?.outcome.optionId === "allow" ? "Permission accepted." : "Permission denied.");
    write({ id: turn, result: { stopReason: "end_turn" } });
  }
}
