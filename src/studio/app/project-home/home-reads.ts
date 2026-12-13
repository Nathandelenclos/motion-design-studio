import { useEffect, useRef, useState } from "react";
import type { Project, StudioClient, VideoStatus } from "../client.js";
import { countOpenComments } from "./open-comments.js";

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

type HomeValue = VideoStatus | number;

export function useHomeReads(client: StudioClient, project: Project, commentsRevision: number) {
  const [values, setValues] = useState<ReadonlyMap<string, HomeValue | Error>>();
  const queue = useRef<ReturnType<typeof homeReads<HomeValue>>>(null);

  useEffect(() => {
    const reads = homeReads(async (key, signal) => {
      const videoSlug = key.slice(key.indexOf(":") + 1);
      if (key.startsWith("status:")) return client.readVideoStatus(videoSlug, signal);
      const { comments } = await client.command("comments", { videoSlug }, signal);
      return countOpenComments(comments);
    }, (key, value) => {
      setValues((previous) => new Map(previous).set(key, value));
    });
    queue.current = reads;
    return () => reads.close();
  }, [client]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Client changes replace the queue, and comments affect the review stage.
  useEffect(() => {
    queue.current?.refresh(project.videos.flatMap(({ id }) => [`status:${id}`, `comments:${id}`]));
  }, [client, project, commentsRevision]);

  const status = new Map<string, VideoStatus | Error>();
  const comments = new Map<string, number | null>();
  const failedComments: string[] = [];
  for (const { id } of project.videos) {
    const pipeline = values?.get(`status:${id}`);
    const count = values?.get(`comments:${id}`);
    if (typeof pipeline === "object") status.set(id, pipeline);
    if (typeof count === "number") comments.set(id, count);
    if (count instanceof Error) {
      comments.set(id, null);
      failedComments.push(`comments:${id}`);
    }
  }

  function retryKeys(keys: readonly string[]) {
    const retried = keys.filter((key) => queue.current?.retry(key));
    if (retried.length === 0) return;
    setValues((previous) => {
      const next = new Map(previous);
      for (const key of retried) next.delete(key);
      return next;
    });
  }

  return {
    status,
    comments,
    retry: (id: string) => retryKeys([`status:${id}`]),
    retryComments: () => retryKeys(failedComments),
  };
}
