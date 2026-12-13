import { useEffect, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type StudioClient, studioClient } from "../client.js";
import { useShellData } from "./use-shell-data.js";

vi.mock("react", async (importOriginal) => ({
  ...await importOriginal<typeof import("react")>(),
  useEffect: vi.fn(),
  useRef: vi.fn(),
  useState: vi.fn(),
}));

type Budget = Awaited<ReturnType<StudioClient["readBudget"]>>;
const budget = { spent: 5, budget: 10, currency: "USD" } satisfies Budget;

function mountBudget(readBudget: StudioClient["readBudget"]) {
  const client = { ...studioClient("fixture"), readBudget };
  const scope = { current: null };
  const publish = vi.fn();
  const effect = vi.mocked(useEffect);
  const render = (revision: number) => {
    effect.mockClear();
    vi.mocked(useRef).mockReturnValueOnce(scope);
    vi.mocked(useState).mockReturnValueOnce([undefined, publish]).mockReturnValueOnce([undefined, vi.fn()]);
    useShellData(client, undefined, revision, 0);
    const [scopeEffect, refreshEffect] = effect.mock.calls.map(([run]) => run);
    return { scopeEffect, refreshEffect };
  };
  const { scopeEffect, refreshEffect } = render(0);
  const dispose = scopeEffect();
  refreshEffect();
  return {
    client,
    publish,
    refresh: (revision: number) => render(revision).refreshEffect(),
    dispose: () => { if (typeof dispose === "function") dispose(); },
  };
}

describe("useShellData budget refresh", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("coalesces revisions and publishes only the latest budget", async () => {
    const first = Promise.withResolvers<Budget>();
    const second = Promise.withResolvers<Budget>();
    const readBudget = vi.fn<StudioClient["readBudget"]>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { client, publish, refresh, dispose } = mountBudget(readBudget);
    refresh(1);
    refresh(2);
    refresh(3);
    expect(readBudget).toHaveBeenCalledTimes(1);

    first.resolve({ ...budget, spent: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(readBudget).toHaveBeenCalledTimes(2);
    expect(publish).not.toHaveBeenCalled();

    second.resolve(budget);
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenCalledExactlyOnceWith({ client, value: budget });
    expect(readBudget).toHaveBeenCalledTimes(2);
    dispose();
  });

  it("aborts a hung read and starts the queued refresh", async () => {
    const hung = Promise.withResolvers<Budget>();
    const readBudget = vi.fn<StudioClient["readBudget"]>()
      .mockReturnValueOnce(hung.promise)
      .mockResolvedValueOnce(budget);
    const { client, publish, refresh, dispose } = mountBudget(readBudget);
    refresh(1);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(readBudget).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(readBudget.mock.calls[0][0]?.aborted).toBe(true);
    expect(readBudget).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledExactlyOnceWith({ client, value: budget });

    hung.resolve({ ...budget, spent: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("cancels the active and queued reads on cleanup", async () => {
    const readBudget = vi.fn<StudioClient["readBudget"]>()
      .mockReturnValue(Promise.withResolvers<Budget>().promise);
    const { publish, refresh, dispose } = mountBudget(readBudget);
    refresh(1);
    dispose();
    await vi.advanceTimersByTimeAsync(0);

    expect(readBudget.mock.calls[0][0]?.aborted).toBe(true);
    expect(readBudget).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });
});
