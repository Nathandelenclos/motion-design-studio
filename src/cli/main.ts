#!/usr/bin/env node
import process from "node:process";
import { runHelp } from "./help.js";

process.exitCode = runHelp(process.argv.slice(2), console);
