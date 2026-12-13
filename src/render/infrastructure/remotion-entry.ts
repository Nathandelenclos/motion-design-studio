import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { BakedPhysicsAsset } from "../../staging/index.js";
import { RenderError } from "../application/ports/video-renderer.js";
import type { VideoComposition } from "../application/use-cases/prepare-video-compositions.js";

export async function createRemotionEntry(
	project: string,
	video: VideoComposition,
	physicsBakes: readonly BakedPhysicsAsset[],
) {
	const { loudnessPreset: _loudnessPreset, ...runtimeVideo } = video;
	const imports = [
		'import { Sequence } from "remotion";',
		'import { registerVideoCompositions } from "motion-design-studio/runtime";',
		`import tokens from ${JSON.stringify(await projectFile(project, "theme/tokens.json"))};`,
	];
	const sounds = await projectFile(project, "theme/sounds.json", true);
	if (sounds) imports.push(`import sounds from ${JSON.stringify(sounds)};`);

	const sequences: string[] = [];
	for await (const { index, absolutePath, from, durationInFrames } of remotionSceneFiles(project, video)) {
		imports.push(`import Scene${index} from ${JSON.stringify(absolutePath)};`);
		sequences.push(
			`<Sequence from={${from}} durationInFrames={${durationInFrames}}><Scene${index} {...props} wordTimings={props.video.scenes[${index}].wordTimings ?? []} sceneStartFrame={${from}} /></Sequence>`,
		);
	}

	return `${imports.join("\n")}
function Video(props) {
  return <>${sequences.join("\n")}</>;
}
registerVideoCompositions([${JSON.stringify(runtimeVideo)}], Video, { tokens${sounds ? ", sounds" : ""}, physicsBakes: ${JSON.stringify(physicsBakes)} });
`;
}

export async function* remotionSceneFiles(project: string, video: VideoComposition) {
	for (const [index, { id, from, durationInFrames }] of video.scenes.entries()) {
		if (durationInFrames === 0) continue;
		const path = `videos/${video.id}/scenes/${id}.tsx`;
		yield { index, path, absolutePath: await projectFile(project, path), from, durationInFrames };
	}
}

async function projectFile(project: string, relative: string): Promise<string>;
async function projectFile(project: string, relative: string, optional: true): Promise<string | undefined>;
async function projectFile(
	project: string,
	relative: string,
	optional = false,
) {
	const path = join(project, relative);
	try {
		if ((await realpath(path)) === path && (await lstat(path)).isFile())
			return path;
		throw new RenderError("forbidden", `Expected a local file at ${relative}.`);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		if (optional) return undefined;
		throw new RenderError("not-found", `Missing ${relative}.`);
	}
}
