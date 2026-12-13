import { once } from "node:events";
import { Agent, createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { pipeline } from "node:stream";
import { RenderError } from "../application/ports/video-renderer.js";

export class RenderNetworkError extends RenderError {
	constructor(origin: string | undefined) {
		super("forbidden", `Render network request blocked for ${origin ?? "an unknown origin"}.`);
	}
}

const loopback = "127.0.0.1";

async function listen(server: Server) {
	server.listen(0, loopback);
	await once(server, "listening");
	return (server.address() as AddressInfo).port;
}

function close(server: Server) {
	return new Promise<void>((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()));
		server.closeAllConnections();
	});
}

export async function renderBundlePort() {
	const server = createServer();
	const port = await listen(server);
	await close(server);
	return port;
}

export async function openRenderNetwork(bundlePort: number, onBlock: () => void) {
	const bundleOrigin = `http://localhost:${bundlePort}`;
	const agent = new Agent({ keepAlive: true });
	let blocked: RenderNetworkError | undefined;
	const block = (origin: string | undefined) => {
		if (!blocked) {
			blocked = new RenderNetworkError(origin);
			onBlock();
		}
		return blocked;
	};
	const checkMedia = (source: string) => {
		const url = URL.parse(source);
		if (url?.protocol === "data:") return;
		if (url?.protocol !== "http:" || url.origin !== bundleOrigin || !url.pathname.startsWith("/public/")) {
			throw block(url?.origin);
		}
	};
	const server = createServer((incoming, response) => {
		const url = URL.parse(incoming.url ?? "");
		try {
			if (url?.origin !== bundleOrigin || !["GET", "HEAD"].includes(incoming.method ?? "")) {
				throw block(url?.origin);
			}
			if (url.pathname.startsWith("/proxy")) {
				checkMedia(url.searchParams.get("src") ?? "");
				const time = url.searchParams.get("time");
				if (url.pathname !== "/proxy" || !time || !Number.isFinite(Number(time)) ||
					!url.searchParams.get("toneMapped")) {
					response.writeHead(400).end();
					return;
				}
			}
		} catch {
			response.writeHead(403).end();
			return;
		}
		const upstream = request({
			hostname: loopback,
			port: bundlePort,
			path: url.pathname + url.search,
			method: incoming.method,
			headers: incoming.headers.range ? { range: incoming.headers.range } : {},
			agent,
		}, (asset) => {
			const headers = { ...asset.headers };
			delete headers.connection;
			delete headers["keep-alive"];
			response.writeHead(asset.statusCode ?? 502, headers);
			pipeline(asset, response, () => undefined);
		});
		upstream.on("error", () => {
			if (response.headersSent) response.destroy();
			else response.writeHead(502).end();
		});
		response.on("close", () => {
			if (!response.writableFinished) upstream.destroy();
		});
		upstream.end();
	});
	server.on("connect", (incoming, socket) => {
		// CONNECT exposes an authority, with no scheme, path or query.
		block(URL.parse(`https://${incoming.url}`)?.host);
		socket.destroy();
	});
	server.on("upgrade", (incoming, socket) => {
		block(URL.parse(incoming.url ?? "")?.origin);
		socket.destroy();
	});
	const port = await listen(server);
	const proxy = `http://${loopback}:${port}`;
	return {
		proxy,
		get error() { return blocked; },
		checkMedia,
		async close() {
			try {
				await close(server);
			} finally {
				agent.destroy();
			}
		},
		flags: {
			"no-proxy-server": false,
			"proxy-server": proxy,
			"proxy-bypass-list": "<-loopback>",
			"dns-prefetch-disable": true,
			"host-resolver-rules": `MAP * ~NOTFOUND, EXCLUDE ${loopback}`,
			"disable-quic": true,
			"force-webrtc-ip-handling-policy": "disable_non_proxied_udp",
		},
	};
}
