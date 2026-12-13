import { realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { RenderError, type StagePhysicsAssets } from "../application/ports/video-renderer.js";
import type { PreviewBundler, PreviewVideo } from "../application/ports/preview-bundler.js";

export class RspackPreviewBundler implements PreviewBundler {
  constructor(
    private readonly project: string,
    private readonly entry: string,
    private readonly runtime: string,
    private readonly stagePhysics: StagePhysicsAssets,
  ) {}

  async build(video: PreviewVideo, directory: string): Promise<void> {
    const { bundle } = await import("@remotion/bundler");
    const imports: string[] = [];
    const scenes: string[] = [];
    const root = await realpath(this.project);
    for (const [index, { id: scene }] of video.scenes.entries()) {
      const file = `videos/${video.id}/scenes/${scene}.tsx`;
      const path = await realpath(join(root, file)).catch(() => undefined);
      const suffix = path && relative(root, path);
      if (
        !path ||
        !suffix ||
        isAbsolute(suffix) ||
        suffix === ".." ||
        suffix.startsWith(`..${sep}`) ||
        !(await stat(path)).isFile()
      ) {
        throw new RenderError("check-failed", `Could not load ${file}.`);
      }
      imports.push(`import Scene${index} from ${JSON.stringify(path)};`);
      scenes.push(`[${JSON.stringify(scene)}, Scene${index}]`);
    }
    const entryPoint = join(directory, "entry.mjs");
    const publicDir = join(directory, "assets");
    const physicsBakes = await this.stagePhysics(root, video, publicDir);
    await writeFile(
      entryPoint,
      [
        `import { mountPreview } from ${JSON.stringify(this.entry)};`,
        `import { readTheme, ThemeProvider, BeatGridProvider, loadPhysicsBakes, PhysicsBakesProvider } from ${JSON.stringify(this.runtime)};`,
        ...imports,
        `mountPreview({ readTheme, ThemeProvider, BeatGridProvider, loadPhysicsBakes, PhysicsBakesProvider }, new Map([${scenes.join(", ")}]), ${JSON.stringify(physicsBakes)});`,
      ].join("\n"),
    );
    const outDir = join(directory, "public");
    try {
      await bundle({
        entryPoint,
        outDir,
        rootDir: this.project,
        rspack: true,
        ignoreRegisterRootWarning: true,
        publicDir,
        bundlerOverride: (config) => ({
          ...config,
          entry: entryPoint,
          devtool: false,
          resolve: {
            ...config.resolve,
            alias: {
              ...config.resolve?.alias,
              "motion-design-studio/runtime$": this.runtime,
            },
          },
          module: {
            ...config.module,
            rules: config.module?.rules?.map((rule) => {
              if (rule && typeof rule === "object" && String(rule.test) === String(/\.css$/i)) {
                return {
                  test: /\.css$/i,
                  type: "css/auto",
                  generator: { exportsConvention: "as-is" },
                };
              }
              return rule;
            }),
          },
          experiments: { ...config.experiments, css: true },
          output: { ...config.output, cssFilename: "bundle.css" },
        }),
      });
    } catch {
      throw new RenderError(
        "check-failed",
        "Could not compile this video. Check its scene files, then retry.",
      );
    }
  }
}
