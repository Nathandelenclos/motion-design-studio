export const appearances = ["dark", "light", "system"] as const;
export type Appearance = (typeof appearances)[number];

export interface AppearanceSettings {
  read(): Promise<unknown>;
  save(appearance: Appearance): Promise<void>;
}
