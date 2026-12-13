import { once } from "node:events";
import { createServer, get, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { openRenderNetwork } from "./render-network.js";

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
		server.close(() => resolve());
	})));
});

async function serve(onRequest = vi.fn(), onConnection = vi.fn()) {
	const server = createServer((request, response) => {
		onRequest(request.url);
		response.end("local file");
	}).listen(0, "127.0.0.1");
	server.on("connection", onConnection);
	servers.push(server);
	await once(server, "listening");
	return (server.address() as AddressInfo).port;
}

async function throughProxy(proxy: string, url: string) {
	return new Promise<number | undefined>((resolve, reject) => {
		get(proxy, { path: url, agent: false }, (response) => {
			response.on("end", () => resolve(response.statusCode));
			response.on("error", reject);
			response.resume();
		}).on("error", reject);
	});
}

it("serves the bundle while denying browser requests to another loopback origin", async () => {
	const bundle = vi.fn();
	const bundleConnections = vi.fn();
	const other = vi.fn();
	const bundlePort = await serve(bundle, bundleConnections);
	const otherPort = await serve(other);
	const block = vi.fn();
	const network = await openRenderNetwork(bundlePort, block);
	try {
		expect(await throughProxy(network.proxy, `http://localhost:${bundlePort}/public/library/clip.wav`)).toBe(200);
		expect(bundle).toHaveBeenCalledWith("/public/library/clip.wav");
		expect(await throughProxy(network.proxy, `http://localhost:${bundlePort}/index.html`)).toBe(200);
		expect(bundle).toHaveBeenCalledWith("/index.html");
		expect(bundleConnections).toHaveBeenCalledOnce();
		expect(await throughProxy(network.proxy, `http://127.0.0.1:${otherPort}/private?token=hidden`)).toBe(403);
		expect(network.error?.message).toBe(`Render network request blocked for http://127.0.0.1:${otherPort}.`);
		expect(other).not.toHaveBeenCalled();
		expect(block).toHaveBeenCalledOnce();
	} finally {
		await network.close();
	}
});

it("rejects remote sources passed to Remotion's frame proxy and media downloader", async () => {
	const bundle = vi.fn();
	const bundlePort = await serve(bundle);
	const origin = `http://localhost:${bundlePort}`;
	const network = await openRenderNetwork(bundlePort, vi.fn());
	try {
		expect(() => network.checkMedia(`${origin}/public/assets/clip.wav`)).not.toThrow();
		const source = "https://example.test/clip.wav?token=hidden";
		expect(await throughProxy(network.proxy, `${origin}/proxy?src=${encodeURIComponent(source)}&time=0`)).toBe(403);
		expect(bundle).not.toHaveBeenCalled();
		expect(() => network.checkMedia(source)).toThrow("Render network request blocked for https://example.test.");
	} finally {
		await network.close();
	}
});
