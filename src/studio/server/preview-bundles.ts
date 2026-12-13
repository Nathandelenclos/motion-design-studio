import { mkdtemp, rm } from "node:fs/promises";
import { basename, join } from "node:path";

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
    private readonly build: (
      video: string,
      scenes: readonly string[],
      directory: string,
    ) => Promise<void>,
  ) {}

  invalidate() {
    this.revision++;
  }

  directory(id: string) {
    return this.published.get(id)?.directory;
  }

  async prepare(video: string, scenes: readonly string[]): Promise<string> {
    const key = JSON.stringify([video, this.revision, scenes]);
    const current = this.current.get(video);
    if (current?.key === key) return this.url(current.result.id);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const previous = this.latest.get(video);
    const compile = this.compile(video, scenes, key, previous);
    this.latest.set(video, compile);
    this.pending.set(key, compile);
    try {
      return await compile;
    } finally {
      this.pending.delete(key);
      if (this.latest.get(video) === compile) this.latest.delete(video);
    }
  }

  async settled() {
    await Promise.allSettled(this.pending.values());
  }

  private url(id: string) {
    return `${this.base}/bundle/${id}/`;
  }

  private async compile(
    video: string,
    scenes: readonly string[],
    key: string,
    previous: Promise<string> | undefined,
  ) {
    if (previous) await previous.catch(() => undefined);
    const root = await mkdtemp(join(this.work, "preview-"));
    const result = { id: basename(root), directory: join(root, "public") };
    try {
      await this.build(video, scenes, root);
    } catch (error) {
      await rm(root, { recursive: true, force: true });
      throw error;
    }
    const current = this.current.get(video);
    this.current.set(video, { key, result });
    this.published.set(result.id, result);
    const retired = this.retired.get(video);
    if (current) this.retired.set(video, current.result);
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
