import { composeRenderWorker } from "./compose.js";

try {
	await composeRenderWorker();
	process.exit(0);
} catch {
	process.exit(1);
}
