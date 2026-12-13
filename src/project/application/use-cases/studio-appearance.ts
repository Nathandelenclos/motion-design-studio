import {
  type Appearance,
  type AppearanceSettings,
  appearances,
} from "../ports/appearance-settings.js";

export class ReadAppearanceUseCase {
  constructor(private readonly settings: Pick<AppearanceSettings, "read">) {}

  async execute() {
    const stored = await this.settings.read();
    return { appearance: appearances.find((value) => value === stored) ?? "dark" };
  }
}

export class SaveAppearanceUseCase {
  constructor(private readonly settings: Pick<AppearanceSettings, "save">) {}

  async execute(appearance: Appearance) {
    await this.settings.save(appearance);
    return { appearance };
  }
}
