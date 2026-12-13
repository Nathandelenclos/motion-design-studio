import { useEffect, useReducer, useRef, useState } from "react";
import type { AgentStatus } from "../agent/index.js";
import type { Project, StudioClient } from "../client.js";
import { currentStep, type Route, type StatusRead } from "./model.js";

type Budget = Awaited<ReturnType<StudioClient["readBudget"]>>;

async function readBudget(client: StudioClient, scope: AbortSignal) {
  const controller = new AbortController();
  const signal = AbortSignal.any([scope, controller.signal]);
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    return await new Promise<Budget | null>((resolve) => {
      // Release the queue even if the request never settles after aborting.
      signal.addEventListener("abort", () => resolve(null), { once: true });
      void client.readBudget(signal).then(resolve, () => resolve(null));
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export function useShellData(
  client: StudioClient,
  route: Route | undefined,
  budgetRevision: number,
  commentsRevision: number,
) {
  const [budgetRead, setBudgetRead] = useState<{ client: StudioClient; value: Budget | null }>();
  const [status, setStatus] = useState<StatusRead>();
  const budgetScope = useRef<{ client: StudioClient; refresh(revision: number): Promise<void> }>(null);

  useEffect(() => {
    const scope = new AbortController();
    let running = false;
    let latestRevision: number;
    budgetScope.current = {
      client,
      async refresh(revision) {
        latestRevision = revision;
        if (running) return;
        running = true;
        let startedRevision: number;
        do {
          startedRevision = latestRevision;
          const value = await readBudget(client, scope.signal);
          if (scope.signal.aborted) return;
          if (startedRevision === latestRevision) setBudgetRead({ client, value });
        } while (startedRevision !== latestRevision);
        running = false;
      },
    };
    return () => scope.abort();
  }, [client]);

  useEffect(() => {
    const scope = budgetScope.current;
    if (scope?.client === client) void scope.refresh(budgetRevision);
  }, [client, budgetRevision]);

  const revision = budgetRevision + commentsRevision;
  // biome-ignore lint/correctness/useExhaustiveDependencies: File, comment and agent events can change the next step for the same route.
  useEffect(() => {
    if (!route?.videoId) return;
    const controller = new AbortController();
    void client.readVideoStatus(route.videoId, controller.signal).then(
      ({ nextStep: step }) => {
        if (!controller.signal.aborted) setStatus({ route, step });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [client, route, revision]);

  return {
    budget: budgetRead?.client === client ? budgetRead.value : undefined,
    nextStep: currentStep(status, route),
  };
}

export function useStudioShell(
  client: StudioClient,
  route: Route | undefined,
  project: Project | undefined,
  commentsRevision: number,
) {
  const [lastVideoId, setLastVideoId] = useState<string>();
  const [agentStatus, setAgentStatus] = useState<AgentStatus>();
  const [shellRevision, refreshShell] = useReducer((value: number) => value + 1, 0);
  const currentVideo = project?.videos.find(({ id }) => id === route?.videoId);
  const lastVideo = project?.videos.find(({ id }) => id === lastVideoId);
  useEffect(() => {
    if (currentVideo) setLastVideoId(currentVideo.id);
  }, [currentVideo]);
  const data = useShellData(client, route, shellRevision, commentsRevision);
  return { ...data, lastVideo, agentStatus, setAgentStatus, refreshShell };
}
