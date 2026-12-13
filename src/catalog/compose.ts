import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { CommandError } from "./command.js";
import {
  GenerateNarrationUseCase,
  type SpeechSynthesizer,
  voiceCommand,
} from "../narration/index.js";
import { OpenAiSpeechSynthesizer } from "../narration/infrastructure/openai-speech-synthesizer.js";
import { openAiRealtimeTransport } from "../providers/infrastructure/guarded-openai-realtime.js";
import { NodeNarrationClips } from "../narration/infrastructure/node-narration-clips.js";
import { CreateProjectUseCase, initCommand } from "../project/index.js";
import { NodeDependencyInstaller } from "../project/infrastructure/node-dependency-installer.js";
import { NodeProjectDirectory } from "../project/infrastructure/node-project-directory.js";
import { PrepareVideoCompositionsUseCase, renderCommand, RenderVideoUseCase } from "../render/index.js";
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

export function composeVoice(synthesizer?: SpeechSynthesizer) {
  return voiceCommand(({ project, configuration = join(homedir(), ".motion-design-studio") }) => {
    const clips = new NodeNarrationClips(project);
    let store: FileSpendingStore | undefined;
    const projectStore = () => (store ??= new FileSpendingStore(project, configuration));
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
      {
        read: clips.read,
        async publish(clip, audio, revision) {
          const published = await projectStore().withProjectLock(() =>
            clips.publish(clip, audio, revision),
          );
          if (!published)
            throw new CommandError("conflict", "A narration artifact changed before publication.");
          return published;
        },
      },
      synthesizer,
      () => createSpending(projectStore(), projectStore(), lookup),
    );
  });
}

export const prepareVideoCompositions: PrepareVideoCompositionsUseCase["execute"] = (input) =>
  new PrepareVideoCompositionsUseCase(
    new NodeVideoFiles(),
    checkScript,
    (videoSlug, sceneId, narration) => {
      try {
        const { clip } = new NodeNarrationClips(input.projectDirectory).read({
          videoSlug,
          sceneId,
        });
        return clip?.request.narration === narration ? clip : undefined;
      } catch {
        return undefined;
      }
    },
  ).execute(input);

export const commands = {
  render: renderCommand(new RenderVideoUseCase(prepareVideoCompositions, new RemotionVideoRenderer())),
  script: scriptCommand(checkScript, documents),
  "script-write": scriptWriteCommand(writeDocument),
  theme: themeCommand(documents),
  "theme-write": themeWriteCommand(writeDocument),
  voice: composeVoice(new OpenAiSpeechSynthesizer(openAiRealtimeTransport)),
  init: initCommand(
    new CreateProjectUseCase(
      new NodeProjectDirectory(),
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
