import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import AxeBuilder from "@axe-core/playwright";
import { chromium, expect, type Locator, type Page, test } from "@playwright/test";
import { ensureBrowser, renderFrames, selectComposition } from "@remotion/renderer";
import {
  composeStudio,
  composeSpending,
  composeVideoRenderer,
  composeVoice,
  prepareVideoCompositions,
} from "../src/catalog/compose.js";
import { createStudioApp } from "../src/studio/server/apps.js";
import { narrationKey, type NarrationRequest } from "../src/narration/index.js";
import { NodeNarrationClips } from "../src/narration/infrastructure/node-narration-clips.js";
import { cost } from "../src/shared/index.js";
import { FakeSpeechSynthesizer, fakeSynthesis } from "../test/fixtures/fake-speech-synthesizer.js";
import { isolateStudioNode } from "../test/fixtures/private-studio-node.js";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const cli = fileURLToPath(new URL("../dist/main.mjs", import.meta.url));
const offlineInit = new URL("../test/fixtures/offline-init.mjs", import.meta.url);
const server = new URL("../dist/studio-server.mjs", import.meta.url);
type Session = { origin: string; startFile: string; close(): Promise<void> };

const intro = (text: string) => `import { AbsoluteFill } from "remotion";
import { useTheme } from "motion-design-studio/runtime";
export default function Scene() {
  const { tokens } = useTheme();
  return <AbsoluteFill data-testid="preview-scene" style={{ color: tokens.color.text.$value.hex, backgroundColor: tokens.color.background.$value.hex }}>
    <p>${text}</p>
  </AbsoluteFill>;
}
`;

async function fixture(page: Page, empty = false, prepare?: (project: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "mds-e2e-"));
  const project = join(root, "studio-fixture");
  let session: Session | undefined;
  const close = async () => {
    await session?.close();
    await rm(root, { force: true, recursive: true });
  };
  try {
    await promisify(execFile)(process.execPath, [
      "--import", offlineInit.href, cli, "init", project, "--no-install",
    ]);
    await symlink(join(projectRoot, "node_modules"), join(project, "node_modules"), "junction");
    const scene = join(project, "videos/example/scenes/intro.tsx");
    const tokens = join(project, "theme/tokens.json");
    if (empty) {
      await rm(join(project, "videos", "example"), { recursive: true });
    } else {
      await writeFile(scene, intro("First cut"));
      await mkdir(join(project, "videos", "invalid"));
      await writeFile(join(project, "videos", "invalid", "video.json"), "{");
    }
    await prepare?.(project);
    const { startStudio } = await import(server.href);
    session = await startStudio(project, join(root, "config")) as Session;
    await page.goto(pathToFileURL(session.startFile).href, { waitUntil: "commit" });
    await expect(page.getByRole("heading", { name: "Videos", exact: true })).toBeVisible();
    return { close, scene, tokens, script: join(project, "videos/example/script.json"), directory: project, configuration: join(root, "config") };
  } catch (error) {
    await close();
    throw error;
  }
}

async function addTimelineNarration(root: string) {
  const scriptPath = join(root, "videos/example/script.json");
  const script = JSON.parse(await readFile(scriptPath, "utf8"));
  script.scenes[0].narration = "Opening";
  await writeFile(scriptPath, JSON.stringify(script));

  const request: NarrationRequest = {
    narration: "Opening",
    model: "fixture",
    voiceId: "fixture",
    language: "en",
    settings: {},
    format: "wav",
    take: 1,
  };
  const provider = { provider: "openai", requestVersion: "fixture" } as const;
  const audio = await readFile(join(root, "library/music/studio-loop.wav"));
  const clips = new NodeNarrationClips(root, async (operation) => operation());
  await clips.publish({
    ...provider,
    scene: { videoSlug: "example", sceneId: "intro" },
    request,
    generationKey: narrationKey(provider, request),
    callId: randomUUID(),
    usage: { cost: cost(0), units: { seconds: 3 } },
    wordTimings: [{ word: "Opening", startSeconds: 0, endSeconds: 1 }],
  }, audio, null);
}

test("loads the Studio typefaces locally and applies the editor type scale", async ({ page }) => {
  const requests: { url: URL; type: string }[] = [];
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      performance.mark("studio-csp-violation", {
        detail: `${event.effectiveDirective} ${event.blockedURI}`,
      });
    });
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && request.frame() === page.mainFrame()) {
      requests.push({ url, type: request.resourceType() });
    }
  });
  const project = await fixture(page);
  try {
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    const title = page.getByRole("heading", { name: "Hello, motion", level: 1 });
    const preview = page.getByRole("heading", { name: "Preview", level: 2 });
    const timecode = page.getByText("00:00.00 / 00:05.00", { exact: true });
    await timecode.click();
    const time = page.getByRole("textbox", { name: "Time", exact: true });

    await expect(title).toHaveCSS("font-family", /^Geist,/);
    await expect(title).toHaveCSS("font-size", "20px");
    await expect(title).toHaveCSS("font-weight", "600");
    await expect(preview).toHaveCSS("font-size", "16px");
    await expect(page.getByRole("button", { name: "Previous frame" })).toHaveCSS("font-size", "14px");
    await expect(time).toHaveCSS("font-family", /^"Geist Mono",/);
    await expect(time).toHaveCSS("font-variant-numeric", "tabular-nums");
    for (const readout of [timecode, page.getByRole("textbox", { name: "Frame", exact: true })]) {
      await expect(readout).toHaveCSS("font-family", /^"Geist Mono",/);
      await expect(readout).toHaveCSS("font-variant-numeric", "tabular-nums");
    }

    await expect.poll(() => page.evaluate(() => Array.from(document.fonts)
      .filter((face) => face.status === "loaded")
      .map((face) => face.family.replaceAll('"', ""))
      .sort())).toEqual(["Geist", "Geist Mono"]);
    const fonts = requests.filter(({ type }) => type === "font").map(({ url }) => url.pathname);
    expect(fonts.sort()).toEqual([
      expect.stringMatching(/^\/assets\/Geist-Variable-[\w-]+\.woff2$/),
      expect.stringMatching(/^\/assets\/GeistMono-Variable-[\w-]+\.woff2$/),
    ]);
    expect(requests.map(({ url }) => url.origin).filter((origin) => origin !== new URL(page.url()).origin))
      .toEqual([]);
    expect(await page.evaluate(() =>
      performance.getEntriesByName("studio-csp-violation", "mark")
        .map((entry) => (entry as PerformanceMark).detail))).toEqual([]);
  } finally {
    await project.close();
  }
});

function contrastRatio(front: string, back: string) {
  const luminance = (color: string) => color.match(/\d+/g)?.map((value) => {
    const channel = Number(value) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0) ?? NaN;
  const a = luminance(front) + 0.05;
  const b = luminance(back) + 0.05;
  return Math.max(a, b) / Math.min(a, b);
}

test("shows timeline frame ranges with names in text and accessible controls", async ({ page }) => {
  const project = await fixture(page, false, async (root) => {
    await addTimelineNarration(root);
    await mkdir(join(root, "library/sfx"), { recursive: true });
    await copyFile(join(root, "library/music/studio-loop.wav"), join(root, "library/sfx/click.wav"));
    const videoPath = join(root, "videos/example/video.json");
    const video = JSON.parse(await readFile(videoPath, "utf8"));
    video.soundEffects = [{ path: "library/sfx/click.wav", frame: 30, durationInFrames: 30 }];
    await writeFile(videoPath, JSON.stringify(video));
    await writeFile(join(root, "videos/example/comments.json"), JSON.stringify({
      videoSlug: "example",
      comments: [{ id: randomUUID(), status: "open", text: "Review opening", startFrame: 3, endFrame: 8 }],
    }));
  });
  const previewBundle = Promise.withResolvers<void>();
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/bundle/*/bundle.js", async (route) => {
      await previewBundle.promise;
      await route.continue();
    });
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    const timeline = page.getByRole("region", { name: "Timeline", exact: true });
    const tracks = timeline.getByRole("region", { name: "Timeline tracks" });
    const scene = timeline.getByRole("button", { name: "intro Frames 0–89" });
    const marker = tracks.getByRole("group", { name: "Comments" }).getByRole("button", { name: "1 comment at frame 3 (1 open, 0 resolved)" });
    await expect(scene).toBeDisabled();
    await expect(marker).toBeDisabled();
    await page.getByText("Studio options", { exact: true }).press("Enter");
    const appearanceSelect = page.getByLabel("Appearance");
    const appearances = ["Dark", "Light"];
    for (const appearance of appearances) {
      await appearanceSelect.selectOption({ label: appearance });
      await expect(page.locator("html")).toHaveAttribute("data-appearance", appearance.toLowerCase());
      for (const control of [scene, marker]) {
        await expect(control).toHaveCSS("border-inline-start-style", "dashed");
        const colors = await control.evaluate((node) => {
          const control = getComputedStyle(node);
          const canvas = getComputedStyle(node.parentElement as Element).backgroundColor;
          return {
            text: [control.color, control.backgroundColor] as const,
            boundary: [control.borderInlineStartColor, canvas] as const,
          };
        });
        expect(contrastRatio(...colors.text), `${appearance} disabled text`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(...colors.boundary), `${appearance} disabled boundary`).toBeGreaterThanOrEqual(3);
      }
    }
    previewBundle.resolve();
    await expect(scene.getByText("Frames 0–89", { exact: true })).toBeVisible();
    const voice = timeline.getByRole("figure", { name: "intro, Frames 0–89" });
    await expect(voice.getByText("Frames 0–89", { exact: true })).toBeVisible();
    const bed = timeline.getByRole("figure", { name: "studio-loop.wav, Frames 90–149" });
    await expect(bed.getByText("Frames 90–149", { exact: true })).toBeVisible();
    await expect(voice.getByRole("img", { name: "Waveform for intro" })).toBeVisible();
    await expect(tracks.getByRole("group", { name: "Seconds" }).getByText("1s", { exact: true })).toBeVisible();
    await expect(tracks.getByRole("group", { name: "Sound effects" }).getByRole("img", { name: "Waveform for click.wav" })).toBeVisible();
    await expect(marker).toHaveAccessibleDescription("Frames 3–8");
    await expect(tracks.getByRole("img", { name: "Ducked from frame 0 to 89" })).toBeVisible();
    await marker.press("Space");
    const frame = page.getByRole("textbox", { name: "Frame", exact: true });
    const position = timeline.locator(".timeline-playhead");
    await expect(frame).toHaveValue("3");
    await expect.poll(() => position.evaluate((node) => (node as HTMLElement).style.insetInlineStart)).toBe("2%");
    await scene.press("Enter");
    await expect(frame).toHaveValue("0");
    await expect.poll(() => position.evaluate((node) => (node as HTMLElement).style.insetInlineStart)).toBe("0%");

    await frame.fill("90");
    await frame.press("Enter");
    await expect(timeline.getByRole("button", { name: "product-shot Frames 90–149" })).toHaveAttribute("aria-current", "true");
    await expect.poll(() => position.evaluate((node) => (node as HTMLElement).style.insetInlineStart)).toBe("60%");

    for (const appearance of appearances) {
      await appearanceSelect.selectOption({ label: appearance });
      await expect(page.locator("html")).toHaveAttribute("data-appearance", appearance.toLowerCase());
      await scene.press("Enter");
      await marker.focus();
      await page.keyboard.press("Tab");
      await expect(scene).toBeFocused();
      await expect(scene).toHaveAttribute("aria-current", "true");
      await expect(scene).toHaveCSS("outline-style", "solid");
      const colors = await tracks.evaluate((root) => {
        const style = (selector: string) => getComputedStyle(root.querySelector(selector) as Element);
        const scene = style('.timeline-scene[aria-current="true"]');
        const canvas = style(".timeline-axis").backgroundColor;
        const raised = style(".timeline-audio").backgroundColor;
        const labels = Array.from(root.querySelectorAll("[data-lane]:not([data-lane=ruler]) .timeline-label"),
          (label) => getComputedStyle(label));
        return {
          accents: labels.flatMap((label) => [canvas, raised, label.backgroundColor, scene.backgroundColor]
            .map((surface) => [label.borderInlineStartColor, surface] as const)),
          text: labels.map((label) => [label.color, label.backgroundColor] as const),
          focus: [scene.outlineColor, scene.backgroundColor] as const,
          boundary: [style(".timeline-marker").borderInlineStartColor, canvas] as const,
          ducking: [style(".timeline-ducking").backgroundImage.match(/rgb\([^)]+\)/)?.[0] ?? "", raised] as const,
        };
      });
      for (const [name, pairs] of Object.entries({
        accents: colors.accents, focus: [colors.focus], boundary: [colors.boundary], ducking: [colors.ducking],
      })) {
        for (const pair of pairs) expect(contrastRatio(...pair), `${appearance} ${name} ${pair.join(" on ")}`).toBeGreaterThanOrEqual(3);
      }
      for (const pair of colors.text) expect(contrastRatio(...pair)).toBeGreaterThanOrEqual(4.5);
      expect((await new AxeBuilder({ page }).withTags(wcag).include(".timeline").analyze()).violations).toEqual([]);
    }
  } finally {
    previewBundle.resolve();
    await project.close();
  }
});

test("passes beat grids to the preview scene and snaps the comment playhead", async ({ page }) => {
  const project = await fixture(page, false, async (root) => {
    await writeFile(join(root, "videos/example/scenes/product-shot.tsx"), `
      import { useBeatGrid } from "motion-design-studio/runtime";
      export default function Scene() {
        return <p>{useBeatGrid().length ? "Beats available" : "No beats"}</p>;
      }
    `);
  });
  try {
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    const timeline = page.getByRole("region", { name: "Timeline", exact: true });
    const snap = timeline.getByRole("button", { name: "Snap playhead to beat" });
    await expect(snap).toBeEnabled();
    const frame = page.getByRole("textbox", { name: "Frame", exact: true });
    await frame.fill("104");
    await frame.press("Enter");
    await expect(page.frameLocator('iframe[title="Video preview"]').getByText("Beats available")).toBeVisible();
    await snap.click();
    await expect(frame).toHaveValue("113");
    await page.getByRole("tab", { name: "Comments" }).click();
    await page.getByRole("button", { name: "Add comment" }).click();
    await expect(page.getByRole("spinbutton", { name: "Start frame" })).toHaveValue("113");
  } finally {
    await project.close();
  }
});

test("shows ducked intervals on both overlapping music beds", async ({ page }) => {
  const project = await fixture(page, false, async (root) => {
    await addTimelineNarration(root);
    const videoPath = join(root, "videos/example/video.json");
    const video = JSON.parse(await readFile(videoPath, "utf8"));
    video.musicBeds[1].startSeconds = 2;
    await writeFile(videoPath, JSON.stringify(video));
  });
  try {
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    const timeline = page.getByRole("region", { name: "Timeline", exact: true });
    const music = timeline.getByRole("img", { name: "Waveform for studio-loop.wav" });
    await expect(music).toHaveCount(2);
    const [upper, lower] = await music.evaluateAll((plots) =>
      plots.map((plot) => plot.getBoundingClientRect().top),
    );
    expect(lower).toBeGreaterThan(upper);
    await expect(timeline.getByRole("img", { name: "Ducked from frame 0 to 89" })).toBeVisible();
    await expect(timeline.getByRole("img", { name: "Ducked from frame 60 to 89" })).toBeVisible();
    await expect(timeline.getByText("Music ducked under narration")).toBeVisible();
  } finally {
    await project.close();
  }
});

test("keeps the playhead following after a scene click during playback", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 900 });
  const project = await fixture(page, false, async (root) => {
    const scriptPath = join(root, "videos/example/script.json");
    const script = JSON.parse(await readFile(scriptPath, "utf8"));
    script.scenes[1].targetDurationSeconds = 30;
    await writeFile(scriptPath, JSON.stringify(script));
  });
  try {
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    const timeline = page.getByRole("region", { name: "Timeline", exact: true });
    const frame = page.getByRole("textbox", { name: "Frame", exact: true });
    const product = timeline.getByRole("button", { name: "product-shot Frames 90–989" });
    await expect(product).toBeEnabled();
    await product.press("Enter");
    await expect(frame).toHaveValue("90");
    await expect(product).toHaveAttribute("aria-current", "true");
    const scroll = timeline.locator(".timeline-scroll");
    await frame.fill("800");
    await frame.press("Enter");
    await expect.poll(() => scroll.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
    const follow = timeline.getByRole("checkbox", { name: "Follow playhead" });
    await follow.uncheck();
    const previousOffset = await scroll.evaluate((node) => node.scrollLeft);
    await frame.fill("0");
    await frame.press("Enter");
    expect(await scroll.evaluate((node) => node.scrollLeft)).toBe(previousOffset);
    await follow.check();
    await expect.poll(() => scroll.evaluate((node) => node.scrollLeft)).toBe(0);
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await product.click({ position: { x: 8, y: 8 } });
    await expect(product).toBeFocused();
    await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeEnabled();
    await expect.poll(async () => Number(await frame.inputValue())).toBeGreaterThan(90);
    await expect.poll(() => scroll.evaluate((node) => node.scrollLeft)).toBeGreaterThan(10);
    await expect(follow).toBeChecked();
    await page.setViewportSize({ width: 320, height: 900 });
    await product.press("Shift+Tab");
    const intro = timeline.getByRole("button", { name: "intro Frames 0–89" });
    await expect(intro).toBeFocused();
    await expect(intro).toHaveCSS("outline-style", "solid");
    const label = timeline.getByText("Scenes", { exact: true });
    await expect.poll(() => scroll.evaluate((node) => node.scrollLeft)).toBe(0);
    const offset = (await label.boundingBox())?.x;
    await expect.poll(async () => Number(await frame.inputValue())).toBeGreaterThan(180);
    expect(await scroll.evaluate((node) => node.scrollLeft)).toBe(0);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
    await intro.press("Shift+Tab");
    await expect(scroll).toBeFocused();
    await expect(scroll).toHaveCSS("outline-style", "solid");
    await scroll.press("ArrowRight");
    expect(await scroll.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
    await page.keyboard.press("ArrowLeft");
    expect(await scroll.evaluate((node) => node.scrollLeft)).toBe(0);
    await page.keyboard.press("ArrowRight");
    expect(await scroll.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
    expect((await label.boundingBox())?.x).toBe(offset);
    await page.keyboard.press("Tab");
    await expect(intro).toBeFocused();
    await expect.poll(() => scroll.evaluate((node) => node.scrollLeft)).toBe(0);
  } finally {
    await project.close();
  }
});

const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test("reflows the workspace and navigates its inspector with the keyboard", async ({ page }) => {
  const title = "Long".repeat(48);
  const project = await fixture(page, false, async (root) => {
    const path = join(root, "videos/example/video.json");
    const video = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify({ ...video, title }));
  });
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    const previewResponse = page.waitForResponse("**/api/commands/studio-preview");
    await page.getByRole("link", { name: `Open video ${title}` }).click();
    expect((await previewResponse).ok()).toBe(true);
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
    const videos = page.getByRole("navigation", { name: "Videos" });
    const preview = page.getByRole("region", { name: "Preview", exact: true });
    const timeline = page.getByRole("region", { name: "Timeline", exact: true });
    const inspector = page.getByRole("complementary", { name: "Inspector" });
    const bounds = () => Promise.all([videos, preview, timeline, inspector].map(async (region) => {
      const box = await region.boundingBox();
      if (!box) throw new Error("Missing workspace region");
      return box;
    }));
    const [left, center, bottom, right] = await bounds();
    expect([left.y, center.y, right.y]).toEqual([left.y, left.y, left.y]);
    expect(center.x).toBeGreaterThan(left.x);
    expect(right.x).toBeGreaterThan(center.x);
    expect(bottom.y).toBeGreaterThan(right.y);
    expect([bottom.x, bottom.x + bottom.width]).toEqual([left.x, right.x + right.width]);

    const tabs = inspector.getByRole("tablist", { name: "Inspector sections" });
    const agent = tabs.getByRole("tab", { name: "Agent" });
    const details = inspector.getByRole("tab", { name: "Details" });
    await expect(agent).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel")).toHaveCount(1);
    await agent.press("ArrowLeft");
    await expect(details).toBeFocused();
    await details.press("ArrowRight");
    await expect(agent).toBeFocused();
    await agent.press("End");
    await expect(details).toBeFocused();
    await expect(details).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("tabpanel", { name: "Details" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(details).toBeFocused();
    await details.press("Home");
    await expect(agent).toBeFocused();
    await agent.press("ArrowRight");
    await expect(page.getByRole("tabpanel", { name: "Script" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Frame", exact: true })).toHaveValue("0");

    await page.getByRole("textbox", { name: "Narration for intro" }).fill("A long narration. ".repeat(100));
    for (const [width, zoom] of [[720, 1], [320, 1], [320, 2]]) {
      await page.setViewportSize({ width: width * zoom, height: 900 });
      await page.locator("html").evaluate((root, zoom) => { root.style.zoom = String(zoom); }, zoom);
      const [first, second, third, fourth] = await bounds();
      expect([second.x, third.x, fourth.x]).toEqual([first.x, first.x, first.x]);
      expect(third.width).toBe(first.width);
      expect(second.y).toBeGreaterThan(first.y);
      expect(third.y).toBeGreaterThan(second.y);
      expect(fourth.y).toBeGreaterThan(third.y);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width * zoom);
    }
  } finally {
    await project.close();
  }
});

test("opens an inspector tab before focusing the shell action target", async ({ page }) => {
  let nextStep: string | null = null;
  let agentOffline = false;
  await page.route("**/api/commands/studio-video-status", (route) => route.fulfill({ json: { nextStep } }));
  await page.route("**/api/events?agent=1", (route) =>
    agentOffline ? route.fulfill({ status: 503 }) : route.continue());
  const project = await fixture(page);
  try {
    const banner = page.getByRole("banner");
    const agentStatus = banner.getByRole("status", { name: "Agent", exact: true });
    for (const [step, action, tab, heading, offline] of [
      [null, "Review video", "Details", "Preview"],
      ["script", "Review script", "Script", "Script"],
      ["review", "Review comments", "Comments", "Comments"],
      ["music", "Ask agent about music", "Agent", null],
      ["music", "Ask agent about music", "Agent", "Agent", true],
    ] as const) {
      nextStep = step;
      agentOffline = !!offline;
      await page.getByRole("link", { name: "Open video Hello, motion" }).click();
      if (step === "music") await expect(agentStatus).toHaveText(offline ? "Disconnected" : "Ready");
      await page.getByRole("tab", { name: "Details" }).click();
      await banner.getByRole("button", { name: action, exact: true }).click();
      await expect(page.getByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true");
      await expect(heading
        ? page.getByRole("heading", { name: heading, exact: true })
        : page.getByRole("textbox", { name: "Agent request" })).toBeFocused();
      await page.getByRole("navigation", { name: "Studio" }).getByRole("link", { name: "Home" }).click();
    }
  } finally {
    await project.close();
  }
});

for (const loseReply of [false, true]) {
  test(`reviews one voice plan and ${loseReply ? "does not resend after a lost reply" : "refreshes after generation"}`, async ({ page }) => {
    const project = await fixture(page, false, async (root) => {
      const videoPath = join(root, "videos/example/video.json");
      const video = JSON.parse(await readFile(videoPath, "utf8"));
      await writeFile(videoPath, JSON.stringify({ ...video, musicBeds: [] }));
      await addTimelineNarration(root);
      const scriptPath = join(root, "videos/example/script.json");
      const script = JSON.parse(await readFile(scriptPath, "utf8"));
      script.scenes[0].narration = "Revised opening";
      await writeFile(scriptPath, JSON.stringify(script));
    });
    const release = Promise.withResolvers<void>();
    const fake = new FakeSpeechSynthesizer(async (request) => {
      await release.promise;
      return fakeSynthesis(request);
    });
    try {
      const manifestPath = join(project.directory, "motion.json");
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      const setBudget = (usdMicros: number) => writeFile(manifestPath, JSON.stringify({
        ...manifest, budget: { usdMicros },
      }));
      await setBudget(0);
      const origin = new URL(page.url()).origin;
      const token = "voice-fixture";
      const { commands } = composeStudio(project.directory, project.configuration, async () => "", undefined, composeVoice(fake));
      let approvalClockOffset = 0;
      const app = createStudioApp({
        origin, previewOrigin: origin, token, commands, changes: new EventTarget(),
        appDirectory: project.directory, authenticated: async () => {}, trace: async () => {},
        now: () => Date.now() + approvalClockOffset,
      });
      let estimateUnavailable = true;
      const executions: unknown[] = [];
      await page.route("**/api/commands/voice", async (route) => {
        const request = route.request();
        const approval = request.headers()["x-studio-approval"];
        const input = request.postDataJSON();
        if (input.estimateOnly && estimateUnavailable) {
          await route.fulfill({ status: 422, json: { code: "check-failed", message: "The narration estimate is unavailable." } });
          return;
        }
        if (approval) executions.push(input);
        const response = await app.request(request.url(), {
          method: "POST", body: request.postData(),
          headers: {
            Host: new URL(origin).host, Origin: origin, Authorization: `Bearer ${token}`,
            "Content-Type": "application/json", ...(approval && { "X-Studio-Approval": approval }),
          },
        });
        if (approval && loseReply) await route.abort("connectionreset");
        else await route.fulfill({ status: response.status, json: await response.json() });
      });

      const path = "videos/example/audio/narration-intro.wav";
      const before = await readFile(join(project.directory, path));
      await page.getByRole("link", { name: "Open video Hello, motion" }).click();
      const banner = page.getByRole("banner");
      const action = banner.getByRole("button", { name: /^Generate voice ≈/ });
      const script = page.getByRole("tabpanel", { name: "Script" });
      await expect(banner.getByRole("button", { name: "Generate voice · Estimate unavailable" })).toBeDisabled();
      await page.getByRole("tab", { name: "Script" }).click();
      estimateUnavailable = false;
      await script.getByRole("button", { name: "Refresh voice estimate" }).click();
      await expect(action).toBeDisabled();
      await expect(script.getByText(/Voice generation requires a sufficient project budget/)).toBeVisible();
      await setBudget(500_000);
      await expect(action).toHaveText("Generate voice ≈ $0.00003");

      await script.getByRole("textbox", { name: "Narration for intro" }).fill("A draft");
      await expect(banner.getByRole("button", { name: "Review script" })).toBeVisible();
      await script.getByRole("button", { name: "Discard draft" }).click();
      const dialog = page.getByRole("dialog", { name: "Confirm voice generation" });
      const conversation = page.getByRole("log", { name: "Agent conversation" });
      const pendingVoice = conversation.getByRole("listitem").filter({ hasText: "Awaiting approval" });
      const requestApproval = async () => {
        await action.click();
        const heading = pendingVoice.getByRole("heading", { name: "Voice approval" });
        await expect(heading).toBeFocused();
        await expect(pendingVoice).toContainText(path);
        await pendingVoice.getByRole("button", { name: "Approve voice generation", exact: true }).press("Enter");
        await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
      };
      for (const dismiss of ["Escape", "Enter"]) {
        if (!loseReply) {
          const appearance = dismiss === "Escape" ? "Dark" : "Light";
          await page.getByText("Studio options", { exact: true }).press("Enter");
          await page.getByLabel("Appearance").selectOption({ label: appearance });
          await expect(page.locator("html")).toHaveAttribute("data-appearance", appearance.toLowerCase());
          await page.getByText("Studio options", { exact: true }).press("Enter");
        }
        await requestApproval();
        await expect(dialog).toContainText("openai");
        await expect(dialog).toContainText("Remaining budget");
        await expect(dialog).toContainText("$0.50");
        await expect(dialog).toContainText("Maximum cost");
        await expect(dialog).toContainText("$0.00003");
        await expect(dialog).toContainText(path);
        await expect(dialog).toContainText(path.replace(".wav", ".json"));
        if (!loseReply) {
          expect((await new AxeBuilder({ page }).include('dialog[open]').withTags(wcag).analyze()).violations).toEqual([]);
          await page.keyboard.press("Tab");
          await expect(dialog.getByRole("button", { name: "Generate voice-over" })).toBeFocused();
          await page.keyboard.press("Shift+Tab");
          await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
        }
        await page.keyboard.press(dismiss);
        await expect(dialog).toBeHidden();
        await expect(conversation.getByRole("listitem").filter({ hasText: "Approval cancelled" })
          .last().getByRole("heading", { name: "Voice approval" })).toBeFocused();
      }
      expect(executions).toEqual([]);
      expect(fake.attempts).toBe(0);
      expect(await readFile(join(project.directory, path))).toEqual(before);

      if (!loseReply) {
        await requestApproval();
        approvalClockOffset = 120_001;
        await dialog.getByRole("button", { name: "Generate voice-over", exact: true }).click();
        await expect(conversation.getByText("Approval expired or changed. Request a new quote.")).toBeVisible();
        expect(fake.attempts).toBe(0);
        expect(executions.splice(0)).toEqual([{ videoSlug: "example", maxCost: 30 }]);
        approvalClockOffset = 0;
      }

      await requestApproval();
      await dialog.getByRole("button", { name: "Generate voice-over", exact: true }).click();
      await expect(banner.getByRole("button", { name: "Generating voice…" })).toBeDisabled();
      await expect.poll(() => fake.attempts).toBe(1);
      release.resolve();
      await expect(conversation.getByText(loseReply ? "Approval outcome unconfirmed" : "Approval accepted")).toBeVisible();
      await page.getByRole("tab", { name: "Script", exact: true }).click();
      if (loseReply) {
        await expect(script.getByRole("alert")).toContainText("Studio could not confirm the voice outcome");
        await expect(script.getByText("Voice generation complete.")).toHaveCount(0);
      } else {
        await expect(script.getByText("Voice generation complete.")).toBeVisible();
        await expect(script.getByText(path, { exact: true })).toBeVisible();
      }
      await expect(banner.getByRole("button", { name: "Review comments", exact: true })).toBeVisible();
      await expect(banner.getByText("$0.000015 / $0.50")).toBeVisible();
      expect(await readFile(join(project.directory, path))).not.toEqual(before);
      expect(executions).toEqual([{ videoSlug: "example", maxCost: 30 }]);
      expect(fake.attempts).toBe(1);
    } finally {
      release.resolve();
      await project.close();
    }
  });
}

test("keeps all 100 Home cards reachable at 320 CSS pixels", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const title = "A".repeat(200);
  const videos = Array.from({ length: 100 }, (_, index) => ({
    id: index === 0 ? "example" : `video-${index}`, title: index === 0 ? title : `Video ${index}`,
    format: { width: 1920, height: 1080 }, fps: 30, durationInFrames: 150, codec: "h264",
  }));
  await page.route("**/api/commands/studio-project", (route) =>
    route.fulfill({ json: { name: "Studio fixture", videos, errors: [] } }));
  await page.route("**/api/commands/studio-video-status", (route) =>
    route.fulfill({ json: { ...route.request().postDataJSON(), script: "fresh", voice: "stale",
      music: "fresh", review: "fresh", render: "missing", nextStep: "voice" } }));
  await page.route("**/api/commands/comments", (route) => {
    const { videoSlug } = route.request().postDataJSON();
    return route.fulfill({ json: { videoSlug, revision: null, comments: videoSlug === "example" ?
      [{ status: "open" }, { status: "resolved" }] : [] } });
  });
  const project = await fixture(page);
  try {
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    const waiting = page.getByRole("region", { name: "Waiting for you" });
    await expect(waiting.getByRole("status")).toHaveText("1 open comment", { timeout: 15_000 });
    await expect(waiting.getByRole("link", { name: `${title} · 1 open comment` })).toHaveAttribute("href", "#video/example");
    await expect(page.getByRole("link", { name: "Open video Video 99", exact: true })).toBeVisible();
    const last = page.getByRole("link", { name: "Open video Video 99", exact: true });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    const open = page.getByRole("link", { name: `Open video ${title}`, exact: true });
    await open.focus();
    await expect(open).toBeFocused();
    await open.press("Enter");
    await expect(page).toHaveURL(/#video\/example$/);
  } finally {
    await project.close();
  }
});

test("Home contains a card render failure and keeps the Studio navigation available", async ({ page }) => {
  const status = Promise.withResolvers<void>();
  await page.route("**/api/commands/studio-video-status", async (route) => {
    await status.promise;
    await route.fulfill({ json: { ...route.request().postDataJSON(), script: "fresh", voice: "fresh",
      music: "fresh", review: "fresh", render: "missing", nextStep: "unknown-step" } });
  });
  const project = await fixture(page);
  try {
    status.resolve();
    await expect(page.getByRole("alert").filter({ hasText: "Could not display Project Home." })).toBeVisible();
    await page.getByRole("navigation", { name: "Studio" }).getByRole("link", { name: "Video" }).click();
    await expect(page.getByRole("heading", { name: "Choose a video", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open video Hello, motion" })).toBeVisible();
  } finally {
    status.resolve();
    await project.close();
  }
});

test("Home reads keep two slots and ignore superseded pipeline responses", async ({ page }) => {
  const videos = ["example", "second", "third"].map((id) => ({
    id, title: id, format: { width: 1920, height: 1080 }, fps: 30, durationInFrames: 150, codec: "h264",
  }));
  let name = "Initial project";
  let active = 0;
  let peak = 0;
  let refreshed = 0;
  const oldReads = Promise.withResolvers<void>();
  const freshReads = Promise.withResolvers<void>();
  await page.route("**/api/commands/studio-project", (route) =>
    route.fulfill({ json: { name, videos, errors: [] } }));
  await page.route("**/api/commands/studio-video-status", async (route) => {
    const { videoSlug } = route.request().postDataJSON();
    const refreshing = name === "Refreshed project";
    active++;
    peak = Math.max(peak, active);
    if (refreshing) {
      refreshed++;
      await freshReads.promise;
    } else if (videoSlug !== "example") await oldReads.promise;
    active--;
    await route.fulfill({ json: { videoSlug, script: refreshing ? "stale" : "fresh", voice: "fresh",
      music: "fresh", review: "fresh", render: "missing", nextStep: "render" } });
  });

  const project = await fixture(page);
  try {
    const summary = page.getByRole("status", { name: "Pipeline status" });
    await expect(summary).toHaveCount(1);
    await expect(summary).toHaveText("Loading pipeline status…");
    await expect(page.getByText("Script ready", { exact: true })).toHaveCount(1);
    await expect.poll(() => active).toBe(2);

    name = "Refreshed project";
    await writeFile(project.scene, intro("Updated cut"));
    await expect(page.getByRole("heading", { name })).toBeVisible();
    await expect(page.getByText("Script ready", { exact: true })).toHaveCount(1);

    oldReads.resolve();
    await expect.poll(() => refreshed).toBe(2);
    await expect(page.getByText("Script ready", { exact: true })).toHaveCount(1);
    await expect(summary).toHaveText("Loading pipeline status…");
    freshReads.resolve();
    await expect(page.getByText("Script stale", { exact: true })).toHaveCount(3);
    await expect(summary).toHaveText("Loaded status for 3 of 3 videos.");
    expect(peak).toBe(2);
  } finally {
    oldReads.resolve();
    freshReads.resolve();
    await project.close();
  }
});

test("Settings retries the selected scope and ignores an obsolete response", async ({ page }) => {
  const project = await fixture(page);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const releaseRetry = Promise.withResolvers<void>();
  let computerReads = 0;
  let projectReads = 0;
  try {
    await page.route("**/api/commands/studio-settings", async (route) => {
      if (route.request().postDataJSON().scope === "computer" && ++computerReads === 1) {
        started.resolve();
        try {
          await release.promise;
          await route.fulfill({ json: {
            scope: "computer", agent: { status: "invalid" }, providers: [
              { id: "openai", configured: false, source: null },
              { id: "elevenlabs", configured: false, source: null },
            ],
          } });
        } finally {
          finished.resolve();
        }
      } else if (route.request().postDataJSON().scope === "project") {
        if (++projectReads === 1) {
          await route.fulfill({ status: 500, json: { message: "Internal fixture error" } });
        } else {
          await releaseRetry.promise;
          await route.continue();
        }
      } else {
        await route.continue();
      }
    });
    const settings = page.getByRole("region", { name: "Settings", exact: true });
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(settings.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    const status = settings.getByRole("status");
    await expect(status).toHaveText("Loading settings…");
    await started.promise;
    await settings.getByRole("radio", { name: "This computer" }).press("ArrowRight");
    await expect(settings.getByRole("radio", { name: "Project" })).toBeChecked();
    await expect(status).toHaveText("Settings unavailable.");
    await settings.getByRole("button", { name: "Retry settings" }).press("Enter");
    await expect(status).toHaveText("Loading settings…");
    await expect(status).toBeFocused();
    releaseRetry.resolve();
    await expect(settings.getByRole("heading", { name: "Render defaults" })).toBeVisible();
    release.resolve();
    await finished.promise;
    await expect(settings.getByRole("heading", { name: "Render defaults" })).toBeVisible();
    await expect(settings.getByText("Agent settings invalid.")).toHaveCount(0);
    expect(projectReads).toBe(2);

    await settings.getByRole("radio", { name: "This computer" }).click();
    await expect(settings.getByRole("heading", { name: "Providers & keys" })).toBeVisible();
    expect(computerReads).toBe(2);
  } finally {
    release.resolve();
    releaseRetry.resolve();
    await project.close();
  }
});

test("Settings shows video defaults loading while the project read is pending", async ({ page }) => {
  const project = await fixture(page);
  const releaseProject = Promise.withResolvers<void>();
  try {
    await page.route("**/api/commands/studio-project", async (route) => {
      await releaseProject.promise;
      await route.continue();
    });
    await page.reload();
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    const settings = page.getByRole("region", { name: "Settings", exact: true });
    await settings.getByRole("radio", { name: "Project", exact: true }).check();
    await expect(settings.getByRole("heading", { name: "Render defaults" })).toBeVisible();
    await expect(settings.getByRole("status").filter({ hasText: "Loading video settings…" })).toBeVisible();
    await expect(settings.getByText("Video settings unavailable.")).toHaveCount(0);
    releaseProject.resolve();
    await expect(settings.getByText(/fps · h264/)).toBeVisible();
  } finally {
    releaseProject.resolve();
    await project.close();
  }
});

for (const appearance of ["Dark", "Light"]) {
  test(`audits Studio and its preview in ${appearance} appearance`, async ({ page }) => {
    const project = await fixture(page);
    try {
      const rail = page.getByRole("navigation", { name: "Studio" });
      const banner = page.getByRole("banner");
      const primaries = page.locator(".primary:visible");
      await page.keyboard.press("Tab");
      await expect(page.getByRole("link", { name: "Skip to main content" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(rail.getByRole("link", { name: "Home" })).toBeFocused();
      await page.getByText("Studio options", { exact: true }).press("Enter");
      await page.getByLabel("Appearance").selectOption({ label: appearance });
      await expect(page.locator("html")).toHaveAttribute("data-appearance", appearance.toLowerCase());
      await expect(page.getByText("videos/invalid/video.json")).toBeVisible();
      await expect(page.getByText("Script ready", { exact: true })).toBeVisible();
      await page.route("**/api/commands/appearance", (route) => route.fulfill({ status: 503 }));
      await page.getByLabel("Appearance").selectOption("system");
      const toasts = page.getByRole("region", { name: "Studio notifications" });
      await expect(toasts.getByText("Could not save appearance. Try again.")).toBeVisible();
      const home = await new AxeBuilder({ page }).withTags(wcag).analyze();
      expect(home.violations).toEqual([]);
      await page.unroute("**/api/commands/appearance");
      await toasts.getByRole("button", { name: "Dismiss appearance notification" }).press("Enter");
      await expect(page.getByText("Studio options", { exact: true })).toBeFocused();

      await page.getByRole("button", { name: "Shortcuts" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      expect((await new AxeBuilder({ page }).withTags(wcag).analyze()).violations).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("button", { name: "Shortcuts" })).toBeFocused();
      await page.getByRole("button", { name: "Shortcuts" }).press("Enter");
      await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).press("Enter");
      await expect(page.getByRole("button", { name: "Shortcuts" })).toBeFocused();
      const options = page.getByText("Studio options", { exact: true });
      await options.press("Space");
      await expect(page.getByLabel("Appearance")).toBeHidden();
      await expect(options).toBeFocused();
      await expect(primaries).toHaveCount(1);
      await banner.getByRole("link", { name: "Choose a video" }).click();
      await banner.getByRole("button", { name: "Choose a video" }).click();
      await expect(page.getByRole("heading", { name: "Videos", exact: true })).toBeFocused();
      const previewResponse = page.waitForResponse("**/api/commands/studio-preview");
      await page.getByRole("link", { name: "Open video Hello, motion" }).click();
      const skip = page.getByRole("link", { name: "Skip to main content" });
      await skip.press("Enter");
      await expect(page.getByRole("main")).toBeFocused();
      await expect(page).toHaveURL(/#video\/example$/);
      expect((await previewResponse).ok()).toBe(true);
      const preview = page.frameLocator('iframe[title="Video preview"]');
      await expect(preview.getByText("First cut")).toBeVisible();
      await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
      await page.getByRole("button", { name: "Previous frame" }).hover();
      await expect(page.getByRole("tooltip")).toBeVisible();
      expect((await new AxeBuilder({ page }).withTags(wcag).exclude('iframe[title="Video preview"]').analyze()).violations).toEqual([]);
      expect((await new AxeBuilder({ page }).withTags(wcag).include(['iframe[title="Video preview"]', "main"]).analyze()).violations).toEqual([]);
      for (const name of ["Script", "Comments", "Details"]) {
        await page.getByRole("tab", { name }).click();
        await expect(page.getByRole("tabpanel", { name })).toBeVisible();
        expect((await new AxeBuilder({ page }).withTags(wcag).exclude('iframe[title="Video preview"]').analyze()).violations).toEqual([]);
      }
      await page.goBack();
      await expect(page).toHaveURL(/#video$/);
      await expect(page.getByRole("heading", { name: "Choose a video", level: 1 })).toBeVisible();
      await page.goForward();
      await expect(page).toHaveURL(/#video\/example$/);
      await expect(preview.getByText("First cut")).toBeVisible();
      for (const screen of ["Render", "Settings"]) {
        await rail.getByRole("link", { name: screen }).click();
        await expect(rail.getByRole("link", { name: screen })).toHaveAttribute("aria-current", "page");
        await expect(banner.getByRole("link", { name: "Back to video", exact: true })).toHaveClass(/\bprimary\b/);
        await expect(primaries).toHaveCount(1);
        expect((await new AxeBuilder({ page }).withTags(wcag).analyze()).violations).toEqual([]);
      }
      const settings = page.getByRole("main");
      await expect(settings.getByRole("heading", { name: "Providers & keys" })).toBeVisible();
      await expect(settings.getByRole("heading", { name: "Shortcuts" })).toBeVisible();
      const computer = settings.getByRole("radio", { name: "This computer" });
      await expect(computer).toBeChecked();
      await computer.press("ArrowRight");
      await expect(settings.getByRole("radio", { name: "Project" })).toBeFocused();
      await expect(settings.getByRole("heading", { name: "Theme" })).toBeVisible();
      await expect(settings.getByText(/fps · h264/)).toBeVisible();
      await page.setViewportSize({ width: 320, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
      expect((await new AxeBuilder({ page }).withTags(wcag).analyze()).violations).toEqual([]);
      await settings.getByRole("radio", { name: "Project" }).press("ArrowLeft");
      await expect(settings.getByRole("heading", { name: "Providers & keys" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
      expect((await new AxeBuilder({ page }).withTags(wcag).analyze()).violations).toEqual([]);
      const change = page.waitForRequest((request) =>
        request.url().endsWith("/api/commands/appearance") && request.postDataJSON().appearance !== undefined);
      const next = appearance === "Dark" ? "light" : "dark";
      await settings.getByLabel("Color scheme").selectOption(next);
      expect((await change).postDataJSON()).toEqual({ appearance: next });
      await expect(page.locator("html")).toHaveAttribute("data-appearance", next);
      await page.goBack();
      await expect(page.getByRole("heading", { name: "Render", exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Choose a video to render" })).toHaveAttribute("href", "#video");
      await page.goForward();
      await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
      await rail.getByRole("link", { name: "Home" }).click();
      await expect(banner.getByRole("link", { name: "Continue Hello, motion", exact: true })).toHaveClass(/\bprimary\b/);
    } finally {
      await project.close();
    }
  });

  test(`reviews frame comments in ${appearance} appearance without reloading the preview`, async ({ page }) => {
    const project = await fixture(page);
    try {
      await page.getByText("Studio options", { exact: true }).press("Enter");
      await page.getByLabel("Appearance").selectOption({ label: appearance });
      await expect(page.locator("html")).toHaveAttribute("data-appearance", appearance.toLowerCase());
      await page.getByRole("link", { name: "Open video Hello, motion" }).click();
      const iframe = page.locator('iframe[title="Video preview"]');
      await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
      const originalPreview = await iframe.elementHandle();
      const reloads: string[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/commands/studio-preview") reloads.push(request.url());
      });
      await page.getByRole("tab", { name: "Comments" }).click();
      const comments = page.getByRole("region", { name: "Comments" });
      const timeline = page.getByRole("region", { name: "Timeline", exact: true });
      await expect(comments.getByText("No comments yet")).toBeVisible();
      const add = comments.getByRole("button", { name: "Add comment" });
      const frame = page.getByRole("textbox", { name: "Frame", exact: true });
      await frame.fill("3");
      await frame.press("Enter");
      await add.press("Enter");
      await expect(comments.getByRole("spinbutton", { name: "Start frame" })).toHaveValue("3");
      const comment = comments.getByRole("textbox", { name: "Comment" });
      const save = comments.getByRole("button", { name: "Save comment" });
      await comment.fill("   ");
      await save.press("Enter");
      await expect(comments.getByRole("alert")).toHaveText("Enter a comment.");
      await comment.fill("Keep the title visible");
      await comments.getByRole("spinbutton", { name: "End frame" }).fill("8");
      const pipelineRefresh = page.waitForRequest("**/api/commands/studio-video-status");
      await save.press("Enter");
      await pipelineRefresh;
      await expect(comments.getByText("Keep the title visible")).toBeVisible();
      await expect(timeline.getByRole("button", { name: "1 comment at frame 3 (1 open, 0 resolved)", exact: true })).toBeVisible();

      await add.press("Enter");
      await comment.fill("Review the ending");
      await save.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Save comment" });
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
      expect((await new AxeBuilder({ page }).withTags(wcag).exclude('iframe[title="Video preview"]').analyze()).violations).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(save).toBeFocused();
      await expect(comments.getByText("Review the ending", { exact: true })).toHaveCount(0);

      const catalog = async (command: string, input: object) => {
        const { stdout } = await promisify(execFile)(
          process.execPath, [cli, command, "--input-json", JSON.stringify(input), "--json"],
          { cwd: project.directory },
        );
        return JSON.parse(stdout);
      };
      expect((await catalog("comments", { videoSlug: "example" })).comments).toHaveLength(1);
      await save.press("Enter");
      await dialog.getByRole("button", { name: "Confirm save" }).press("Enter");
      await expect(dialog).toBeHidden();
      await expect(comments.getByText("Review the ending", { exact: true })).toBeVisible();

      const history = await catalog("comments", { videoSlug: "example" });
      expect(history.comments).toHaveLength(2);
      await catalog("comments-resolve", {
        videoSlug: "example", id: history.comments[0].id,
        note: "Held the title longer.", expectedRevision: history.revision,
      });
      await expect(comments.getByText("Resolved", { exact: true })).toBeVisible();
      await expect(comments.getByText("Held the title longer.")).toBeVisible();
      const pinnedRange = comments.getByRole("button", { name: "Frames 3–8" });
      await expect(pinnedRange).toBeEnabled();
      await frame.fill("0");
      await frame.press("Enter");
      await pinnedRange.press("Enter");
      await expect(frame).toHaveValue("3");
      await frame.fill("0");
      await frame.press("Enter");
      await timeline.getByRole("button", { name: "2 comments at frame 3 (1 open, 1 resolved)", exact: true }).press("Enter");
      await expect(frame).toHaveValue("3");
      expect((await new AxeBuilder({ page }).withTags(wcag).exclude('iframe[title="Video preview"]').analyze()).violations).toEqual([]);
      expect(reloads).toEqual([]);
      expect(await originalPreview.evaluate((element) => element.isConnected)).toBe(true);
    } finally {
      await project.close();
    }
  });

  test(`audits the empty project in ${appearance} appearance`, async ({ page }) => {
    await page.addInitScript((appearance) => {
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (prompt: string) => {
          if (appearance === "Light") throw new Error("Clipboard unavailable");
          sessionStorage.setItem("copied-prompt", prompt);
        },
      } });
    }, appearance);
    const project = await fixture(page, true);
    const expectAppearanceApplied = async () => {
      await expect(page.locator("html")).toHaveAttribute("data-appearance", appearance.toLowerCase());
      const canvas = await page.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor);
      await expect(page.getByRole("button", { name: "Ask the agent or run a command…" }))
        .toHaveCSS("background-color", canvas);
    };
    try {
      await page.getByText("Studio options", { exact: true }).press("Enter");
      await page.getByLabel("Appearance").selectOption({ label: appearance });
      await expectAppearanceApplied();
      await expect(page.getByRole("heading", { name: "No videos yet" })).toBeVisible();
      expect((await new AxeBuilder({ page }).withTags(wcag).analyze()).violations).toEqual([]);
      await expect(page.getByRole("main").getByRole("button", { name: "Copy prompt", exact: true })).toHaveClass(/\bprimary\b/);
      await expect(page.locator(".primary:visible")).toHaveCount(1);
      const copy = page.getByRole("button", { name: "Copy prompt", exact: true });
      await copy.focus();
      await expect(copy).toBeFocused();
      await copy.press("Enter");
      await expect(page.getByText(appearance === "Dark" ? "Prompt copied." : "Could not copy the prompt.")).toBeVisible();
      if (appearance === "Dark") {
        expect(await page.evaluate(() => sessionStorage.getItem("copied-prompt"))).toContain("Create the first video");
      }
      await page.getByRole("navigation", { name: "Studio" }).getByRole("link", { name: "Video" }).click();
      await expect(page.getByRole("heading", { name: "No videos yet" })).toBeVisible();
      await expect(page.getByRole("main").getByRole("button", { name: "Copy prompt", exact: true })).toBeVisible();
      await expect(page.locator(".primary:visible")).toHaveCount(1);
      await page.route("**/api/commands/studio-project", (route) => route.fulfill({ status: 503 }));
      await page.reload();
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      await expect(retry).toHaveClass(/\bprimary\b/);
      await expect(retry).toHaveCount(1);
      await expectAppearanceApplied();
      expect((await new AxeBuilder({ page }).withTags(wcag).analyze()).violations).toEqual([]);
    } finally {
      await project.close();
    }
  });
}

for (const terminal of [
  { status: 401, label: "Expired", message: "Studio session expired. Run pnpm dev again to reopen it." },
  { status: 403, label: "Disconnected", message: "Live updates disconnected. Reload Studio to reconnect." },
]) {
  test(`announces watch transitions and a recoverable project error before ${terminal.label}`, async ({ page }) => {
    await page.addInitScript(() => {
      const fetch = window.fetch.bind(window);
      let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
      let status = 200;
      window.fetch = (input, init) => {
        if (input !== "/api/events?voice=1") return fetch(input, init);
        performance.mark(`watch-response-${status}`);
        return Promise.resolve(new Response(
          status === 200 ? new ReadableStream({ start: (controller) => { stream = controller; } }) : null,
          { status },
        ));
      };
      window.addEventListener("fixture-watch", (event) => {
        const detail: number | string = (event as CustomEvent).detail;
        if (typeof detail === "number") {
          status = detail;
          stream?.close();
          stream = undefined;
        } else {
          stream?.enqueue(new TextEncoder().encode(detail));
        }
      });
    });
    const project = await fixture(page);
    const emit = (detail: number | string) => page.evaluate((detail) => {
      window.dispatchEvent(new CustomEvent("fixture-watch", { detail }));
    }, detail);
    const responses = (status: number) => page.evaluate((status) =>
      performance.getEntriesByName(`watch-response-${status}`).length, status);
    try {
      const stack = page.getByRole("region", { name: "Studio notifications" });
      const main = page.getByRole("main");
      await expect(page.locator(".budget-gauge")).not.toContainText("Loading budget…");
      await expect(main.getByRole("status", { name: "Pipeline status" })).toHaveText("Loaded status for 1 of 1 videos.");
      const bounds = await main.boundingBox();
      const status = page.getByTestId("studio-status-announcements");
      const alert = page.getByTestId("studio-alert-announcements");
      await expect(status).toBeEmpty();
      await expect(alert).toBeEmpty();
      await status.or(alert).evaluateAll((regions) => {
        for (const region of regions) {
          new MutationObserver((records) => {
            for (const record of records) {
              for (const node of record.addedNodes) performance.mark(node.textContent ?? "");
            }
          }).observe(region, { childList: true });
        }
      });
      const change = "event: change\ndata: {}\n\n";
      await expect.poll(() => responses(200)).toBe(1);
      await emit(change + change);
      await expect(status).toBeEmpty();
      await emit(503);
      await expect(status).toHaveText("Reconnecting to project changes…");
      await expect.poll(() => responses(503)).toBeGreaterThanOrEqual(2);
      expect(await main.boundingBox()).toEqual(bounds);

      const message = `Could not refresh ${"project/path/".repeat(12)}`;
      const projectRead = "**/api/commands/studio-project";
      let readFailure = message;
      await page.route(projectRead, (route) => route.fulfill({ status: 503, json: { message: readFailure } }));
      const failBackgroundRead = async () => {
        const response = page.waitForResponse((response) =>
          new URL(response.url()).pathname === "/api/commands/studio-project" && response.status() === 503);
        await emit(change);
        await (await response).finished();
      };
      await emit(200);
      await expect.poll(() => responses(200)).toBe(2);
      await emit(change + change);
      await expect(status).toHaveText("Reconnected to project changes.");
      await expect(alert).toHaveText(message);
      expect(await main.boundingBox()).toEqual(bounds);
      expect(await page.evaluate(() => [
        performance.getEntriesByName("Reconnecting to project changes…").length,
        performance.getEntriesByName("Reconnected to project changes.").length,
      ])).toEqual([1, 1]);
      await expect(page.getByText("Connection: Connected", { exact: true })).toBeVisible();

      const retry = stack.getByRole("button", { name: "Retry", exact: true });
      const dismiss = stack.getByRole("button", { name: "Dismiss project notification" });
      await retry.focus();
      await page.keyboard.press("Tab");
      await expect(dismiss).toBeFocused();
      await failBackgroundRead();
      await expect(alert).toHaveText(message);
      await dismiss.press("Enter");
      await expect(alert).toBeEmpty();
      await expect(page.getByText("Studio options", { exact: true })).toBeFocused();
      await failBackgroundRead();
      await expect(alert).toBeEmpty();
      readFailure = `Still unavailable. ${message}`;
      await failBackgroundRead();
      await expect(alert).toHaveText(readFailure);
      expect(await page.evaluate((message) => performance.getEntriesByName(message).length, message)).toBe(1);
      await emit(terminal.status);
      await expect(alert).toContainText(terminal.message);
      await expect(status).toBeEmpty();
      await expect(page.getByText(`Connection: ${terminal.label}`, { exact: true })).toBeVisible();

      for (const zoom of [1, 2]) {
        await page.setViewportSize({ width: 320 * zoom, height: 900 });
        await page.locator("html").evaluate((root, zoom) => { root.style.zoom = String(zoom); }, zoom);
        await retry.focus();
        await expect(retry).toBeFocused();
        await expect(retry).toBeInViewport({ ratio: 1 });
        await expect(retry).toHaveCSS("outline-style", "solid");
        const box = await stack.boundingBox();
        expect((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThanOrEqual(320 * zoom);
      }
      await retry.press("Enter");
      await expect.poll(() => page.evaluate((message) =>
        performance.getEntriesByName(message).length, readFailure)).toBe(2);
      await page.unroute(projectRead);
      await retry.press("Enter");
      await expect(alert).toHaveText(terminal.message);
      expect(await page.evaluate((message) => performance.getEntriesByName(message).length, terminal.message)).toBe(1);
      await expect(retry).toHaveCount(0);
      await expect(page.getByText("Studio options", { exact: true })).toBeFocused();
    } finally {
      await project.close();
    }
  });
}

test("steps, seeks and restores the current frame across theme and scene changes", async ({ page }) => {
  const project = await fixture(page);
  try {
    const previewResponse = page.waitForResponse("**/api/commands/studio-preview");
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    const transport = page.getByRole("region", { name: "Preview transport" });
    const frame = page.getByRole("textbox", { name: "Frame" });
    const timecode = transport.locator("summary");
    const preview = page.frameLocator('iframe[title="Video preview"]');
    expect((await previewResponse).ok()).toBe(true);
    await expect(preview.getByText("First cut")).toBeVisible();
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
    await expect(timecode).toHaveText("00:00.00 / 00:05.00");
    const controls = [
      ["Shuttle backward", "J"],
      ["Previous frame", "Left arrow"],
      ["Play", "Space"],
      ["Next frame", "Right arrow"],
      ["Shuttle forward", "L"],
    ] as const;
    for (const [name, key] of controls) {
      const button = transport.getByRole("button", { name, exact: true });
      await button.hover();
      await expect(transport.getByRole("tooltip")).toHaveText(`${name} (${key})`);
      await expect(button).toHaveAccessibleDescription(`${name} (${key})`);
    }
    await page.mouse.move(0, 0);
    await transport.focus();
    for (const [name, key] of controls) {
      const button = transport.getByRole("button", { name, exact: true });
      await page.keyboard.press("Tab");
      await expect(button).toBeFocused();
      await expect(button).toHaveCSS("outline-style", "solid");
      await expect(transport.getByRole("tooltip")).toHaveText(`${name} (${key})`);
      await page.keyboard.press("Escape");
      await expect(transport.getByRole("tooltip")).toBeHidden();
      await expect(button).toBeFocused();
    }
    await transport.getByRole("button", { name: "Play", exact: true }).press("Enter");
    const pause = transport.getByRole("button", { name: "Pause", exact: true });
    await expect(pause).toBeFocused();
    await expect(transport.getByRole("tooltip")).toHaveText("Pause (Space or K)");
    await pause.press("Space");
    await expect(transport.getByRole("button", { name: "Play", exact: true })).toBeFocused();
    await frame.fill("0");
    await frame.press("Enter");
    await transport.focus();
    await page.keyboard.press("ArrowRight");
    await expect(frame).toHaveValue("1");
    await page.keyboard.press("ArrowLeft");
    await expect(frame).toHaveValue("0");
    await page.keyboard.press("Space");
    await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeEnabled();
    await page.keyboard.press("Space");
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();

    await frame.fill("0");
    await frame.press("Enter");
    const scrubber = transport.getByRole("slider", { name: "Scrub" });
    await scrubber.press("ArrowRight");
    await expect(frame).toHaveValue("1");
    await scrubber.press("ArrowLeft");
    await expect(frame).toHaveValue("0");
    await frame.fill("bad");
    await frame.press("Enter");
    await expect(frame).toHaveAttribute("aria-invalid", "true");
    await frame.press("Escape");
    await expect(frame).toHaveValue("0");
    await frame.fill("35");
    await frame.press("Enter");
    await expect(frame).toHaveValue("35");
    await timecode.press("Space");
    const time = page.getByRole("textbox", { name: "Time" });
    await time.fill("bad");
    await time.press("Enter");
    await expect(time).toHaveAttribute("aria-invalid", "true");
    await time.press("Escape");
    await expect(time).toHaveValue("1.17");
    await time.fill("1.37");
    await time.press("Enter");
    await expect(frame).toHaveValue("41");
    await expect(timecode).toHaveText("00:01.11 / 00:05.00");
    await timecode.press("Enter");
    await expect(time).toBeHidden();
    await transport.focus();
    await page.keyboard.press("l");
    await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeEnabled();
    await page.keyboard.press("k");
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
    await page.keyboard.press("j");
    await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeEnabled();
    await page.keyboard.press("k");
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
    await frame.fill("41");
    await frame.press("Enter");
    await transport.focus();

    const theme = JSON.parse(await readFile(project.tokens, "utf8"));
    theme.color.background.$value.hex = "#ff0000";
    theme.color.background.$value.components = [1, 0, 0];
    const budgetRefresh = page.waitForRequest("**/api/commands/studio-budget");
    await writeFile(project.tokens, JSON.stringify(theme));
    await budgetRefresh;
    await expect(preview.getByTestId("preview-scene")).toHaveCSS("background-color", "rgb(255, 0, 0)");
    await expect(frame).toHaveValue("41");
    await expect(transport).toBeFocused();

    await writeFile(project.scene, intro("Updated cut"));
    await expect(preview.getByText("Updated cut")).toBeVisible();
    await expect(frame).toHaveValue("41");

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => { document.body.style.zoom = "200%"; });
    for (const width of [1440, 320]) {
      if (width === 320) {
        await page.evaluate(() => { document.body.style.zoom = ""; });
        await page.setViewportSize({ width, height: 900 });
      }
      for (const [name] of controls) {
        const button = transport.getByRole("button", { name, exact: true });
        await button.focus();
        await expect(button).toBeInViewport({ ratio: 1 });
        await expect(button).toHaveCSS("outline-style", "solid");
        await expect(transport.getByRole("tooltip")).toBeInViewport({ ratio: 1 });
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    await expect(page.getByRole("button", { name: "Play", exact: true })).toHaveCSS("transition-duration", "0s");
  } finally {
    await project.close();
  }
});

test("keeps scene requests inside the preview origin and ignores foreign messages", async ({ page }) => {
  const project = await fixture(page);
  try {
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    const iframe = page.locator('iframe[title="Video preview"]');
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-same-origin");
    const appearance = page.getByLabel("Appearance");
    const frame = page.getByRole("textbox", { name: "Frame" });
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();

    await page.evaluate(() => {
      window.postMessage({ type: "frame", frame: 99 }, window.location.origin);
    });
    await expect(frame).toHaveValue("0");
    const child = await iframe.elementHandle().then((element) => element.contentFrame());
    if (!child) throw new Error("Preview iframe is missing");
    const foreign = new URL("/unauthorized-preview-request", page.url()).href;
    let requests = 0;
    await page.route(foreign, (route) => {
      requests++;
      return route.fulfill({ status: 200, body: "outside the preview" });
    });
    const fetched = await child.evaluate(async (url) => {
      try {
        await fetch(url);
        return true;
      } catch {
        return false;
      }
    }, foreign);
    expect(fetched).toBe(false);
    expect(requests).toBe(0);

    const blocked = await child.evaluate((url) => {
      const popup = window.open(url, "_blank");
      try {
        if (window.top) window.top.location.href = url;
        return { popup: popup === null, top: false };
      } catch (error) {
        return { popup: popup === null, top: error instanceof DOMException && error.name === "SecurityError" };
      }
    }, foreign);
    expect(blocked).toEqual({ popup: true, top: true });

    const frameSourceViolation = page.evaluate((url) => new Promise<string>((resolve) => {
      document.addEventListener("securitypolicyviolation", (event) => {
        if (event.effectiveDirective === "frame-src") resolve(event.effectiveDirective);
      });
      const element = document.querySelector<HTMLIFrameElement>('iframe[title="Video preview"]');
      if (!element) throw new Error("Missing preview iframe");
      element.src = url;
    }), foreign);
    expect(await frameSourceViolation).toBe("frame-src");
    expect(requests).toBe(0);
    await page.getByText("Studio options", { exact: true }).press("Enter");
    await expect(appearance).toBeEnabled();
  } finally {
    await project.close();
  }
});

const pngHash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

// Browser screenshots and Remotion use different PNG encoders on some platforms.
function pixelHash(page: Page, png: Buffer) {
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not decode PNG pixels.");
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data))).join(",");
  }, png.toString("base64"));
}

const physicsDimensions = { width: 320, height: 180 };

async function physicsFixture(page: Page) {
  const fixtureProject = await fixture(page);
  try {
    const { directory: project, scene } = fixtureProject;
    const videoFile = join(project, "videos/example/video.json");
    const scriptFile = join(project, "videos/example/script.json");
    const video = JSON.parse(await readFile(videoFile, "utf8"));
    const script = JSON.parse(await readFile(scriptFile, "utf8"));
    const { width, height } = physicsDimensions;
    await writeFile(videoFile, JSON.stringify({ ...video, format: { width, height }, fps: 30, musicBeds: [] }));
    await writeFile(scriptFile, JSON.stringify({ ...script, scenes: [{
      ...script.scenes[0], narration: "", targetDurationSeconds: 5,
    }] }));
    await writeFile(scene, `import { AbsoluteFill, useCurrentFrame } from "remotion";
import { useBakedTransform, usePhysicsBake } from "motion-design-studio/runtime";
export default function Scene() {
const frame = useCurrentFrame();
const { position } = useBakedTransform(usePhysicsBake(), 0);
return <AbsoluteFill data-testid="baked-physics" data-frame={frame} data-height={position[1]} style={{ backgroundColor: "#203040" }}>
  <div style={{ position: "absolute", width: 24, height: 24, left: 80, top: Math.round(120 - position[1] * 24), backgroundColor: "#99cc22" }} />
</AbsoluteFill>;
}
`);
    const physics = join(project, "videos/example/physics");
    await mkdir(physics, { recursive: true });
    const simulation = join(physics, "world.mjs");
    const world = (height: number) => `export default () => ({ gravity: [0, -0.5, 0], bodies: [
      { type: "dynamic", position: [0, ${height}, 0], collider: { type: "sphere", radius: 0.25 } }
    ] });`;
    await writeFile(simulation, world(4));
    await writeFile(join(physics, "main.json"), JSON.stringify({
      source: "world.mjs", seed: 1, fps: 30, stepsPerFrame: 2, frameCount: 150,
    }));
    const bake = (...options: string[]) => promisify(execFile)(
      process.execPath, [cli, "bake", "example", "--json", ...options], { cwd: project },
    );
    const { revision } = JSON.parse((await bake()).stdout);
    return { ...fixtureProject, simulation, world, bake, revision };
  } catch (error) {
    await fixtureProject.close();
    throw error;
  }
}

test("matches baked physics PNGs in the preview iframe and short renders", async () => {
  const executable = await ensureBrowser({ logLevel: "error" });
  if (!("path" in executable)) throw new Error("Remotion Chromium is unavailable.");
  const browserExecutable = executable.path;
  const browser = await chromium.launch({ executablePath: browserExecutable });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  try {
    const fixtureProject = await physicsFixture(page);
    try {
      const { directory: project } = fixtureProject;
      const { width, height } = physicsDimensions;
      const { videos } = await prepareVideoCompositions({ projectDirectory: project });
      expect(videos).toHaveLength(1);
      const runtime = fileURLToPath(new URL("../dist/runtime.mjs", import.meta.url));
      const work = join(project, ".physics-test");
      await mkdir(work);
      const serveUrl = await composeVideoRenderer(runtime).prepareBundle(project, videos[0], work);
      const composition = await selectComposition({ serveUrl, id: "example", browserExecutable });
      const frames = [0, 60, 120];
      async function render(concurrency: number) {
        const pngs = new Map<number, Buffer>();
        await renderFrames({
          composition, serveUrl, browserExecutable, frames, concurrency, imageFormat: "png", logLevel: "error",
          outputDir: null, inputProps: {}, onStart() {}, onFrameUpdate() {},
          onFrameBuffer(png, frame) { pngs.set(frame, png); },
        });
        return pngs;
      }
      const serial = await render(1);
      const parallel = await render(2);
      for (const frame of frames) {
        expect(pngHash(parallel.get(frame)!)).toBe(pngHash(serial.get(frame)!));
      }
      expect(pngHash(serial.get(0)!)).not.toBe(pngHash(serial.get(120)!));
      console.log(`Physics render frame 120 SHA-256 ${pngHash(serial.get(120)!)}`);

      await page.getByRole("link", { name: "Open video Hello, motion" }).click();
      const iframe = page.locator('iframe[title="Video preview"]');
      await iframe.evaluate((element, dimensions) => {
        // Align the fixture to physical pixels before comparing Chromium screenshots.
        Object.assign(element.style, {
          position: "fixed", top: "0", left: "0", margin: "0", border: "0",
          width: `${dimensions.width}px`, height: `${dimensions.height}px`,
        });
      }, { width, height });
      const preview = page.frameLocator('iframe[title="Video preview"]').getByTestId("baked-physics");
      const transportFrame = page.getByRole("textbox", { name: "Frame" });
      for (const frame of [120, 0, 60, 120]) {
        await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
        await transportFrame.fill(String(frame));
        await transportFrame.press("Enter");
        await expect(preview).toHaveAttribute("data-frame", String(frame));
        expect(await preview.boundingBox()).toEqual({ x: 0, y: 0, width, height });
        expect(await pixelHash(page, await preview.screenshot())).toBe(await pixelHash(page, serial.get(frame)!));
      }

    } finally {
      await fixtureProject.close();
    }
  } finally {
    await browser.close();
  }
});


test("reloads a refreshed physics bake at the current preview frame", async ({ page }) => {
  const project = await physicsFixture(page);
  try {
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    const preview = page.frameLocator('iframe[title="Video preview"]').getByTestId("baked-physics");
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
    const frame = page.getByRole("textbox", { name: "Frame" });
    await frame.fill("120");
    await frame.press("Enter");
    await expect(preview).toHaveAttribute("data-frame", "120");

    await writeFile(project.simulation, project.world(2));
    await expect(page.getByText(/physics bake is stale/i)).toBeVisible();
    await project.bake("--expected-revision", project.revision);
    await expect(preview).toHaveAttribute("data-frame", "120");
    await expect(preview).toHaveAttribute("data-height", /^-2\./);
  } finally {
    await project.close();
  }
});

function sceneSummary(page: Page, script: Locator, name: string) {
  // Playwright's role selector does not map the native summary control to a button.
  return script.locator("summary", { has: page.getByRole("heading", { name, level: 3, exact: true }) });
}

for (const appearance of ["Dark", "Light"]) {
  test(`reviews and saves the Studio script in ${appearance}`, async ({ page }) => {
    const project = await fixture(page);
    try {
      await page.getByText("Studio options", { exact: true }).press("Enter");
      await page.getByLabel("Appearance").selectOption({ label: appearance });
      await page.getByRole("link", { name: "Open video Hello, motion" }).click();
      await page.getByRole("tab", { name: "Script" }).click();
      const script = page.getByRole("region", { name: "Script", exact: true });
      const opening = script.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "intro", level: 3, exact: true }) });
      const ending = script.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "product-shot", level: 3, exact: true }) });
      await expect(opening).toHaveAttribute("aria-current", "true");
      await expect(sceneSummary(page, opening, "intro")).toHaveAccessibleName("intro Under playhead");
      await expect(sceneSummary(page, ending, "product-shot")).toHaveAccessibleName("product-shot");
      await expect(opening.getByRole("textbox", { name: "Narration" })).toBeVisible();
      await expect(ending.getByRole("textbox", { name: "Narration" })).toBeHidden();
      const frame = page.getByRole("textbox", { name: "Frame" });
      await expect(frame).toBeEnabled();
      await frame.fill("9999");
      await frame.press("Enter");
      await expect(ending).toHaveAttribute("aria-current", "true");
      await expect(sceneSummary(page, ending, "product-shot")).toHaveAccessibleName("product-shot Under playhead");
      await expect(ending.getByRole("textbox", { name: "Narration" })).toBeVisible();
      await expect(opening.getByRole("textbox", { name: "Narration" })).toBeHidden();
      await sceneSummary(page, opening, "intro").press("Enter");
      const narration = opening.getByRole("textbox", { name: "Narration" });
      await narration.fill('New <narration> "line"');
      await narration.press("Tab");
      await expect(opening.getByRole("textbox", { name: "Intent" })).toBeFocused();
      const save = opening.getByRole("button", { name: "Save scene" });
      await page.keyboard.press("Tab");
      await expect(save).toBeFocused();
      const before = await readFile(project.script, "utf8");
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Replace script" });
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
      expect((await new AxeBuilder({ page }).withTags(wcag).analyze()).violations).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(save).toBeFocused();
      expect(await readFile(project.script, "utf8")).toBe(before);
      await page.keyboard.press("Enter");
      await dialog.getByRole("button", { name: "Replace script" }).click();
      await expect(opening.getByRole("status")).toHaveText("Script saved.");
      expect(await readFile(project.script, "utf8")).toBe(
        before.replace('"narration": ""', `"narration": ${JSON.stringify('New <narration> "line"')}`),
      );
      await expect(narration).toHaveValue('New <narration> "line"');
      expect((await new AxeBuilder({ page }).withTags(wcag).exclude('iframe[title="Video preview"]').analyze()).violations).toEqual([]);
      await page.setViewportSize({ width: 320, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    } finally {
      await project.close();
    }
  });
}

test("keeps the focused Script editor open as playback advances", async ({ page }) => {
  const project = await fixture(page);
  try {
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    const scriptTab = page.getByRole("tab", { name: "Script" });
    await scriptTab.click();
    const script = page.getByRole("tabpanel", { name: "Script" });
    const opening = script.getByRole("textbox", { name: "Narration for intro" });
    const ending = script.getByRole("textbox", { name: "Narration for product-shot" });
    await expect(opening).toBeVisible();
    await expect(ending).toBeHidden();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await opening.fill("Editing during playback");
    await expect(ending).toBeVisible();
    await expect(opening).toBeFocused();
    await opening.evaluate((editor) => {
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
      try {
        editor.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      } finally {
        Reflect.deleteProperty(document, "hasFocus");
      }
    });
    await expect(opening).toBeVisible();
    await expect(opening).toHaveValue("Editing during playback");
    const summary = sceneSummary(page, script, "intro");
    await opening.press("Shift+Tab");
    await expect(summary).toBeFocused();
    await expect(opening).toBeVisible();

    await opening.focus();
    const scene = script.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: "intro", level: 3, exact: true }),
    });
    await scene.click({ position: { x: 5, y: 2 } });
    await expect(scene).toBeFocused();
    await expect(opening).toBeVisible();

    await scriptTab.focus();
    await expect(opening).toBeHidden();
    await expect(scriptTab).toBeFocused();
    await sceneSummary(page, script, "intro").press("Enter");
    await expect(opening).toHaveValue("Editing during playback");
  } finally {
    await project.close();
  }
});

test("restores focus when a Script scene disappears only if its editor had focus", async ({ page }) => {
  const project = await fixture(page, false, async (root) => {
    const videoPath = join(root, "videos/example/video.json");
    const video = JSON.parse(await readFile(videoPath, "utf8"));
    await writeFile(videoPath, JSON.stringify({ ...video, musicBeds: [] }));
  });
  try {
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    const scriptTab = page.getByRole("tab", { name: "Script" });
    await scriptTab.click();
    const script = page.getByRole("tabpanel", { name: "Script" });
    await expect(script.getByText("product-shot", { exact: true })).toBeVisible();
    const details = page.getByRole("tab", { name: "Details" });
    await details.click();

    const original = await readFile(project.script, "utf8");
    const saved = JSON.parse(original);
    saved.scenes.pop();
    saved.scenes[0].intent = "Reloaded intent";
    await writeFile(project.script, JSON.stringify(saved));

    await expect(page.getByLabel("Intent for intro", { exact: true }))
      .toHaveValue("Reloaded intent");
    await expect(details).toBeFocused();
    await scriptTab.click();
    await expect(script.getByText("product-shot", { exact: true })).toHaveCount(0);
    await expect(scriptTab).toBeFocused();

    await writeFile(project.script, original);
    const ending = sceneSummary(page, script, "product-shot");
    await ending.click();
    const narration = script.getByRole("textbox", { name: "Narration for product-shot" });
    await narration.focus();
    await expect(narration).toBeFocused();
    await writeFile(project.script, JSON.stringify(saved));
    await expect(narration).toHaveCount(0);
    await expect(script.getByRole("heading", { name: "Script", exact: true })).toBeFocused();
  } finally {
    await project.close();
  }
});

test("undoes a Studio comment from the command palette with accessible confirmation", async ({ page }) => {
  const project = await fixture(page);
  try {
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    await page.getByRole("tab", { name: "Comments" }).click();
    const comments = page.getByRole("region", { name: "Comments" });
    await comments.getByRole("button", { name: "Add comment" }).click();
    await comments.getByRole("textbox", { name: "Comment" }).fill("Review this frame");
    await comments.getByRole("button", { name: "Save comment" }).click();
    await expect(comments.getByRole("button", { name: "Undo last edit" })).toBeVisible();
    const paletteButton = page.getByRole("button", { name: "Ask the agent or run a command…" });
    await paletteButton.focus();
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    const search = palette.getByRole("searchbox", { name: "Search commands" });
    await expect(search).toBeFocused();
    await search.fill("missing");
    await expect(palette.getByRole("status")).toHaveText("No matching commands.");
    await palette.getByRole("button", { name: "Clear search" }).click();
    await expect(search).toBeFocused();
    await search.fill("undo");
    expect((await new AxeBuilder({ page }).withTags(wcag).exclude('iframe[title="Video preview"]').analyze()).violations).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(paletteButton).toBeFocused();
    await paletteButton.press("Meta+k");
    await expect(search).toBeFocused();
    await page.keyboard.press("Escape");
    await paletteButton.click();
    await expect(search).toHaveValue("");
    await palette.getByRole("button", { name: "Undo last edit" }).click();
    const undo = page.getByRole("dialog", { name: "Undo last edit" });
    await expect(undo.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expect(undo).toContainText("Remove videos/example/comments.json at revision");
    expect((await new AxeBuilder({ page }).withTags(wcag).exclude('iframe[title="Video preview"]').analyze()).violations).toEqual([]);
    await undo.getByRole("button", { name: "Confirm undo" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Undid the last edit" })).toContainText("comments.json");
    await expect(comments.getByText("No comments yet")).toBeVisible();
  } finally {
    await project.close();
  }
});

test("keeps a startup project error and Retry after dismissing its toast", async ({ page }) => {
  const project = await fixture(page);
  try {
    const projectRead = "**/api/commands/studio-project";
    const message = "Project unavailable";
    await page.route(projectRead, (route) => route.fulfill({ status: 503, json: { message } }));
    await page.reload();

    const main = page.getByRole("main");
    const error = main.getByRole("heading", { name: "Could not load the project" });
    const retry = page.getByRole("banner").getByRole("button", { name: "Retry", exact: true });
    const stack = page.getByRole("region", { name: "Studio notifications" });
    await expect(stack.getByText(message, { exact: true })).toBeVisible();
    await stack.getByRole("button", { name: "Dismiss project notification" }).click();
    await expect(stack.getByText(message, { exact: true })).toHaveCount(0);
    await expect(error).toBeVisible();
    await expect(retry).toBeVisible();
    await retry.click();
    await expect(stack.getByText(message, { exact: true })).toBeVisible();

    await page.unroute(projectRead);
    await retry.click();
    await expect(main.getByRole("heading", { name: "Videos", exact: true })).toBeVisible();
    await expect(error).toHaveCount(0);
  } finally {
    await project.close();
  }
});

test("announces mocked Undo conflict and success without moving focus", async ({ page }) => {
  await page.clock.install();
  const project = await fixture(page);
  try {
    const path = "videos/example/comments.json";
    let conflict = true;
    await page.route("**/api/commands/studio-undo-state", (route) => route.fulfill({ json: { id: 1, path } }));
    await page.route("**/api/commands/studio-undo", (route) => conflict
      ? route.fulfill({ status: 409, json: { message: "The document changed on disk." } })
      : route.fulfill({ json: { path } }));
    const trigger = page.getByRole("button", { name: "Ask the agent or run a command…" });
    const status = page.getByTestId("studio-status-announcements");
    const alert = page.getByTestId("studio-alert-announcements");
    await trigger.press("ControlOrMeta+z");
    await expect(alert).toHaveText("The document changed on disk.");
    await expect(status).toBeEmpty();
    await expect(trigger).toBeFocused();
    await page.clock.fastForward(10_000);
    await expect(alert).toHaveText("The document changed on disk.");
    conflict = false;
    await trigger.press("ControlOrMeta+z");
    const success = `Undid the last edit to ${path}.`;
    const stack = page.getByRole("region", { name: "Studio notifications" });
    await expect(status).toHaveText(success);
    await expect(alert).toBeEmpty();
    await expect(trigger).toBeFocused();
    await expect(stack.getByText(success, { exact: true })).toBeVisible();
    await stack.getByRole("button", { name: "Dismiss undo notification" }).focus();
    await page.clock.fastForward(10_000);
    await expect(status).toBeEmpty();
    await expect(stack.getByText(success, { exact: true })).toHaveCount(0);
    await expect(page.getByText("Studio options", { exact: true })).toBeFocused();
  } finally {
    await project.close();
  }
});

test("Studio undo shortcut preserves the script draft and refuses an external revision", async ({ page }) => {
  const project = await fixture(page);
  try {
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    await page.getByRole("tab", { name: "Script" }).click();
    const scene = page.getByRole("region", { name: "Script", exact: true })
      .getByRole("listitem").filter({ has: page.getByRole("heading", { name: "intro", level: 3, exact: true }) });
    const narration = scene.getByRole("textbox", { name: "Narration" });
    await narration.fill("New narration");
    await scene.getByRole("button", { name: "Save scene" }).click();
    const replace = page.getByRole("dialog", { name: "Replace script" });
    await replace.getByRole("button", { name: "Replace script" }).click();
    await expect(scene.getByRole("button", { name: "Undo last edit" })).toBeVisible();
    const undo = page.getByRole("dialog", { name: "Undo last edit" });
    await narration.press("End");
    await narration.pressSequentially("!");
    await expect(narration).toHaveValue("New narration!");
    await narration.press("ControlOrMeta+z");
    await expect(narration).toHaveValue("New narration");
    await narration.fill("Unsaved draft");
    await page.getByRole("button", { name: "Ask the agent or run a command…" }).press("ControlOrMeta+z");
    await expect(undo.getByRole("button", { name: "Cancel" })).toBeFocused();
    const external = (await readFile(project.script, "utf8")).replace("New narration", "External narration");
    await writeFile(project.script, external);
    await undo.getByRole("button", { name: "Confirm undo" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "script.json changed" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Review latest version" })).toBeVisible();
    await page.getByRole("link", { name: "Review latest version" }).press("Enter");
    await expect(page.getByRole("link", { name: "Review latest version" })).toHaveCount(0);
    await expect(page.getByRole("main")).toBeFocused();
    await expect(narration).toHaveValue("Unsaved draft");
    expect(await readFile(project.script, "utf8")).toBe(external);
  } finally {
    await project.close();
  }
});

test("keeps a Studio script draft and preserves external edits to untouched fields", async ({ page }) => {
  const project = await fixture(page);
  try {
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    await page.getByRole("tab", { name: "Script" }).click();
    const script = page.getByRole("region", { name: "Script", exact: true });
    const scene = script.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: "intro", level: 3, exact: true }),
    });
    const narration = scene.getByRole("textbox", { name: "Narration for intro" });
    const intent = scene.getByRole("textbox", { name: "Intent for intro" });
    await narration.fill("My draft");
    const summary = sceneSummary(page, scene, "intro");
    await summary.press("Space");
    await expect(narration).toBeHidden();
    await summary.press("Space");
    await expect(narration).toHaveValue("My draft");
    const frame = page.getByRole("textbox", { name: "Frame", exact: true });
    await frame.fill("3");
    await frame.press("Enter");
    await narration.focus();
    const original = await readFile(project.script, "utf8");
    await writeFile(project.script, "{");
    await expect(script.getByRole("alert")).toContainText("Could not read the saved script");
    await expect(narration).toHaveValue("My draft");

    const external = original.replace("Introduce the example project.", "External intent");
    await writeFile(project.script, external);
    await expect(intent).toHaveValue("External intent");
    await expect(page.getByRole("tab", { name: "Script" })).toHaveAttribute("aria-selected", "true");
    await expect(frame).toHaveValue("3");
    await expect(narration).toBeFocused();
    const save = scene.getByRole("button", { name: "Save scene" });
    await expect(save).toBeDisabled();
    await expect(scene.getByRole("alert")).toContainText("This scene changed on disk");
    await scene.getByText("Review the latest script").click();
    await scene.getByRole("button", { name: "Keep draft against this version" }).click();
    await save.click();
    await page.getByRole("dialog", { name: "Replace script" })
      .getByRole("button", { name: "Replace script" }).click();
    await expect(scene.getByRole("status")).toHaveText("Script saved.");
    await expect(narration).toHaveValue("My draft");
    await expect(intent).toHaveValue("External intent");
    expect(await readFile(project.script, "utf8")).toBe(
      external.replace('"narration": ""', '"narration": "My draft"'),
    );
  } finally {
    await project.close();
  }
});

for (const change of ["changed on disk", "removed"]) {
  test(`opens a collapsed Script draft when its scene is ${change}`, async ({ page }) => {
    const project = await fixture(page);
    try {
      await page.getByRole("link", { name: "Open video Hello, motion" }).click();
      await page.getByRole("tab", { name: "Script" }).click();
      const script = page.getByRole("tabpanel", { name: "Script" });
      const summary = sceneSummary(page, script, "product-shot");
      const narration = script.getByRole("textbox", { name: "Narration for product-shot" });
      await summary.press("Space");
      await narration.fill("My ending draft");
      await summary.press("Space");
      await expect(narration).toBeHidden();

      const saved = JSON.parse(await readFile(project.script, "utf8"));
      if (change === "removed") saved.scenes.pop();
      else saved.scenes[1].intent = "External intent";
      await writeFile(project.script, JSON.stringify(saved));

      const message = change === "removed" ? "This scene was removed" : "This scene changed on disk";
      const alert = script.getByRole("alert").filter({ hasText: message });
      await expect(alert).toBeVisible();
      await expect(narration).toHaveValue("My ending draft");
      await summary.press("Space");
      await expect(alert).toBeVisible();
      await expect(narration).toBeVisible();
      await script.getByRole("button", { name: "Discard draft" }).click();
      await expect(alert).toHaveCount(0);
    } finally {
      await project.close();
    }
  });
}

test("keeps a second Studio scene draft saveable after saving the first", async ({ page }) => {
  const project = await fixture(page);
  try {
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    await page.getByRole("tab", { name: "Script" }).click();
    const script = page.getByRole("region", { name: "Script", exact: true });
    const first = script.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: "intro", level: 3, exact: true }),
    });
    const second = script.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: "product-shot", level: 3, exact: true }),
    });
    await first.getByRole("textbox", { name: "Narration for intro" }).fill("First draft");
    await sceneSummary(page, second, "product-shot").click();
    const narration = second.getByRole("textbox", { name: "Narration for product-shot" });
    await narration.fill("Second draft");

    const save = async (scene: typeof first) => {
      await scene.getByRole("button", { name: "Save scene" }).click();
      await page.getByRole("dialog", { name: "Replace script" })
        .getByRole("button", { name: "Replace script" }).click();
      await expect(scene.getByRole("status")).toHaveText("Script saved.");
    };
    await save(first);
    await expect(narration).toHaveValue("Second draft");
    await expect(second.getByRole("alert")).toHaveCount(0);
    await expect(second.getByRole("button", { name: "Save scene" })).toBeEnabled();
    await save(second);
    const saved = JSON.parse(await readFile(project.script, "utf8"));
    expect(saved.scenes.map(({ narration }: { narration: string }) => narration)).toEqual([
      "First draft", "Second draft",
    ]);
  } finally {
    await project.close();
  }
});

test("shows the narration lane loading, error and empty states for the saved script", async ({ page }) => {
  const project = await fixture(page);
  const failRead = Promise.withResolvers<void>();
  const scriptRead = "**/api/commands/studio-script";
  try {
    await page.route(scriptRead, async (route) => {
      await failRead.promise;
      await route.fulfill({ status: 503, json: { error: "Script temporarily unavailable" } });
    }, { times: 1 });
    await page.getByRole("link", { name: "Open video Hello, motion" }).click();
    const timeline = page.getByRole("region", { name: "Timeline", exact: true });
    const narration = timeline.getByRole("group", { name: "Narration" });
    await expect(narration.getByRole("status")).toHaveText("Loading narration status…");
    await expect(narration.getByText("No narration clips")).toHaveCount(0);
    await expect(timeline.getByRole("group", { name: "Scenes" }).getByRole("button", { name: /intro/ })).toBeEnabled();

    failRead.resolve();
    await expect(narration.getByRole("status")).toHaveText(/Could not read narration status/);
    await expect(narration.getByText("No narration clips")).toHaveCount(0);
    await page.getByRole("tab", { name: "Script" }).click();
    await page.getByRole("button", { name: "Reload script" }).click();
    await expect(narration.getByText("No narration clips")).toBeVisible();
    await expect(narration.getByRole("status")).toHaveCount(0);
  } finally {
    failRead.resolve();
    await project.close();
  }
});

for (const endingStartsStale of [false, true]) {
  const endingStatus = endingStartsStale ? "stale" : "fresh";
  test(`saves and undoes a script edit while the other scene stays ${endingStatus}`, async ({ page }) => {
    const project = await fixture(page, false, async (root) => {
      const scriptPath = join(root, "videos/example/script.json");
      const videoPath = join(root, "videos/example/video.json");
      const video = JSON.parse(await readFile(videoPath, "utf8"));
      // The fake narration shortens the video past the start of the second music bed.
      await writeFile(videoPath, JSON.stringify({ ...video, musicBeds: [] }));
      const configuration = join(await realpath(dirname(root)), "config");
      const script = JSON.parse(await readFile(scriptPath, "utf8"));
      script.scenes[0].narration = "Original";
      script.scenes[1].narration = "Recorded ending";
      await writeFile(scriptPath, JSON.stringify(script));
      const manifest = join(root, "motion.json");
      const motion = JSON.parse(await readFile(manifest, "utf8"));
      await writeFile(manifest, JSON.stringify({ ...motion, budget: { usdMicros: 1000 } }));
      const provider = new FakeSpeechSynthesizer();
      await composeSpending(root, configuration).grant.execute(1000);
      await composeVoice(provider).run({ videoSlug: "example", maxCost: 100 }, {
        project: root, configuration,
      });
      if (endingStartsStale) {
        script.scenes[1].narration = "Already edited ending";
        await writeFile(scriptPath, JSON.stringify(script, null, 2) + "\n");
      }
    });
    try {
      const original = await readFile(project.script, "utf8");
      const scriptReads: string[] = [];
      page.on("request", (request) => {
        if (request.url().endsWith("/api/commands/studio-script")) scriptReads.push(request.url());
      });
      await page.getByRole("link", { name: "Open video Hello, motion" }).click();
      const narrationLane = page.getByRole("region", { name: "Timeline", exact: true }).getByRole("group", { name: "Narration" });
      const staleIntro = narrationLane.getByRole("figure", { name: /^intro, Frames .* Stale$/ });
      const staleProductShot = narrationLane.getByRole("figure", { name: /^product-shot, Frames .* Stale$/ });
      const introWaveform = narrationLane.getByRole("img", { name: "Waveform for intro", exact: true });
      await expect(staleProductShot).toBeVisible({ visible: endingStartsStale });
      await expect(introWaveform).toBeVisible();
      await page.getByRole("tab", { name: "Script" }).click();
      const scene = page.getByRole("region", { name: "Script", exact: true }).getByRole("listitem").filter({
        has: page.getByRole("heading", { name: "intro", level: 3, exact: true }),
      });
      const narration = scene.getByRole("textbox", { name: "Narration for intro" });
      await expect(narration).toHaveValue("Original");
      const badge = scene.getByText("Narration clip: Stale");
      const ending = page.getByRole("region", { name: "Script", exact: true })
        .getByRole("listitem").filter({ has: page.getByRole("heading", { name: "product-shot", level: 3, exact: true }) });
      const staleEnding = ending.getByText("Narration clip: Stale");
      await expect(badge).toHaveCount(0);
      await expect(staleEnding).toBeVisible({ visible: endingStartsStale });
      expect(scriptReads).toHaveLength(1);
      await narration.fill("Revised");
      await expect(staleIntro).toHaveCount(0);
      await expect(introWaveform).toBeVisible();
      await scene.getByRole("button", { name: "Save scene" }).click();
      await page.getByRole("dialog", { name: "Replace script" })
        .getByRole("button", { name: "Replace script" }).click();
      await expect(badge).toBeVisible();
      await expect(staleIntro).toBeVisible();
      await expect(staleIntro.getByText("Frames 0–89", { exact: true })).toBeVisible();
      await expect(introWaveform).toHaveCount(0);
      if (endingStartsStale) {
        await expect(staleProductShot).toBeVisible();
      } else {
        await expect(staleProductShot).toHaveCount(0);
        await expect(narrationLane.getByRole("img", { name: "Waveform for product-shot" })).toBeVisible();
      }

      await scene.getByRole("button", { name: "Undo last edit" }).click();
      await page.getByRole("dialog", { name: "Undo last edit" })
        .getByRole("button", { name: "Confirm undo" }).click();
      await expect(narration).toHaveValue("Original");
      await expect(badge).toHaveCount(0);
      await expect(staleEnding).toBeVisible({ visible: endingStartsStale });
      await expect(staleIntro).toHaveCount(0);
      await expect(introWaveform).toBeVisible();
      await expect(staleProductShot).toBeVisible({ visible: endingStartsStale });
      expect(await readFile(project.script, "utf8")).toBe(original);
      await page.getByRole("tab", { name: "Details" }).click();
      const external = JSON.parse(original);
      external.scenes[0].narration = "Edited outside Studio";
      await writeFile(project.script, JSON.stringify(external));
      await expect(staleIntro).toBeVisible();
    } finally {
      await project.close();
    }
  });
}

test("retains Studio script drafts when the video becomes unavailable or the user navigates away", async ({ page }) => {
  const project = await fixture(page);
  try {
    const video = page.getByRole("link", { name: "Open video Hello, motion" });
    await video.click();
    await page.getByRole("tab", { name: "Script" }).click();
    const script = page.getByRole("region", { name: "Script", exact: true });
    const narration = script.getByRole("textbox", { name: "Narration for intro" });
    await narration.fill("Unsaved text");
    const videoPath = join(project.directory, "videos/example/video.json");
    const original = await readFile(videoPath, "utf8");
    await writeFile(videoPath, "{}");
    await expect(page.getByText("videos/example/video.json")).toBeVisible();
    await expect(narration).toHaveValue("Unsaved text");

    await page.getByRole("navigation", { name: "Studio" }).getByRole("link", { name: "Home" }).click();
    await writeFile(videoPath, original);
    await video.click();
    await expect(page.getByRole("tab", { name: "Agent" })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Script" }).click();
    await expect(narration).toHaveValue("Unsaved text");
    const scene = script.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: "intro", level: 3, exact: true }),
    });
    await scene.getByRole("button", { name: "Discard draft" }).click();
    await expect(narration).toHaveValue("");
  } finally {
    await project.close();
  }
});

test("agent panel confirms a fake session, shows its changes and passes axe", async ({ page }) => {
  let agentStreams = 0;
  let budgetReads = 0;
  let paidAttempts = 0;
  await page.addInitScript(() => {
    const fetch = window.fetch;
    const change = "event: change\ndata: {}\n\n";
    let first = true;
    window.fetch = (input, init) => {
      if (input !== "/api/events?voice=1") return fetch(input, init);
      if (first) { first = false; return Promise.resolve(new Response(change)); }
      return Promise.resolve(new Response(new ReadableStream({
        start: (stream) => stream.enqueue(new TextEncoder().encode(`${change}${change}event: comments\ndata: {}\n\n`)),
      })));
    };
  });
  page.on("request", (request) => {
    if (new URL(request.url()).search === "?agent=1") agentStreams++;
    if (new URL(request.url()).pathname === "/api/commands/studio-budget") budgetReads++;
    if (new URL(request.url()).pathname === "/api/commands/voice" && !request.postDataJSON()?.estimateOnly) paidAttempts++;
  });
  const restoreNode = await isolateStudioNode();
  try {
    const project = await fixture(page, false, async (root) => {
      const configuration = join(await realpath(dirname(root)), "config");
      await mkdir(configuration, { mode: 0o700 });
      const executable = join(configuration, "codex-acp");
      await copyFile(new URL("../test/fixtures/fake-studio-agent.mjs", import.meta.url), executable);
      await chmod(executable, 0o700);
      await writeFile(join(configuration, "agent.json"), JSON.stringify({ adapter: "codex", executable }), { mode: 0o600 });
      await writeFile(join(root, "agent-mode.txt"), "studio-thread");
      await writeFile(join(root, "tracked.txt"), "Original\n");
      const git = (args: string[]) => promisify(execFile)("/usr/bin/git", args, { cwd: root });
      await git(["init"]);
      await git(["add", "tracked.txt"]);
      await git(["-c", "user.name=Studio Test", "-c", "user.email=studio@test.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "Original"]);
    });
    try {
      await page.getByRole("link", { name: "Open video Hello, motion" }).click();
      const panel = page.getByRole("region", { name: "Agent", exact: true });
      await panel.getByLabel("Agent request").fill("Review this video's edits.");
      await expect(page.getByRole("banner").getByRole("status", { name: "Agent", exact: true })).toHaveText("Ready");
      await expect(page.getByRole("region", { name: "Studio notifications" })
        .getByText("Reconnecting to project changes…", { exact: true })).toBeHidden();
      await expect.poll(() => budgetReads).toBe(2);
      await page.getByRole("tab", { name: "Details" }).click();
      await expect(panel).toBeHidden();
      await page.getByRole("tab", { name: "Agent" }).click();
      await expect(panel.getByLabel("Agent request")).toHaveValue("Review this video's edits.");
      await panel.getByRole("button", { name: "Review launch" }).press("Enter");
      await expect(panel.getByRole("heading", { name: "Confirm agent launch" })).toBeFocused();
      expect((await new AxeBuilder({ page }).withTags(wcag).include(".agent-panel").analyze()).violations).toEqual([]);

      await panel.getByRole("button", { name: "Start agent" }).press("Enter");
      const log = panel.getByRole("log", { name: "Agent conversation" });
      await expect(log.getByRole("listitem")).toHaveCount(3);
      await expect(log.getByRole("listitem").nth(0)).toContainText("Review this video's edits.");
      await expect(log.getByRole("listitem").nth(1)).toContainText("<b>Agent output</b>");
      await expect(log.locator("b")).toHaveCount(0);
      await expect(log.getByRole("listitem").nth(2)).toContainText("Tool · edit · Completed");
      await expect(log).not.toContainText(/foreign reply|hidden payload|untrusted challenge/);
      await expect(log.getByRole("heading", { name: "Voice approval" })).toHaveCount(0);
      expect(paidAttempts).toBe(0);

      const followUp = panel.getByRole("textbox", { name: "Follow-up message" });
      const send = async (text: string) => {
        await followUp.fill(text);
        await panel.getByRole("button", { name: "Send message" }).press("Enter");
      };
      await send("Review the edit");
      const pending = log.getByRole("listitem").filter({ hasText: "Awaiting decision" });
      const permissionHeading = pending.getByRole("heading", { name: "Agent permission" });
      await expect(permissionHeading).toBeFocused();
      await expect(pending).toContainText("tracked.txt");
      for (const appearance of ["Dark", "Light"]) {
        await page.getByText("Studio options", { exact: true }).press("Enter");
        await page.getByLabel("Appearance").selectOption({ label: appearance });
        await expect(page.locator("html")).toHaveAttribute("data-appearance", appearance.toLowerCase());
        await page.getByText("Studio options", { exact: true }).press("Enter");
        expect((await new AxeBuilder({ page }).withTags(wcag).include(".agent-panel").analyze()).violations).toEqual([]);
      }
      await permissionHeading.focus();
      await page.keyboard.press("Tab");
      await expect(pending.getByRole("button", { name: "Deny" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(pending.getByRole("button", { name: "Allow once" })).toBeFocused();
      await page.keyboard.press("Enter");
      const approved = log.getByRole("listitem").filter({ hasText: "Approved" });
      await expect(approved.getByRole("heading", { name: "Agent permission" })).toBeFocused();
      await expect(approved.getByRole("button")).toHaveCount(0);
      await expect(log.getByText("Permission accepted.", { exact: true })).toBeVisible();

      const dispatched = Promise.withResolvers<void>();
      const releaseMessage = Promise.withResolvers<void>();
      await page.route("**/api/commands/agent-message", async (route) => {
        dispatched.resolve();
        await releaseMessage.promise;
        await route.continue();
      }, { times: 1 });
      await send("Review while I read the script");
      await dispatched.promise;
      const scriptTab = page.getByRole("tab", { name: "Script" });
      await scriptTab.click();
      releaseMessage.resolve();
      await expect(page.getByRole("complementary", { name: "Inspector" }).getByText("Agent permission requested.")).toHaveText("Agent permission requested.");
      await expect(scriptTab).toBeFocused();
      await expect(panel).toBeHidden();
      await page.getByRole("tab", { name: "Agent" }).click();
      await pending.getByRole("button", { name: "Deny" }).press("Enter");
      await expect(log.getByText("Permission denied.", { exact: true })).toBeVisible();
      await expect(log.getByText("Denied", { exact: true })).toBeVisible();

      await page.getByRole("tab", { name: "Script" }).click();
      await expect(panel).toBeHidden();
      await page.getByRole("tab", { name: "Agent" }).click();
      await expect(log.getByText(/<b>Agent output<\/b>/)).toBeVisible();
      await send("Leave this permission unanswered");
      await expect(pending).toBeVisible();
      await panel.getByRole("button", { name: "Stop agent" }).click();
      await expect(log.getByText("Expired", { exact: true })).toBeVisible();
      await expect(panel.getByRole("heading", { name: "Project changes" })).toBeVisible();
      const file = log.locator("summary").filter({ hasText: "tracked.txt" });
      await file.press("Enter");
      await expect(panel.getByText("+Changed by fake agent", { exact: false })).toBeVisible();
      await expect(log.getByText("Untracked files", { exact: true })).toBeVisible();
      await expect(log.getByText("untracked.txt", { exact: true })).toBeVisible();
      await expect(log.getByText("Studio cannot reliably attribute changes to this agent session.")).toBeVisible();
      for (const zoom of [1, 2]) {
        await page.setViewportSize({ width: 320 * zoom, height: 900 });
        await page.locator("html").evaluate((root, zoom) => { root.style.zoom = String(zoom); }, zoom);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320 * zoom);
        await expect(file).toBeVisible();
      }
      await expect.poll(() => budgetReads).toBe(3);
      expect(agentStreams).toBe(1);
      expect((await new AxeBuilder({ page }).withTags(wcag).include(".agent-panel").analyze()).violations).toEqual([]);
    } finally {
      await project.close();
    }
  } finally {
    await restoreNode();
  }
});
