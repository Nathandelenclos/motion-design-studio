import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cost } from "../../shared/index.js";
import { createSpending } from "../index.js";
import { FileSpending } from "./file-spending.js";

const key = (symbol: string) => symbol.repeat(64);
const request = (symbol = "a") => ({
	provider: "openai" as const,
	port: "speech-synthesizer" as const,
	command: "voice" as const,
	entryPoint: "cli" as const,
	video: "demo",
	generationKey: key(symbol),
	estimate: cost(800_000),
});

let directory: string;
let project: string;
let configuration: string;

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "mds-spending-"));
	project = join(directory, "project");
	configuration = join(directory, "config");
	await mkdir(project);
	await writeFile(
		join(project, "motion.json"),
		'{"budget":{"usdMicros":1000000}}',
	);
});
afterEach(() => rm(directory, { recursive: true, force: true }));

function spending(hasCompletedOutput = async () => false) {
	const store = new FileSpending(project, configuration);
	return createSpending(store, store, hasCompletedOutput);
}

const confirmed = { kind: "confirmed", maxCost: cost(900_000) } as const;

describe("the project spending guard", () => {
	it("reports the remaining budget without calling the fake provider after a refusal", async () => {
		const guard = spending();
		const send = vi.fn();
		const [permit] = await guard.reserve([request()], confirmed);
		await permit.consume();
		send();
		await guard.settle(permit.callId, "succeeded", { characters: 12 });

		await expect(
			guard.reserve([request("b")], confirmed),
		).rejects.toMatchObject({
			code: "budget-exceeded",
			remaining: 200_000,
			estimate: 800_000,
		});
		expect(send).toHaveBeenCalledTimes(1);
		expect(await guard.costs()).toMatchObject({
			total: 800_000,
			byVideo: [{ id: "demo", total: 800_000 }],
			byProvider: [{ id: "openai", total: 800_000 }],
		});
	});

	it("issues a permit for one request and rejects consuming it twice", async () => {
		const guard = spending();
		const [permit] = await guard.reserve([request()], confirmed);
		await permit.consume();
		await expect(permit.consume()).rejects.toMatchObject({ code: "conflict" });
	});

	it("refuses unattended requests until a project-scoped grant is created", async () => {
		const guard = spending();
		const unattended = { kind: "unattended", maxCost: cost(900_000) } as const;
		await expect(guard.reserve([request()], unattended)).rejects.toMatchObject({
			code: "confirmation-required",
		});
		await guard.grant(cost(900_000));
		const [permit] = await guard.reserve([request()], unattended);
		await permit.consume();
		await guard.settle(permit.callId, "succeeded");
		await writeFile(
			join(project, "motion.json"),
			'{"budget":{"usdMicros":5000000}}',
		);
		await expect(
			guard.reserve([request("b")], unattended),
		).rejects.toMatchObject({
			code: "budget-exceeded",
			remaining: 100_000,
		});
	});

	it("records only billing metadata when the provider key is present in the environment", async () => {
		const canary = randomUUID();
		vi.stubEnv("OPENAI_API_KEY", canary);
		try {
			const guard = spending();
			const [permit] = await guard.reserve([request()], confirmed);
			await permit.consume();
			await guard.settle(permit.callId, "succeeded", { characters: 12 });
			const ledger = await readFile(
				join(project, ".mds", "costs.jsonl"),
				"utf8",
			);
			expect(ledger).not.toContain(canary);
			expect(JSON.stringify(await guard.costs())).not.toContain(canary);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("refuses to release a live owner's call during recovery or manual settlement", async () => {
		const [permit] = await spending().reserve([request()], confirmed);
		const guard = spending(vi.fn(async () => true));
		await guard.recover();
		await expect(guard.settleUncertain(permit.callId)).rejects.toMatchObject({
			code: "conflict",
		});
		expect((await guard.costs()).reserved).toBe(800_000);
	});
});

const run = promisify(execFile);
const worker = fileURLToPath(new URL("./spending-worker.mjs", import.meta.url));

async function work(action: string, value: string) {
	const { stdout } = await run(process.execPath, [
		worker,
		project,
		configuration,
		action,
		value,
	]);
	return JSON.parse(stdout);
}

describe("different processes sharing a project", () => {
	it("can reserve just one of two batches whose combined estimates exceed the budget", async () => {
		const outcomes = await Promise.all([
			work("reserve", "a"),
			work("reserve", "b"),
		]);
		expect(outcomes.map((item) => item.code ?? "reserved").sort()).toEqual([
			"budget-exceeded",
			"reserved",
		]);
	});

	it("records a concurrently settled uncertain call once", async () => {
		const { callId } = await work("reserve", "a");
		const outcomes = await Promise.all([
			work("settle", callId),
			work("settle", callId),
		]);
		expect(outcomes).toEqual([{ callId }, { callId }]);
		const lines = await readFile(join(project, ".mds", "costs.jsonl"), "utf8");
		expect(lines.trim().split("\n")).toHaveLength(1);
		expect((await spending().costs()).reserved).toBe(0);
	});

	it("recovers a dead owner's complete output and keeps one without an output reserved", async () => {
		const { callId } = await work("reserve", "a");
		const missing = spending();
		await missing.recover();
		expect((await missing.costs()).reserved).toBe(800_000);

		const complete = spending(async () => true);
		await complete.recover();
		expect((await complete.costs()).total).toBe(800_000);
		const ledger = await readFile(join(project, ".mds", "costs.jsonl"), "utf8");
		expect(JSON.parse(ledger)).toMatchObject({ callId, outcome: "succeeded" });
	});

	it("lets just one contender reserve after a process dies holding the project lock", async () => {
		await expect(work("crash", "")).rejects.toMatchObject({ code: 91 });
		const outcomes = await Promise.all([
			work("reserve", "a"),
			work("reserve", "b"),
		]);
		expect(outcomes.map((item) => item.code ?? "reserved").sort()).toEqual([
			"budget-exceeded",
			"reserved",
		]);
	});
});

describe("claim boundaries", () => {
	it("reserves no claims when the whole batch cannot fit", async () => {
		const guard = spending();
		await expect(
			guard.reserve([request(), request("b")], {
				kind: "confirmed",
				maxCost: cost(2_000_000),
			}),
		).rejects.toMatchObject({ code: "budget-exceeded", remaining: 1_000_000 });
		expect((await guard.costs()).openCalls).toEqual([]);
	});

	it("binds a deferred alignment to its own generation key before authorizing it", async () => {
		const guard = spending();
		const [initial] = await guard.reserve(
			[{ ...request(), port: "word-aligner", deferred: true }],
			confirmed,
		);
		await expect(initial.consume()).rejects.toMatchObject({ code: "conflict" });
		const permit = await guard.activateAlignment(
			initial.callId,
			key("b"),
			initial.signal,
		);
		await expect(initial.consume()).rejects.toMatchObject({ code: "conflict" });
		expect(permit.generationKey).toBe(key("b"));
		await permit.consume();
		await guard.settle(permit.callId, "succeeded", { seconds: 0.5 });
		expect((await guard.costs()).reserved).toBe(0);
	});

	it("releases a cached output's claim and returns its unattended allowance", async () => {
		const guard = spending();
		await guard.grant(cost(900_000));
		const unattended = { ...confirmed, kind: "unattended" } as const;
		const [cached] = await guard.reserve([request()], unattended);
		await guard.release(cached.callId);
		await expect(cached.consume()).rejects.toMatchObject({ code: "conflict" });
		const [next] = await guard.reserve([request("b")], unattended);
		await next.consume();
		await guard.settle(next.callId, "cancelled");
		expect(await guard.costs()).toMatchObject({ total: 0, reserved: 0 });
	});

	it("uses the external grant amount when returning an unused reservation", async () => {
		const guard = spending();
		await guard.grant(cost(900_000));
		const unattended = { ...confirmed, kind: "unattended" } as const;
		const [permit] = await guard.reserve([request()], unattended);
		const folder = join(project, ".mds", "paid-calls");
		const [batch] = await readdir(folder);
		const claimPath = join(folder, batch, key("a"));
		const claim = JSON.parse(await readFile(claimPath, "utf8"));
		await writeFile(claimPath, JSON.stringify({ ...claim, estimate: 900_000 }));
		await guard.release(permit.callId);
		await expect(
			guard.reserve([request("b")], unattended),
		).resolves.toHaveLength(1);
	});

	it("refuses to dispatch under a replaced grant", async () => {
		const guard = spending();
		await guard.grant(cost(900_000));
		const [permit] = await guard.reserve([request()], {
			...confirmed,
			kind: "unattended",
		});
		await guard.grant(cost(900_000));
		await expect(permit.consume()).rejects.toMatchObject({
			code: "confirmation-required",
		});
	});

	it("allows local alignment without a budget, claim or ledger entry", async () => {
		const guard = spending();
		await writeFile(join(project, "motion.json"), "{}");
		const permit = guard.localAlignment(key("a"));
		await permit.consume();
		await expect(permit.consume()).rejects.toMatchObject({ code: "conflict" });
		expect(await guard.costs()).toMatchObject({ total: 0, reserved: 0 });
	});

	it("refuses a corrupt ledger without admitting more spending", async () => {
		const guard = spending();
		await mkdir(join(project, ".mds"));
		await writeFile(join(project, ".mds", "costs.jsonl"), "{");
		await expect(guard.reserve([request()], confirmed)).rejects.toMatchObject({
			code: "internal",
		});
		expect(await readFile(join(project, ".mds", "costs.jsonl"), "utf8")).toBe(
			"{",
		);
	});
});
