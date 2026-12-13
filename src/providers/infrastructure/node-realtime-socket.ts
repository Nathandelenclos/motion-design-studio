import { Worker } from "node:worker_threads";

const CLOSE_GRACE_MS = 250;

// Keep the native socket in a worker so a peer that ignores close cannot hold the CLI open.
const socketWorker = `
import { parentPort, workerData } from "node:worker_threads";
try {
	const socket = new WebSocket(workerData.url, { headers: workerData.headers });
	for (const type of ["open", "error", "close"]) {
		socket.addEventListener(type, () => {
			parentPort.postMessage({ type });
			if (type === "close") parentPort.close();
		});
	}
	socket.addEventListener("message", ({ data }) => parentPort.postMessage({ type: "message", data }));
	parentPort.on("message", ({ type, data }) => {
		try {
			if (type === "close") socket.close();
			else if (type === "send") socket.send(data);
		} catch {
			parentPort.postMessage({ type: "error" });
		}
	});
} catch {
	parentPort.postMessage({ type: "error" });
	parentPort.close();
}
`;

export class NodeRealtimeSocket extends EventTarget {
	readonly #worker: Worker;
	#state: WebSocket["readyState"] = 0;
	#termination?: ReturnType<typeof setTimeout>;

	constructor(url: string, options: { headers: Record<string, string> }) {
		super();
		this.#worker = new Worker(
			new URL(`data:text/javascript,${encodeURIComponent(socketWorker)}`),
			{
				execArgv: [],
				workerData: { url, headers: options.headers },
			},
		);
		this.#worker.on("message", ({ type, data }) => {
			if (type === "close") {
				this.#closed();
				return;
			}
			if (this.#state >= 2) return;
			if (type === "open") this.#state = 1;
			this.dispatchEvent(
				type === "message" ? new MessageEvent(type, { data }) : new Event(type),
			);
		});
		this.#worker.on("error", () => this.dispatchEvent(new Event("error")));
		this.#worker.once("exit", () => this.#closed());
	}

	get readyState(): WebSocket["readyState"] {
		return this.#state;
	}

	send(data: string): void {
		if (this.#state !== 1) throw new Error("The provider socket is closed.");
		this.#worker.postMessage({ type: "send", data });
	}

	close(): void {
		if (this.#state >= 2) return;
		this.#state = 2;
		this.#termination = setTimeout(() => {
			void this.#worker.terminate();
		}, CLOSE_GRACE_MS);
		this.#worker.postMessage({ type: "close" });
	}

	#closed(): void {
		clearTimeout(this.#termination);
		if (this.#state === 3) return;
		this.#state = 3;
		this.dispatchEvent(new Event("close"));
	}
}
