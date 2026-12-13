import { useEffect, useRef, useState } from "react";
import type { StudioClient } from "../client.js";
import { budgetDisplay, currentStep, type Route, type ShellAction, type StatusRead, videoHref } from "./model.js";

export { readRoute, shellAction } from "./model.js";

type Budget = Awaited<ReturnType<StudioClient["readBudget"]>>;

export function useShellData(client: StudioClient, route: Route | undefined, budgetRevision: number, commentsRevision: number) {
  const [budget, setBudget] = useState<Budget | null>();
  const [status, setStatus] = useState<StatusRead>();
  const revision = budgetRevision + commentsRevision;
  const budgetRequests = useRef(Promise.resolve());
  const budgetScope = useRef<AbortController>(null);

  useEffect(() => {
    const scope = new AbortController();
    budgetScope.current = scope;
    return () => scope.abort();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Revisions queue reads behind the current spending-lock request.
  useEffect(() => {
    const signal = budgetScope.current?.signal;
    let superseded = false;
    budgetRequests.current = budgetRequests.current.then(async () => {
      if (superseded || signal?.aborted) return;
      const result = await client.readBudget(signal).catch(() => null);
      if (!superseded && !signal?.aborted) setBudget(result);
    });
    return () => { superseded = true; };
  }, [client, budgetRevision]);

  useEffect(() => {
    if (!route?.videoId) return;
    const controller = new AbortController();
    void client.readVideoStatus(route.videoId, controller.signal).then(
      ({ nextStep: step }) => {
        if (!controller.signal.aborted) setStatus({ route, revision, step });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [client, route, revision]);

  return { budget, nextStep: currentStep(status, route, revision) };
}

export function StudioRail({ screen, lastVideo }: { screen: Route["screen"]; lastVideo?: string }) {
  const links = { Home: "#project", Video: lastVideo ? videoHref(lastVideo) : "#video", Render: "#render", Settings: "#settings" };
  return (
    <nav className="studio-rail" aria-label="Studio">
      {Object.entries(links).map(([label, href]) => (
        <a key={label} href={href} aria-current={label === screen ? "page" : undefined}>{label}</a>
      ))}
    </nav>
  );
}

export function BudgetGauge({ budget }: { budget: Budget | null | undefined }) {
  const display = budget && budgetDisplay(budget);
  return (
    <span className="budget-gauge">
      {display ? display.text : budget === null ? "Budget unavailable" : "Loading budget…"}
      {display?.fill != null && <meter value={display.fill} aria-label="Budget used" />}
    </span>
  );
}

export function PrimaryAction({ action }: { action: ShellAction }) {
  if ("href" in action) return <a className="primary button" href={action.href}>{action.label}</a>;
  return (
    <button className="primary" type="button" onClick={() => {
      const target = document.getElementById(action.focus) ??
        (action.focus === "agent-request" ? document.getElementById("agent-title") : null);
      target?.focus();
    }}>
      {action.label}
    </button>
  );
}
