import { z } from "zod";
import type { Theme } from "../domain/theme.js";

export type { Theme, ThemeFont, ThemeTokens } from "../domain/theme.js";

const nonBlank = z.string().regex(/\S/);
const description = { $description: z.string().optional() };
const channel = z.number().min(0).max(1);
const color = z.strictObject({
  ...description,
  $type: z.literal("color").optional(),
  $value: z.strictObject({
    colorSpace: z.literal("srgb"),
    components: z.tuple([channel, channel, channel]),
    hex: z.string().regex(/^#[0-9a-f]{6}$/i),
    alpha: channel.optional(),
  }),
});
const fontFamily = z.strictObject({
  ...description,
  $type: z.literal("fontFamily"),
  $value: z.union([nonBlank, z.array(nonBlank).min(1)]),
});
const dimension = z.strictObject({
  ...description,
  $type: z.literal("dimension"),
  $value: z.strictObject({ value: z.number(), unit: z.enum(["px", "rem"]) }),
});
const duration = z.strictObject({
  ...description,
  $type: z.literal("duration"),
  $value: z.strictObject({
    value: z.number().nonnegative(),
    unit: z.enum(["ms", "s"]),
  }),
});
const cubicBezier = z.strictObject({
  ...description,
  $type: z.literal("cubicBezier"),
  $value: z.tuple([channel, z.number(), channel, z.number()]),
});

const font = z.strictObject({
  family: nonBlank,
  file: z.string().regex(/^assets\/fonts\/(?:[\w][\w. -]*\/)*[\w][\w. -]*\.(?:woff2?|ttf|otf)$/i),
  weight: z.int().min(1).max(1000).optional(),
  style: z.enum(["normal", "italic", "oblique"]).optional(),
});

const musicDuckingToken = z.strictObject({ $type: z.literal("number"), $value: channel });
export const musicDuckingSetting = musicDuckingToken.default({ $type: "number", $value: 0.65 });

export const themeTokensSchema = z.strictObject({
  $schema: z.string().optional(),
  ...description,
  $extensions: z
    .looseObject({
      "motion-design-studio": z
        .strictObject({
          fonts: z.array(font).optional(),
          musicDucking: musicDuckingToken.optional(),
        })
        .optional(),
    })
    .optional(),
  color: z
    .object({
      $type: z.literal("color"),
      ...description,
      background: color,
      text: color,
    })
    .catchall(color),
  type: z.object({ ...description, body: fontFamily }).catchall(fontFamily),
  space: z.object({ ...description, inset: dimension }).catchall(dimension),
  motion: z
    .object({ ...description, entrance: duration, linear: cubicBezier })
    .catchall(z.discriminatedUnion("$type", [duration, cubicBezier])),
});

const sound = z
  .strictObject({
    file: z
      .string()
      .regex(/^library\/sfx\/(?:[\w][\w. -]*\/)*[\w][\w. -]*\.(?:wav|mp3|ogg|m4a|aac|flac)$/i)
      .optional(),
    prompt: nonBlank.optional(),
  })
  .refine(({ file, prompt }) => file !== undefined || prompt !== undefined, {
    path: ["file"],
    error: "Declare a bundled file or a generation prompt",
  });

export const themeSoundsSchema = z.strictObject({
  $schema: z.string().optional(),
  sounds: z.record(z.string().regex(/^[a-z][a-z0-9-]*$/), sound),
});

function read<Schema extends z.ZodType>(
  schema: Schema,
  input: unknown,
  file: string,
): z.output<Schema> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.flatMap((issue) => {
      const paths =
        issue.code === "unrecognized_keys"
          ? issue.keys.map((key) => [...issue.path, key])
          : [issue.path];
      return paths.map((path) => `${path.join(".") || "(root)"}: ${issue.message}`);
    });
    throw new Error(`${file}: ${issues.join("; ")}`);
  }
  return result.data;
}

export function readTheme(tokens: unknown, sounds: unknown = { sounds: {} }): Theme {
  const parsedTokens = read(themeTokensSchema, tokens, "theme/tokens.json");
  const musicDucking = parsedTokens.$extensions?.["motion-design-studio"]?.musicDucking;
  return {
    tokens: parsedTokens,
    sounds: read(themeSoundsSchema, sounds, "theme/sounds.json").sounds,
    musicDucking: musicDuckingSetting.parse(musicDucking).$value,
  } as unknown as Theme;
}

export function resolveThemeSound(theme: Theme, name: string): string {
  if (!Object.hasOwn(theme.sounds, name)) {
    throw new Error(`theme/sounds.json: sounds.${name}: Unknown theme sound`);
  }
  const { file } = theme.sounds[name];
  if (!file) {
    throw new Error(`theme/sounds.json: sounds.${name}.file: No bundled file to play`);
  }
  return file;
}
