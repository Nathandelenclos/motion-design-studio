import { useEffect, useRef, useState } from "react";
import type { Project, StudioClient, VideoStatus } from "../client.js";

export function homeReads<Value>(
  read: (key: string, signal: AbortSignal) => Promise<Value>,
  publish: (key: string, value: Value | Error) => void,
) {
  const scope = new AbortController();
  const running = new Map<string, Set<string>>();
  let pending = new Set<string>();
  const failed = new Set<string>();

  function drain() {
    for (const key of pending) {
      if (scope.signal.aborted || running.size === 2) return;
      if (running.has(key)) continue;
      const batch = pending;
      batch.delete(key);
      running.set(key, batch);
      void run();
      async function run() {
        let value: Value | Error;
        try {
          value = await read(key, scope.signal);
        } catch (cause) {
          value = new Error("Could not read Home data.", { cause });
        }
        running.delete(key);
        if (!scope.signal.aborted && batch === pending) {
          if (value instanceof Error) failed.add(key);
          else failed.delete(key);
          publish(key, value);
        }
        drain();
      }
    }
  }

  return {
    refresh(keys: readonly string[]) {
      pending = new Set(keys);
      for (const key of failed) {
        if (!pending.has(key)) failed.delete(key);
      }
      drain();
    },
    retry(key: string) {
      if (!failed.delete(key)) return false;
      if (running.get(key) !== pending) pending.add(key);
      drain();
      return true;
    },
    close() {
      pending.clear();
      scope.abort();
    },
  };
}

export function useHomeReads(client: StudioClient, project: Project, commentsRevision: number) {
  const [status, setStatus] = useState<ReadonlyMap<string, VideoStatus | Error>>();
  const queue = useRef<ReturnType<typeof homeReads<VideoStatus>>>(null);

  useEffect(() => {
    const reads = homeReads(client.readVideoStatus.bind(client), (id, value) => {
      setStatus((previous) => new Map(previous).set(id, value));
    });
    queue.current = reads;
    return () => reads.close();
  }, [client]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Client changes replace the queue, and comments affect the review stage.
  useEffect(() => {
    queue.current?.refresh(project.videos.map(({ id }) => id));
  }, [client, project, commentsRevision]);

  function retry(id: string) {
    if (!queue.current?.retry(id)) return;
    setStatus((previous) => {
      const next = new Map(previous);
      next.delete(id);
      return next;
    });
  }

  return { status, retry };
}
