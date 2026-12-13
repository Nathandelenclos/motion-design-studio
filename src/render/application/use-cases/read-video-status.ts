import { hasNarration, type NarrationClips, type NarrationAudio, narrationFreshness } from "../../../narration/index.js";
import { pipelineStep, videoFileSchema } from "../../../project/index.js";
import type { ReviewComments } from "../../../review/index.js";
import { type CheckScriptUseCase, ScriptError } from "../../../script/index.js";
import { isProjectSlug } from "../../../shared/index.js";
import type { BakeVideoTiming, PhysicsBakeStatus } from "../../../staging/index.js";
import { renderFreshness } from "../../domain/render-fingerprint.js";
import { duckingFreshness, musicFreshness, reviewFreshness, summarizeVideoStatus } from "../../domain/video-status.js";
import type { RenderArtifacts } from "../ports/render-artifacts.js";
import { RenderError } from "../ports/video-renderer.js";
import type { VideoFiles } from "../ports/video-files.js";
import type { PrepareVideoCompositionsUseCase } from "./prepare-video-compositions.js";

export { studioPipelineSteps } from "../../domain/video-status.js";

type VideoStatusInput = { projectDirectory: string; videoSlug: string };
type PipelineStep = ReturnType<typeof pipelineStep> & { simulation?: string };

export class ReadVideoStatusUseCase {
  constructor(
    private readonly files: Pick<VideoFiles, "list">,
    private readonly readScript: CheckScriptUseCase["execute"],
    private readonly readNarration: (project: string, scene: Parameters<NarrationClips["read"]>[0], narration: string) =>
      ReturnType<NarrationClips["read"]> & { playback?: NarrationAudio },
    private readonly prepare: PrepareVideoCompositionsUseCase["execute"],
    private readonly artifacts: Pick<RenderArtifacts, "find" | "hasFile">,
    private readonly comments: Pick<ReviewComments, "list">,
    private readonly inspectPhysics: (project: string, video: BakeVideoTiming) => Promise<PhysicsBakeStatus[]>,
    private readonly checkTheme: (project: string) => Promise<boolean>,
  ) {}

  async readSummary(input: VideoStatusInput) {
    const { videoSlug, steps } = await this.execute(input);
    return summarizeVideoStatus(videoSlug, steps);
  }

  async execute({ projectDirectory, videoSlug }: VideoStatusInput) {
    const [file] = await this.files.list(projectDirectory, videoSlug) ?? [];
    if (!file) throw new RenderError("not-found", "Video not found.");

    const prefix = `videos/${videoSlug}`;
    const target = videoSlug.startsWith("-") ? ["--", videoSlug] : [videoSlug];
    const authoringSlug = isProjectSlug(videoSlug);
    const scriptCommand = authoringSlug ? ["script", "--json", videoSlug] : null;
    const renderCommand = ["render", ...target];
    const hasFile = (path: string) => this.artifacts.hasFile(projectDirectory, path).catch(() => false);
    const brief = await hasFile(`${prefix}/brief.md`);
    const steps: PipelineStep[] = [pipelineStep("brief", brief ? "fresh" : "missing", brief ? "The brief exists." : "Write brief.md for this video.")];
    const script = await this.readScript({ projectRoot: projectDirectory, videoSlug }).catch((error: unknown) => {
      if (!(error instanceof ScriptError)) throw error;
      steps.push(pipelineStep(
        "script", error.code === "not-found" ? "missing" : "stale",
        "Create or correct script.json for this video.", scriptCommand,
      ));
      return null;
    });

    if (script) {
      steps.push(pipelineStep("script", "fresh", "The script passes validation."));
      for (const { id, narration } of script.scenes) {
        const sceneFile = await hasFile(`${prefix}/scenes/${id}.tsx`);
        steps.push(
          pipelineStep("storyboard", sceneFile ? "fresh" : "missing",
            sceneFile ? "The scene has a storyboard or animated source." : "Author a scene using the storyboard skill.",
            sceneFile ? null : scriptCommand, id),
          pipelineStep("animation", sceneFile ? "fresh" : "missing",
            sceneFile ? "The scene source exists. Preview it to review the animation." : "The scene source is missing.",
            ["studio"], id),
        );
        let artifact: ReturnType<ReadVideoStatusUseCase["readNarration"]> | undefined;
        if (hasNarration(narration)) {
          try {
            artifact = this.readNarration(projectDirectory, { videoSlug, sceneId: id }, narration);
          } catch {
            // An unreadable clip cannot establish that narration is current.
          }
        }
        const status = narrationFreshness(narration, artifact?.playback
          ? { ...artifact, clip: artifact.playback }
          : artifact);
        const alignmentCommand = authoringSlug ? ["voice-align", videoSlug, `--scene=${id}`, "--estimate-only"] : null;
        const next = artifact?.playback?.alignmentStale
          ? alignmentCommand
          : authoringSlug && status.voice.state !== "fresh"
            ? ["voice", videoSlug, ...(id.startsWith("-") ? [`--scene=${id}`] : ["--scene", id]), "--estimate-only"]
            : null;
        const voiceId = artifact?.clip?.provider === "elevenlabs" ? artifact.clip.request.voiceId : undefined;
        if (next && voiceId && /^[a-zA-Z0-9]{20}$/.test(voiceId)) next.push("--elevenlabs-voice", voiceId);
        for (const step of ["voice", "captions", "timing"] as const) {
          const usedFallback = step === "captions" && artifact?.playback?.usedFallback;
          const missingAlignment = step === "captions" && status.voice.state === "fresh" &&
            artifact?.playback && !artifact.playback.wordTimings.length && !usedFallback;
          const alignment = missingAlignment ? alignmentCommand : null;
          let reason: string = status[step].reason;
          if (usedFallback) reason = "The transcript could not be matched reliably. Captions use estimated timings.";
          if (missingAlignment) reason = "The current audio has no verified alignment. Captions use estimated timings.";
          steps.push(pipelineStep(step, missingAlignment ? "stale" : status[step].state, reason, alignment ?? next, id));
        }
      }
    } else {
      for (const step of ["storyboard", "animation", "voice", "captions", "timing"]) {
        steps.push(pipelineStep(step, "missing", "A valid script is needed to identify the scenes.", scriptCommand));
      }
    }

    const composition = script ? await this.prepare({ projectDirectory, videoSlug }) : undefined;
    const video = composition?.videos[0];
    if (video) {
      const physics = await this.inspectPhysics(projectDirectory, video).catch(() => null);
      if (!physics) steps.push(pipelineStep("physics", "stale", "The physics bakes could not be read."));
      else if (!physics.length) steps.push(pipelineStep("physics", "fresh", "This video has no physics simulations."));
      else for (const { simulation, state, reason } of physics) {
        const next = authoringSlug && simulation && state !== "fresh"
          ? ["bake", "--simulation", simulation, videoSlug] : null;
        steps.push({ ...pipelineStep("physics", state, reason, next), simulation });
      }
    } else {
      steps.push(pipelineStep("physics", "stale", "Physics verification needs valid video timing.", script ? null : scriptCommand));
    }
    const musicError = composition?.errors.some(({ code }) => code === "invalid-music-library") ||
      composition?.errors.some((error) =>
        error.code === "invalid-video-file" && error.fields.some(({ path }) => path.startsWith("musicBeds")));
    const hasMusicBeds = Boolean(video?.musicBeds?.length);
    const fitIssues = video?.musicFitIssues ?? [];
    if (fitIssues.length > 0) {
      for (const issue of fitIssues) {
        const music = musicFreshness(true, hasMusicBeds, false, issue);
        const refit = ["music-fit", "--track", issue.trackId, "--json",
          ...(issue.mode ? ["--mode", issue.mode] : []),
          ...(issue.boundary ? ["--boundary", issue.boundary] : []),
          ...target];
        steps.push(pipelineStep("music", music.state, music.reason, refit));
      }
    } else {
      const music = musicFreshness(Boolean(video), hasMusicBeds, Boolean(musicError));
      steps.push(pipelineStep("music", music.state, music.reason, script ? null : scriptCommand));
    }
    const narrationUnready = steps.find((step) => step.step === "voice" && step.state !== "fresh");
    const themeValid = !hasMusicBeds || await this.checkTheme(projectDirectory);
    const ducking = duckingFreshness(Boolean(video), hasMusicBeds, themeValid, !narrationUnready);
    steps.push(pipelineStep("ducking", ducking.state, ducking.reason,
      ducking.state === "stale" ? themeValid ? narrationUnready?.nextCommand : ["theme", "tokens"] : null));

    const reviewCommand = ["comments", "--input-json", JSON.stringify({ videoSlug })];
    const review = await this.comments.list({ videoSlug, status: "open" }, { projectRoot: projectDirectory }).catch(() => null);
    const reviewState = reviewFreshness(review);
    steps.push(pipelineStep("review", reviewState.state, reviewState.reason, reviewState.state === "fresh" ? null : reviewCommand));

    let codec: "h264" | "gif" | undefined;
    try {
      codec = videoFileSchema.safeParse(JSON.parse(file.contents ?? "null")).data?.render.codec;
    } catch {
      // Invalid settings cannot identify the current export format.
    }
    const output = codec ? await this.artifacts.find(projectDirectory, videoSlug, codec === "gif" ? "gif" : "mp4")
      .catch(() => ({ verified: false, matches: false })) : undefined;
    const render = renderFreshness(output);
    steps.push(pipelineStep("render", render.state, codec ? render.reason : "Set a valid render format in video.json.",
      codec && render.state !== "fresh" ? renderCommand : null));
    return { videoSlug, steps };
  }
}
