#!/usr/bin/env node
import process from "node:process";
import { createInterface } from "node:readline/promises";
import { runCli } from "./run.js";
import { runSpending } from "./spending.js";

const args = process.argv.slice(2);
const confirm =
	process.stdin.isTTY && process.stdout.isTTY
		? async (message: string) => {
				const prompt = createInterface({
					input: process.stdin,
					output: process.stdout,
				});
				try {
					return (
						(await prompt.question(`${message} [y/N] `))
							.trim()
							.toLowerCase() === "y"
					);
				} finally {
					prompt.close();
				}
			}
		: undefined;
process.exitCode =
	(await runSpending(args, console, { confirm })) ?? (await runCli(args, console));
