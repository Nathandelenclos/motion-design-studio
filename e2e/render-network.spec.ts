import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect, test } from "@playwright/test";
import { createExampleMusic } from "../src/music/index.js";
import { RemotionVideoRenderer } from "../src/render/infrastructure/remotion-video-renderer.js";

const video = {
	id: "test",
	title: "Render network",
	format: { width: 64, height: 64 },
	fps: 24,
	codec: "h264" as const,
	durationInFrames: 1,
	scenes: [{ id: "scene", from: 0, durationInFrames: 1 }],
};

test("renders local assets and fails a render that fetches another origin", async () => {
	const browser = await chromium.launchServer({ headless: true });
	const executable = browser.process().spawnfile;
	await browser.close();
	let connections = 0;
	const audio = createExampleMusic().audio;
	const external = createServer((_request, response) => {
		response.writeHead(200, { "content-type": "audio/wav" }).end(audio);
	}).listen(0, "127.0.0.1");
	external.on("connection", () => connections++);
	await once(external, "listening");
	const origin = `http://127.0.0.1:${(external.address() as AddressInfo).port}`;
	const project = await mkdtemp(join(tmpdir(), "mds-render-network-"));
	try {
		for (const path of ["assets/fonts", "library", "theme", "videos/test/scenes"]) {
			await mkdir(join(project, path), { recursive: true });
		}
		await symlink(fileURLToPath(new URL("../node_modules", import.meta.url)), join(project, "node_modules"), "junction");
		const font = await readFile(new URL("../test/fixtures/render-letter-a.ttf.base64", import.meta.url), "utf8");
		await writeFile(join(project, "assets/fonts/fixture.ttf"), Buffer.from(font, "base64"));
		await writeFile(join(project, "assets/title.txt"), "local title");
		await writeFile(join(project, "library/label.txt"), "local label");
		await writeFile(join(project, "library/tone.wav"), audio);
		await writeFile(join(project, "theme/tokens.json"), "{}");
		const runtime = join(project, "runtime.jsx");
		await writeFile(runtime, `
import { Composition, registerRoot } from "remotion";
export function registerVideoCompositions([video], Video) {
  registerRoot(() => <Composition id={video.id} component={Video} defaultProps={{video}}
    width={64} height={64} fps={24} durationInFrames={1} />);
}`);
		const renderer = new RemotionVideoRenderer(async () => [], runtime, executable);
		const scene = join(project, "videos/test/scenes/scene.tsx");
		const check = () => renderer.check({ projectDirectory: project, video, midpoints: [{ sceneId: "scene", frame: 0 }] });
		await writeFile(scene, `
import { useEffect, useState } from "react";
import { Html5Audio, useDelayRender, staticFile } from "remotion";
export default function Scene() {
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const [handle] = useState(() => delayRender("load local files"));
  useEffect(() => {
    Promise.all([
      fetch(staticFile("assets/title.txt")).then((response) => response.text()),
      fetch(staticFile("library/label.txt")).then((response) => response.text()),
      new FontFace("Fixture", "url(" + staticFile("assets/fonts/fixture.ttf") + ")").load(),
    ]).then(([title, label]) => {
      if (title !== "local title" || label !== "local label") throw Error("Missing local files");
      continueRender(handle);
    }).catch(cancelRender);
  }, []);
  return <div>A<Html5Audio src={staticFile("library/tone.wav")} /></div>;
}`);
		await expect(renderer.render({ projectDirectory: project, video })).resolves.toMatchObject({
			path: "videos/test/out/test.mp4",
		});
		const checkResult = await check();
		expect(checkResult.stills).toHaveLength(1);
		const checkDirectory = checkResult.contactSheet.split("/").at(-2);
		await test.step("serve a local off-thread video through the frame proxy", async () => {
			await copyFile(join(project, "videos/test/out/test.mp4"), join(project, "assets/local.mp4"));
			await writeFile(scene, `
import { OffthreadVideo, staticFile } from "remotion";
export default function Scene() {
  return <OffthreadVideo src={staticFile("assets/local.mp4")} muted />;
}`);
			await expect(renderer.render({ projectDirectory: project, video })).resolves.toMatchObject({
				path: "videos/test/out/test-2.mp4",
			});
		});
		const authority = new URL(origin).host;
		await test.step("keep the refused image URL out of stderr", async () => {
			const url = JSON.stringify(`${origin}/private-image?token=image-secret#image-fragment`);
			await writeFile(scene, `
import { useDelayRender } from "remotion";
import { useState } from "react";
export default function Scene() {
  const { delayRender, continueRender } = useDelayRender();
  const [handle] = useState(() => delayRender("load image"));
  return <img src={${url}} onError={() => continueRender(handle)} />;
}`);
			let stderr = "";
			const write = process.stderr.write;
			type WriteCallback = (error?: Error | null) => void;
			process.stderr.write = (chunk: string | Uint8Array, encoding?: BufferEncoding | WriteCallback, callback?: WriteCallback) => {
				stderr += String(chunk);
				return typeof encoding === "function"
					? write.call(process.stderr, chunk, undefined, encoding)
					: write.call(process.stderr, chunk, encoding, callback);
			};
			try {
				await expect(renderer.render({ projectDirectory: project, video })).rejects.toMatchObject({
					message: `Render network request blocked for ${origin}.`,
				});
				await expect(check()).rejects.toMatchObject({
					message: `Render network request blocked for ${origin}.`,
				});
			} finally {
				process.stderr.write = write;
			}
			expect(stderr.includes("/private-image")).toBe(false);
			expect(stderr.includes("image-secret")).toBe(false);
			expect(stderr.includes("image-fragment")).toBe(false);
		});
		await test.step("refuse a media download before Node connects", async () => {
			await writeFile(scene, `
import { Html5Audio } from "remotion";
export default function Scene() {
  return <Html5Audio src={${JSON.stringify(`${origin}/remote.wav?token=audio-secret`)}} />;
}`);
			await expect(renderer.render({ projectDirectory: project, video })).rejects.toMatchObject({
				message: `Render network request blocked for ${origin}.`,
			});
			await expect(check()).rejects.toMatchObject({
				message: `Render network request blocked for ${origin}.`,
			});
			expect(connections).toBe(0);
		});
		for (const protocol of ["http", "https", "ws", "wss"]) {
			const url = JSON.stringify(`${protocol}://${authority}/private?token=hidden`);
			const attempt = protocol.startsWith("ws")
				? `new WebSocket(${url}).addEventListener("error", () => continueRender(handle));`
				: `fetch(${url}, { mode: "no-cors" }).catch(() => undefined).finally(() => continueRender(handle));`;
			await writeFile(scene, `
import { useEffect, useState } from "react";
import { useDelayRender } from "remotion";
export default function Scene() {
  const { delayRender, continueRender } = useDelayRender();
  const [handle] = useState(() => delayRender("try external request"));
  useEffect(() => {
    ${attempt}
  }, []);
  return <div>A</div>;
}`);
			const error = await renderer.render({ projectDirectory: project, video }).catch((failure: unknown) => failure);
			expect(error, protocol).toMatchObject({
				message: expect.stringMatching(/^Render network request blocked for /),
			});
			expect(String(error), protocol).toContain(authority);
			expect(String(error), protocol).not.toContain("/private");
			expect(String(error), protocol).not.toContain("token=hidden");
		}
		expect(connections).toBe(0);
		expect((await readdir(join(project, "videos/test/out"))).sort()).toEqual([checkDirectory, "test-2.mp4", "test.mp4"]);
	} finally {
		await rm(project, { recursive: true, force: true });
		await new Promise<void>((resolve) => external.close(() => resolve()));
	}
});
