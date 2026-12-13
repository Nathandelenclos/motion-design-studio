import { basename, resolve } from "node:path";
import { z } from "zod";
import { studioCommand } from "../../catalog/command.js";
import { appearances } from "../application/ports/appearance-settings.js";
import type {
  ReadAppearanceUseCase,
  SaveAppearanceUseCase,
} from "../application/use-cases/studio-appearance.js";
import type { CreateProjectUseCase } from "../application/use-cases/create-project.js";

const inputSchema = z.strictObject({
  directory: z.string().refine((path) => path.trim().length > 0 && !path.includes("\0")),
  force: z.boolean().default(false),
  install: z.boolean().default(true),
});
const outputSchema = z.strictObject({
  created: z.literal(true),
  preservedMusicLibrary: z.string().optional(),
  preservedSkills: z.array(z.string()).optional(),
  skippedClaudeSkills: z.boolean().optional(),
  remotionSkillsUnavailable: z.boolean().optional(),
  dependencyInstallError: z.string().optional(),
});

export function initCommand(createProject: CreateProjectUseCase) {
  return {
    name: "init" as const,
    description: "Create a motion-design-studio project",
    inputSchema,
    outputSchema,
    effects: ["write-project-files", "runs-code"] as const,
    cliOnly: true,
    confirmation: { overwrite: "force", execute: "install" } as const,
    cli: {
      positional: "directory",
      json: false,
      usage: "init <dir> [--force] [--no-install]",
      flags: {
        force: {
          type: "boolean",
          description: "Replace generated files in a non-empty directory",
        },
        install: {
          type: "boolean",
          description: "Install project dependencies",
          default: true,
        },
      } as const,
    },
    async run(input: unknown) {
      const result = inputSchema.safeParse(input);
      if (!result.success) {
        throw new Error("Provide a project directory and valid init options.");
      }
      const directory = resolve(result.data.directory);
      const project = await createProject.execute({
        ...result.data,
        directory,
        name: basename(directory),
      });
      return outputSchema.parse({ created: true, ...project });
    },
  };
}

export function appearanceCommand(read: ReadAppearanceUseCase, save: SaveAppearanceUseCase) {
  return studioCommand(
    "Read or save the Studio appearance in user configuration",
    [],
    z.strictObject({ appearance: z.enum(appearances).optional() }),
    z.strictObject({ appearance: z.enum(appearances) }),
    ({ appearance }) => (appearance === undefined ? read.execute() : save.execute(appearance)),
  );
}
