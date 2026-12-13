import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  studioClient,
  StudioApprovalRequired,
  takeLaunchToken,
} from "./client.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Studio connection", () => {
  it("stops reconnecting when the launch token is refused", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    const status = vi.fn();
    await studioClient("fixture").watch(
      new AbortController().signal,
      vi.fn(),
      status,
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(status).toHaveBeenCalledExactlyOnceWith("expired");
  });

  it("reports a lost connection after three transient retries", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const status = vi.fn();
    const watching = studioClient("fixture").watch(
      new AbortController().signal,
      vi.fn(),
      status,
    );
    await vi.runAllTimersAsync();
    await watching;
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(status.mock.calls.at(-1)).toEqual(["disconnected"]);
  });

  it("shows a recovery message when the browser cannot reach Studio", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(
      studioClient("fixture").command("studio-project", {}),
    ).rejects.toThrow(
      "Could not reach Studio. Check that the project dev server is still running.",
    );
  });

  it("disconnects after three retries when each queue snapshot fails", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const status = vi.fn();
    const receive = vi.fn();
    let snapshot = Promise.withResolvers<Response>();
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
      if (url === "/api/commands/render-queue") return snapshot.promise;
      snapshot = Promise.withResolvers<Response>();
      return new Response(new ReadableStream({
        start(stream) {
          stream.enqueue(new TextEncoder().encode("event: change\ndata: {}\n\n"));
          options?.signal?.addEventListener("abort", () => stream.close(), { once: true });
        },
      }));
    });
    vi.stubGlobal("fetch", fetch);
    const refresh = () => snapshot.resolve(new Response(null, { status: 500 }));
    const watching = studioClient("fixture").watch(controller.signal, refresh, status, receive);

    try {
      await vi.advanceTimersByTimeAsync(3_000);
      expect(fetch.mock.calls.filter(([url]) => url === "/api/commands/render-queue")).toHaveLength(4);
      expect(status.mock.calls.at(-1)).toEqual(["disconnected"]);
      expect(receive).not.toHaveBeenCalled();
    } finally {
      controller.abort();
      await vi.advanceTimersByTimeAsync(1_000);
      await watching;
    }
  });

  it("keeps the connection open after a malformed render queue event", async () => {
    const controller = new AbortController();
    const initial = { schemaVersion: 1, revision: 0, available: true, queued: [], rendering: null, recent: [] };
    const updated = { ...initial, revision: 1 };
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(
        `event: render-queue\ndata: {invalid\n\nevent: render-queue\ndata: ${JSON.stringify(updated)}\n\n`,
      ))
      .mockResolvedValueOnce(Response.json(initial));
    vi.stubGlobal("fetch", fetch);
    const status = vi.fn();
    const receive = vi.fn((snapshot: { revision: number }) => {
      if (snapshot.revision === updated.revision) controller.abort();
    });
    const watching = studioClient("fixture").watch(controller.signal, vi.fn(), status, receive);

    try {
      await vi.waitFor(() => expect(receive).toHaveBeenLastCalledWith(updated));
      expect(status).not.toHaveBeenCalledWith("reconnecting");
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      controller.abort();
      await watching;
    }
  });

  it("refreshes the queue on reconnect and discards an older snapshot after a newer event", async () => {
    const snapshot = (revision: number) => ({
      schemaVersion: 1, revision, available: true, queued: [], rendering: null, recent: [],
    });
    const encoder = new TextEncoder();
    const connection = () => {
      let stream!: ReadableStreamDefaultController<Uint8Array>;
      const response = new Response(new ReadableStream({ start(controller) { stream = controller; } }));
      return {
        response,
        send: (revision: number) => stream.enqueue(encoder.encode(
          `event: render-queue\ndata: ${JSON.stringify(snapshot(revision))}\n\n`,
        )),
        close: () => stream.close(),
      };
    };
    const first = connection();
    const second = connection();
    const delayed = Promise.withResolvers<Response>();
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(first.response)
      .mockResolvedValueOnce(Response.json(snapshot(1)))
      .mockResolvedValueOnce(second.response)
      .mockReturnValueOnce(delayed.promise);
    vi.stubGlobal("fetch", fetch);
    vi.useFakeTimers();
    const controller = new AbortController();
    const receive = vi.fn();
    const watch = studioClient("fixture").watch(controller.signal, vi.fn(), vi.fn(), receive);
    await vi.waitFor(() => expect(receive).toHaveBeenCalledExactlyOnceWith(snapshot(1)));
    first.send(2);
    first.close();
    await vi.waitFor(() => expect(receive).toHaveBeenLastCalledWith(snapshot(2)));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/events", "/api/commands/render-queue", "/api/events", "/api/commands/render-queue",
    ]);
    second.send(4);
    await vi.waitFor(() => expect(receive).toHaveBeenLastCalledWith(snapshot(4)));
    delayed.resolve(Response.json(snapshot(3)));
    await vi.advanceTimersByTimeAsync(0);
    second.send(5);
    await vi.waitFor(() => expect(receive).toHaveBeenLastCalledWith(snapshot(5)));
    controller.abort();
    second.close();
    await watch;
    expect(receive.mock.calls).toEqual([1, 2, 4, 5].map((revision) => [snapshot(revision)]));
  });
});

it("sends typed render requests using saved settings, launch IDs and approval headers", async () => {
  const id = "4354b768-a156-4712-a20c-eb88590e4634:1";
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ id }))
    .mockResolvedValueOnce(Response.json({ status: "cancel-requested" }));
  vi.stubGlobal("fetch", fetch);
  const client = studioClient("fixture");
  await expect(client.startRender("demo", undefined, "one-use")).resolves.toEqual({ id });
  await expect(client.cancelRender(id)).resolves.toEqual({ status: "cancel-requested" });
  expect(fetch.mock.calls.map(([url, request]) => [url, request?.body])).toEqual([
    ["/api/commands/render-start", '{"videoSlug":"demo"}'],
    ["/api/commands/render-cancel", JSON.stringify({ id })],
  ]);
  expect(fetch.mock.calls[0][1]?.headers).toMatchObject({
    Authorization: "Bearer fixture", "X-Studio-Approval": "one-use",
  });
});

it("reads the typed budget through the authenticated Studio command client", async () => {
  const budget = { spent: 125_000, budget: null, currency: "USD" } as const;
  const signal = new AbortController().signal;
  const fetch = vi.fn(async () => Response.json(budget));
  vi.stubGlobal("fetch", fetch);

  const result = await studioClient("fixture").readBudget(signal);
  expectTypeOf(result).toEqualTypeOf<{ spent: number; budget: number | null; currency: "USD" }>();
  expect(result).toEqual(budget);
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/commands/studio-budget", {
    method: "POST",
    headers: { Authorization: "Bearer fixture", "Content-Type": "application/json" },
    body: "{}",
    signal,
  });
});

describe("Studio video status", () => {
  it("authenticates the selected video's status read and forwards cancellation", async () => {
    const status = {
      videoSlug: "example",
      script: "fresh",
      voice: "stale",
      music: "fresh",
      review: "missing",
      render: "missing",
      nextStep: "voice",
    } as const;
    const fetch = vi.fn(async () => Response.json(status));
    vi.stubGlobal("fetch", fetch);
    const { signal } = new AbortController();

    await expect(studioClient("fixture").readVideoStatus("example", signal)).resolves.toEqual(status);
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/commands/studio-video-status", {
      method: "POST",
      headers: { Authorization: "Bearer fixture", "Content-Type": "application/json" },
      body: JSON.stringify({ videoSlug: "example" }),
      signal,
    });
  });
});

describe("Studio comment requests", () => {
  it("uses the displayed overwrite approval only on the confirmed request", async () => {
    const approval = "one-use-approval";
    const message = "Replace videos/example/comments.json at revision abc?";
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { code: "confirmation-required", message, approval },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({
          path: "videos/example/comments.json",
          revision: "def",
        }),
      );
    vi.stubGlobal("fetch", fetch);

    const client = studioClient("fixture");
    const input = {
      videoSlug: "example",
      startFrame: 0,
      endFrame: 0,
      text: "Hold the shot",
    };
    const refusal = await client
      .command("comments-add", input)
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(StudioApprovalRequired);
    expect(refusal).toMatchObject({ message, approval });
    if (!(refusal instanceof StudioApprovalRequired)) throw refusal;

    expect(fetch).toHaveBeenCalledOnce();
    await client.command("comments-add", input, undefined, refusal.approval);
    const first = fetch.mock.calls[0][1];
    const confirmed = fetch.mock.calls[1][1];
    expect(new Headers(first?.headers).get("X-Studio-Approval")).toBeNull();
    expect(new Headers(confirmed?.headers).get("X-Studio-Approval")).toBe(
      approval,
    );
    expect(confirmed?.body).toBe(first?.body);
  });

  it("dispatches comment events separately from preview-affecting file changes", async () => {
    const controller = new AbortController();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response(
          "event: change\ndata: {}\n\nevent: comments\ndata: {}\n\n",
        ),
      )
      .mockResolvedValue(new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    const refresh = vi.fn((event: string) => {
      if (event === "comments") controller.abort();
    });
    vi.useFakeTimers();
    const watching = studioClient("fixture").watch(
      controller.signal,
      refresh,
      vi.fn(),
    );
    await vi.runAllTimersAsync();
    await watching;
    expect(refresh.mock.calls).toEqual([["change"], ["comments"]]);
  });
});

describe("Studio launch fragment", () => {
  it("keeps the launch token in this tab and clears the address bar", () => {
    const token = "a".repeat(43);
    const replaceState = vi.fn();
    const location = { hash: `#${token}` };
    const storage = new Map<string, string>();
    vi.stubGlobal("location", location);
    vi.stubGlobal("history", { replaceState });
    vi.stubGlobal("sessionStorage", {
      setItem: storage.set.bind(storage),
      getItem: storage.get.bind(storage),
    });
    expect(takeLaunchToken()).toBe(token);
    expect(replaceState).toHaveBeenCalledExactlyOnceWith(null, "", "/");
    location.hash = "#video/example";
    expect(takeLaunchToken()).toBe(token);
    expect(replaceState).toHaveBeenCalledOnce();
  });

  it("does not mistake a forbidden origin for an expired launch token", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    const status = vi.fn();
    await studioClient("fixture").watch(
      new AbortController().signal,
      vi.fn(),
      status,
    );
    expect(status).toHaveBeenCalledExactlyOnceWith("disconnected");
  });
});
