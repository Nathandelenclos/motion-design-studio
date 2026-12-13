import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import {
  GenerateNarrationUseCase,
  type SpeechSynthesizer,
  voiceCommand,
} from "../narration/index.js";
import { OpenAiSpeechSynthesizer } from "../narration/infrastructure/openai-speech-synthesizer.js";
import { ElevenLabsSpeechSynthesizer } from "../narration/infrastructure/elevenlabs-speech-synthesizer.js";
import { elevenLabsTransport } from "../providers/infrastructure/guarded-elevenlabs-transport.js";
import { openAiRealtimeTransport } from "../providers/infrastructure/guarded-openai-realtime.js";
import { NodeNarrationClips } from "../narration/infrastructure/node-narration-clips.js";
import { bundledSkillsDirectory } from "../package-assets.js";
import {
  appearanceCommand,
  CreateProjectUseCase,
  initCommand,
  ReadAppearanceUseCase,
  SaveAppearanceUseCase,
} from "../project/index.js";
import { FileAppearanceSettings } from "../project/infrastructure/file-appearance-settings.js";
import { NodeStudioProjectFiles } from "../project/infrastructure/node-studio-project-files.js";
import { NodeDependencyInstaller } from "../project/infrastructure/node-dependency-installer.js";
import { NodeProjectDirectory } from "../project/infrastructure/node-project-directory.js";
import {
  PrepareVideoCompositionsUseCase,
  renderCommand,
  RenderVideoUseCase,
  studioVideoCommands,
} from "../render/index.js";
import { RspackPreviewBundler } from "../render/infrastructure/rspack-preview-bundler.js";
import { NodeVideoFiles } from "../render/infrastructure/node-video-files.js";
import { RemotionVideoRenderer } from "../render/infrastructure/remotion-video-renderer.js";
import { CheckScriptUseCase, scriptCommand, scriptWriteCommand } from "../script/index.js";
import { NodeScriptReader } from "../script/infrastructure/node-script-reader.js";
import {
  costsCommand,
  costsSettleCommand,
  createSpending,
  type PaidOutputLookup,
  readUsage,
  spendingGrantCommand,
} from "../spending/index.js";
import { FileSpendingStore } from "../spending/infrastructure/file-spending-store.js";
import { themeCommand, themeWriteCommand } from "../theme/index.js";
import { WriteProjectDocumentUseCase } from "./application/use-cases/write-project-document.js";
import { NodeDocumentWriter } from "./infrastructure/node-document-writer.js";
import { createReadDispatcher } from "./read-dispatcher.js";

import { CommandError } from "./command.js";

export function composeSpending(
  project: string,
  configuration = join(homedir(), ".motion-design-studio"),
  hasCompletedOutput: PaidOutputLookup = async () => false,
) {
  const store = new FileSpendingStore(project, configuration);
  return createSpending(store, store, hasCompletedOutput);
}

const openSpending = (scope: { project: string; configuration?: string }) =>
  composeSpending(scope.project, scope.configuration);

const documents = new NodeDocumentWriter();
const writeDocument = new WriteProjectDocumentUseCase(documents);
const checkScript = new CheckScriptUseCase(new NodeScriptReader());

function narrationFiles(project: string, configuration = join(homedir(), ".motion-design-studio")) {
  let store: FileSpendingStore | undefined;
  const projectStore = () => (store ??= new FileSpendingStore(project, configuration));
  const clips = new NodeNarrationClips(project, (operation) =>
    projectStore().withProjectLock(operation),
  );
  return { clips, projectStore };
}

export function composeVoice(
  synthesizer?: SpeechSynthesizer,
  openElevenLabs: (voiceId: string) => SpeechSynthesizer =
    (voiceId) => new ElevenLabsSpeechSynthesizer(voiceId, elevenLabsTransport),
) {
  return voiceCommand(({ project, configuration }, elevenlabsVoice) => {
    const { clips, projectStore } = narrationFiles(project, configuration);
    const lookup: PaidOutputLookup = async ({
      provider,
      command,
      port,
      video,
      generationKey,
      callId,
    }) => {
      if (command !== "voice" || port !== "speech-synthesizer" || !video) return false;
      const clip = clips.findCompleted(video, generationKey, callId);
      return clip?.provider === provider
        ? { actualCost: clip.usage.cost, usage: readUsage(clip.usage.units) }
        : false;
    };
    return new GenerateNarrationUseCase(
      checkScript,
      clips,
      elevenlabsVoice ? openElevenLabs(elevenlabsVoice) : synthesizer,
      () => createSpending(projectStore(), projectStore(), lookup),
    );
  });
}

export const prepareVideoCompositions: PrepareVideoCompositionsUseCase["execute"] = (input) => {
  const { clips } = narrationFiles(input.projectDirectory);
  return new PrepareVideoCompositionsUseCase(
    new NodeVideoFiles(),
    checkScript,
    (videoSlug, sceneId, narration) => {
      try {
        const { clip } = clips.read({
          videoSlug,
          sceneId,
        });
        return clip?.request.narration === narration ? clip : undefined;
      } catch {
        return undefined;
      }
    },
  ).execute(input);
};

export const commands = {
  render: renderCommand(
    new RenderVideoUseCase(prepareVideoCompositions, new RemotionVideoRenderer()),
  ),
  script: scriptCommand(checkScript, documents),
  "script-write": scriptWriteCommand(writeDocument),
  theme: themeCommand(documents),
  "theme-write": themeWriteCommand(writeDocument),
  voice: composeVoice(new OpenAiSpeechSynthesizer(openAiRealtimeTransport)),
  init: initCommand(
    new CreateProjectUseCase(
      new NodeProjectDirectory(bundledSkillsDirectory),
      new NodeDependencyInstaller(process.env.npm_config_user_agent),
    ),
  ),
  costs: costsCommand(openSpending),
  "costs-settle": costsSettleCommand(openSpending),
  "spending-grant": spendingGrantCommand(openSpending),
};

export {
  type Confirm,
  dollars,
  readPaidCall,
  SpendingError,
} from "../spending/index.js";

export function composeStudio(
  projectDirectory: string,
  configuration: string,
  prepareBundle: (video: string, sceneIds: readonly string[]) => Promise<string>,
) {
  const files = new NodeStudioProjectFiles(projectDirectory);
  const appearance = new FileAppearanceSettings(configuration);
  const commands = {
    ...studioVideoCommands({
      prepare: () => prepareVideoCompositions({ projectDirectory }),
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
    watch: files.watch.bind(files),
    record: files.record.bind(files),
  };
}

export function previewBundler(project: string, work: string, entry: string, runtime: string) {
  return new RspackPreviewBundler(project, work, entry, runtime);
}

export const composeMcpCatalog = (project: string, allowedNames?: readonly string[]) =>
  createReadDispatcher(
    Object.values(commands).filter((command) => "mcpRead" in command),
    { project, projectRoot: project, entryPoint: "mcp" },
    allowedNames,
  );
