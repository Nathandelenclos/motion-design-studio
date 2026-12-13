export const appearances = ["dark", "light", "system"] as const;
export type Appearance = (typeof appearances)[number];

export interface AppearanceSettings {
  read(): Promise<unknown>;
  save(appearance: Appearance): Promise<void>;
}

export class ConfigureAppearanceUseCase {
  constructor(private readonly settings: AppearanceSettings) {}

  async execute({ appearance }: { appearance?: Appearance }) {
    if (appearance !== undefined) {
      await this.settings.save(appearance);
      return { appearance };
    }
    const stored = await this.settings.read();
    return {
      appearance: appearances.find((value) => value === stored) ?? "dark",
    };
  }
}
