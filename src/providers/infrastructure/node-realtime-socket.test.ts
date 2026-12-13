import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import process from "node:process";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);

it("uses native handshake headers, refuses redirects, and exits when a loopback peer ignores close", async () => {
	const canary = randomUUID();
	const peers = new Set<Socket>();
	const requests: { url?: string; authorization?: string }[] = [];
	const server = createServer();
	server.on("upgrade", (request, socket) => {
		const peer = socket as Socket;
		peers.add(peer);
		peer.on("close", () => peers.delete(peer));
		requests.push({
			url: request.url,
			authorization: request.headers.authorization,
		});
		if (request.url === "/redirect") {
			peer.end(
				"HTTP/1.1 302 Found\r\nLocation: /echo\r\nContent-Length: 0\r\n\r\n",
			);
			return;
		}
		const accept = createHash("sha1")
			.update(
				`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
			)
			.digest("base64");
		peer.write(
			`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
		);
		peer.on("data", () => undefined);
	});
	const url = new URL("./node-realtime-socket.ts", import.meta.url);
	try {
		await new Promise<void>((complete) =>
			server.listen(0, "127.0.0.1", complete),
		);
		const address = server.address();
		if (!address || typeof address === "string")
			throw new Error("Loopback address unavailable.");
		const origin = `ws://127.0.0.1:${address.port}`;
		const code = `
			import { NodeRealtimeSocket } from ${JSON.stringify(url.href)};
			for (const path of ["/redirect", "/echo"]) {
				const socket = new NodeRealtimeSocket(process.argv[1] + path, { headers: { Authorization: process.env.MDS_SYNTHETIC_KEY } });
				const event = await new Promise(resolve => {
					for (const type of ["error", "open", "close"]) {
						socket.addEventListener(type, () => resolve(type), { once: true });
					}
				});
				socket.close();
				console.log(event);
			}
		`;
		const { stdout } = await run(
			process.env.MDS_REALTIME_TEST_NODE ?? process.execPath,
			["--experimental-strip-types", "--input-type=module", "-e", code, origin],
			{
				env: { ...process.env, MDS_SYNTHETIC_KEY: `Bearer ${canary}` },
				timeout: 3000,
			},
		);
		expect(stdout.trim().split("\n")).toEqual(["error", "open"]);
		expect(requests).toEqual([
			{ url: "/redirect", authorization: `Bearer ${canary}` },
			{ url: "/echo", authorization: `Bearer ${canary}` },
		]);
	} finally {
		for (const peer of peers) peer.destroy();
		await new Promise<void>((complete) => server.close(() => complete()));
	}
});
