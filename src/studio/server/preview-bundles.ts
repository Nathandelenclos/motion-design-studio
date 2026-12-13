import { mkdtemp, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { PreviewVideo } from "../../catalog/compose.js";

type PublishedBundle = { id: string; directory: string };

export class PreviewBundles {
  private revision = 0;
  private readonly published = new Map<string, PublishedBundle>();
  private readonly retired = new Map<string, PublishedBundle>();
  private readonly latest = new Map<string, Promise<string>>();
  private readonly pending = new Map<string, Promise<string>>();
  private readonly current = new Map<string, { key: string; result: PublishedBundle }>();

  constructor(
    private readonly work: string,
    private readonly base: string,
    private readonly build: (video: PreviewVideo, directory: string) => Promise<void>,
  ) {}

  invalidate() {
    this.revision++;
  }

  directory(id: string) {
    return this.published.get(id)?.directory;
  }

  async prepare(video: PreviewVideo): Promise<string> {
    const { id, fps, durationInFrames, scenes } = video;
    const key = JSON.stringify([
      id,
      this.revision,
      fps,
      durationInFrames,
      scenes.map((scene) => scene.id),
    ]);
    const current = this.current.get(id);
    if (current?.key === key) return this.url(current.result.id);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const previous = this.latest.get(id);
    const compile = this.compile(video, key, previous);
    this.latest.set(id, compile);
    this.pending.set(key, compile);
    try {
      return await compile;
    } finally {
      this.pending.delete(key);
      if (this.latest.get(id) === compile) this.latest.delete(id);
    }
  }

  async settled() {
    await Promise.allSettled(this.pending.values());
  }

  private url(id: string) {
    return `${this.base}/bundle/${id}/`;
  }

  private async compile(video: PreviewVideo, key: string, previous: Promise<string> | undefined) {
    if (previous) await previous.catch(() => undefined);
    const root = await mkdtemp(join(this.work, "preview-"));
    const result = { id: basename(root), directory: join(root, "public") };
    try {
      await this.build(video, root);
    } catch (error) {
      await rm(root, { recursive: true, force: true });
      throw error;
    }
    const current = this.current.get(video.id);
    this.current.set(video.id, { key, result });
    this.published.set(result.id, result);
    const retired = this.retired.get(video.id);
    if (current) this.retired.set(video.id, current.result);
    if (retired) {
      this.published.delete(retired.id);
      await rm(join(this.work, retired.id), {
        recursive: true,
        force: true,
      });
    }
    return this.url(result.id);
  }
}
