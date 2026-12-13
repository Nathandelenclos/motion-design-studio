import { afterEach, describe, expect, it, vi } from "vitest";
import { studioClient } from "./client.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Studio connection", () => {
  it("stops reconnecting when the launch token is refused", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    const status = vi.fn();
    await studioClient("fixture").watch(new AbortController().signal, vi.fn(), status);
    expect(fetch).toHaveBeenCalledOnce();
    expect(status).toHaveBeenCalledExactlyOnceWith("expired");
  });

  it("reports a lost connection after three transient retries", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const status = vi.fn();
    const watching = studioClient("fixture").watch(new AbortController().signal, vi.fn(), status);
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
    await expect(studioClient("fixture").command("studio-project", {})).rejects.toThrow(
      "Could not reach Studio. Check that the project dev server is still running.",
    );
  });
});
