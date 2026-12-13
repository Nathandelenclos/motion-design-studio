import process from "node:process";
import { createInterface } from "node:readline/promises";
import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import { CommandError } from "../catalog/command.js";
import { maxDocumentBytes } from "../catalog/application/ports/document-writer.js";
import { type Confirm, commands, dollars, SpendingError } from "../catalog/compose.js";
import { launcherCommands, mcpLaunchCommand, studioLaunchCommand } from "../catalog/launcher-commands.js";
import { runHelp } from "./help.js";
import { formatCosts, formatSpendingLog } from "./spending.js";

type Output = Pick<Console, "log" | "error">;

type Invocation = Readonly<{
  project?: string;
  configuration?: string;
  signal?: AbortSignal;
  stdin?: AsyncIterable<Buffer>;
  terminal?: Readonly<{
    stdinIsTTY?: boolean;
    stdoutIsTTY?: boolean;
    confirm: Confirm;
  }>;
}>;

type HandlerInput = {
  output: Output;
  input: Record<string, string | undefined>;
  target: string | undefined;
  extra: string[];
  options: string[];
  inputJson?: string;
  values: {
    force: boolean;
    install: boolean;
    revoke: boolean;
    withRevision: boolean;
    estimateOnly: boolean;
    maxCost?: string;
    duration?: string;
    take?: string;
    elevenlabsVoice?: string;
    openai: boolean;
    rebill: boolean;
    sceneId?: string;
    simulation?: string;
    expectedRevision?: string;
    subtitles?: string;
    loudnessPreset?: string;
    frame?: string;
    track?: string;
    mode?: string;
    boundary?: string;
  };
  invocation: Invocation;
  json: boolean;
};

async function prompt(message: string, output: NodeJS.WriteStream = process.stdout): Promise<boolean> {
  const terminal = createInterface({
    input: process.stdin,
    output,
  });
  try {
    return (
      (await terminal.question(`${message} [y/N] `)).trim().toLowerCase() ===
      "y"
    );
  } finally {
    terminal.close();
  }
}

function confirmInTerminal(invocation: Invocation, defaultPrompt: Confirm = prompt) {
  const terminal = invocation.terminal ?? {
    stdinIsTTY: process.stdin.isTTY,
    stdoutIsTTY: process.stdout.isTTY,
    confirm: defaultPrompt,
  };
  return terminal.stdinIsTTY && terminal.stdoutIsTTY ? terminal.confirm : undefined;
}

function spendingScope(invocation: Invocation) {
  return {
    project: invocation.project ?? process.cwd(),
    configuration: invocation.configuration,
    signal: invocation.signal,
    confirm: confirmInTerminal(invocation),
  };
}

function projectJsonHandler<Result extends { path: string; revision: string | null }>(
  command: {
    name: string;
    run(input: unknown, scope: { projectRoot: string; confirm?: Confirm }): Promise<Result>;
  },
  format = (result: Result) => `Wrote ${result.path} at revision ${result.revision}.`,
) {
  const invalidArgumentsMessage = `Provide one JSON object with ${command.name} --input-json.`;
  return {
    invalidInputExitCode: 2,
    invalidArgumentsMessage,
    async run({ inputJson, target, options, invocation, json }: HandlerInput) {
      if (target !== undefined || inputJson === undefined || new Set(options).size !== options.length) {
        throw new CommandError("invalid-input", invalidArgumentsMessage);
      }
      const inputLimit = maxDocumentBytes + 1024;
      let document: unknown;
      try {
        let source = inputJson;
        if (inputJson === "-") {
          if (invocation.terminal?.stdinIsTTY ?? process.stdin.isTTY) {
            throw new CommandError("invalid-input", "Redirect a JSON request to stdin.");
          }
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of invocation.stdin ?? process.stdin) {
            const bytes = Buffer.from(chunk);
            size += bytes.length;
            if (size > inputLimit) throw new RangeError();
            chunks.push(bytes);
          }
          source = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
        }
        if (Buffer.byteLength(source) > inputLimit) throw new RangeError();
        document = JSON.parse(source);
      } catch (error) {
        if (error instanceof CommandError) throw error;
        throw new CommandError("invalid-input", "Provide a valid UTF-8 JSON request of at most 1 MiB plus 1 KiB.");
      }
      const result = await command.run(document, {
        projectRoot: invocation.project ?? process.cwd(),
        confirm: confirmInTerminal(invocation, (message) => prompt(message, process.stderr)),
      });
      return json ? JSON.stringify(result) : format(result);
    },
  };
}

const invalidSpendingArguments = (name: string) =>
  `Invalid arguments. Run motion-design-studio ${name} --help.`;

function checkHandler() {
  return {
    invalidInputExitCode: 2,
    invalidArgumentsMessage: "Invalid check command arguments. See check --help.",
    async run({ input, extra, options, invocation, output, json }: HandlerInput) {
      if (extra.length > 0 || new Set(options).size !== options.length) {
        throw new CommandError("invalid-input", this.invalidArgumentsMessage);
      }
      const percentages = { bundle: -1, "browser-download": -1, render: -1 };
      const result = await commands.check.run(input, {
        projectDirectory: invocation.project ?? process.cwd(),
        reportProgress(phase, fraction) {
          const percentage = Math.min(100, Math.floor(fraction * 10) * 10);
          if (percentage <= percentages[phase]) return;
          percentages[phase] = percentage;
          output.error(
            phase === "browser-download"
              ? "Downloading Chrome Headless Shell..."
              : `${phase === "bundle" ? "Bundling" : "Rendering"} ${percentage}%`,
          );
        },
      });
      if (json) return JSON.stringify(result);
      const loudness = result.loudnessLufs === null ? "no measurable loudness" : `${result.loudnessLufs} LUFS`;
      const peak = result.truePeakDbtp === null ? "no measurable peak" : `${result.truePeakDbtp} dBTP`;
      return `${result.contactSheet} (${result.stills.length} stills, ${loudness}, ${peak})`;
    },
  };
}

function musicHandler(command: typeof commands["beat-grid" | "music-fit"]) {
  const invalidArgumentsMessage = `Invalid arguments. See ${command.name} --help.`;
  return {
    invalidInputExitCode: 2,
    invalidArgumentsMessage,
    async run({ input, extra, options, invocation, json, values, output }: HandlerInput) {
      if (extra.length > 0 || new Set(options).size !== options.length) {
        throw new CommandError("invalid-input", invalidArgumentsMessage);
      }
      const musicInput = command.name === "beat-grid" ? { frame: values.frame }
        : { trackId: values.track, mode: values.mode, boundary: values.boundary };
      const result = await command.run({ ...input, ...musicInput }, {
        projectRoot: invocation.project ?? process.cwd(),
      });
      if ("fit" in result && result.fit?.bpm === undefined) {
        output.error("No beat found. Music was fitted with plain trim and fade.");
      }
      return JSON.stringify(result, null, json ? undefined : 2);
    },
  };
}

const handlers = {
  "beat-grid": musicHandler(commands["beat-grid"]),
  "music-fit": musicHandler(commands["music-fit"]),
  bake: {
    invalidInputExitCode: 2,
    invalidArgumentsMessage: "Invalid bake arguments. See bake --help.",
    async run({ input, extra, options, invocation, json, values }: HandlerInput) {
      if (extra.length > 0 || new Set(options).size !== options.length) {
        throw new CommandError("invalid-input", this.invalidArgumentsMessage);
      }
      const confirm = confirmInTerminal(invocation, (message) => prompt(message, process.stderr));
      const result = await commands.bake.run(
        { ...input, simulation: values.simulation, expectedRevision: values.expectedRevision },
        {
          projectRoot: invocation.project ?? process.cwd(),
          confirm: confirm && ((path, revision) => confirm(`Replace ${path} at revision ${revision}?`)),
        },
      );
      return json ? JSON.stringify(result) : `Baked physics to ${result.path}.`;
    },
  },
  comments: projectJsonHandler(commands.comments, (result) => JSON.stringify(result, null, 2)),
  "comments-add": projectJsonHandler(commands["comments-add"]),
  "comments-resolve": projectJsonHandler(commands["comments-resolve"]),

  "script-write": projectJsonHandler(commands["script-write"]),
  "theme-write": projectJsonHandler(commands["theme-write"]),
  sfx: projectJsonHandler(commands.sfx),
  theme: {
    invalidInputExitCode: 2,
    invalidArgumentsMessage: "Provide one theme document: tokens or sounds.",
    async run({ input, extra, options, invocation, json }: HandlerInput) {
      if (extra.length > 0 || new Set(options).size !== options.length) {
        throw new CommandError("invalid-input", "Provide one theme document: tokens or sounds.");
      }
      const result = await commands.theme.run(input, { projectRoot: invocation.project ?? process.cwd() });
      return json ? JSON.stringify(result) : `${result.path} at revision ${result.revision}.`;
    },
  },
  render: {
    invalidInputExitCode: 2,
    invalidArgumentsMessage: "Invalid render command arguments. See render --help.",
    async run({ input, extra, options, invocation, output, json, values }: HandlerInput) {
      if (extra.length > 0 || new Set(options).size !== options.length) {
        throw new CommandError("invalid-input", this.invalidArgumentsMessage);
      }
      const percentages = { bundle: -1, "browser-download": -1, render: -1 };
      const result = await commands.render.run({ ...input, subtitles: values.subtitles, loudnessPreset: values.loudnessPreset }, {
        projectDirectory: invocation.project ?? process.cwd(),
        reportProgress(phase, fraction) {
          const percentage = Math.min(100, Math.floor(fraction * 10) * 10);
          if (percentage <= percentages[phase]) return;
          percentages[phase] = percentage;
          output.error(
            phase === "browser-download"
              ? "Downloading Chrome Headless Shell..."
              : `${phase === "bundle" ? "Bundling" : "Rendering"} ${percentage}%`,
          );
        },
      });
      for (const warning of result.warnings ?? []) output.error(warning);
      const sidecar = result.subtitlesPath ? `\n${result.subtitlesPath}` : "";
      return json ? JSON.stringify(result) : `${result.path} (${result.durationSeconds} s)${sidecar}`;
    },
  },
  check: checkHandler(),
  status: {
    invalidInputExitCode: 2,
    invalidArgumentsMessage: "Invalid status command arguments. See status --help.",
    async run({ input, extra, options, invocation, json }: HandlerInput) {
      if (extra.length > 0 || new Set(options).size !== options.length) {
        throw new CommandError("invalid-input", this.invalidArgumentsMessage);
      }
      const result = await commands.status.run(input, { projectRoot: invocation.project ?? process.cwd() });
      if (json) return JSON.stringify(result);
      return result.steps.map(({ step, sceneId, simulation, state, reason, nextCommand }) => {
        const command = nextCommand?.map((arg) => /^[\w-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
        const target = sceneId ?? simulation;
        return `${step}${target ? ` (${target})` : ""}: ${state}. ${reason}${command ? ` Run motion-design-studio ${command}.` : ""}`;
      }).join("\n");
    },
  },
  script: {
    invalidInputExitCode: 2,
    invalidArgumentsMessage:
      "Invalid script command arguments. See script --help.",
    async run({ input, extra, options, invocation, json, values }: HandlerInput) {
      if (extra.length > 0 || new Set(options).size !== options.length) {
        throw new CommandError(
          "invalid-input",
          "Provide one video slug and use each flag at most once.",
        );
      }
      const result = await commands.script.run({ ...input, withRevision: values.withRevision }, {
        projectRoot: invocation.project ?? process.cwd(),
      });
      if (json) return JSON.stringify(result);
      if ("revision" in result) return `${result.path} at revision ${result.revision}.`;
      return commands.script.summarize(result);
    },
  },
  voice: {
    invalidInputExitCode: 2,
    invalidArgumentsMessage: "Invalid voice command arguments. See voice --help.",
    async run({ input, extra, options, invocation, output, json, values }: HandlerInput) {
      if (
        extra.length > 0 ||
        new Set(options).size !== options.length ||
        (values.maxCost !== undefined && !/^[0-9]+$/.test(values.maxCost))
      ) {
        throw new CommandError("invalid-input", this.invalidArgumentsMessage);
      }
      const result = await commands.voice.run(
        {
          ...input,
          estimateOnly: values.estimateOnly,
          maxCost: values.maxCost === undefined ? undefined : Number(values.maxCost),
          elevenlabsVoice: values.elevenlabsVoice,
          sceneId: values.sceneId,
        },
        { ...spendingScope(invocation), entryPoint: "cli" },
      );
      if (json) return JSON.stringify(result);
      const estimate = `Estimated cost: ${dollars(result.estimate)}`;
      for (const clip of result.result?.clips ?? []) {
        if (clip.timingWarning === "adjusted")
          output.error(`Warning: word timings adjusted to fit ${clip.path}.`);
        if (clip.timingWarning === "unavailable")
          output.error(`Warning: word timings unavailable for ${clip.path}.`);
      }
      return [estimate, ...(result.result?.clips.map((clip) => clip.path) ?? [])].join("\n");
    },
  },
  "voice-align": {
    invalidInputExitCode: 2,
    invalidArgumentsMessage: "Invalid voice-align arguments. See voice-align --help.",
    async run({ input, extra, options, invocation, output, json, values }: HandlerInput) {
      if (extra.length || new Set(options).size !== options.length ||
          (values.maxCost !== undefined && !/^[0-9]+$/.test(values.maxCost))) {
        throw new CommandError("invalid-input", this.invalidArgumentsMessage);
      }
      const result = await commands["voice-align"].run({
        ...input, sceneId: values.sceneId, openai: values.openai, rebill: values.rebill, estimateOnly: values.estimateOnly,
        maxCost: values.maxCost === undefined ? undefined : Number(values.maxCost),
      }, spendingScope(invocation));
      if (json) return JSON.stringify(result);
      for (const clip of result.result?.clips ?? []) {
        if (clip.usedFallback) output.error(`Warning: low alignment confidence for ${clip.path}. Word timings are evenly spaced.`);
      }
      return [`Estimated cost: ${dollars(result.estimate)}`, ...(result.result?.clips.map(({ path }) => path) ?? [])].join("\n");
    },
  },
  "voice-align-install": {
    invalidInputExitCode: 2,
    invalidArgumentsMessage: "Invalid voice-align-install arguments. See voice-align-install --help.",
    async run({ target, extra, options, invocation }: HandlerInput) {
      if (target !== undefined || extra.length || options.length)
        throw new CommandError("invalid-input", this.invalidArgumentsMessage);
      await commands["voice-align-install"].run({}, invocation);
      return "Whisper is ready for offline narration alignment.";
    },
  },
  "sfx-generate": {
    invalidInputExitCode: 2,
    invalidArgumentsMessage: "Invalid sound effect arguments. See sfx-generate --help.",
    async run({ input, extra, options, invocation, json, values }: HandlerInput) {
      if (
        extra.length > 0 ||
        new Set(options).size !== options.length ||
        (values.maxCost !== undefined && !/^[0-9]+$/.test(values.maxCost)) ||
        (values.take !== undefined && !/^[0-9]+$/.test(values.take)) ||
        !/^[0-9]+(?:\.[0-9]+)?$/.test(values.duration ?? "")
      ) {
        throw new CommandError("invalid-input", this.invalidArgumentsMessage);
      }
      const result = await commands["sfx-generate"].run({
        ...input,
        estimateOnly: values.estimateOnly,
        maxCost: values.maxCost === undefined ? undefined : Number(values.maxCost),
        durationSeconds: Number(values.duration),
        take: values.take === undefined ? undefined : Number(values.take),
      }, spendingScope(invocation));
      if (json) return JSON.stringify(result);
      const warning = result.result?.chargedOverEstimate ? "The provider charge exceeded the estimate. Check costs." : undefined;
      return [`Estimated cost: ${dollars(result.estimate)}`, result.result?.path, warning].filter(Boolean).join("\n");
    },
  },
  init: {
    invalidInputExitCode: 1,
    invalidArgumentsMessage: "Invalid init command arguments. See init --help.",
    async run({ input, target, extra, values, output }: HandlerInput) {
      if (extra.length > 0) {
        throw new CommandError(
          "invalid-input",
          "Provide exactly one project directory.",
        );
      }
      const skillsWarning =
        "Warning: Could not install the official Remotion skills. See the Remotion terms at https://www.remotion.dev/docs/terms-4-0";
      let remotionSkillsUnavailable = true;
      try {
        const {
          preservedMusicLibrary,
          preservedSkills = [],
          skippedClaudeSkills,
          remotionSkillsUnavailable: skillsUnavailable = false,
          dependencyInstallError,
        } = await commands.init.run({
          ...input,
          force: values.force,
          install: values.install,
        });
        remotionSkillsUnavailable = skillsUnavailable;
        if (dependencyInstallError !== undefined) {
          throw new Error(dependencyInstallError);
        }
        const lines = [`Created project in ${JSON.stringify(target)}`];
        if (remotionSkillsUnavailable) lines.push(skillsWarning);
        if (preservedMusicLibrary) lines.push(`Kept ${preservedMusicLibrary}.`);
        for (const path of preservedSkills) lines.push(`Kept ${path}.`);
        if (skippedClaudeSkills) {
          lines.push(
            "Skipped .claude/skills. Bundled skills require a directory or a link to .agents/skills.",
          );
        }
        return lines.join("\n");
      } catch (error) {
        if (remotionSkillsUnavailable) output.log(skillsWarning);
        if (error instanceof Error) {
          throw new CommandError("internal", error.message);
        }
        throw error;
      }
    },
  },
  costs: {
    invalidInputExitCode: 1,
    invalidArgumentsMessage: invalidSpendingArguments("costs"),
    async run({ target, invocation }: HandlerInput) {
      if (target !== undefined)
        throw new SpendingError("invalid-input", this.invalidArgumentsMessage);
      return formatCosts(
        await commands.costs.run({}, spendingScope(invocation)),
      );
    },
  },
  "costs-settle": {
    invalidInputExitCode: 1,
    invalidArgumentsMessage: invalidSpendingArguments("costs-settle"),
    async run({ input, extra, invocation }: HandlerInput) {
      if (extra.length > 0)
        throw new SpendingError("invalid-input", this.invalidArgumentsMessage);
      await commands["costs-settle"].run(input, spendingScope(invocation));
      return "Call settled.";
    },
  },
  "spending-log": {
    invalidInputExitCode: 1,
    invalidArgumentsMessage: invalidSpendingArguments("spending-log"),
    async run({ target, invocation, json }: HandlerInput) {
      if (target !== undefined)
        throw new SpendingError("invalid-input", this.invalidArgumentsMessage);
      const result = await commands["spending-log"].run({}, spendingScope(invocation));
      return json ? JSON.stringify(result) : formatSpendingLog(result);
    },
  },
  "spending-grant": {
    invalidInputExitCode: 1,
    invalidArgumentsMessage: invalidSpendingArguments("spending-grant"),
    async run({ target, extra, values, invocation }: HandlerInput) {
      if (extra.length > 0 || (values.revoke && target !== undefined)) {
        throw new SpendingError("invalid-input", this.invalidArgumentsMessage);
      }
      const amount =
        target !== undefined && /^[0-9]+$/.test(target)
          ? Number(target)
          : undefined;
      const { revoked } = await commands["spending-grant"].run(
        { usdMicros: values.revoke ? 0 : amount },
        spendingScope(invocation),
      );
      return revoked ? "Spending grant revoked." : "Spending grant saved.";
    },
  },
} satisfies Record<
  keyof typeof commands,
  {
    invalidInputExitCode: number;
    invalidArgumentsMessage: string;
    run(input: HandlerInput): Promise<string>;
  }
>;

function parseCommandArgs(
  args: string[],
  cli: (typeof commands)[keyof typeof commands]["cli"],
  invalidArgumentsMessage: string,
  allowNegative: boolean,
) {
  try {
    const options: ParseArgsOptionsConfig = {
      ...cli.flags,
      help: { type: "boolean", short: "h" },
      ...(cli.json && { json: { type: "boolean" } }),
    };
    return parseArgs({
      args,
      options,
      allowPositionals: true,
      allowNegative,
      tokens: true,
    });
  } catch (error) {
    const code =
      error instanceof Error
        ? (error as NodeJS.ErrnoException).code
        : undefined;
    if (
      code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ||
      code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE"
    ) {
      throw new CommandError("invalid-input", invalidArgumentsMessage);
    }
    throw error;
  }
}

export async function runCli(
  args: string[],
  output: Output,
  invocation: Invocation | string = {},
): Promise<number> {
  const scope =
    typeof invocation === "string" ? { project: invocation } : invocation;
  const [name, ...commandArgs] = args;
  if (name === studioLaunchCommand.name) {
    const { runStudio } = await import("./studio.js");
    return runStudio(commandArgs, output, {
      project: scope.project,
      configuration: scope.configuration,
      stdoutIsTTY: scope.terminal?.stdoutIsTTY ?? process.stdout.isTTY,
    });
  }
  if (name === mcpLaunchCommand.name) {
    const { runMcp } = await import("../mcp/launch.js");
    return runMcp(commandArgs, output, scope.project ?? process.cwd());
  }
  const catalog = Object.values(commands);
  const command = catalog.find((entry) => entry.name === name);
  if (!command) {
    return runHelp(
      args,
      output,
      [...catalog, ...launcherCommands]
        .map((entry) => `  ${entry.name}  ${entry.description}`)
        .join("\n"),
    );
  }

  const handler = handlers[command.name];
  let json = command.cli.json && commandArgs.includes("--json");
  try {
    const { values, positionals, tokens } = parseCommandArgs(
      commandArgs,
      command.cli,
      handler.invalidArgumentsMessage,
      command.name === "init" || command.name === "script",
    );
    json = values.json === true;
    if (values.help) {
      output.log(`Usage: motion-design-studio ${command.cli.usage}`);
      return 0;
    }
    const [target, ...extra] = positionals;
    const message = await handler.run({
      output,
      input:
        "positional" in command.cli ? { [command.cli.positional]: target } : {},
      target,
      extra,
      inputJson: typeof values["input-json"] === "string" ? values["input-json"] : undefined,
      options: tokens
        .filter((token) => token.kind === "option")
        .map(({ name }) => name),
      values: {
        force: values.force === true,
        install: values.install !== false,
        revoke: values.revoke === true,
        withRevision: values["with-revision"] === true,
        estimateOnly: values["estimate-only"] === true,
        maxCost: typeof values["max-cost"] === "string" ? values["max-cost"] : undefined,
        duration: typeof values.duration === "string" ? values.duration : undefined,
        take: typeof values.take === "string" ? values.take : undefined,
        openai: values.openai === true,
        rebill: values.rebill === true,
        elevenlabsVoice: typeof values["elevenlabs-voice"] === "string" ? values["elevenlabs-voice"] : undefined,
        frame: typeof values.frame === "string" ? values.frame : undefined,
        track: typeof values.track === "string" ? values.track : undefined,
        mode: typeof values.mode === "string" ? values.mode : undefined,
        boundary: typeof values.boundary === "string" ? values.boundary : undefined,
        subtitles: typeof values.subtitles === "string" ? values.subtitles : undefined,
        loudnessPreset: typeof values["loudness-preset"] === "string" ? values["loudness-preset"] : undefined,
        sceneId: typeof values.scene === "string" ? values.scene : undefined,
        simulation: typeof values.simulation === "string" ? values.simulation : undefined,
        expectedRevision: typeof values["expected-revision"] === "string" ? values["expected-revision"] : undefined,
      },
      invocation: scope,
      json,
    });
    output.log(message);
    return 0;
  } catch (error) {
    const failure =
      error instanceof CommandError || error instanceof SpendingError
        ? error
        : new CommandError(
            "internal",
            `Could not run the ${command.name} command.`,
          );
    const { code, message } = failure;
    const details = failure instanceof CommandError ? failure.details : undefined;
    output.error(
      json ? JSON.stringify({ code, message, details }) :
        details ? `${message} Current revision: ${details.currentRevision ?? "missing"}.` : message,
    );
    return code === "invalid-input" ? handler.invalidInputExitCode : 1;
  }
}
