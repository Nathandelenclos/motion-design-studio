import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { utimesSync } from "node:fs";
import {
	appendFile,
	mkdir,
	mkdtemp,
	readdir,
	symlink,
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
import { readPaidCall, readUsage, type Usage } from "../domain/paid-call.js";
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
const unattended = { ...confirmed, kind: "unattended" } as const;

describe("the spending audit journal", () => {
	it("retains each confirmed grant change and ignores a truncated tail", async () => {
		const guard = spending();
		await guard.grant.execute(500_000);
		const folder = join(configuration, "spending-audit");
		const [name] = await readdir(folder);
		await appendFile(join(folder, name), '{"event":"truncated');
		expect(guard.auditLog.execute()).toMatchObject([
			{ event: "grant-created", actor: "terminal", estimateUsdMicros: 500_000 },
		]);

		await guard.grant.execute(800_000);
		await guard.grant.execute(0);
		await guard.grant.execute(0);
		const entries = guard.auditLog.execute();
		expect(entries.map(({ event }) => event)).toEqual([
			"grant-created", "grant-raised", "grant-revoked",
		]);
		expect(entries[2]).toMatchObject({
			grantId: entries[1].grantId,
			projectId: entries[0].projectId,
			estimateUsdMicros: 800_000,
			outcome: "revoked",
		});
		expect(entries[0].time).toBe(new Date(entries[0].time).toISOString());
	});

	it("reports a redirected journal without writing to it or blocking a reservation", async () => {
		await mkdir(configuration);
		await symlink(project, join(configuration, "spending-audit"));
		const guard = spending();
		const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
		try {
			await expect(guard.reserve.execute([request()], confirmed)).resolves.toHaveLength(1);
			expect((await guard.costs.execute()).openCalls).toHaveLength(1);
			expect(await readdir(project)).toEqual([".mds", "motion.json"]);
			expect(warn).toHaveBeenCalledWith(expect.stringContaining("Could not update spending audit journal"), expect.any(String));
		} finally {
			warn.mockRestore();
		}
	});

	it("does not journal a reservation if claim publication fails", async () => {
		const store = new FileSpendingStore(project, configuration);
		const guard = createSpending(store, store, async () => false);
		vi.spyOn(store, "reserve").mockImplementationOnce(() => {
			throw new Error("Claim publication failed.");
		});
		await expect(guard.reserve.execute([request()], confirmed)).rejects.toMatchObject({ code: "internal" });
		expect(guard.auditLog.execute()).toEqual([]);
		expect((await guard.costs.execute()).openCalls).toEqual([]);
	});

	it("does not journal a reservation if the grant debit fails", async () => {
		const store = new FileSpendingStore(project, configuration);
		const guard = createSpending(store, store, async () => false);
		await guard.grant.execute(900_000);
		vi.spyOn(store, "saveGrant").mockImplementationOnce(() => {
			throw new Error("Grant debit failed.");
		});
		await expect(guard.reserve.execute([request()], unattended)).rejects.toMatchObject({ code: "internal" });
		expect(guard.auditLog.execute().map(({ event }) => event)).toEqual(["grant-created"]);
		expect(store.grant()?.remaining).toBe(900_000);
	});

	it("does not journal a revocation if the grant stays active", async () => {
		const store = new FileSpendingStore(project, configuration);
		const guard = createSpending(store, store, async () => false);
		await guard.grant.execute(900_000);
		vi.spyOn(store, "revokeGrant").mockImplementationOnce(() => {
			throw new Error("Grant revocation failed.");
		});
		await expect(guard.grant.execute(0)).rejects.toMatchObject({ code: "internal" });
		expect(guard.auditLog.execute().map(({ event }) => event)).toEqual(["grant-created"]);
		expect(store.grant()?.total).toBe(900_000);
	});

	it("does not journal a settlement if the ledger write fails", async () => {
		const store = new FileSpendingStore(project, configuration);
		const guard = createSpending(store, store, async () => false);
		const [permit] = await guard.reserve.execute([request()], confirmed);
		await permit.consume();
		vi.spyOn(store, "append").mockImplementationOnce(() => {
			throw new Error("Ledger publication failed.");
		});
		await expect(guard.settle.execute(permit.callId, "succeeded")).rejects.toMatchObject({ code: "internal" });
		expect(guard.auditLog.execute().map(({ event }) => event)).toEqual(["reservation"]);
		expect((await guard.costs.execute()).openCalls).toHaveLength(1);
	});

	it.each([0, 900_000])("journals release without refund after changing the grant to %i", async (amount) => {
		const guard = spending();
		await guard.grant.execute(900_000);
		const [permit] = await guard.reserve.execute([request()], unattended);
		await guard.grant.execute(amount);
		await guard.release.execute(permit.callId);
		expect(guard.auditLog.execute().filter(({ callId }) => callId === permit.callId)).toMatchObject([
			{ event: "reservation" },
			{ event: "release", outcome: "released" },
		]);
	});

	it("deduplicates replayed entries under the project lock", async () => {
		const store = new FileSpendingStore(project, configuration);
		const decision = {
			event: "grant-created", actor: "terminal", operation: "spending-grant",
			outcome: "approved", grantId: randomUUID(), estimateUsdMicros: cost(300_000),
		} as const;
		await store.withProjectLock(() => store.recordAudit([decision, decision]));
		await store.withProjectLock(() => store.recordAudit([decision]));
		expect(store.auditLog()).toMatchObject([decision]);
	});

	it("reports a corrupt line without stopping settlement, release or revocation", async () => {
		const guard = spending();
		await guard.grant.execute(900_000);
		const [settled, released] = await guard.reserve.execute([
			readPaidCall({ ...request(), estimate: 200_000 }),
			readPaidCall({ ...request("b"), estimate: 200_000 }),
		], unattended);
		await settled.consume();
		const folder = join(configuration, "spending-audit");
		const [name] = await readdir(folder);
		await appendFile(join(folder, name), "invalid-json\n");
		const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
		try {
			await guard.settle.execute(settled.callId, "succeeded");
			await guard.release.execute(released.callId);
			await guard.grant.execute(0);
			expect((await guard.costs.execute()).openCalls).toEqual([]);
			expect(new FileSpendingStore(project, configuration).grant()).toBeUndefined();
			expect(guard.auditLog.execute().map(({ event }) => event)).toContain("grant-revoked");
			expect(warn).toHaveBeenCalledWith(expect.stringContaining("line 4"), expect.any(String));
		} finally {
			warn.mockRestore();
		}
	});

	it.each(["costs-settle", "recovery"])("rejects a claim fabricated in project files during %s", async (operation) => {
		const callId = randomUUID();
		const folder = join(project, ".mds", "paid-calls", callId);
		await mkdir(folder, { recursive: true });
		await writeFile(join(folder, `${key("a")}.align`), JSON.stringify({
			...request(), callId, status: "uncertain", time: new Date().toISOString(),
			port: "word-aligner", deferred: true,
			owner: { host: hostname().replace(/[^\w.-]/g, "-"), pid: 2_147_483_647, runId: randomUUID() },
		}));
		const guard = spending();
		const result = operation === "recovery" ? guard.recover.execute() : guard.settleUncertain.execute(callId);
		await expect(result).rejects.toMatchObject({ code: "conflict" });
		expect(guard.auditLog.execute()).toEqual([]);
		expect(new FileSpendingStore(project, configuration).ledger()).toEqual([]);
	});

	it("records the estimated and settled USD micros separately from credits", async () => {
		const guard = spending();
		const [permit] = await guard.reserve.execute([request()], confirmed);
		await permit.consume();
		await guard.settle.execute(permit.callId, "succeeded", {
			usage: readUsage({ credits: 12, characters: 123 }),
			actualCost: cost(300_000),
		});
		const entries = guard.auditLog.execute();
		expect(entries).toMatchObject([
			{ event: "reservation", estimateUsdMicros: 800_000, video: "demo", provider: "openai" },
			{ event: "settlement", estimateUsdMicros: 800_000, settledUsdMicros: 300_000, settledCredits: 12, callId: permit.callId },
		]);
		expect(entries[1]).not.toHaveProperty("usage");
		expect(entries[1]).not.toHaveProperty("generationKey");
	});
});

describe("the project budget summary", () => {
	it("reports a manifest removed after the spending store was opened", async () => {
		const guard = spending();
		await rm(join(project, "motion.json"));

		await expect(guard.budget.execute()).rejects.toMatchObject({
			code: "not-found",
			message: "No motion.json in the project directory.",
		});
		const error = {
			code: "invalid-input",
			message: "Set a valid project budget in motion.json.",
		};
		await expect(guard.reserve.execute([request()], confirmed)).rejects.toMatchObject(error);
		await expect(guard.grant.execute(500_000)).rejects.toMatchObject(error);
	});

	it.each([
		{ limit: undefined, budget: null },
		{ limit: 0, budget: 0 },
		{ limit: 1_000_000, budget: 1_000_000 },
		{ limit: 300_000, budget: 300_000 },
	])("reads recorded spend against a budget of $budget", async ({ limit, budget }) => {
		const guard = spending();
		const [permit] = await guard.reserve.execute([request()], confirmed);
		await permit.consume();
		await guard.settle.execute(permit.callId, "succeeded", {
			usage: readUsage({ characters: 123 }),
			actualCost: cost(300_000),
		});
		await writeFile(join(project, "motion.json"), JSON.stringify({
			budget: limit === undefined ? undefined : { usdMicros: limit },
		}));
		await expect(guard.budget.execute()).resolves.toEqual({ spent: 300_000, budget, currency: "USD" });
	});

	it.each(["{}", '{"budget":null}', '{"budget":{"usdMicros":"private"}}'])(
		"requires a valid budget for paid calls and grants (%s)",
		async (manifest) => {
			const guard = spending();
			await writeFile(join(project, "motion.json"), manifest);
			const error = { code: "invalid-input", message: "Set a valid project budget in motion.json." };
			if (manifest === "{}") {
				await expect(guard.budget.execute()).resolves.toEqual({ spent: 0, budget: null, currency: "USD" });
			} else {
				await expect(guard.budget.execute()).rejects.toMatchObject(error);
			}
			await expect(guard.reserve.execute([request()], confirmed)).rejects.toMatchObject(error);
			await expect(guard.grant.execute(500_000)).rejects.toMatchObject(error);
		},
	);

	it("excludes open claims from recorded spend and counts them for paid authorization", async () => {
		const guard = spending();
		const [permit] = await guard.reserve.execute([request()], confirmed);
		await expect(guard.budget.execute()).resolves.toEqual({ spent: 0, budget: 1_000_000, currency: "USD" });
		await expect(guard.costs.execute()).resolves.toEqual({
			total: 0, reserved: 800_000, byVideo: [], byProvider: [],
			openCalls: [{ callId: permit.callId, provider: "openai", estimate: 800_000, status: "reserved" }],
		});
		await expect(guard.reserve.execute([request("b")], confirmed)).rejects.toMatchObject({
			code: "budget-exceeded", remaining: 200_000,
		});
	});
});

describe("the project spending guard", () => {
	it("reports the remaining budget without calling the fake provider after a refusal", async () => {
		const guard = spending();
		const send = vi.fn(async () => readUsage({ characters: 12 }));
		const dispatch = async (call: ReturnType<typeof request>) => {
			const [permit] = await guard.reserve.execute([call], confirmed);
			await permit.consume();
			await guard.settle.execute(permit.callId, "succeeded", { usage: await send() });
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
		const guard = spending();
		const before = await guard.costs.execute();
		await expect(
			guard.reserve.execute([request()], unattended),
		).rejects.toMatchObject({ code: "confirmation-required" });
		expect(await guard.costs.execute()).toEqual(before);
		await expect(readdir(configuration)).rejects.toMatchObject({
			code: "ENOENT",
		});
	});

	it("refuses a generation key that already has an open claim", async () => {
		await writeFile(
			join(project, "motion.json"),
			'{"budget":{"usdMicros":2000000}}',
		);
		const guard = spending();
		await guard.reserve.execute([request()], confirmed);
		const before = await guard.costs.execute();
		await expect(
			guard.reserve.execute([request()], confirmed),
		).rejects.toMatchObject({ code: "conflict" });
		expect(await guard.costs.execute()).toEqual(before);
	});

	it("rejects invalid provider usage before settling the claim", async () => {
		const guard = spending();
		const [permit] = await guard.reserve.execute([request()], confirmed);
		await permit.consume();
		const before = await guard.costs.execute();
		await expect(
			guard.settle.execute(permit.callId, "succeeded", {
				usage: { characters: -1 } as Usage,
			}),
		).rejects.toMatchObject({ code: "internal" });
		expect(await guard.costs.execute()).toEqual(before);
	});

	it.each(["missing-key", "key-rejected", "rate-limited"] as const)(
		"settles %s at zero and releases project and grant funds",
		async (outcome) => {
			const guard = spending();
			await guard.grant.execute(cost(900_000));
			const [permit] = await guard.reserve.execute([request()], unattended);
			await permit.consume();
			await guard.settle.execute(permit.callId, outcome);

			const store = new FileSpendingStore(project, configuration);
			expect(store.ledger()).toEqual([
				expect.objectContaining({
					callId: permit.callId,
					estimate: 0,
					outcome,
				}),
			]);
			expect(await guard.costs.execute()).toMatchObject({
				reserved: 0,
				total: 0,
			});
			await expect(
				guard.reserve.execute([request()], unattended),
			).resolves.toHaveLength(1);
		},
	);

	it("records the grant id of an unattended call in the ledger", async () => {
		const guard = spending();
		await guard.grant.execute(cost(900_000));
		const store = new FileSpendingStore(project, configuration);
		const grantId = store.grant()?.id;
		expect(grantId).toBeDefined();
		const [permit] = await guard.reserve.execute([request()], unattended);
		await permit.consume();
		await guard.settle.execute(permit.callId, "succeeded");
		expect(store.ledger()).toEqual([
			expect.objectContaining({ callId: permit.callId, grantId }),
		]);
	});

	it("refuses unattended spending above the remaining grant allowance", async () => {
		const guard = spending();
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
			await guard.settle.execute(
				permit.callId,
				"succeeded",
				{ usage: readUsage({
					characters: 12,
				}) },
			);
			const ledger = await readFile(
				join(project, ".mds", "costs.jsonl"),
				"utf8",
			);
			expect(ledger).not.toContain(canary);
			expect(JSON.stringify(guard.auditLog.execute())).not.toContain(canary);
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

	it("reconciles an overrun against the grant during recovery exactly once", async () => {
		const store = new FileSpendingStore(project, configuration);
		const guard = spending();
		await guard.grant.execute(cost(900_000));
		const [permit] = await guard.reserve.execute([request()], unattended);
		await permit.consume();
		const recover = createSpending(store, {
			owner: store.owner,
			now: () => store.now(),
			newId: () => store.newId(),
			isInactive: () => true,
		}, async () => ({ actualCost: cost(875_000), usage: readUsage({ credits: 5 }) }));
		await recover.recover.execute();
		await recover.recover.execute();
		expect(store.grant()).toMatchObject({ remaining: 25_000, pending: {} });
		expect(store.ledger()).toHaveLength(1);
	});

	it("refuses manual settlement of a live owner's call", async () => {
		const guard = spending();
		const [permit] = await guard.reserve.execute([request()], confirmed);
		const before = await guard.costs.execute();
		await expect(
			spending().settleUncertain.execute(permit.callId),
		).rejects.toMatchObject({
			code: "conflict",
		});
		expect(await guard.costs.execute()).toEqual(before);
	});

	it("keeps a single reservation when an uncertain settlement is retried", async () => {
		const guard = spending();
		const [permit] = await guard.reserve.execute([request()], confirmed);
		await permit.consume();
		await guard.settle.execute(permit.callId, "uncertain");
		await guard.settle.execute(permit.callId, "uncertain");
		expect(await guard.costs.execute()).toMatchObject({
			total: 0, reserved: 800_000, openCalls: [{ callId: permit.callId, status: "uncertain" }],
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
	it("records expiry when recovery releases a dead process's deferred claim", async () => {
		const { callId } = await work("defer", "a");
		const guard = spending();
		await guard.recover.execute();
		await guard.recover.execute();
		expect(guard.auditLog.execute()).toMatchObject([
			{ event: "reservation", callId },
			{ event: "expiry", callId, actor: "recovery", outcome: "expired" },
		]);
		expect((await guard.costs.execute()).openCalls).toEqual([]);
	});

	it("refunds a grant debit left by a process that died before publishing its batch", async () => {
		const guard = spending();
		await guard.grant.execute(cost(900_000));
		await expect(work("crash-before-publish", "a")).rejects.toMatchObject({
			code: 92,
		});
		const store = new FileSpendingStore(project, configuration);
		expect(store.grant()?.remaining).toBe(100_000);
		expect((await guard.costs.execute()).openCalls).toEqual([]);

		await expect(
			guard.reserve.execute([request()], unattended),
		).resolves.toHaveLength(1);
		expect(store.grant()).toMatchObject({ remaining: 100_000 });
		expect(Object.values(store.grant()?.pending ?? {})).toEqual([800_000]);
		expect(guard.auditLog.execute().filter(({ event }) => event === "refund")).toMatchObject([
			{ outcome: "refunded", actor: "recovery", estimateUsdMicros: 800_000 },
		]);
	});

	it("refunds a zero-cost settlement once after a crash following its ledger write", async () => {
		const guard = spending();
		await guard.grant.execute(cost(900_000));
		await expect(work("crash-after-record", "a")).rejects.toMatchObject({
			code: 93,
		});
		const store = new FileSpendingStore(project, configuration);
		const [entry] = store.ledger();
		expect(entry).toMatchObject({ estimate: 0, outcome: "rate-limited" });
		await guard.settle.execute(entry.callId, "rate-limited");
		await guard.settle.execute(entry.callId, "rate-limited");
		expect(store.grant()).toMatchObject({ remaining: 900_000, pending: {} });
		expect(store.ledger()).toEqual([entry]);
		expect(guard.auditLog.execute().filter(({ callId }) => callId === entry.callId).map(({ event }) => event))
			.toEqual(["reservation", "refund"]);
	});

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
		expect(spending().auditLog.execute().map(({ event, callId }) => ({ event, callId }))).toEqual([
			{ event: "reservation", callId },
			{ event: "settlement", callId },
		]);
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
		await guard.settle.execute(
			permit.callId,
			"succeeded",
			{ usage: readUsage({ seconds: 0.5 }) },
		);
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
		const [cached] = await guard.reserve.execute([request()], unattended);
		await guard.release.execute(cached.callId);
		await expect(
			guard.reserve.execute([request("b")], unattended),
		).resolves.toHaveLength(1);
	});

	it("keeps the unattended debit when cancelling after consumption", async () => {
		const guard = spending();
		await guard.grant.execute(cost(900_000));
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
		expect(await guard.costs.execute()).toMatchObject({
			total: 0,
			reserved: 0,
		});
	});

	it("refuses to consume a local alignment permit twice", async () => {
		const permit = spending().localAlignment.execute(key("a"));
		await permit.consume();
		await expect(permit.consume()).rejects.toMatchObject({ code: "conflict" });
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
