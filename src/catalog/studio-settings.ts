import { providerKeyEnvironment } from "../shared/index.js";
import { z } from "zod";
import { studioAgentReads } from "../mcp/project-scope.js";
import { readTheme } from "../theme/index.js";
import { studioCommand } from "./command.js";

const unavailable = z.strictObject({ status: z.enum(["missing", "invalid"]) });
const agent = z.union([unavailable, z.strictObject({
  status: z.literal("configured"),
  adapter: z.enum(["claude-code", "codex"]),
  executable: z.enum(["claude-agent-acp", "codex-acp"]),
  forwardedVariables: z.array(z.enum([
    "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", providerKeyEnvironment.openai, "CODEX_API_KEY",
  ])),
  mcpCommands: z.array(z.enum(studioAgentReads)),
})]);

function provider<Id extends "openai" | "elevenlabs">(id: Id) {
  return z.union([
    z.strictObject({ id: z.literal(id), configured: z.literal(true), source: z.literal("environment") }),
    z.strictObject({ id: z.literal(id), configured: z.literal(false), source: z.null() }),
  ]);
}

const themeColor = z.string().regex(/^#[0-9a-f]{6}$/i);
const theme = z.union([unavailable, z.strictObject({
  status: z.literal("configured"), background: themeColor, text: themeColor, soundCount: z.int().nonnegative(),
})]);
const output = z.discriminatedUnion("scope", [
  z.strictObject({ scope: z.literal("computer"), agent, providers: z.tuple([provider("openai"), provider("elevenlabs")]) }),
  z.strictObject({ scope: z.literal("project"), theme }),
]);

type SettingsThemePath = "theme/tokens.json" | "theme/sounds.json";
type ReadThemeFile = (path: SettingsThemePath) => Promise<{ contents: string } | null>;

async function themeSummary(readFile: ReadThemeFile): Promise<z.input<typeof theme>> {
  try {
    const [tokens, sounds] = await Promise.all([readFile("theme/tokens.json"), readFile("theme/sounds.json")]);
    if (!tokens || !sounds) return { status: "missing" };
    const validated = readTheme(JSON.parse(tokens.contents), JSON.parse(sounds.contents));
    return {
      status: "configured",
      background: validated.tokens.color.background.$value.hex,
      text: validated.tokens.color.text.$value.hex,
      soundCount: Object.keys(validated.sounds).length,
    };
  } catch {
    return { status: "invalid" };
  }
}

function presence<Id extends "openai" | "elevenlabs">(id: Id, present: boolean) {
  return present ? { id, configured: true, source: "environment" } as const
    : { id, configured: false, source: null } as const;
}

export function studioSettingsCommand(options: {
  readAgent(): Promise<z.input<typeof agent>>;
  providerPresence(): { openai: boolean; elevenlabs: boolean };
  readThemeFile: ReadThemeFile;
}) {
  return studioCommand(
    "Read Studio settings for this computer or project", ["read"],
    z.strictObject({ scope: z.enum(["computer", "project"]) }), output,
    async ({ scope }): Promise<z.input<typeof output>> => {
      if (scope === "project") return { scope, theme: await themeSummary(options.readThemeFile) };
      const { openai, elevenlabs } = options.providerPresence();
      return {
        scope, agent: await options.readAgent(),
        providers: [presence("openai", openai), presence("elevenlabs", elevenlabs)],
      };
    },
  );
}
