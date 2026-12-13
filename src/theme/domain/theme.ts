type Token<Type extends string, Value> = Readonly<{
  $type: Type;
  $value: Value;
  $description?: string;
}>;

type Group<Child> = Readonly<Record<string, Child | string | undefined>>;

type Color = Readonly<{
  $value: Readonly<{
    colorSpace: "srgb";
    components: readonly [number, number, number];
    hex: string;
    alpha?: number;
  }>;
  $type?: "color";
  $description?: string;
}>;
type FontFamily = Token<"fontFamily", string | readonly string[]>;
type Dimension = Token<"dimension", Readonly<{ value: number; unit: "px" | "rem" }>>;
type Duration = Token<"duration", Readonly<{ value: number; unit: "ms" | "s" }>>;
type CubicBezier = Token<"cubicBezier", readonly [number, number, number, number]>;

export type ThemeFont = Readonly<{
  family: string;
  file: string;
  weight?: number;
  style?: "normal" | "italic" | "oblique";
}>;

export type ThemeTokens = Readonly<{
  $schema?: string;
  $description?: string;
  $extensions?: Readonly<{
    "motion-design-studio"?: Readonly<{
      fonts?: readonly ThemeFont[];
      musicDucking?: Token<"number", number>;
    }>;
  }>;
  color: Group<Color> & Readonly<{ $type: "color"; background: Color; text: Color }>;
  type: Group<FontFamily> & Readonly<{ body: FontFamily }>;
  space: Group<Dimension> & Readonly<{ inset: Dimension }>;
  motion: Group<Duration | CubicBezier> & Readonly<{ entrance: Duration; linear: CubicBezier }>;
}>;

declare const validated: unique symbol;

export type Theme = Readonly<{
  [validated]: true;
  tokens: ThemeTokens;
  musicDucking: number;
  sounds: Readonly<Record<string, Readonly<{ file?: string; prompt?: string }>>>;
}>;
