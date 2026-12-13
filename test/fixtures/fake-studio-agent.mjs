#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";

const mode = readFileSync("agent-mode.txt", "utf8").trim();
appendFileSync("agent-protocol.jsonl", JSON.stringify({ spawn: process.cwd(), env: Object.keys(process.env) }) + "\n");
const sessionId = "fake-session";
const write = (value) => console.log(JSON.stringify({ jsonrpc: "2.0", ...value }));
const sendText = (text) => write({ method: "session/update", params: {
  sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
} });
let turn;
if (mode === "hold") {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], { stdio: "ignore" });
  writeFileSync("agent-child.pid", String(child.pid));
  process.on("SIGTERM", () => { child.kill(); });
  child.on("exit", () => process.exit(0));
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
      process.stderr.write("x".repeat(1024 * 1024));
    } else if (mode === "hold") {
      sendText("Waiting for Stop.");
    } else if (mode === "permission") {
      write({ id: "permit-fake", method: "session/request_permission", params: {
        sessionId,
        toolCall: { title: "Edit scene", kind: "edit", locations: [{ path: "tracked.txt" }] },
        options: [
          { optionId: "allow", kind: "allow_once", name: "Allow once" },
          { optionId: "deny", kind: "reject_once", name: "Deny" },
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
    sendText(message.result?.outcome.optionId === "deny" ? "Permission denied." : "Permission accepted.");
    write({ id: turn, result: { stopReason: "end_turn" } });
  }
}
