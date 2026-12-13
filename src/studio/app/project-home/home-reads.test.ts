import { describe, expect, it, vi } from "vitest";
import { homeReads } from "./home-reads.js";

function fixture() {
  const calls: {
    key: string;
    signal: AbortSignal;
    resolve: (value: string) => void;
    reject: (error: Error) => void;
  }[] = [];
  const publish = vi.fn();
  const queue = homeReads((key, signal) => {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    calls.push({ key, signal, resolve, reject });
    return promise;
  }, publish);
  return { calls, publish, queue };
}

const flush = () => Promise.resolve();

describe("Home reads", () => {
  it("shares two slots between status and comment reads for 100 videos", async () => {
    const { calls, queue } = fixture();
    const keys = Array.from({ length: 100 }, (_, id) => [`status:${id}`, `comments:${id}`]).flat();
    queue.refresh([...keys, "status:0"]);
    for (let index = 0; index < keys.length; index++) {
      expect(calls).toHaveLength(Math.min(index + 2, keys.length));
      calls[index]?.resolve("ready");
      await flush();
    }
    expect(calls.map(({ key }) => key)).toEqual(keys);
  });

  it("replaces queued work, ignores obsolete responses and aborts on exit", async () => {
    const { calls, publish, queue } = fixture();
    queue.refresh(["a", "b", "c"]);
    queue.refresh(["a", "b", "intermediate"]);
    queue.refresh(["a", "b", "latest"]);
    expect(calls.map(({ key }) => key)).toEqual(["a", "b"]);
    calls[0]?.resolve("obsolete");
    await flush();
    expect(publish).not.toHaveBeenCalled();
    expect(calls.map(({ key }) => key)).toEqual(["a", "b", "a"]);
    calls[1]?.resolve("obsolete");
    await flush();
    expect(calls.map(({ key }) => key)).toEqual(["a", "b", "a", "b"]);
    queue.close();
    expect(calls[2]?.signal.aborted).toBe(true);
    calls[2]?.resolve("ignored");
    calls[3]?.resolve("ignored");
    await flush();
    expect(calls).toHaveLength(4);
    expect(publish).not.toHaveBeenCalled();
  });

  it("retries the failed read without repeating a successful read", async () => {
    const { calls, publish, queue } = fixture();
    queue.refresh(["a", "b"]);
    const cause = new Error("offline");
    calls[0]?.reject(cause);
    calls[1]?.resolve("ready");
    await flush();
    expect(publish.mock.calls).toEqual([["a", expect.objectContaining({ cause })], ["b", "ready"]]);
    queue.retry("a");
    queue.retry("a");
    expect(calls.map(({ key }) => key)).toEqual(["a", "b", "a"]);
    calls[2]?.resolve("recovered");
    await flush();
    expect(publish).toHaveBeenLastCalledWith("a", "recovered");
  });
});
