import { type ReactNode, useRef, useState } from "react";
import type { Settings, StudioClient, Video } from "../client.js";
import { BudgetGauge } from "../shell/index.js";
import { AppearanceSelect, type AppearanceControls, ShortcutList } from "./controls.js";
import { useSettings } from "./use-settings.js";
import "./settings.css";

type Computer = Extract<Settings, { scope: "computer" }>;
type Project = Extract<Settings, { scope: "project" }>;
type Budget = Awaited<ReturnType<StudioClient["readBudget"]>>;

function SettingsCard({ title, children }: { title: string; children: ReactNode }) {
  return <section className="panel"><h2>{title}</h2>{children}</section>;
}

export function ComputerSettings({ agent, providers }: Omit<Computer, "scope">) {
  return (
    <>
      <SettingsCard title="Agent">
        {agent.status === "configured" ? (
          <dl>
            <dt>Adapter</dt><dd>{agent.adapter === "codex" ? "Codex" : "Claude Code"}</dd>
            <dt>Executable</dt><dd><code>{agent.executable}</code></dd>
            <dt>Forwarded variables</dt>
            <dd>{agent.forwardedVariables.length ? <code>{agent.forwardedVariables.join(", ")}</code> : "None"}</dd>
            <dt>MCP allowlist</dt>
            <dd>{agent.mcpCommands.length ? <code>{agent.mcpCommands.join(", ")}</code> : "None"}</dd>
          </dl>
        ) : <p>{agent.status === "missing" ? "Agent settings missing." : "Agent settings invalid."}</p>}
      </SettingsCard>
      <SettingsCard title="Providers & keys">
        <dl>
          {providers.map(({ id, configured }) => (
            <div key={id}>
              <dt>{id === "openai" ? "OpenAI" : "ElevenLabs"}</dt>
              <dd>{configured ? "Configured · Environment" : "Not configured"}</dd>
            </div>
          ))}
        </dl>
        <p>Presence only. Studio does not verify whether a key works.</p>
      </SettingsCard>
    </>
  );
}

export function ProjectSettings({ theme, budget, videos }: {
  theme: Project["theme"]; budget: Budget | null | undefined; videos?: Video[] | null;
}) {
  return (
    <>
      <SettingsCard title="Spending">
        <BudgetGauge budget={budget} />
      </SettingsCard>
      <SettingsCard title="Render defaults">
        <p>Defined per video in <code>video.json</code>.</p>
        {videos === undefined ? <p role="status">Loading video settings…</p> :
          videos === null ? <p>Video settings unavailable.</p> : videos.length === 0 ? <p>No videos available.</p> : (
          <dl>
            {videos.map(({ id, title, format, fps, codec }) => (
              <div key={id}>
                <dt>{title}</dt><dd>{format.width} × {format.height} · {fps} fps · {codec}</dd>
              </div>
            ))}
          </dl>
        )}
      </SettingsCard>
      <SettingsCard title="Theme">
        {theme.status === "configured" ? (
          <dl>
            <dt>Background</dt><dd><code>{theme.background}</code></dd>
            <dt>Text</dt><dd><code>{theme.text}</code></dd>
            <dt>Sounds</dt><dd>{theme.soundCount}</dd>
          </dl>
        ) : <p>{theme.status === "missing" ? "Theme files missing." : "Theme files invalid."}</p>}
      </SettingsCard>
    </>
  );
}

function ScopedSettings({ client, scope, budget, videos }: {
  client: StudioClient; scope: Settings["scope"]; budget: Budget | null | undefined; videos?: Video[] | null;
}) {
  const { result, retry } = useSettings(client, scope);
  const status = useRef<HTMLParagraphElement>(null);
  if (!result) return (
    <div>
      <p ref={status} role="status" tabIndex={-1}>{result === null ? "Settings unavailable." : "Loading settings…"}</p>
      {result === null && (
        <button type="button" onClick={() => {
          status.current?.focus();
          retry();
        }}>Retry settings</button>
      )}
    </div>
  );
  return result.scope === "computer" ? <ComputerSettings {...result} /> : (
    <ProjectSettings theme={result.theme} budget={budget} videos={videos} />
  );
}

export function SettingsScreen({ client, budget, videos, appearance }: {
  client: StudioClient; budget: Budget | null | undefined; videos?: Video[] | null; appearance: AppearanceControls;
}) {
  const [scope, setScope] = useState<Settings["scope"]>("computer");
  return (
    <section className="settings" aria-labelledby="settings-heading">
      <h1 id="settings-heading">Settings</h1>
      <fieldset className="settings-scope">
        <legend>Settings scope</legend>
        <label><input type="radio" name="settings-scope" checked={scope === "computer"} onChange={() => setScope("computer")} /> This computer</label>
        <label><input type="radio" name="settings-scope" checked={scope === "project"} onChange={() => setScope("project")} /> Project</label>
      </fieldset>
      <div className="settings-grid">
        <ScopedSettings key={scope} client={client} scope={scope} budget={budget} videos={videos} />
        {scope === "computer" && (
          <>
            <SettingsCard title="Shortcuts"><ShortcutList /></SettingsCard>
            <SettingsCard title="Appearance"><AppearanceSelect {...appearance} label="Color scheme" /></SettingsCard>
          </>
        )}
      </div>
    </section>
  );
}
