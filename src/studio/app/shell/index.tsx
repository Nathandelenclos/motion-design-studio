import type { StudioClient } from "../client.js";
import { budgetDisplay, type Route, type ShellAction, videoHref } from "./model.js";

export { formatUsd, readRoute, type Route, shellAction } from "./model.js";
export { useStudioShell } from "./use-shell-data.js";

type Budget = Awaited<ReturnType<StudioClient["readBudget"]>>;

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
  const text = budget === null ? "Budget unavailable" : display?.text ?? "Loading budget…";
  return (
    <span className="budget-gauge">
      <span role="status">{text}</span>
      {display?.fill != null && <meter value={display.fill} aria-label="Budget used" />}
    </span>
  );
}

export function ShellEmptyState() {
  return (
    <>
      <h1>Render</h1>
      <section className="empty" aria-labelledby="shell-empty-title">
        <h2 id="shell-empty-title">No renders yet</h2>
        <a className="button" href="#video">Choose a video to render</a>
      </section>
    </>
  );
}

export function PrimaryAction({ action, onFocusTarget }: {
  action: Exclude<ShellAction, { voice: true }>;
  onFocusTarget?(target: string): boolean | undefined;
}) {
  if ("href" in action) return <a className="primary button" href={action.href}>{action.label}</a>;
  return (
    <button className="primary" type="button" onClick={() => {
      if (!onFocusTarget?.(action.focus)) document.getElementById(action.focus)?.focus();
    }}>
      {action.label}
    </button>
  );
}
