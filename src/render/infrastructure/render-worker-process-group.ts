import childProcess, { type ChildProcess, type SpawnOptions } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { constants } from "node:os";

export function keepRenderProcessesInWorkerGroup(signal?: AbortSignal) {
	const { spawn } = childProcess;
	const { kill } = process;
	const detached = new Map<number, ChildProcess>();
	const pending = new Set<Promise<void>>();
	let draining = false;

	childProcess.spawn = ((...args: [command: string, args?: readonly string[] | SpawnOptions, options?: SpawnOptions]) => {
		signal?.throwIfAborted();
		if (draining) throw new Error("The render worker is draining.");
		const optionsIndex = args[1] == null || Array.isArray(args[1]) ? 2 : 1;
		const options = args[optionsIndex] as SpawnOptions | undefined;
		const forceAttached = options?.detached;
		if (forceAttached) args[optionsIndex] = { ...options, detached: false };
		const child: ChildProcess = Reflect.apply(spawn, childProcess, args);
		if (forceAttached && child.pid) detached.set(child.pid, child);
		const closed = Promise.withResolvers<void>();
		pending.add(closed.promise);
		child.once("close", () => {
			if (child.pid && detached.get(child.pid) === child) detached.delete(child.pid);
			pending.delete(closed.promise);
			closed.resolve();
		});
		return child;
	}) as typeof spawn;
	syncBuiltinESMExports();

	// Remotion 4.0.549 assumes its Chromium PID is also a process group ID.
	process.kill = (pid, signal) => {
		if (pid > 0 || signal === 0) return kill(pid, signal);
		const child = detached.get(-pid);
		if (!child || (signal !== "SIGKILL" && signal !== constants.signals.SIGKILL)) {
			throw Object.assign(new Error("Refusing to signal an unverified render process group."), { code: "ESRCH" });
		}
		if (!child.kill(signal)) throw Object.assign(new Error("The render subprocess has exited."), { code: "ESRCH" });
		return true;
	};

	return {
		async drain() {
			draining = true;
			await Promise.all(pending);
		},
		restore() {
			process.kill = kill;
			childProcess.spawn = spawn;
			syncBuiltinESMExports();
		},
	};
}
