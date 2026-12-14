import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { StudioClient } from "../client.js";
import { type VoiceApprovalActions, VoiceApprovalCard } from "../voice/index.js";
import { type Entry, useAgent } from "./use-agent.js";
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
        <button type="button" aria-label="Cancel agent launch" onClick={cancel}>Cancel</button>
        <button type="button" onClick={start}>Start agent</button>
      </div>
    </div>
  );
}

function AgentResult({ result }: { result: Result }) {
  const { reason, cleanupUncertain, review } = result;
  return (
    <>
      <p role="status">{reason}</p>
      {cleanupUncertain && <p role="alert">Studio could not confirm that all agent processes exited.</p>}
      <h3>Project changes</h3>
      {review.priorEdits && <p>The worktree contained edits before launch.</p>}
      {review.uncertain && <p>Studio cannot reliably attribute changes to this agent session.</p>}
      {review.staged && <FileDiffs diff={review.staged} source="Staged" />}
      {review.unstaged && <FileDiffs diff={review.unstaged} source="Unstaged" />}
      {review.untracked.length > 0 && (
        <>
          <h4>Untracked files</h4>
          <ul>{review.untracked.map((path) => <li key={path}><code>{path}</code></li>)}</ul>
        </>
      )}
      {!review.uncertain && review.staged === null && review.unstaged === null && !review.untracked.length && <p>No changes detected.</p>}
    </>
  );
}

function FileDiffs({ diff, source }: { diff: NonNullable<Result["review"]["staged"]>; source: "Staged" | "Unstaged" }) {
  return (
    <>
      <h4>{source} diff</h4>
      {diff.files.map(({ path, additions, removals, lines }) => (
        <details key={path}>
          <summary><code>{path}</code> <span>+{additions} / −{removals}</span></summary>
          {lines?.length ? <pre>{lines.join("\n")}</pre> : <p>Text diff unavailable.</p>}
        </details>
      ))}
      {diff.omitted && <p>Some changes could not be displayed safely.</p>}
      {!diff.files.length && !diff.omitted && <p>{source} changes cleared.</p>}
    </>
  );
}

const toolStatus = { pending: "Pending", in_progress: "In progress", completed: "Completed", failed: "Failed" };
const permissionStatus = { approved: "Approved", denied: "Denied", expired: "Expired" };

function ConversationEntry({ entry: { event, outcome }, headingId, disabled, answer }: {
  entry: Entry;
  headingId: string;
  disabled: boolean;
  answer: Agent["answer"];
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const focusedAction = useRef(false);
  useEffect(() => {
    if (outcome && focusedAction.current && document.activeElement === document.body) heading.current?.focus();
  }, [outcome]);
  function decide(allow: boolean) {
    if (event.type === "permission") void answer(event.session, event.id, allow);
  }
  switch (event.type) {
    case "message":
    case "output": return <><h3>{event.type === "message" ? "You" : "Agent reply"}</h3><p className="agent-message">{event.text}</p></>;
    case "tool-step": return <><h3>{event.title}</h3><p>Tool · {event.kind} · {toolStatus[event.status]}</p></>;
    case "finished": return <AgentResult result={event} />;
    case "permission": return (
      <>
        <h3 id={headingId} ref={heading} tabIndex={-1}>Agent permission</h3>
        <p>{event.request.title}</p>
        <p>Effect: {event.request.effect}</p>
        <pre>{event.request.target}</pre>
        <p role="status">{outcome ? permissionStatus[outcome] : "Awaiting decision"}</p>
        {!outcome && <div className="agent-actions">
          {[false, ...(event.request.canAllow ? [true] : [])].map((allow) => {
            const label = allow ? "Allow once" : "Deny";
            return (
              <button type="button" key={String(allow)} aria-disabled={disabled}
                aria-label={`${label}: ${event.request.title} (${event.request.target})`}
                onFocus={() => { focusedAction.current = true; }}
                onBlur={(event) => { if (event.relatedTarget) focusedAction.current = false; }}
                onClick={() => { if (!disabled) decide(allow); }}>
                {label}
              </button>
            );
          })}
        </div>}
      </>
    );
  }
}

function entryKey({ event }: Entry) {
  if ("id" in event) return `${event.type}-${event.session}-${event.id}`;
  if ("turn" in event) return `${event.type}-${event.session}-${event.turn}`;
  return `${event.type}-${event.session}`;
}

export type AgentStatus = { videoId: string; label: string };

export function AgentPanel({ client, videoSlug, active, voice, onAnnouncement, onStatus, onFinished }: {
  client: StudioClient;
  videoSlug: string;
  active: boolean;
  voice?: VoiceApprovalActions;
  onAnnouncement(message: string): void;
  onStatus(status: AgentStatus): void;
  onFinished(): void;
}) {
  const agent = useAgent(client, videoSlug);
  const [text, setText] = useState("");
  const request = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLFormElement>(null);
  const prefix = useId();
  const previous = useRef<string[]>([]);
  const session = agent.session;
  const running = Boolean(session && !session.result && agent.connected);
  const entries = session?.entries;
  const approvals = voice?.approvals.length ? voice.approvals : undefined;
  const pending = useMemo(() => [
    ...(entries ?? []).filter(({ event, outcome }) => event.type === "permission" && !outcome)
      .map((entry) => ({ at: entry.at, key: entryKey(entry), announcement: "Agent permission requested." })),
    ...(approvals ?? []).filter((card) => card.status === "pending")
      .map((card) => ({ at: card.at, key: `voice-${card.id}`, announcement: "Studio voice approval requested." })),
  ].sort((a, b) => a.at - b.at), [entries, approvals]);
  const waitingForPermission = entries?.some(({ event, outcome }) => event.type === "permission" && !outcome);
  const submitDisabled = agent.busy || (running && Boolean(session?.working));
  const items = [
    ...(entries ?? []).map((entry) => ({
      at: entry.at, key: entryKey(entry),
      className: entry.event.type === "message" ? "agent-card" : "agent-card agent-card-tinted",
      content: <ConversationEntry entry={entry} headingId={`${prefix}-${entryKey(entry)}`}
        disabled={!running || agent.busy} answer={agent.answer} />,
    })),
    ...(voice ? voice.approvals.map((card) => ({
      at: card.at, key: `voice-${card.id}`, className: "agent-card agent-card-studio",
      content: <VoiceApprovalCard card={card} headingId={`${prefix}-voice-${card.id}`}
        cancel={voice.cancel} confirm={voice.confirm} />,
    })) : []),
  ].sort((a, b) => a.at - b.at);
  useEffect(() => {
    const seen = previous.current;
    const fresh = pending.find(({ key }) => !seen.includes(key));
    previous.current = pending.map(({ key }) => key);
    if (!fresh) {
      if (seen.length && !pending.length) onAnnouncement("");
      return;
    }
    onAnnouncement(fresh.announcement);
    if (!seen.length && active && (log.current?.contains(document.activeElement) ||
        composer.current?.contains(document.activeElement))) {
      document.getElementById(`${prefix}-${fresh.key}`)?.focus();
    }
  }, [active, onAnnouncement, pending, prefix]);
  const label = !agent.connected ? agent.error ? "Disconnected" : "Connecting…" :
    waitingForPermission ? "Waiting for permission" : session?.working ? "Working" : "Ready";
  useEffect(() => onStatus({ videoId: videoSlug, label }), [onStatus, videoSlug, label]);
  const result = session?.result;
  useEffect(() => { if (result) onFinished(); }, [result, onFinished]);
  return (
    <section className="panel agent-panel" aria-labelledby="agent-title">
      <h2 id="agent-title" className="agent-heading" tabIndex={-1}>Agent</h2>
      {!agent.connected && !agent.error && <p role="status">Connecting to Studio…</p>}
      {agent.error && <p role="alert">{agent.error}</p>}
      {!agent.connected && agent.error && <button type="button" onClick={agent.reconnect}>Reconnect</button>}
      <div className="agent-announcement" role="status" aria-atomic="false" aria-live="polite">
        {entries?.map((entry) => entry.event.type === "tool-step" && entry.event.status === "failed" && (
          <p key={entryKey(entry)}>Agent tool failed: {entry.event.title}</p>
        ))}
      </div>
      <div id="agent-conversation" ref={log} role="log" aria-label="Agent conversation" aria-live="off" tabIndex={-1}>
        {items.length > 0 && (
          // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics when list markers are hidden.
          <ol className="agent-conversation" role="list">
            {items.map(({ key, className, content }) => (
              <li key={key} className={className}>{content}</li>
            ))}
          </ol>
        )}
      </div>
      {agent.launch ? (
        <LaunchConfirmation launch={agent.launch} start={() => {
          setText("");
          void agent.start();
          log.current?.focus();
        }} cancel={() => {
          agent.cancel();
          requestAnimationFrame(() => request.current?.focus());
        }} />
      ) : agent.connected && (
        <form ref={composer} onSubmit={(event) => {
          event.preventDefault();
          if (submitDisabled || !text.trim()) return;
          if (running) {
            void agent.message(text);
            setText("");
          } else void agent.preview(text);
        }}>
          <label htmlFor="agent-request">{running ? "Follow-up message" : "Agent request"}</label>
          <textarea id="agent-request" ref={request} value={text} onChange={(event) => setText(event.target.value)} maxLength={2000} required />
          <div className="agent-actions">
            <button type="submit" aria-disabled={submitDisabled}>
              {running ? "Send message" : "Review launch"}
            </button>
            {running && <button type="button" onClick={() => void agent.stop()}>Stop agent</button>}
          </div>
        </form>
      )}
      {running && (
        <p role="status">
          {waitingForPermission ? "Agent is waiting for a permission decision." :
            session?.working ? "Agent is working." : "Agent is ready for a follow-up."}
        </p>
      )}
    </section>
  );
}
