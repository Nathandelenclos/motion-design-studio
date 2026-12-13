import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { utimesSync } from "node:fs";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cost } from "../../shared/index.js";
import { createSpending } from "../application/spending.js";
import { readPaidCall } from "../domain/paid-call.js";
import { FileSpendingStore } from "./file-spending-store.js";

const key = (symbol: string) => symbol.repeat(64);
const request = (symbol = "a") =>
	readPaidCall({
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
	const store = new FileSpendingStore(project, configuration);
	return createSpending(store, store, hasCompletedOutput);
}

const confirmed = { kind: "confirmed", maxCost: cost(900_000) } as const;

describe("the project spending guard", () => {
	it("reports the remaining budget without calling the fake provider after a refusal", async () => {
		const guard = spending();
		const send = vi.fn(async () => ({ characters: 12 }));
		const dispatch = async (call: ReturnType<typeof request>) => {
			const [permit] = await guard.reserve.execute([call], confirmed);
			await permit.consume();
			await guard.settle.execute(permit.callId, "succeeded", await send());
		};

		await dispatch(request());
		await expect(dispatch(request("b"))).rejects.toMatchObject({
			code: "budget-exceeded",
			remaining: 200_000,
			estimate: 800_000,
		});
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("groups recorded costs by video and provider", async () => {
		const guard = spending();
		const [permit] = await guard.reserve.execute([request()], confirmed);
		await permit.consume();
		await guard.settle.execute(permit.callId, "succeeded");
		expect(await guard.costs.execute()).toMatchObject({
			total: 800_000,
			byVideo: [{ id: "demo", total: 800_000 }],
			byProvider: [{ id: "openai", total: 800_000 }],
		});
	});

	it("counts an unreachable provider call toward the budget", async () => {
		const guard = spending();
		const [permit] = await guard.reserve.execute([request()], confirmed);
		await permit.consume();
		await guard.settle.execute(permit.callId, "unreachable");
		expect((await guard.costs.execute()).total).toBe(800_000);
	});

	it("issues a permit for one request and rejects consuming it twice", async () => {
		const guard = spending();
		const [permit] = await guard.reserve.execute([request()], confirmed);
		await permit.consume();
		await expect(permit.consume()).rejects.toMatchObject({ code: "conflict" });
	});

	it("refuses unattended requests without a project grant", async () => {
		await expect(
			spending().reserve.execute([request()], {
				...confirmed,
				kind: "unattended",
			}),
		).rejects.toMatchObject({ code: "confirmation-required" });
	});

	it("refuses unattended spending above the remaining grant allowance", async () => {
		const guard = spending();
		const unattended = { ...confirmed, kind: "unattended" } as const;
		await guard.grant.execute(cost(900_000));
		const [permit] = await guard.reserve.execute([request()], unattended);
		await permit.consume();
		await guard.settle.execute(permit.callId, "succeeded");
		await writeFile(
			join(project, "motion.json"),
			'{"budget":{"usdMicros":5000000}}',
		);
		await expect(
			guard.reserve.execute([request("b")], unattended),
		).rejects.toMatchObject({
			code: "budget-exceeded",
			remaining: 100_000,
		});
	});

	it("refuses to dispatch a pending request after revocation", async () => {
		const guard = spending();
		await guard.grant.execute(cost(900_000));
		const [permit] = await guard.reserve.execute([request()], {
			...confirmed,
			kind: "unattended",
		});
		await guard.grant.execute(cost(0));
		await expect(permit.consume()).rejects.toMatchObject({
			code: "confirmation-required",
		});
	});

	it("reuses the generation key when the previous call reached the ledger before a crash", async () => {
		const guard = spending();
		const [permit] = await guard.reserve.execute([request()], confirmed);
		await permit.consume();
		const folder = join(project, ".mds", "paid-calls", permit.callId);
		const path = join(folder, key("a"));
		const claim = await readFile(path, "utf8");
		await guard.settle.execute(permit.callId, "succeeded");
		await mkdir(folder);
		await writeFile(path, claim);
		await writeFile(
			join(project, "motion.json"),
			'{"budget":{"usdMicros":2000000}}',
		);

		await expect(
			guard.reserve.execute([request()], confirmed),
		).resolves.toHaveLength(1);
		expect((await guard.costs.execute()).reserved).toBe(800_000);
	});

	it("records only billing metadata when the provider key is present in the environment", async () => {
		const canary = randomUUID();
		vi.stubEnv("OPENAI_API_KEY", canary);
		try {
			const guard = spending();
			const [permit] = await guard.reserve.execute([request()], confirmed);
			await permit.consume();
			await guard.settle.execute(permit.callId, "succeeded", {
				characters: 12,
			});
			const ledger = await readFile(
				join(project, ".mds", "costs.jsonl"),
				"utf8",
			);
			expect(ledger).not.toContain(canary);
			expect(JSON.stringify(await guard.costs.execute())).not.toContain(canary);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("keeps a live owner's call reserved during recovery", async () => {
		await spending().reserve.execute([request()], confirmed);
		const guard = spending(vi.fn(async () => true));
		await guard.recover.execute();
		expect((await guard.costs.execute()).reserved).toBe(800_000);
	});

	it("refuses manual settlement of a live owner's call", async () => {
		const [permit] = await spending().reserve.execute([request()], confirmed);
		await expect(
			spending().settleUncertain.execute(permit.callId),
		).rejects.toMatchObject({
			code: "conflict",
		});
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
		expect((await spending().costs.execute()).reserved).toBe(0);
	});

	it("keeps a dead owner's call reserved without a completed output", async () => {
		await work("reserve", "a");
		const guard = spending();
		await guard.recover.execute();
		expect((await guard.costs.execute()).openCalls).toEqual([
			expect.objectContaining({ status: "uncertain", estimate: 800_000 }),
		]);
	});

	it("records a dead owner's completed output", async () => {
		const { callId } = await work("reserve", "a");
		const guard = spending(async () => true);
		await guard.recover.execute();
		expect((await guard.costs.execute()).total).toBe(800_000);
		const ledger = await readFile(join(project, ".mds", "costs.jsonl"), "utf8");
		expect(JSON.parse(ledger)).toMatchObject({ callId, outcome: "succeeded" });
	});

	it("ignores a lock from before reboot even when the PID is alive", async () => {
		const folder = join(project, ".mds");
		await mkdir(folder);
		const lock = join(folder, "spending.lock");
		await writeFile(
			lock,
			JSON.stringify({
				host: hostname().replace(/[^\w.-]/g, "-"),
				pid: 1,
				runId: randomUUID(),
			}),
		);
		utimesSync(lock, new Date(0), new Date(0));

		await expect(spending().costs.execute()).resolves.toMatchObject({
			total: 0,
		});
	});

	it("names a lock held by another hostname", async () => {
		const folder = join(project, ".mds");
		await mkdir(folder);
		const lock = join(folder, "spending.lock");
		await writeFile(
			lock,
			JSON.stringify({
				host: "a-different-host",
				pid: 1,
				runId: randomUUID(),
			}),
		);

		await expect(spending().costs.execute()).rejects.toThrow("spending.lock");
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
			guard.reserve.execute([request(), request("b")], {
				kind: "confirmed",
				maxCost: cost(2_000_000),
			}),
		).rejects.toMatchObject({ code: "budget-exceeded", remaining: 1_000_000 });
		expect((await guard.costs.execute()).openCalls).toEqual([]);
	});

	async function reserveDeferredAlignment(guard: ReturnType<typeof spending>) {
		const [permit] = await guard.reserve.execute(
			[readPaidCall({ ...request(), port: "word-aligner", deferred: true })],
			confirmed,
		);
		return permit;
	}

	it("refuses to consume a deferred alignment before binding it", async () => {
		const initial = await reserveDeferredAlignment(spending());
		await expect(initial.consume()).rejects.toMatchObject({ code: "conflict" });
	});

	it("invalidates the original alignment permit after binding", async () => {
		const guard = spending();
		const initial = await reserveDeferredAlignment(guard);
		await guard.activateAlignment.execute(
			initial.callId,
			key("b"),
			initial.signal,
		);
		await expect(initial.consume()).rejects.toMatchObject({ code: "conflict" });
	});

	it("authorizes a deferred alignment using its bound generation key", async () => {
		const guard = spending();
		const initial = await reserveDeferredAlignment(guard);
		const permit = await guard.activateAlignment.execute(
			initial.callId,
			key("b"),
			initial.signal,
		);
		expect(permit.generationKey).toBe(key("b"));
		await permit.consume();
		await guard.settle.execute(permit.callId, "succeeded", { seconds: 0.5 });
		expect((await guard.costs.execute()).reserved).toBe(0);
	});

	it("invalidates an unused permit on release", async () => {
		const guard = spending();
		const [cached] = await guard.reserve.execute([request()], confirmed);
		await guard.release.execute(cached.callId);
		await expect(cached.consume()).rejects.toMatchObject({ code: "conflict" });
	});

	it("returns the unattended allowance when releasing an unused claim", async () => {
		const guard = spending();
		await guard.grant.execute(cost(900_000));
		const unattended = { ...confirmed, kind: "unattended" } as const;
		const [cached] = await guard.reserve.execute([request()], unattended);
		await guard.release.execute(cached.callId);
		await expect(
			guard.reserve.execute([request("b")], unattended),
		).resolves.toHaveLength(1);
	});

	it("keeps the unattended debit when cancelling after consumption", async () => {
		const guard = spending();
		await guard.grant.execute(cost(900_000));
		const unattended = { ...confirmed, kind: "unattended" } as const;
		const [permit] = await guard.reserve.execute([request()], unattended);
		await permit.consume();
		await guard.settle.execute(permit.callId, "cancelled");
		expect(await guard.costs.execute()).toMatchObject({
			total: 0,
			reserved: 0,
		});
		await expect(
			guard.reserve.execute([request("b")], unattended),
		).rejects.toMatchObject({
			code: "budget-exceeded",
			remaining: 100_000,
		});
	});

	it("uses the external grant amount when returning an unused reservation", async () => {
		const guard = spending();
		await guard.grant.execute(cost(900_000));
		const unattended = { ...confirmed, kind: "unattended" } as const;
		const [permit] = await guard.reserve.execute([request()], unattended);
		const folder = join(project, ".mds", "paid-calls");
		const [batch] = await readdir(folder);
		const claimPath = join(folder, batch, key("a"));
		const claim = JSON.parse(await readFile(claimPath, "utf8"));
		await writeFile(claimPath, JSON.stringify({ ...claim, estimate: 900_000 }));
		await guard.release.execute(permit.callId);
		await expect(
			guard.reserve.execute([request("b")], unattended),
		).resolves.toHaveLength(1);
	});

	it("refuses to dispatch under a replaced grant", async () => {
		const guard = spending();
		await guard.grant.execute(cost(900_000));
		const [permit] = await guard.reserve.execute([request()], {
			...confirmed,
			kind: "unattended",
		});
		await guard.grant.execute(cost(900_000));
		await expect(permit.consume()).rejects.toMatchObject({
			code: "confirmation-required",
		});
	});

	it("allows local alignment without a budget, claim or ledger entry", async () => {
		const guard = spending();
		await writeFile(join(project, "motion.json"), "{}");
		const permit = guard.localAlignment.execute(key("a"));
		await permit.consume();
		await expect(permit.consume()).rejects.toMatchObject({ code: "conflict" });
		expect(await guard.costs.execute()).toMatchObject({
			total: 0,
			reserved: 0,
		});
	});

	it("refuses a corrupt ledger without admitting more spending", async () => {
		const guard = spending();
		await mkdir(join(project, ".mds"));
		await writeFile(join(project, ".mds", "costs.jsonl"), "{");
		await expect(
			guard.reserve.execute([request()], confirmed),
		).rejects.toMatchObject({
			code: "internal",
		});
		expect(await readFile(join(project, ".mds", "costs.jsonl"), "utf8")).toBe(
			"{",
		);
	});
});
