import { useEffect, useRef, useState } from "react";
import type { StudioClient } from "../client.js";
import { useAgent } from "./use-agent.js";
import "./agent.css";

type Agent = ReturnType<typeof useAgent>;
type Result = NonNullable<NonNullable<Agent["session"]>["result"]>;

function LaunchConfirmation({ launch, start, cancel }: {
  launch: NonNullable<Agent["launch"]>;
  start(): void;
  cancel(): void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const { details, warning } = launch;
  return (
    <div className="agent-confirmation">
      <h3 ref={heading} tabIndex={-1}>Confirm agent launch</h3>
      <dl>
        <dt>Agent</dt><dd>{details.agent}</dd>
        <dt>Project</dt><dd>{details.project}</dd>
        <dt>Video</dt><dd>{details.video}</dd>
        <dt>Request</dt><dd>{details.request}</dd>
      </dl>
      <h4>Open comments</h4>
      {details.comments.length ? (
        <ul>{details.comments.map(({ id, startFrame, endFrame, text }) => (
          <li key={id}>Frames {startFrame}–{endFrame}. {text}</li>
        ))}</ul>
      ) : <p>No open comments.</p>}
      <p>{warning}</p>
      <div className="agent-actions">
        <button type="button" onClick={cancel}>Cancel</button>
        <button type="button" onClick={start}>Start agent</button>
      </div>
    </div>
  );
}

function AgentResult({ result }: { result: Result }) {
  const { reason, cleanupUncertain, review } = result;
  const resultClassName = review.uncertain ? undefined : "agent-result";
  return (
    <>
      <p role="status">{reason}</p>
      {cleanupUncertain && <p role="alert">Studio could not confirm that all agent processes exited.</p>}
      <h3 className={resultClassName}>Project changes</h3>
      {review.priorEdits && <p>The worktree contained edits before launch.</p>}
      {review.uncertain && <p>Studio cannot reliably attribute changes to this agent session.</p>}
      {review.staged !== null && (
        <>
          <h4 className={resultClassName}>Staged diff</h4>
          <pre className={resultClassName}>{formatDiff(review.staged, "Staged changes cleared.")}</pre>
        </>
      )}
      {review.unstaged !== null && (
        <>
          <h4 className={resultClassName}>Unstaged diff</h4>
          <pre className={resultClassName}>{formatDiff(review.unstaged, "Unstaged changes cleared.")}</pre>
        </>
      )}
      {review.untracked.length > 0 && (
        <>
          <h4 className={resultClassName}>Untracked files</h4>
          <ul className={resultClassName}>{review.untracked.map((path) => <li key={path}>{path}</li>)}</ul>
        </>
      )}
      {!review.uncertain && review.staged === null && review.unstaged === null && !review.untracked.length && <p>No changes detected.</p>}
    </>
  );
}

function formatDiff(diff: NonNullable<Result["review"]["staged"]>, empty: string) {
  const files = diff.files.map(({ path, additions, removals, lines }) =>
    [`${path} (+${additions} −${removals})`, ...(lines ?? ["Text diff unavailable."])].join("\n"));
  if (diff.omitted) files.push("Some changes could not be displayed safely.");
  return files.join("\n\n") || empty;
}

export type AgentStatus = { videoId: string; label: string };

export function AgentPanel({ client, videoSlug, onStatus, onFinished }: {
  client: StudioClient;
  videoSlug: string;
  onStatus(status: AgentStatus): void;
  onFinished(): void;
}) {
  const agent = useAgent(client, videoSlug);
  const [text, setText] = useState("");
  const request = useRef<HTMLTextAreaElement>(null);
  const session = agent.session;
  const running = Boolean(session && !session.result && agent.connected);
  const label = !agent.connected ? agent.error ? "Disconnected" : "Connecting…" :
    session?.permissions.length ? "Waiting for permission" : session?.working ? "Working" : "Ready";
  useEffect(() => onStatus({ videoId: videoSlug, label }), [onStatus, videoSlug, label]);
  const result = session?.result;
  useEffect(() => { if (result) onFinished(); }, [result, onFinished]);
  return (
    <section className="panel agent-panel" aria-labelledby="agent-title">
      <h2 id="agent-title" className="agent-heading" tabIndex={-1}>Agent</h2>
      {!agent.connected && !agent.error && <p role="status">Connecting to Studio…</p>}
      {agent.error && <p role="alert">{agent.error}</p>}
      {!agent.connected && agent.error && <button type="button" onClick={agent.reconnect}>Reconnect</button>}
      {agent.launch ? (
        <LaunchConfirmation launch={agent.launch} start={() => { setText(""); void agent.start(); }} cancel={() => {
          agent.cancel();
          requestAnimationFrame(() => request.current?.focus());
        }} />
      ) : agent.connected && (
        <form onSubmit={(event) => {
          event.preventDefault();
          if (!text.trim()) return;
          if (running) {
            void agent.message(text);
            setText("");
          } else void agent.preview(text);
        }}>
          <label htmlFor="agent-request">{running ? "Follow-up message" : "Agent request"}</label>
          <textarea id="agent-request" ref={request} value={text} onChange={(event) => setText(event.target.value)} maxLength={2000} required />
          <div className="agent-actions">
            <button type="submit" disabled={agent.busy || (running && session?.working)}>
              {running ? "Send message" : "Review launch"}
            </button>
            {running && <button type="button" onClick={() => void agent.stop()}>Stop agent</button>}
          </div>
        </form>
      )}
      {running && (
        <p role="status">
          {session?.permissions.length ? "Agent is waiting for a permission decision." :
            session?.working ? "Agent is working." : "Agent is ready for a follow-up."}
        </p>
      )}
      {session?.permissions.map(({ id, request: pending }) => (
        <div key={id} className="agent-permission">
          <h3>Agent permission</h3>
          <p>{pending.title}</p>
          <p>{pending.effect}</p>
          <pre>{pending.target}</pre>
          <div className="agent-actions">
            <button type="button" disabled={!running || agent.busy} onClick={() => void agent.answer(id, false)}>Deny</button>
            {pending.canAllow && <button type="button" disabled={!running || agent.busy} onClick={() => void agent.answer(id, true)}>Allow once</button>}
          </div>
        </div>
      ))}
      {session && <pre className="agent-output" role="log" aria-label="Agent output">{session.output}</pre>}
      {session?.result && <AgentResult result={session.result} />}
    </section>
  );
}
