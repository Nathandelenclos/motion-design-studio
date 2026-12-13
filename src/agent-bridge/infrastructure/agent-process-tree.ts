import { type ChildProcess, execFile } from "node:child_process";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

type Process = { pid: number; parent: number; group: number; state: string; started: string };
const run = promisify(execFile);

async function processTable(): Promise<Process[]> {
  const { stdout } = await run("/bin/ps", ["-axo", "pid=,ppid=,pgid=,state=,lstart="], {
    env: { LC_ALL: "C" },
    maxBuffer: 1024 * 1024,
    timeout: 750,
  });
  return stdout.trimEnd().split("\n").map((line) => {
    const row = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!row) throw new Error("Cannot identify the agent process tree.");
    return { pid: Number(row[1]), parent: Number(row[2]), group: Number(row[3]), state: row[4], started: row[5] };
  });
}

// Keep identities for children that create a new group or outlive their parent.
export function trackAgentProcesses(leader: ChildProcess) {
  const root = leader.pid;
  let known = new Map<number, string>();
  let snapshot: Promise<Process[] | undefined> | undefined;
  let observedRoot = false;
  let uncertain = false;

  function collect() {
    snapshot ??= processTable().then((rows) => {
      const byParent = new Map<number, Process[]>();
      const related: Process[] = [];
      for (const row of rows) {
        const children = byParent.get(row.parent) ?? [];
        children.push(row);
        byParent.set(row.parent, children);
        if (!observedRoot && row.pid === root && row.parent === process.pid && row.group === root) {
          observedRoot = true;
          known.set(row.pid, row.started);
        }
        if (known.get(row.pid) === row.started) related.push(row);
      }
      // Membership of the original group is useful even if the group leader has exited.
      if (related.some((row) => row.group === root)) {
        related.push(...rows.filter((row) => row.group === root));
      }
      const visited = new Map<number, Process>();
      for (const row of related) {
        if (visited.has(row.pid)) continue;
        visited.set(row.pid, row);
        related.push(...(byParent.get(row.pid) ?? []));
      }
      known = new Map([...visited.values()].map(({ pid, started }) => [pid, started]));
      return [...visited.values()].filter((row) => !row.state.startsWith("Z"));
    }).catch(() => {
      uncertain = true;
      return undefined;
    }).finally(() => { snapshot = undefined; });
    return snapshot;
  }

  const watch = root === undefined ? undefined : setInterval(() => { void collect(); }, 500);
  watch?.unref();
  if (root !== undefined) void collect();

  function signal(pid: number, event: NodeJS.Signals) {
    try {
      process.kill(pid, event);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") uncertain = true;
    }
  }

  return {
    async stop(cancel: () => void): Promise<boolean> {
      clearInterval(watch);
      if (root === undefined) {
        cancel();
        return true;
      }
      // Take a fresh observation before cancellation can make the leader exit and reparent its children.
      await snapshot;
      let live = await collect();
      cancel();
      if (!observedRoot) uncertain = true;

      function signalLeader(event: NodeJS.Signals) {
        try {
          if (leader.exitCode === null && leader.signalCode === null) leader.kill(event);
        } catch {
          uncertain = true;
        }
      }

      const termSent = new Set<string>();
      const forceAt = performance.now() + 5000;
      if (!live || !observedRoot) signalLeader("SIGTERM");
      while (performance.now() < forceAt) {
        if (live?.length === 0 && observedRoot) return !uncertain;
        for (const row of live ?? []) {
          const identity = `${row.pid}:${row.started}`;
          if (!termSent.has(identity)) signal(row.pid, "SIGTERM");
          termSent.add(identity);
        }
        await delay(50);
        live = await collect();
      }

      signalLeader("SIGKILL");
      const verifyUntil = performance.now() + 500;
      do {
        for (const row of live ?? []) signal(row.pid, "SIGKILL");
        live = await collect();
        if (live?.length === 0 && observedRoot) return !uncertain;
        await delay(50);
      } while (performance.now() < verifyUntil);
      return false;
    },
  };
}
