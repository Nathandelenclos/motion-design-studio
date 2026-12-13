import { afterEach, describe, expect, it, vi } from "vitest";
import { studioClient, takeLaunchToken } from "./client.js";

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
    await studioClient("fixture").watch(new AbortController().signal, vi.fn(), status);
    expect(status).toHaveBeenCalledExactlyOnceWith("disconnected");
  });
});
