import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeSpending, readPaidCall } from "../catalog/compose.js";
import { runCli } from "./run.js";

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

function reserveUnattended() {
	const spending = composeSpending(project, configuration);
	const request = readPaidCall({
		provider: "openai",
		port: "speech-synthesizer",
		command: "voice",
		entryPoint: "cli",
		generationKey: "a".repeat(64),
		estimate: 200_000,
	});
	return spending.reserve.execute([request], {
		kind: "unattended",
		maxCost: request.estimate,
	});
}

describe("spending commands", () => {
	it("reports zero recorded and reserved costs for a project with no calls", async () => {
		const output = { log: vi.fn(), error: vi.fn() };
		expect(await runCli(["costs"], output, { project, configuration })).toBe(0);
		expect(output.log).toHaveBeenCalledWith(
			expect.stringContaining("Total: $0.000000"),
		);
	});

	it("rejects costs when the project manifest is missing", async () => {
		await rm(join(project, "motion.json"));
		const output = { log: vi.fn(), error: vi.fn() };
		expect(await runCli(["costs"], output, { project, configuration })).toBe(1);
		expect(output.error).toHaveBeenCalledWith(
			"No motion.json in the project directory.",
		);
	});

	it("shows the audit journal without writing project or configuration files", async () => {
		const output = { log: vi.fn(), error: vi.fn() };
		await writeFile(
			join(project, "spending-audit.jsonl"),
			'{"outcome":"approved"}\n',
		);
		expect(
			await runCli(["spending-log"], output, { project, configuration }),
		).toBe(0);
		expect(output.log).toHaveBeenLastCalledWith(
			"No spending decisions recorded.",
		);
		expect(
			await runCli(["spending-log", "forged"], output, {
				project,
				configuration,
			}),
		).toBe(1);
		expect(await readdir(project)).toEqual([
			"motion.json",
			"spending-audit.jsonl",
		]);
		await expect(readdir(configuration)).rejects.toMatchObject({
			code: "ENOENT",
		});
	});

	it.each([
		["costs-settle", "aabbccdd-eeff-1234-3456-aabbccddeeff"],
		["spending-grant", "200000"],
		["spending-grant", "--revoke"],
	])("requires a terminal confirmation for %s", async (name, value) => {
		const output = { log: vi.fn(), error: vi.fn() };
		expect(
			await runCli([name, value], output, { project, configuration }),
		).toBe(1);
		expect(output.error).toHaveBeenCalledWith(
			"Run this command in an interactive terminal.",
		);
	});

	it("records an unresolved call after terminal confirmation", async () => {
		const guard = composeSpending(project, configuration);
		const request = readPaidCall({
			generationKey: "a".repeat(64),
			provider: "openai",
			port: "speech-synthesizer",
			command: "voice",
			entryPoint: "cli",
			estimate: 200_000,
		});
		const [permit] = await guard.reserve.execute([request], {
			kind: "confirmed",
			maxCost: request.estimate,
		});
		const { callId } = permit;
		await permit.consume();
		await guard.settle.execute(callId, "uncertain");
		const output = { log: vi.fn(), error: vi.fn() };
		const confirm = vi.fn(async () => true);

		expect(
			await runCli(["costs-settle", callId], output, {
				project,
				configuration,
				terminal: { stdinIsTTY: true, stdoutIsTTY: true, confirm },
			}),
		).toBe(0);
		expect(confirm).toHaveBeenCalledWith(
			expect.stringContaining(`Record call ${callId} ($0.200000)`),
		);
		expect(
			JSON.parse(await readFile(join(project, ".mds", "costs.jsonl"), "utf8")),
		).toMatchObject({ callId, outcome: "uncertain" });
		expect(
			await runCli(["spending-log", "--json"], output, {
				project,
				configuration,
			}),
		).toBe(0);
		expect(JSON.parse(output.log.mock.lastCall?.[0])).toMatchObject({
			entries: [
				{ callId, event: "reservation" },
				{
					callId,
					event: "settlement",
					actor: "terminal",
					operation: "costs-settle",
					outcome: "uncertain",
					estimateUsdMicros: 200_000,
					settledUsdMicros: 200_000,
				},
			],
		});
	});

	it("grants spending only after confirmation of the proposed amount", async () => {
		const output = { log: vi.fn(), error: vi.fn() };
		const confirm = vi.fn(async () => true);
		expect(
			await runCli(["spending-grant", "200000"], output, {
				project,
				configuration,
				terminal: { stdinIsTTY: true, stdoutIsTTY: true, confirm },
			}),
		).toBe(0);
		expect(confirm).toHaveBeenCalledWith(expect.stringContaining("$0.200000"));
		await expect(reserveUnattended()).resolves.toHaveLength(1);
	});
	it("declines the grant when the person answers no", async () => {
		const output = { log: vi.fn(), error: vi.fn() };
		const confirm = vi.fn(async () => false);
		expect(
			await runCli(["spending-grant", "200000"], output, {
				project,
				configuration,
				terminal: { stdinIsTTY: true, stdoutIsTTY: true, confirm },
			}),
		).toBe(1);
		expect(output.error).toHaveBeenCalledWith("The action was declined.");
		await expect(readdir(configuration)).rejects.toMatchObject({
			code: "ENOENT",
		});
	});

	it("identifies the same canonical project in the prompt and the saved grant", async () => {
		const output = { log: vi.fn(), error: vi.fn() };
		const confirm = vi.fn(async () => true);
		expect(
			await runCli(["spending-grant", "200000"], output, {
				project,
				configuration,
				terminal: { stdinIsTTY: true, stdoutIsTTY: true, confirm },
			}),
		).toBe(0);
		const identity = await realpath(project);
		expect(confirm).toHaveBeenCalledWith(
			expect.stringContaining(JSON.stringify(identity)),
		);
		const folder = join(configuration, "spending-grants");
		const [file] = await readdir(folder);
		expect(
			JSON.parse(await readFile(join(folder, file), "utf8")),
		).toMatchObject({
			project: identity,
			total: 200000,
		});
	});

	it.each(["--revoke", "0"])(
		"revokes a grant with %s after confirmation",
		async (value) => {
			const output = { log: vi.fn(), error: vi.fn() };
			const confirm = vi.fn(async () => true);
			const invocation = {
				project,
				configuration,
				terminal: { stdinIsTTY: true, stdoutIsTTY: true, confirm },
			};
			expect(
				await runCli(["spending-grant", "200000"], output, invocation),
			).toBe(0);

			expect(await runCli(["spending-grant", value], output, invocation)).toBe(
				0,
			);
			expect(confirm).toHaveBeenLastCalledWith(
				expect.stringContaining("Revoke"),
			);
			expect(await readdir(join(configuration, "spending-grants"))).toEqual([]);
			await expect(reserveUnattended()).rejects.toMatchObject({
				code: "confirmation-required",
			});
		},
	);
	it.each([
		{ stdinIsTTY: false, stdoutIsTTY: true },
		{ stdinIsTTY: true, stdoutIsTTY: false },
	])(
		"requires both terminal streams for approval ($stdinIsTTY, $stdoutIsTTY)",
		async (streams) => {
			const output = { log: vi.fn(), error: vi.fn() };
			const confirm = vi.fn(async () => true);
			expect(
				await runCli(["spending-grant", "200000"], output, {
					project,
					configuration,
					terminal: { ...streams, confirm },
				}),
			).toBe(1);
			expect(confirm).not.toHaveBeenCalled();
			await expect(readdir(configuration)).rejects.toMatchObject({
				code: "ENOENT",
			});
		},
	);

	it("lists init and the spending commands in root help", async () => {
		const output = { log: vi.fn(), error: vi.fn() };
		expect(await runCli(["--help"], output)).toBe(0);
		expect(output.log.mock.calls[0][0]).toMatch(
			/init[\s\S]+costs[\s\S]+costs-settle[\s\S]+spending-grant/,
		);
	});
});
