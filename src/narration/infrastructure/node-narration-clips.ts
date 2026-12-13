import { createHash, randomUUID } from "node:crypto";
import {
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readSync,
	readdirSync,
	realpathSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { NarrationError } from "../application/narration-error.js";
import { cost, readGenerationKey, readProviderId } from "../../shared/index.js";
import { readUsage } from "../../spending/index.js";
import type {
	NarrationClip,
	NarrationClips,
	NarrationScene,
} from "../application/ports/narration-clips.js";
import { narrationKey } from "../application/ports/speech-synthesizer.js";
import { wavDurationSeconds } from "../../shared/index.js";

import { alignWordTimings } from "../domain/align-word-timings.js";
import type { AlignmentCache, AlignmentReceipt, NarrationAudio } from "../application/ports/alignment-cache.js";
import { currentNarration } from "../domain/current-narration.js";
import type { GenerationKey } from "../../shared/index.js";
import { wordTimingsFitClip } from "../domain/word-timing.js";

const maxAudioBytes = 64 * 1024 * 1024;
const maxMetadataBytes = 2 * 1024 * 1024;
const safeVideoSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const safeSceneId = /^[a-z0-9-]+$/;
const hash = (bytes: Uint8Array) =>
	createHash("sha256").update(bytes).digest("hex");

const metadataSchema = z.strictObject({
	version: z.literal(1),
	provider: z.string(),
	requestVersion: z.string().min(1),
	generationKey: z.string(),
	callId: z.uuid(),
	request: z.strictObject({
		narration: z.string(),
		model: z.string().min(1),
		voiceId: z.string().min(1),
		language: z.string().min(1),
		settings: z.record(
			z.string(),
			z.union([z.string(), z.number(), z.boolean()]),
		),
		format: z.literal("wav"),
		take: z.int().positive(),
	}),
	usage: z.strictObject({
		cost: z.int().nonnegative(),
		units: z
			.strictObject({
				characters: z.int().nonnegative().optional(),
				credits: z.int().nonnegative().optional(),
				seconds: z.number().nonnegative().optional(),
				inputTokens: z.int().nonnegative().optional(),
				outputTokens: z.int().nonnegative().optional(),
			})
			.refine((units) =>
				Object.values(units).some((amount) => amount !== undefined),
			),
	}),
	wordTimings: z.unknown().optional(),
	timingWarning: z.enum(["adjusted", "unavailable"]).optional(),
	size: z.int().positive(),
	sha256: z.string(),
	durationSeconds: z.number().positive(),
});

const timingsSchema = z.array(z.strictObject({
	word: z.string().min(1),
	startSeconds: z.number().nonnegative(),
	endSeconds: z.number().positive(),
}));

type Artifact = { revision: string; bytes?: Buffer };
const blocked = () =>
	new NarrationError(
		"forbidden",
		"Narration artifacts must be ordinary files inside the project.",
	);

function readArtifact(path: string, limit: number): Artifact | undefined {
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (!stat) return undefined;
	if (!stat.isFile()) throw blocked();
	const fd = openSync(
		path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const current = fstatSync(fd);
		if (!current.isFile()) throw blocked();
		if (current.size > limit) {
			return {
				revision: `oversize:${current.dev}:${current.ino}:${current.size}:${current.ctimeMs}:${current.mtimeMs}`,
			};
		}
		const bytes = Buffer.alloc(current.size + 1);
		let offset = 0;
		while (offset < bytes.length) {
			const read = readSync(fd, bytes, offset, bytes.length - offset, null);
			if (read === 0) break;
			offset += read;
		}
		if (offset !== current.size)
			throw new NarrationError(
				"conflict",
				"A narration artifact changed while being read.",
			);
		const content = bytes.subarray(0, offset);
		return { bytes: content, revision: hash(content) };
	} finally {
		closeSync(fd);
	}
}

function atomicallyReplace(path: string, bytes: Uint8Array | string): void {
	const stage = join(dirname(path), `.narration-${randomUUID()}.tmp`);
	try {
		writeFileSync(stage, bytes, { flag: "wx", flush: true });
		renameSync(stage, path);
	} finally {
		if (lstatSync(stage, { throwIfNoEntry: false })) unlinkSync(stage);
	}
}

function readClip(
	scene: NarrationScene,
	path: string,
	audio: Artifact | undefined,
	record: Artifact | undefined,
): NarrationClip | undefined {
	if (!audio?.bytes || !record?.bytes) return;
	try {
		const metadata = metadataSchema.parse(
			JSON.parse(
				new TextDecoder("utf-8", { fatal: true }).decode(record.bytes),
			),
		);
		const {
			provider, requestVersion, request, size, sha256, callId, usage,
		} = metadata;
		const providerId = readProviderId(provider);
		const key = readGenerationKey(metadata.generationKey);
		if (
			key !== narrationKey({ provider: providerId, requestVersion }, request) ||
			size !== audio.bytes.length ||
			sha256 !== audio.revision
		)
			return;
		const durationSeconds = wavDurationSeconds(audio.bytes);
		if (durationSeconds !== metadata.durationSeconds) return;
		const timings = timingsSchema.safeParse(metadata.wordTimings);
		const validTimings = timings.success &&
			wordTimingsFitClip(timings.data, durationSeconds, request.narration);
		return {
			scene,
			path,
			durationSeconds,
			generationKey: key,
			provider: providerId,
			request,
			requestVersion,
			callId,
			usage: { cost: cost(usage.cost), units: readUsage(usage.units) },
			wordTimings: validTimings ? timings.data : [],
			timingWarning: validTimings ? metadata.timingWarning : "unavailable",
		};
	} catch {
		return undefined;
	}
}

const alignmentSchema = z.strictObject({
	digest: z.string().regex(/^[0-9a-f]{64}$/),
	key: z.string().regex(/^[0-9a-f]{64}$/),
	callId: z.uuid(),
	words: timingsSchema,
	scenes: z.array(z.strictObject({
		sceneId: z.string().regex(/^[a-z0-9-]+$/),
		narration: z.string(),
		wordTimings: timingsSchema,
		usedFallback: z.boolean(),
	})),
	usage: z.strictObject({
		cost: z.int().nonnegative(),
		units: z.strictObject({ seconds: z.number().nonnegative() }),
	}).optional(),
});

export class NodeNarrationClips implements NarrationClips, AlignmentCache {
	constructor(
		private readonly project: string,
		private readonly withProjectLock: <T>(operation: () => T) => Promise<T>,
	) {}

	#directory(videoSlug: string): string {
		if (!safeVideoSlug.test(videoSlug) || /\s/.test(videoSlug)) throw blocked();
		let path = realpathSync(this.project);
		for (const part of ["videos", videoSlug, "audio"]) {
			path = join(path, part);
			const entry = lstatSync(path, { throwIfNoEntry: false });
			if (entry && !entry.isDirectory()) throw blocked();
		}
		return path;
	}

	read: NarrationClips["read"] = (scene) => this.#snapshot(scene);

	#snapshot(scene: NarrationScene) {
		if (!safeSceneId.test(scene.sceneId) || /\s/.test(scene.sceneId))
			throw blocked();
		const directory = this.#directory(scene.videoSlug);
		const basename = `narration-${scene.sceneId}`;
		const path = `videos/${scene.videoSlug}/audio/${basename}.wav`;
		const metadataPath = `videos/${scene.videoSlug}/audio/${basename}.json`;
		const audio = readArtifact(
			join(directory, `${basename}.wav`),
			maxAudioBytes,
		);
		const record = readArtifact(
			join(directory, `${basename}.json`),
			maxMetadataBytes,
		);
		return {
			path,
			metadataPath,
			revision:
				audio || record
					? JSON.stringify([audio?.revision, record?.revision])
					: null,
			clip: readClip(scene, path, audio, record),
			audio: audio?.bytes,
			hasSynthesisReceipt: record !== undefined,
			audioDigest: audio?.bytes ? readGenerationKey(audio.revision) : undefined,
		};
	}

	#alignmentDirectory(videoSlug: string, create = false): string {
		const audio = this.#directory(videoSlug);
		const path = join(audio, "word-alignments");
		const entry = lstatSync(path, { throwIfNoEntry: false });
		if (entry && !entry.isDirectory()) throw blocked();
		if (create && !entry) mkdirSync(path);
		return path;
	}

	#videoSlugs() {
		const directory = join(realpathSync(this.project), "videos");
		const entry = lstatSync(directory, { throwIfNoEntry: false });
		if (!entry) return [];
		if (!entry.isDirectory()) throw blocked();
		return readdirSync(directory, { withFileTypes: true })
			.filter((item) => item.isDirectory() && safeVideoSlug.test(item.name))
			.map(({ name }) => name).sort();
	}

	readSource: AlignmentCache["readSource"] = (scene, narration) => {
		const { clip, audio, audioDigest, hasSynthesisReceipt, path } = this.#snapshot(scene);
		if (!audio || !audioDigest) return;
		const current = currentNarration(clip, narration);
		if (hasSynthesisReceipt && !current) return;
		let durationSeconds: number;
		try {
			durationSeconds = current?.durationSeconds ?? wavDurationSeconds(audio);
		} catch {
			return;
		}
		return {
			path, byteLength: audio.byteLength, durationSeconds, digest: audioDigest, imported: !hasSynthesisReceipt,
			request: { narration }, wordTimings: current?.wordTimings ?? [],
			timingWarning: current?.timingWarning,
		};
	};

	readAudio: AlignmentCache["readAudio"] = (scene, digest) => {
		const { audio, audioDigest } = this.#snapshot(scene);
		return audioDigest === digest ? audio : undefined;
	};

	readPlayback(scene: NarrationScene, narration: string): NarrationAudio | undefined {
		const source = this.readSource(scene, narration);
		if (!source) return;
		const { path, durationSeconds, request, timingWarning, wordTimings, digest } = source;
		const receipt = wordTimings.length ? undefined : this.#readAlignment(scene.videoSlug, digest);
		const saved = receipt?.scenes.find(({ sceneId }) => sceneId === scene.sceneId);
		if (source.imported && saved && saved.narration !== narration)
			return { path, durationSeconds, request: { narration: saved.narration }, wordTimings: [], alignmentStale: true };
		const aligned = saved?.narration === narration && wordTimingsFitClip(saved.wordTimings, durationSeconds, narration)
			? saved.usedFallback ? undefined : saved.wordTimings
			: receipt && alignWordTimings(narration, durationSeconds, receipt.words);
		return {
			path, durationSeconds, request,
			wordTimings: aligned ?? wordTimings,
			timingWarning: aligned ? undefined : receipt ? "unavailable" : timingWarning,
			usedFallback: Boolean(receipt && !aligned),
		};
	}

	#readAlignment(videoSlug: string, digest: GenerationKey): AlignmentReceipt | undefined {
		try {
			const directory = this.#alignmentDirectory(videoSlug);
			const file = readArtifact(join(directory, `${readGenerationKey(digest)}.json`), maxMetadataBytes);
			if (!file?.bytes) return;
			const { digest: recordedDigest, key, usage, ...receipt } = alignmentSchema.parse(JSON.parse(
				new TextDecoder("utf-8", { fatal: true }).decode(file.bytes),
			));
			if (recordedDigest !== digest) return;
			return {
				...receipt,
				key: readGenerationKey(key),
				usage: usage && { cost: cost(usage.cost), units: readUsage(usage.units) },
			};
		} catch {
			return undefined;
		}
	}

	findReusableAlignment(videoSlug: string, digest: GenerationKey): AlignmentReceipt | undefined {
		const local = this.#readAlignment(videoSlug, digest);
		if (local?.usage) return local;

		let best = local;
		for (const other of this.#videoSlugs()) {
			if (other === videoSlug) continue;
			const receipt = this.#readAlignment(other, digest);
			if (receipt?.usage) return receipt;
			best ??= receipt;
		}
		return best;
	}

	async publishAlignment(videoSlug: string, digest: GenerationKey, receipt: AlignmentReceipt) {
		await this.withProjectLock(() => {
			const directory = this.#alignmentDirectory(videoSlug, true);
			const path = join(directory, `${readGenerationKey(digest)}.json`);
			const existing = this.#readAlignment(videoSlug, digest);
			const scenes = new Map(existing?.scenes.map((scene) => [scene.sceneId, scene]));
			for (const scene of receipt.scenes) scenes.set(scene.sceneId, scene);
			const preferred = existing?.usage && !receipt.usage ? existing : receipt;
			const record = { digest, ...preferred, scenes: Array.from(scenes.values()) };
			const serialized = JSON.stringify(alignmentSchema.parse(record));
			if (Buffer.byteLength(serialized) > maxMetadataBytes)
				throw new NarrationError("check-failed", "The alignment receipt exceeds its size limit.");
			if (existing && JSON.stringify(alignmentSchema.parse({ digest, ...existing })) === serialized) return;
			atomicallyReplace(path, serialized);
		});
	}

	findAlignment(videoSlug: string, key: GenerationKey, callId: string): AlignmentReceipt | undefined {
		const directory = this.#alignmentDirectory(videoSlug);
		if (!lstatSync(directory, { throwIfNoEntry: false })) return;
		for (const file of readdirSync(directory, { withFileTypes: true })) {
			if (!file.isFile() || !/^[0-9a-f]{64}\.json$/.test(file.name)) continue;
			const receipt = this.#readAlignment(videoSlug, readGenerationKey(file.name.slice(0, -5)));
			if (receipt?.key === key && receipt.callId === callId) return receipt;
		}
	}

	publish: NarrationClips["publish"] = async (clip, audio, revision, guard) => {
		const published = await this.withProjectLock(() => guard?.signal?.aborted
			? "cancelled" : this.#replace(clip, audio, revision, guard?.sourceRevision));
		if (published === "cancelled") throw new NarrationError("cancelled", "Narration generation was cancelled.");
		if (!published) {
			throw new NarrationError("conflict", "A narration artifact changed before publication.");
		}
		return published;
	};

	#replace(
		clip: Omit<NarrationClip, "path" | "durationSeconds">,
		source: Uint8Array | NarrationClip,
		revision: string | null,
		sourceRevision?: string | null,
	): NarrationClip | undefined {
		const { scene, ...receipt } = clip;
		const current = this.read(scene);
		let audio: Uint8Array;
		if (source instanceof Uint8Array) {
			audio = source;
		} else {
			const cached = this.#snapshot(source.scene);
			if (
				(sourceRevision !== undefined && cached.revision !== sourceRevision) ||
				!cached.clip ||
				cached.clip.callId !== source.callId ||
				cached.clip.generationKey !== clip.generationKey ||
				!cached.audio
			)
				return;
			audio = cached.audio;
		}
		if (current.revision !== revision) return;
		const durationSeconds = wavDurationSeconds(audio);
		if (!wordTimingsFitClip(clip.wordTimings, durationSeconds, clip.request.narration))
			throw new Error("Invalid narration word timings.");
		const metadata = JSON.stringify(
			metadataSchema.parse({
				...receipt,
				version: 1,
				durationSeconds,
				size: audio.byteLength,
				sha256: hash(audio),
			}),
		);
		if (
			audio.byteLength > maxAudioBytes ||
			Buffer.byteLength(metadata) > maxMetadataBytes
		) {
			throw new Error("Narration artifact exceeds its size limit.");
		}
		const directory = this.#directory(scene.videoSlug);
		if (!lstatSync(directory, { throwIfNoEntry: false })) mkdirSync(directory);
		const root = realpathSync(this.project);
		atomicallyReplace(join(root, current.path), audio);
		atomicallyReplace(join(root, current.metadataPath), `${metadata}\n`);
		return { ...clip, path: current.path, durationSeconds };
	}

	findCompleted(
		videoSlug: string,
		key: string,
		callId: string,
	): NarrationClip | undefined {
		const directory = this.#directory(videoSlug);
		if (!lstatSync(directory, { throwIfNoEntry: false })) return;
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const matches = /^narration-([a-z0-9-]+)\.json$/.exec(entry.name);
			if (!entry.isFile() || !matches) continue;
			const sceneId = matches[1];
			try {
				const { clip } = this.read({ videoSlug, sceneId });
				if (clip?.generationKey === key && clip.callId === callId) return clip;
			} catch {
				// An unreadable artifact is not proof of completion.
			}
		}
	}
}
