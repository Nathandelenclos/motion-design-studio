import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runSpending } from "./spending.js";

let directory: string;
let project: string;
let configuration: string;

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "mds-spending-cli-"));
	project = join(directory, "project");
	configuration = join(directory, "config");
	await mkdir(project);
	await writeFile(
		join(project, "motion.json"),
		'{"budget":{"usdMicros":1000000}}',
	);
});
afterEach(() => rm(directory, { recursive: true, force: true }));

describe("spending commands", () => {
	it("reports zero recorded and reserved costs for a project with no calls", async () => {
		const output = { log: vi.fn(), error: vi.fn() };
		expect(
			await runSpending(["costs"], output, { project, configuration }),
		).toBe(0);
		expect(output.log).toHaveBeenCalledWith(
			expect.stringContaining("Total: $0.000000"),
		);
	});

	it.each([
		["costs-settle", "aabbccdd-eeff-1234-3456-aabbccddeeff"],
		["spending-grant", "200000"],
	])("requires a terminal confirmation for %s", async (name, value) => {
		const output = { log: vi.fn(), error: vi.fn() };
		expect(
			await runSpending([name, value], output, { project, configuration }),
		).toBe(1);
		expect(output.error).toHaveBeenCalledWith(
			"Run this command in an interactive terminal.",
		);
	});

	it("grants spending only after confirmation of the proposed amount", async () => {
		const output = { log: vi.fn(), error: vi.fn() };
		const confirm = vi.fn(async () => true);
		expect(
			await runSpending(["spending-grant", "200000"], output, {
				project,
				configuration,
				confirm,
			}),
		).toBe(0);
		expect(confirm).toHaveBeenCalledWith(expect.stringContaining("$0.200000"));
	});
});
