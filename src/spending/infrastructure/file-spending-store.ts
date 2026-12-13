import { createHash, randomUUID } from "node:crypto";
import {
	linkSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmdirSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { hostname, uptime } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import process from "node:process";
import { setTimeout } from "node:timers/promises";
import { cost } from "../../shared/index.js";
import type {
	SpendingProcess,
	SpendingStore,
} from "../application/ports/spending-store.js";
import {
	readSpendingAuditEntry,
	type SpendingAuditDecision,
} from "../domain/audit-entry.js";
import {
	type Claim,
	callId,
	claimKey,
	generationKey,
	type LedgerEntry,
	type Owner,
	readClaim,
	readLedgerEntry,
	readOwner,
	record,
	SpendingError,
} from "../domain/paid-call.js";

import {
	readSpendingGrant,
	type SpendingGrant,
} from "../domain/spending-grant.js";

function hasCode(error: unknown, code: string): boolean {
	return error instanceof Error && "code" in error && error.code === code;
}

function invalidBudget() {
	return new SpendingError("invalid-input", "Set a valid project budget in motion.json.");
}

function read(path: string): string | undefined {
	try {
		if (!lstatSync(path).isFile())
			throw new Error("Expected an ordinary file.");
		return readFileSync(path, "utf8");
	} catch (error) {
		if (!hasCode(error, "ENOENT")) throw error;
	}
}

function readManifest(project: string): string {
	const manifest = read(join(project, "motion.json"));
	if (manifest === undefined) {
		throw new SpendingError(
			"not-found",
			"No motion.json in the project directory.",
		);
	}
	return manifest;
}

function ensureDirectory(path: string) {
	try {
		mkdirSync(path, { mode: 0o700 });
	} catch (error) {
		if (!hasCode(error, "EEXIST") || !lstatSync(path).isDirectory())
			throw error;
	}
}

function entries(path: string): string[] {
	try {
		if (!lstatSync(path).isDirectory())
			throw new Error("Expected a directory.");
		return readdirSync(path);
	} catch (error) {
		if (hasCode(error, "ENOENT")) return [];
		throw error;
	}
}

function writeNew(path: string, value: string) {
	writeFileSync(path, value, { flag: "wx", mode: 0o600, flush: true });
}

function replace(path: string, value: string) {
	const stage = join(dirname(path), `.pending-${randomUUID()}`);
	writeNew(stage, value);
	try {
		renameSync(stage, path);
	} catch (error) {
		unlinkSync(stage);
		throw error;
	}
}

export class FileSpendingStore implements SpendingStore, SpendingProcess {
	readonly owner = readOwner({
		host: hostname().replace(/[^\w.-]/g, "-"),
		pid: process.pid,
		runId: randomUUID(),
	});
	readonly project: string;
	readonly #state: string;
	readonly #claims: string;
	readonly #ledger: string;
	readonly #configuration: string;
	readonly #grant: string;
	readonly #projectId: string;
	readonly #journal: string;
	readonly #reservations: string;
	readonly #warnedAuditLines = new Set<number>();

	constructor(project: string, configuration: string) {
		this.project = realpathSync(project);
		readManifest(this.project);
		this.#state = join(this.project, ".mds");
		this.#claims = join(this.#state, "paid-calls");
		this.#ledger = join(this.#state, "costs.jsonl");
		this.#configuration = join(
			realpathSync(dirname(configuration)),
			basename(configuration),
		);
		const relation = relative(this.project, this.#configuration);
		if (
			!isAbsolute(relation) &&
			relation !== ".." &&
			!relation.startsWith(`..${sep}`)
		) {
			throw new SpendingError(
				"invalid-input",
				"The spending grant store must be outside the project.",
			);
		}
		this.#projectId = createHash("sha256").update(this.project).digest("hex");
		this.#grant = join(
			this.#configuration,
			"spending-grants",
			`${this.#projectId}.json`,
		);
		this.#reservations = join(
			this.#configuration,
			"spending-reservations",
			`${this.#projectId}.json`,
		);
		this.#journal = join(
			this.#configuration,
			"spending-audit",
			`${this.#projectId}.jsonl`,
		);
	}

	newId() {
		return randomUUID();
	}
	now() {
		return new Date().toISOString();
	}

	isInactive(owner: Owner): boolean {
		if (owner.host !== this.owner.host) return false;
		try {
			process.kill(owner.pid, 0);
			return false;
		} catch (error) {
			return hasCode(error, "ESRCH");
		}
	}

	async withProjectLock<T>(operation: () => T | Promise<T>): Promise<T> {
		try {
			ensureDirectory(this.#state);
			const stage = join(this.#state, `.lock-${randomUUID()}`);
			writeNew(stage, JSON.stringify(this.owner));
			try {
				const deadline = performance.now() + 1000;
				let generation = 0;
				let name = "spending.lock";
				while (performance.now() < deadline) {
					const lock = join(this.#state, name);
					try {
						linkSync(stage, lock);
					} catch (error) {
						if (!hasCode(error, "EEXIST")) throw error;
						const observed = read(lock);
						if (observed === undefined) continue;
						const owner = readOwner(JSON.parse(observed));
						const stat = lstatSync(lock, { throwIfNoEntry: false });
						if (!stat) continue;
						const predatesBoot = stat.mtimeMs < Date.now() - uptime() * 1000;
						// Keep a dead owner's lock as a fence so a contender cannot unlink its successor.
						if (
							owner.host === this.owner.host &&
							(predatesBoot || this.isInactive(owner)) &&
							read(lock) === observed
						) {
							generation += 1;
							name = `spending.lock.${generation}`;
							continue;
						}
						await setTimeout(15);
						continue;
					}
					try {
						return await operation();
					} finally {
						unlinkSync(lock);
					}
				}
				throw new SpendingError(
					"conflict",
					`The project spending lock .mds/${name} is busy.`,
				);
			} finally {
				unlinkSync(stage);
			}
		} catch (error) {
			if (error instanceof SpendingError) throw error;
			throw new SpendingError(
				"internal",
				"Could not read or update project spending.",
			);
		}
	}

	budget() {
		try {
			const budget = this.configuredBudget();
			if (budget !== undefined) return budget;
		} catch (error) {
			if (!(error instanceof SpendingError) || error.code !== "not-found") {
				throw error;
			}
		}
		throw invalidBudget();
	}

	configuredBudget() {
		try {
			const manifest = record(JSON.parse(readManifest(this.project)));
			if (manifest.budget === undefined) return undefined;
			return cost(record(manifest.budget).usdMicros);
		} catch (error) {
			if (error instanceof SpendingError && error.code === "not-found") {
				throw error;
			}
			throw invalidBudget();
		}
	}

	#claimFiles() {
		const keys = new Set<string>();
		const ids = new Set<string>();
		const claims = [];
		for (const batch of entries(this.#claims).filter(
			(name) => !name.startsWith("."),
		)) {
			const folder = join(this.#claims, callId(batch));
			for (const name of entries(folder).filter(
				(entry) => !entry.startsWith("."),
			)) {
				const path = join(folder, name);
				let claim = readClaim(JSON.parse(read(path) ?? ""));
				if (claimKey(claim) !== name) {
					if (
						!name.endsWith(".align") ||
						claim.port !== "word-aligner" ||
						claim.status !== "reserved" ||
						claim.deferred
					) {
						throw new Error("Invalid claim name.");
					}
					// Until the rename commits, an interrupted alignment binding is still deferred.
					claim = {
						...claim,
						generationKey: generationKey(name.slice(0, -6)),
						deferred: true,
					};
				}
				if (keys.has(name) || ids.has(claim.callId))
					throw new Error("Duplicate claim.");
				keys.add(name);
				ids.add(claim.callId);
				claims.push({ path, claim });
			}
		}
		return claims;
	}

	// Project claim files are projections. The user configuration owns the reserved amounts and call state.
	#readReservations() {
		if (!entries(this.#configuration).includes("spending-reservations"))
			return new Map<string, Claim>();
		if (
			!entries(dirname(this.#reservations)).includes(
				basename(this.#reservations),
			)
		)
			return new Map<string, Claim>();
		const stored: unknown = JSON.parse(read(this.#reservations) ?? "");
		if (!Array.isArray(stored))
			throw new Error("Invalid spending reservations.");
		const claims = stored.map(readClaim);
		const reservations = new Map(claims.map((claim) => [claim.callId, claim]));
		if (reservations.size !== claims.length)
			throw new Error("Duplicate spending reservation.");
		return reservations;
	}

	#saveReservations(reservations: ReadonlyMap<string, Claim>) {
		ensureDirectory(this.#configuration);
		ensureDirectory(dirname(this.#reservations));
		replace(this.#reservations, JSON.stringify([...reservations.values()]));
	}

	claims() {
		const reservations = this.#readReservations();
		const unknown = this.#claimFiles().filter(
			({ claim }) => !reservations.has(claim.callId),
		);
		if (unknown.length === 0) return [...reservations.values()];

		const settled = new Set(this.ledger().map(({ callId }) => callId));
		const leftovers = unknown.map(({ claim }) => {
			if (!settled.has(claim.callId)) {
				throw new SpendingError(
					"conflict",
					`Unverified spending claim ${claim.callId}.`,
				);
			}
			// A ledger entry accounts for a leftover project file without authorizing a second refund.
			return { ...claim, grantId: undefined };
		});
		return [...reservations.values(), ...leftovers];
	}

	ledger(): LedgerEntry[] {
		const lines = read(this.#ledger);
		if (lines === undefined || lines === "") return [];
		if (!lines.endsWith("\n")) throw new Error("Incomplete ledger entry.");
		const ledger = lines
			.slice(0, -1)
			.split("\n")
			.map((line) => readLedgerEntry(JSON.parse(line)));
		if (new Set(ledger.map(({ callId }) => callId)).size !== ledger.length) {
			throw new Error("Duplicate ledger entry.");
		}
		return ledger;
	}

	reserve(claims: readonly Claim[]) {
		ensureDirectory(this.#claims);
		const id = callId(claims[0].callId);
		const stage = join(this.#claims, `.${id}`);
		mkdirSync(stage, { mode: 0o700 });
		for (const claim of claims)
			writeNew(join(stage, claimKey(claim)), JSON.stringify(claim));
		const batch = join(this.#claims, id);
		renameSync(stage, batch);
		try {
			const reservations = this.#readReservations();
			for (const claim of claims) reservations.set(claim.callId, claim);
			this.#saveReservations(reservations);
		} catch (error) {
			renameSync(batch, stage);
			throw error;
		}
	}

	#claimPath(claim: Claim) {
		return this.#claimFiles().find((file) => file.claim.callId === claim.callId)
			?.path;
	}

	replaceClaim(previous: Claim, next: Claim) {
		const path = this.#claimPath(previous);
		if (!path) throw new Error("Missing claim.");
		replace(path, JSON.stringify(next));
		if (claimKey(previous) !== claimKey(next))
			renameSync(path, join(dirname(path), claimKey(next)));
		const reservations = this.#readReservations();
		reservations.set(next.callId, next);
		this.#saveReservations(reservations);
	}

	release(claim: Claim) {
		const path = this.#claimPath(claim);
		if (path) {
			unlinkSync(path);
			const folder = dirname(path);
			if (entries(folder).length === 0) rmdirSync(folder);
		}
		const reservations = this.#readReservations();
		if (reservations.delete(claim.callId)) this.#saveReservations(reservations);
	}

	append(entry: LedgerEntry) {
		const ledger = read(this.#ledger) ?? "";
		replace(this.#ledger, `${ledger}${JSON.stringify(entry)}\n`);
	}

	#auditLines(): string {
		if (!entries(this.#configuration).includes("spending-audit")) return "";
		if (!entries(dirname(this.#journal)).includes(basename(this.#journal)))
			return "";
		const lines = read(this.#journal) ?? "";
		return lines.slice(0, lines.lastIndexOf("\n") + 1);
	}

	auditLog() {
		return this.#readAuditLines(this.#auditLines());
	}

	#readAuditLines(lines: string) {
		if (!lines) return [];
		return lines
			.slice(0, -1)
			.split("\n")
			.flatMap((raw, index) => {
				try {
					return [readSpendingAuditEntry(JSON.parse(raw), this.#projectId)];
				} catch {
					const line = index + 1;
					if (!this.#warnedAuditLines.has(line)) {
						this.#warnedAuditLines.add(line);
						process.emitWarning(
							`Invalid spending audit entry at ${basename(this.#journal)}, line ${line}.`,
							"SpendingAuditWarning",
						);
					}
					return [];
				}
			});
	}

	recordAudit(decisions: readonly SpendingAuditDecision[]) {
		if (decisions.length === 0) return;
		try {
			this.#appendAudit(decisions);
		} catch {
			process.emitWarning(
				`Could not update spending audit journal ${basename(this.#journal)}.`,
				"SpendingAuditWarning",
			);
		}
	}

	#appendAudit(decisions: readonly SpendingAuditDecision[]) {
		const lines = this.#auditLines();
		const decisionKey = ({ event, callId, grantId }: SpendingAuditDecision) =>
			JSON.stringify([event, callId ?? grantId]);
		const recorded = new Set(this.#readAuditLines(lines).map(decisionKey));
		const time = this.now();
		const additions = decisions.flatMap((decision) => {
			const key = decisionKey(decision);
			if (recorded.has(key)) return [];
			recorded.add(key);
			const entry = readSpendingAuditEntry(
				{ ...decision, time, projectId: this.#projectId },
				this.#projectId,
			);
			return [JSON.stringify(entry)];
		});
		if (additions.length === 0) return;
		ensureDirectory(this.#configuration);
		ensureDirectory(dirname(this.#journal));
		// ponytail: O(journal size) per write and no rotation. Revisit at 10 MiB per project.
		replace(this.#journal, `${lines}${additions.join("\n")}\n`);
	}

	grant(): SpendingGrant | undefined {
		if (!entries(this.#configuration).includes("spending-grants")) return;
		if (!entries(dirname(this.#grant)).includes(basename(this.#grant))) return;
		const value = record(JSON.parse(read(this.#grant) ?? ""));
		// Grants created before the project identity was recorded need fresh consent.
		if (value.project === undefined) return;
		return readSpendingGrant(value, this.project);
	}

	saveGrant(grant: SpendingGrant) {
		ensureDirectory(this.#configuration);
		ensureDirectory(dirname(this.#grant));
		replace(this.#grant, JSON.stringify(grant));
	}

	revokeGrant() {
		if (!entries(this.#configuration).includes("spending-grants")) return;
		if (entries(dirname(this.#grant)).includes(basename(this.#grant))) {
			unlinkSync(this.#grant);
		}
	}
}
