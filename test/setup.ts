import { vi } from "vitest";

vi.stubGlobal("fetch", () => {
	throw new Error("Inject a synthetic fetch in provider tests.");
});
vi.stubGlobal("WebSocket", function () {
	throw new Error("Inject a synthetic WebSocket in provider tests.");
});

vi.mock("node:worker_threads", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:worker_threads")>()),
	Worker: class {
		constructor() {
			throw new Error("Inject a synthetic WebSocket worker in provider tests.");
		}
	},
}));
