import { providerKeyEnvironment } from "../shared/index.js";
import { randomUUID } from "node:crypto";
import { FitMusicUseCase, musicCommands } from "../music/index.js";
import { RemotionMusicAudioFiles } from "../music/infrastructure/remotion-music-audio-files.js";
import { agentCommands, AgentSessionError, RunAgentUseCase, type AgentEvent } from "../agent-bridge/index.js";
import { type AgentConfiguration, agentDigest, configuredAgent, readAgentSettings } from "../agent-bridge/infrastructure/configured-agent.js";
import { readGitWorktree } from "../agent-bridge/infrastructure/git-worktree.js";
import { readMcpAllowlist, studioAgentReads } from "../mcp/project-scope.js";
import { z } from "zod";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";
import {
  AlignNarrationUseCase,
  type WordAligner,
  voiceAlignCommand,
  voiceAlignInstallCommand,
  GenerateNarrationUseCase,
  narrationTextChanged,
  type SpeechSynthesizer,
  voiceCommand,
} from "../narration/index.js";
import { OpenAiSpeechSynthesizer } from "../narration/infrastructure/openai-speech-synthesizer.js";
import { ElevenLabsSpeechSynthesizer } from "../narration/infrastructure/elevenlabs-speech-synthesizer.js";
import { elevenLabsSoundEffectTransport, elevenLabsTransport } from "../providers/infrastructure/guarded-elevenlabs-transport.js";
import { openAiRealtimeTransport } from "../providers/infrastructure/guarded-openai-realtime.js";
import { OpenAiWordAligner } from "../narration/infrastructure/openai-word-aligner.js";
import { installLocalWhisper, localWhisperTranscription, WhisperCppWordAligner } from "../narration/infrastructure/whisper-cpp-word-aligner.js";
import { openAiTranscriptionTransport } from "../providers/infrastructure/guarded-openai-transcription.js";
import { NodeNarrationClips } from "../narration/infrastructure/node-narration-clips.js";
import { bundledSkillsDirectory } from "../package-assets.js";
import {
  appearanceCommand,
  CreateProjectUseCase,
  type DependencyInstaller,
  initCommand,
  ReadAppearanceUseCase,
  type RemotionSkillsSource,
  SaveAppearanceUseCase,
} from "../project/index.js";
import { FileAppearanceSettings } from "../project/infrastructure/file-appearance-settings.js";
import { GitHubRemotionSkills } from "../project/infrastructure/github-remotion-skills.js";
import { NodeStudioProjectFiles } from "../project/infrastructure/node-studio-project-files.js";
import { NodeDependencyInstaller } from "../project/infrastructure/node-dependency-installer.js";
import { NodeProjectDirectory } from "../project/infrastructure/node-project-directory.js";
import {
  CancelRenderJobUseCase,
  checkCommand,
  CheckVideoUseCase,
  compositionIdPattern,
  PrepareVideoCompositionsUseCase,
  type PreviewVideo,
  ReadRenderQueueUseCase,
  ReadVideoStatusSummaryUseCase,
  ReadVideoStatusUseCase,
  renderCommand,
  RenderError,
  RenderJobQueue,
  type GuardedRenderJobRenderer,
  type RenderQueueLimits,
  RenderVideoUseCase,
  type StagePhysicsAssets,
  StartRenderJobUseCase,
  statusCommand,
  studioRenderQueueCommands,
  studioRenderQueueLimits,
  studioVideoCommands,
  studioVideoStatusCommand,
} from "../render/index.js";
import { NodeRenderArtifacts } from "../render/infrastructure/node-render-artifacts.js";
import { NodeRenderPublication } from "../render/infrastructure/node-render-publication.js";
import { RspackPreviewBundler } from "../render/infrastructure/rspack-preview-bundler.js";
import { NodeVideoFiles } from "../render/infrastructure/node-video-files.js";
import { RemotionVideoRenderer } from "../render/infrastructure/remotion-video-renderer.js";
import { runRenderWorker } from "../render/infrastructure/render-worker.js";
import { ReviewComments, reviewCommands } from "../review/index.js";
import { CheckScriptUseCase, EditScriptSceneUseCase, ReadStudioScriptUseCase, readScriptSnapshot, scriptCommand, scriptWriteCommand, studioScriptCommand, studioScriptWriteCommand } from "../script/index.js";
import { NodeScriptReader } from "../script/infrastructure/node-script-reader.js";
import { GenerateSoundEffectUseCase, soundEffectGenerateCommand, type SoundEffectGenerator } from "../sound-effects/index.js";
import { ElevenLabsSoundEffectGenerator } from "../sound-effects/infrastructure/elevenlabs-sound-effect-generator.js";
import { NodeSoundEffectLibrary } from "../sound-effects/infrastructure/node-sound-effect-library.js";
import {
  costsCommand,
  costsSettleCommand,
  createSpending,
  type PaidOutputLookup,
  readUsage,
  spendingGrantCommand,
  spendingLogCommand,
  studioBudgetCommand,
} from "../spending/index.js";
import { FileSpendingStore } from "../spending/infrastructure/file-spending-store.js";
import { bakeCommand, BakePhysicsUseCase, PhysicsBakeError } from "../staging/index.js";
import { NodePhysicsBakes } from "../staging/infrastructure/node-physics-bakes.js";
import { RapierPhysicsSimulator } from "../staging/infrastructure/rapier-physics-simulator.js";
import { readTheme, themeCommand, themeWriteCommand } from "../theme/index.js";
import { StudioUndo } from "./application/use-cases/studio-undo.js";
import { WriteProjectDocumentUseCase } from "./application/use-cases/write-project-document.js";
import { PlaceSoundEffectUseCase } from "./application/use-cases/place-sound-effect.js";
import { NodeDocumentWriter } from "./infrastructure/node-document-writer.js";
import { createReadDispatcher } from "./read-dispatcher.js";
import { renderStartCommand } from "./render-start.js";
import { soundEffectPlaceCommand } from "./sound-effect-placement.js";
import { studioSettingsCommand } from "./studio-settings.js";

import { CommandError, type StudioApproval, studioCommand } from "./command.js";

export function composeSpending(
  project: string,
  configuration = join(homedir(), ".motion-design-studio"),
  hasCompletedOutput: PaidOutputLookup = async () => false,
) {
  const store = new FileSpendingStore(project, configuration);
  return createSpending(store, store, hasCompletedOutput);
}

const defaultConfiguration = () => join(homedir(), ".motion-design-studio");

const openSpending = (scope: { project: string; configuration?: string }) =>
  composeSpending(scope.project, scope.configuration);

const documents = new NodeDocumentWriter();
const writeDocument = new WriteProjectDocumentUseCase(documents);
const reviewComments = new ReviewComments(documents, writeDocument, randomUUID);
const review = reviewCommands(reviewComments);
const checkScript = new CheckScriptUseCase(new NodeScriptReader());
const videoSlugSchema = z.string().max(255).regex(compositionIdPattern);
const scriptWrite = scriptWriteCommand(writeDocument);
const videoFiles = new NodeVideoFiles();
const renderArtifacts = new NodeRenderArtifacts();

function narrationFiles(project: string, configuration = defaultConfiguration()) {
  let store: FileSpendingStore | undefined;
  const projectStore = () => (store ??= new FileSpendingStore(project, configuration));
  const clips = new NodeNarrationClips(project, (operation) =>
    projectStore().withProjectLock(operation),
  );
  return { clips, projectStore };
}

function narrationSpending(
  { clips, projectStore }: ReturnType<typeof narrationFiles>,
) {
  const lookup: PaidOutputLookup = async ({ provider, command, port, video, generationKey, callId }) => {
    if (command === "voice-align" && port === "word-aligner" && provider === "openai" && video) {
      const receipt = clips.findAlignment(video, generationKey, callId);
      return receipt?.usage
        ? { actualCost: receipt.usage.cost, usage: readUsage(receipt.usage.units) }
        : false;
    }
    if (command !== "voice" || port !== "speech-synthesizer" || !video) return false;
    const clip = clips.findCompleted(video, generationKey, callId);
    return clip?.provider === provider
      ? { actualCost: clip.usage.cost, usage: readUsage(clip.usage.units) }
      : false;
  };
  return () => createSpending(projectStore(), projectStore(), lookup);
}

export function composeVoice(
  synthesizer?: SpeechSynthesizer,
  openElevenLabs: (voiceId: string) => SpeechSynthesizer =
    (voiceId) => new ElevenLabsSpeechSynthesizer(voiceId, elevenLabsTransport),
) {
  return voiceCommand(({ project, configuration }, elevenlabsVoice) => {
    const files = narrationFiles(project, configuration);
    return new GenerateNarrationUseCase(
      checkScript, files.clips,
      elevenlabsVoice ? openElevenLabs(elevenlabsVoice) : synthesizer,
      narrationSpending(files),
      async (projectRoot, videoSlug) => {
        const { file, script } = await readScriptSnapshot(documents, checkScript, { projectRoot, videoSlug });
        return { scenes: script.scenes, revision: file.revision };
      },
    );
  });
}

export function composeVoiceAlign(
  openAligner: (configuration: string, openai: boolean) => WordAligner =
    (configuration, openai) => openai
      ? new OpenAiWordAligner(openAiTranscriptionTransport)
      : new WhisperCppWordAligner(localWhisperTranscription(configuration)),
) {
  return voiceAlignCommand(({ project, configuration = defaultConfiguration() }, openai) => {
    const files = narrationFiles(project, configuration);
    return new AlignNarrationUseCase(
      checkScript, files.clips, openAligner(configuration, openai),
      narrationSpending(files),
    );
  });
}

export function composeSoundEffectGeneration(
  generator: SoundEffectGenerator = new ElevenLabsSoundEffectGenerator(elevenLabsSoundEffectTransport),
) {
  return soundEffectGenerateCommand(({ project, configuration }) => {
    const library = new NodeSoundEffectLibrary(project);
    const lookup: PaidOutputLookup = async ({ provider, command, port, generationKey, callId }) => {
      if (command !== "sfx-generate" || port !== "sound-effect-generator" || provider !== generator.provider) return false;
      const effect = await library.read(generationKey).catch(() => undefined);
      return effect?.callId === callId && effect.provider === provider
        ? { actualCost: effect.actualCost, usage: effect.usage }
        : false;
    };
    return new GenerateSoundEffectUseCase(generator, library, composeSpending(project, configuration, lookup));
  });
}

const musicFiles = new RemotionMusicAudioFiles();

export const prepareVideoCompositions: PrepareVideoCompositionsUseCase["execute"] = (input) => {
  const { clips } = narrationFiles(input.projectDirectory);
  return new PrepareVideoCompositionsUseCase(
    videoFiles,
    checkScript,
    (videoSlug, sceneId, narration) => {
      try {
        return clips.readPlayback({ videoSlug, sceneId }, narration);
      } catch {
        return undefined;
      }
    },
    async (root, track) => {
      const timing = await musicFiles.estimate(root, track.file);
      return timing && { ...timing, offsetSeconds: track.beatOffsetSeconds ?? timing.offsetSeconds };
    },
  ).execute(input);
};

const physicsBakes = new NodePhysicsBakes();
const stagePhysics: StagePhysicsAssets = async (...input) => {
  try {
    return await physicsBakes.stage(...input);
  } catch (error) {
    if (error instanceof PhysicsBakeError) {
      switch (error.code) {
        case "missing-bake":
        case "invalid-bake":
        case "stale-bake":
        case "oversized-bake":
          throw new RenderError(error.code, error.message);
      }
    }
    throw new RenderError("check-failed", "Could not prepare physics bakes.");
  }
};

export function composeVideoRenderer(runtime?: string) {
  return new RemotionVideoRenderer(stagePhysics, runtime);
}

export function composeRenderWorker() {
  return runRenderWorker(prepareVideoCompositions, composeVideoRenderer());
}

export function composeRenderJobQueue(projectDirectory: string, renderer: GuardedRenderJobRenderer, limits: RenderQueueLimits) {
  const publication = new NodeRenderPublication(renderArtifacts);
  return new RenderJobQueue(projectDirectory, { renderer, publication, id: randomUUID }, limits);
}

export function composeRenderStart(queue: RenderJobQueue | undefined, now = Date.now) {
  return renderStartCommand(queue && new StartRenderJobUseCase(queue, now), videoSlugSchema);
}

export function composeInit(
  remotionSkills: RemotionSkillsSource = new GitHubRemotionSkills(),
  installer: DependencyInstaller = new NodeDependencyInstaller(process.env.npm_config_user_agent),
) {
  return initCommand(
    new CreateProjectUseCase(
      new NodeProjectDirectory(bundledSkillsDirectory),
      installer,
      remotionSkills,
    ),
  );
}

const renderer = composeVideoRenderer();
const videoStatus = new ReadVideoStatusUseCase(
  videoFiles, checkScript.execute.bind(checkScript),
  (project, scene, narration) => {
    const { clips } = narrationFiles(project);
    return { ...clips.read(scene), playback: clips.readPlayback(scene, narration) };
  },
  prepareVideoCompositions, renderArtifacts, reviewComments, physicsBakes.inspect.bind(physicsBakes),
  async (project) => {
    try {
      const tokens = await documents.read(project, "theme/tokens.json");
      readTheme(JSON.parse(tokens?.contents ?? "null"));
      return true;
    } catch {
      return false;
    }
  },
);

export const commands = {
  ...review,
  ...musicCommands({
    videoSlugSchema,
    fitMusic: new FitMusicUseCase(musicFiles),
    prepareVideo: async (projectDirectory, videoSlug, analyzeMusic) =>
      (await prepareVideoCompositions({ projectDirectory, videoSlug, analyzeMusic })).videos[0],
    readLibrary: (projectRoot) => videoFiles.readMusicLibrary(projectRoot),
  }),
  bake: bakeCommand(new BakePhysicsUseCase(physicsBakes, new RapierPhysicsSimulator())),
  render: renderCommand(
    new RenderVideoUseCase(prepareVideoCompositions, renderer, renderArtifacts),
  ),
  check: checkCommand(new CheckVideoUseCase(prepareVideoCompositions, renderer)),
  status: statusCommand(videoStatus),
  script: scriptCommand(checkScript, documents),
  "script-write": scriptWrite,
  theme: themeCommand(documents),
  "theme-write": themeWriteCommand(writeDocument),
  voice: composeVoice(new OpenAiSpeechSynthesizer(openAiRealtimeTransport)),
  "voice-align": composeVoiceAlign(),
  "voice-align-install": voiceAlignInstallCommand(({ configuration = defaultConfiguration(), signal }) =>
    installLocalWhisper(configuration, signal)),

  sfx: soundEffectPlaceCommand(new PlaceSoundEffectUseCase({
    reader: documents,
    writer: writeDocument,
    listVideos: async (projectDirectory) => (await prepareVideoCompositions({ projectDirectory })).videos,
    hasLocalAudioFile: (project, path) => new NodeVideoFiles().hasLocalAudioFile(project, path),
  })),
  "sfx-generate": composeSoundEffectGeneration(),
  init: composeInit(),
  costs: costsCommand(openSpending),
  "costs-settle": costsSettleCommand(openSpending),
  "spending-grant": spendingGrantCommand(openSpending),
  "spending-log": spendingLogCommand(openSpending),
};

export {
  type Confirm,
  dollars,
  readPaidCall,
  SpendingError,
} from "../spending/index.js";
export type { PreviewVideo, GuardedRenderJobRenderer } from "../render/index.js";

function bindStudioCommand<T, Schema extends import("zod").ZodType>(command: {
  run(input: unknown, scope: { projectRoot: string } & StudioApproval): Promise<T>;
  prepare?(input: unknown, scope: { projectRoot: string }): Promise<{
    path: string;
    currentRevision: string | null;
  }>;
  inputSchema: Schema;
  effects: readonly ("read" | "write-project-files")[];
  description: string;
}, projectRoot: string, undo?: StudioUndo) {
  const prepare = command.prepare?.bind(command);
  return {
    description: command.description,
    effects: command.effects,
    inputSchema: command.inputSchema,
    run: (input: unknown, approval?: StudioApproval) => {
      const run = () => command.run(input, { ...approval, projectRoot });
      return undo ? undo.serialize(run) : run();
    },
    ...(prepare && { prepare: (input: unknown) => prepare(input, { projectRoot }) }),
  };
}

export type { StudioApproval } from "./command.js";
export type { AgentEvent };

type StudioAgentOptions = {
  token: string;
  previewCapability: string;
  mcpCli: string;
  audit(session: string, decision: string): void;
};

function composeStudioAgent(
  agentConfiguration: AgentConfiguration,
  comments: (videoSlug: string) => Promise<{ revision: string | null; comments: { id: string; startFrame: number; endFrame: number; text: string }[] }>,
  options?: StudioAgentOptions,
) {
  const { project } = agentConfiguration;
  return new RunAgentUseCase({
    project,
    projectLabel: basename(project),
    id: randomUUID,
    digest: agentDigest,
    comments,
    worktree: () => readGitWorktree(project),
    audit: (session, decision) => options?.audit(session, decision),
    expirePermission(deny) {
      const deadline = performance.now() + 30_000;
      const timeout = setTimeout(deny, 30_000);
      return { cancel: () => clearTimeout(timeout), expired: () => performance.now() >= deadline };
    },
    async configure() {
      if (!options) throw new AgentSessionError("Studio agent launch is unavailable.");
      try {
        return await configuredAgent({
          ...agentConfiguration,
          secrets: [options.token, options.previewCapability],
          mcp: (allowed) => ({
            name: "motion-design-studio",
            command: process.execPath,
            args: [options.mcpCli, "mcp", "--project", project, "--studio-agent-reads", allowed.join(",")],
            env: [],
          }),
        });
      } catch {
        throw new AgentSessionError("Configure a trusted Claude Code or Codex ACP adapter in the Studio agent settings.");
      }
    },
  });
}

export function composeStudio(
  projectDirectory: string,
  configuration: string,
  prepareBundle: (video: PreviewVideo) => Promise<string>,
  agentOptions?: StudioAgentOptions,
  voice = commands.voice,
  renderOptions?: { renderer: GuardedRenderJobRenderer; now?: () => number },
) {
  const files = new NodeStudioProjectFiles(projectDirectory);
  const appearance = new FileAppearanceSettings(configuration);
  const { clips } = narrationFiles(projectDirectory, configuration);
  const undo = new StudioUndo(documents, projectDirectory);
  const studioReview = reviewCommands(new ReviewComments(documents, undo.writeDocument, randomUUID));
  const comments = bindStudioCommand(studioReview.comments, projectDirectory);
  const agentConfiguration = {
    configuration, project: projectDirectory, tools: studioAgentReads,
    readAllowlist: (path: string) => readMcpAllowlist(projectDirectory, path),
  };
  const agent = composeStudioAgent(
    agentConfiguration,
    (videoSlug) => comments.run({ videoSlug, status: "open" }),
    agentOptions,
  );
  const studioScriptWrite = studioScriptWriteCommand(
    scriptWriteCommand(undo.writeDocument, videoSlugSchema),
    new EditScriptSceneUseCase(documents, checkScript),
    videoSlugSchema,
  );
  const undoInput = z.strictObject({ id: z.int().positive() });
  const undoOutput = z.strictObject({ path: z.string() });
  function undoId(input: unknown) {
    const parsed = undoInput.safeParse(input);
    if (!parsed.success) throw new CommandError("invalid-input", "Invalid Studio edit.");
    return parsed.data.id;
  }
  const renderQueue = renderOptions && composeRenderJobQueue(projectDirectory, renderOptions.renderer, studioRenderQueueLimits);
  const renderCommands = studioRenderQueueCommands(new CancelRenderJobUseCase(renderQueue), new ReadRenderQueueUseCase(renderQueue));
  const commands = {
    "render-start": composeRenderStart(renderQueue, renderOptions?.now),
    ...renderCommands,
    "studio-settings": studioSettingsCommand({
      readAgent: () => readAgentSettings(agentConfiguration),
      providerPresence: () => ({ openai: Boolean(process.env[providerKeyEnvironment.openai]), elevenlabs: Boolean(process.env[providerKeyEnvironment.elevenlabs]) }),
      readThemeFile: (path) => documents.read(projectDirectory, path),
    }),
    "studio-budget": studioBudgetCommand(openSpending, { project: projectDirectory, configuration }),
    "studio-undo-state": studioCommand(
      "Read the last Studio edit available to undo",
      ["read"],
      z.strictObject({}),
      undoOutput.extend(undoInput.shape).nullable(),
      () => undo.latest(),
    ),
    "studio-undo": {
      description: "Undo the last Studio edit",
      effects: ["write-project-files"] as const,
      inputSchema: undoInput,
      outputSchema: undoOutput,
      prepare(input: unknown) {
        return undo.prepare(undoId(input));
      },
      async run(input: unknown, approval?: StudioApproval) {
        return undoOutput.parse(await undo.undo(undoId(input), approval?.confirm));
      },
    },
    "studio-script": studioScriptCommand(
      projectDirectory,
      new ReadStudioScriptUseCase(documents, checkScript, (videoSlug, sceneId, narration) => {
        try {
          return narrationTextChanged(clips.read({ videoSlug, sceneId }).clip?.request.narration, narration);
        } catch {
          return false;
        }
      }),
      videoSlugSchema,
    ),
    "script-write": bindStudioCommand(studioScriptWrite, projectDirectory, undo),
    comments,
    ...agentCommands(agent),
    voice: {
      inputSchema: voice.studioInputSchema,
      description: voice.description,
      effects: voice.effects,
      run: (input: unknown, approval?: StudioApproval) =>
        voice.runStudio(input, { project: projectDirectory, configuration }, approval),
    },
    "comments-add": bindStudioCommand(studioReview["comments-add"], projectDirectory, undo),
    "comments-resolve": bindStudioCommand(studioReview["comments-resolve"], projectDirectory, undo),
    "studio-video-status": studioVideoStatusCommand(new ReadVideoStatusSummaryUseCase(videoStatus), projectDirectory),
    ...studioVideoCommands({
      prepare: (videoSlug) => prepareVideoCompositions({ projectDirectory, videoSlug, analyzeMusic: videoSlug !== undefined }),
      readManifest: () => files.read("motion.json"),
      async readThemeFiles() {
        const load = (path: "theme/tokens.json" | "theme/sounds.json") =>
          files.read(path).catch(() => {
            throw new CommandError("check-failed", `Could not read ${path}.`);
          });
        const [tokens, sounds] = await Promise.all([
          load("theme/tokens.json"),
          load("theme/sounds.json"),
        ]);
        return { tokens, sounds };
      },
      prepareBundle,
    }),
    appearance: appearanceCommand(
      new ReadAppearanceUseCase(appearance),
      new SaveAppearanceUseCase(appearance),
    ),
  };
  return {
    commands,
    agent,
    renderQueue,
    renderEvents: renderQueue && {
      read: () => renderCommands["render-queue"].run({}),
      subscribe: renderQueue.subscribe.bind(renderQueue),
    },
    watch: files.watch.bind(files),
    record: files.record.bind(files),
  };
}

export function previewBundler(project: string, entry: string, runtime: string) {
  return new RspackPreviewBundler(project, entry, runtime, stagePhysics);
}

export const composeMcpCatalog = (project: string, allowedNames?: readonly string[]) =>
  createReadDispatcher(
    Object.values(commands).filter((command) => "mcpRead" in command),
    { project, projectRoot: project, entryPoint: "mcp" },
    allowedNames,
  );
