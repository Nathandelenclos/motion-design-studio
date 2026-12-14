import { useRef, useState } from "react";
import type { VoiceQuote } from "../client.js";
import { ConfirmationDialog } from "../confirmation-dialog.js";
import { formatUsd } from "../shell/model.js";
import type { useVoice, VoiceApproval } from "./use-voice.js";
import "./voice.css";

export { useVoice } from "./use-voice.js";

type Voice = ReturnType<typeof useVoice>;

export function VoiceAction({ voice, openAgent }: {
  voice: Voice;
  openAgent(): void;
}) {
  const { quote, quoteReady, pending, operation } = voice;
  const disabled = pending || !quoteReady || !quote?.canExecute || operation?.kind === "uncertain";
  const label = operation?.kind === "running" ? "Generating voice…" :
    operation?.kind === "confirm" ? "Awaiting voice approval" :
    pending ? "Preparing voice…" :
    operation?.kind === "uncertain" ? "Voice outcome uncertain" :
    quote === null ? "Generate voice · Estimate unavailable" :
    quote ? <>Generate voice ≈ <CostFigure micros={quote.estimate} />{quote.canExecute ? "" : " · Budget insufficient"}</> :
    "Estimating voice…";
  return (
    <button className={disabled ? "voice-unavailable" : "primary"} type="button"
      aria-disabled={disabled} onClick={() => {
        if (disabled) return;
        openAgent();
        voice.start();
      }}>
      {label}
    </button>
  );
}

export type VoiceApprovalActions = Pick<Voice, "approvals" | "cancel" | "confirm">;

const approvalLabels: Record<VoiceApproval["status"], string> = {
  pending: "Awaiting approval",
  confirming: "Submitting approval…",
  approved: "Approval accepted",
  cancelled: "Approval cancelled",
  expired: "Approval expired or changed. Request a new quote.",
  refused: "Approval refused",
  unconfirmed: "Approval outcome unconfirmed",
};

function VoicePlan({ card: { quote, ceiling } }: { card: VoiceApproval }) {
  return (
    <>
      <dl className="voice-quote">
        <dt>Operation</dt><dd>Generate voice</dd>
        <dt>Provider</dt><dd>{quote.provider ?? "Cached audio"}</dd>
        <dt>Scenes</dt><dd>{quote.scenes.join(", ")}</dd>
        <dt>Estimated cost</dt><dd><CostFigure micros={quote.estimate} /></dd>
        <dt>Maximum cost</dt><dd><CostFigure micros={ceiling} /></dd>
        <dt>Remaining budget</dt><dd>{remaining(quote)}</dd>
      </dl>
      {quote.replacements.length > 0 && (
        <>
          <p>Files to replace</p>
          <ul className="voice-files">
            {quote.replacements.flatMap(({ path, metadataPath }) => [path, metadataPath])
              .map((path) => <li key={path}>{path}</li>)}
          </ul>
        </>
      )}
    </>
  );
}

export function VoiceApprovalCard({ card, headingId, cancel, confirm }: {
  card: VoiceApproval;
  headingId: string;
} & Pick<VoiceApprovalActions, "cancel" | "confirm">) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [reviewing, setReviewing] = useState(false);
  const pending = card.status === "pending";
  return (
    <>
      <h3 id={headingId} ref={heading} tabIndex={-1}>Voice approval</h3>
      <p role="status">{approvalLabels[card.status]}</p>
      <VoicePlan card={card} />
      {pending && <div className="agent-actions">
        <button type="button" aria-label="Approve voice generation" onClick={() => setReviewing(true)}>Approve</button>
        <button type="button" aria-label="Cancel voice generation" onClick={() => { heading.current?.focus(); cancel(card.id); }}>Cancel</button>
      </div>}
      {pending && reviewing && (
        <ConfirmationDialog title="Confirm voice generation" confirmLabel="Generate voice-over" trigger={heading}
          onCancel={() => { setReviewing(false); cancel(card.id); }}
          onConfirm={() => { setReviewing(false); confirm(card.id); }}>
          <VoicePlan card={card} />
        </ConfirmationDialog>
      )}
    </>
  );
}

function CostFigure({ micros }: { micros: number }) {
  return <span className="voice-cost">{formatUsd(micros)}</span>;
}

function remaining(quote: VoiceQuote) {
  return quote.remainingBudget === null ? "No budget set" : <CostFigure micros={quote.remainingBudget} />;
}

export function VoiceFeedback({ voice, refresh }: { voice: Voice; refresh(): void }) {
  const { operation, quote } = voice;
  return (
    <div>
      <div role="status">
        {operation?.kind === "preparing" && "Preparing voice generation…"}
        {operation?.kind === "running" && "Generating voice…"}
        {operation?.kind === "confirm" && "Waiting for voice confirmation."}
        {operation?.kind === "succeeded" && "Voice generation complete."}
      </div>
      {operation?.kind === "succeeded" && operation.result.clips.length > 0 && (
        <ul className="voice-files">
          {operation.result.clips.map(({ path }) => <li key={path}>{path}</li>)}
        </ul>
      )}
      {(operation?.kind === "failed" || operation?.kind === "uncertain") && <p role="alert">{operation.message}</p>}
      {quote === null && (
        <>
          <p>Voice estimate unavailable.</p>
          <button type="button" onClick={refresh}>Refresh voice estimate</button>
        </>
      )}
      {quote && !quote.canExecute && (
        <p>Voice generation requires a sufficient project budget. Estimate <CostFigure micros={quote.estimate} />. Remaining budget {remaining(quote)}.</p>
      )}
    </div>
  );
}
