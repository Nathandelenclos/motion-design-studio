export type RemotionSkill = Readonly<{
  name: string;
  files: ReadonlyMap<string, Uint8Array>;
}>;

export interface RemotionSkillsSource {
  load(): Promise<readonly RemotionSkill[] | undefined>;
}
