#!/usr/bin/env node
import process from "node:process";
import { runCli } from "./run.js";

const args = process.argv.slice(2);
if (args[0] === "voice-align" || args[0] === "voice-align-install") {
  const operation = new AbortController();
  const cancel = () => operation.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    process.exitCode = await runCli(args, console, { signal: operation.signal });
  } finally {
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
} else {
  process.exitCode = await runCli(args, console);
}
