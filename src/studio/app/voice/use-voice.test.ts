import { useLayoutEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type StudioClient, studioClient, type VoiceQuote } from "../client.js";
import type { Route } from "../shell/index.js";
import { useVoice } from "./use-voice.js";

vi.mock("react", async (importOriginal) => ({
  ...await importOriginal<typeof import("react")>(),
  useLayoutEffect: vi.fn(),
  useRef: vi.fn(),
  useState: vi.fn(),
}));

const route: Route = { screen: "Video", videoId: "example" };
const quote: VoiceQuote = {
  operation: "generate-narration", provider: "openai", scenes: ["intro"], replacements: [],
  estimate: 10, maxCost: null, remainingBudget: 50, canExecute: true,
};
const challenge = (estimate: number) => ({
  kind: "confirm", approval: `approval-${estimate}`, quote: { ...quote, estimate, maxCost: estimate },
} as const);
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function mountVoice(client: StudioClient) {
  const current = { current: new Map() };
  const refresh = vi.fn();
  let read: unknown;
  let operations: unknown = new Map();
  let revision = 0;
  let cleanup: ReturnType<Parameters<typeof useLayoutEffect>[0]>;
  function render() {
    vi.mocked(useLayoutEffect).mockClear();
    vi.mocked(useRef).mockReturnValueOnce(current);
    vi.mocked(useState).mockImplementationOnce(() => [read, (next) => { read = next; }])
      .mockImplementationOnce(() => [operations, (next) => { operations = next; }]);
    // biome-ignore lint/correctness/useHookAtTopLevel: This test invokes the hook with mocked React primitives.
    return useVoice(client, route, true, revision, refresh);
  }
  function commit() {
    const voice = render();
    cleanup?.();
    cleanup = vi.mocked(useLayoutEffect).mock.calls[0][0]();
    return voice;
  }
  commit();
  return {
    render,
    revise() { revision += 1; return commit(); },
    refresh,
  };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("useVoice", () => {
  it("keeps the previous estimate and discards a late challenge when the script changes during preparation", async () => {
    const preparation = Promise.withResolvers<ReturnType<typeof challenge>>();
    const nextQuote = Promise.withResolvers<VoiceQuote>();
    const generateVoice = vi.fn<StudioClient["generateVoice"]>()
      .mockReturnValueOnce(preparation.promise)
      .mockResolvedValueOnce(challenge(20));
    const readVoiceQuote = vi.fn<StudioClient["readVoiceQuote"]>()
      .mockResolvedValueOnce(quote)
      .mockReturnValueOnce(nextQuote.promise);
    const studio = mountVoice({ ...studioClient("fixture"), generateVoice, readVoiceQuote });
    await flush();
    studio.render().start();
    expect(studio.render().pending).toBe(true);

    studio.revise();
    const refreshing = studio.render();
    expect(refreshing.quote).toEqual(quote);
    expect(refreshing.quoteReady).toBe(false);
    refreshing.start();
    preparation.resolve(challenge(10));
    await flush();
    const afterLateReply = studio.render();
    expect(afterLateReply.confirmation).toBeUndefined();
    expect(afterLateReply.pending).toBe(false);
    afterLateReply.confirm();
    expect(generateVoice).toHaveBeenCalledExactlyOnceWith({ videoSlug: "example", maxCost: 10 }, undefined);

    nextQuote.resolve({ ...quote, estimate: 20 });
    await flush();
    studio.render().start();
    await flush();

    const voice = studio.render();
    expect(voice.confirmation?.input.maxCost).toBe(20);
    expect(voice.confirmation?.approval).toBe("approval-20");
    expect(generateVoice.mock.calls.map(([input, approval]) => [input.maxCost, approval]))
      .toEqual([[10, undefined], [20, undefined]]);
  });

  it("closes a displayed challenge and prevents its confirm callback from sending the old approval", async () => {
    const generateVoice = vi.fn<StudioClient["generateVoice"]>().mockResolvedValueOnce(challenge(10))
      .mockResolvedValueOnce(challenge(20))
      .mockResolvedValueOnce({ kind: "succeeded", invocationId: "fixture", estimate: 20, result: { clips: [] } });
    const readVoiceQuote = vi.fn<StudioClient["readVoiceQuote"]>()
      .mockResolvedValueOnce(quote)
      .mockResolvedValueOnce({ ...quote, estimate: 20 });
    const studio = mountVoice({ ...studioClient("fixture"), generateVoice, readVoiceQuote });
    await flush();
    studio.render().start();
    await flush();
    const before = studio.render();
    expect(before.confirmation?.input.maxCost).toBe(10);

    const revised = studio.revise();
    expect(revised.confirmation).toBeUndefined();
    before.confirm();
    revised.confirm();
    expect(generateVoice).toHaveBeenCalledExactlyOnceWith({ videoSlug: "example", maxCost: 10 }, undefined);

    await flush();
    studio.render().start();
    await flush();
    studio.render().confirm();
    expect(generateVoice).toHaveBeenLastCalledWith({ videoSlug: "example", maxCost: 20 }, "approval-20");
    await flush();
    expect(studio.render().operation?.kind).toBe("succeeded");
  });

  it.each([
    ["network failure", "Could not reach Studio"],
    ["expired session", "Studio session expired"],
  ])("keeps generation available after a %s before approval", async (failure, message) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    if (failure === "network failure") fetch.mockRejectedValueOnce(new TypeError("Connection closed"));
    else fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
    fetch.mockResolvedValueOnce(Response.json({
      code: "confirmation-required", message: "Confirm narration generation.", approval: "one-use", preview: challenge(10).quote,
    }, { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    const studio = mountVoice({ ...studioClient("fixture"), readVoiceQuote: async () => quote });
    await flush();
    studio.render().start();
    await flush();

    const voice = studio.render();
    expect(voice.operation).toEqual({ kind: "failed", message: expect.stringContaining(message) });
    expect(voice.pending).toBe(false);
    expect(voice.quoteReady).toBe(true);
    expect(studio.refresh).not.toHaveBeenCalled();
    voice.start();
    await flush();
    expect(studio.render().confirmation?.approval).toBe("one-use");
    expect(fetch.mock.calls.map(([, request]) => new Headers(request?.headers).get("X-Studio-Approval")))
      .toEqual([null, null]);
  });

  it("keeps a lost confirmed response uncertain and prevents a repeat request", async () => {
    const generateVoice = vi.fn<StudioClient["generateVoice"]>().mockResolvedValueOnce(challenge(10))
      .mockRejectedValueOnce(new TypeError("Connection closed"));
    const studio = mountVoice({ ...studioClient("fixture"), readVoiceQuote: async () => quote, generateVoice });
    await flush();
    studio.render().start();
    await flush();
    studio.render().confirm();
    await flush();

    const voice = studio.render();
    expect(voice.operation?.kind).toBe("uncertain");
    voice.start();
    expect(generateVoice).toHaveBeenCalledTimes(2);
  });
});
