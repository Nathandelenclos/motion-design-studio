import { useEffect, useState } from "react";
import type { Settings, StudioClient } from "../client.js";

export function useSettings(client: StudioClient, scope: Settings["scope"]) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Settings | null>();

  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry starts another read of the same scope.
  useEffect(() => {
    const controller = new AbortController();
    void client.command("studio-settings", { scope }, controller.signal).then(
      (settings) => {
        if (!controller.signal.aborted) setResult(settings.scope === scope ? settings : null);
      },
      () => {
        if (!controller.signal.aborted) setResult(null);
      },
    );
    return () => controller.abort();
  }, [client, scope, attempt]);

  return {
    result,
    retry() {
      setResult(undefined);
      setAttempt((value) => value + 1);
    },
  };
}
