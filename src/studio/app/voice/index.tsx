import type { RefObject } from "react";
import type { VoiceQuote } from "../client.js";
import { ConfirmationDialog } from "../confirmation-dialog.js";
import { formatUsd } from "../shell/index.js";
import type { useVoice } from "./use-voice.js";
import "./voice.css";

export { useVoice } from "./use-voice.js";

type Voice = ReturnType<typeof useVoice>;

export function VoiceAction({ voice, trigger, openScript }: {
  voice: Voice;
  trigger: RefObject<HTMLButtonElement | null>;
  openScript(): void;
}) {
  const { quote, quoteReady, pending, operation, confirmation } = voice;
  const disabled = pending || !quoteReady || !quote?.canExecute || operation?.kind === "uncertain";
  const label = operation?.kind === "running" ? "Generating voice…" :
    pending ? "Preparing voice…" :
    operation?.kind === "uncertain" ? "Voice outcome uncertain" :
    quote === null ? "Generate voice · Estimate unavailable" :
    quote ? <>Generate voice ≈ <CostFigure micros={quote.estimate} />{quote.canExecute ? "" : " · Budget insufficient"}</> :
    "Estimating voice…";
  return (
    <>
      <button ref={trigger} className={disabled ? "voice-unavailable" : "primary"} type="button"
        aria-disabled={disabled} onClick={() => {
          if (disabled) return;
          openScript();
          voice.start();
        }}>
        {label}
      </button>
      {confirmation && (
        <ConfirmationDialog title="Confirm voice generation" confirmLabel="Generate voice-over" trigger={trigger}
          onCancel={voice.cancel} onConfirm={voice.confirm}>
          <dl className="voice-quote">
            <dt>Operation</dt><dd>Generate voice</dd>
            <dt>Provider</dt><dd>{confirmation.quote.provider ?? "Cached audio"}</dd>
            <dt>Scenes</dt><dd>{confirmation.quote.scenes.join(", ")}</dd>
            <dt>Estimated cost</dt><dd><CostFigure micros={confirmation.quote.estimate} /></dd>
            <dt>Maximum cost</dt><dd><CostFigure micros={confirmation.input.maxCost} /></dd>
            <dt>Remaining budget</dt><dd>{remaining(confirmation.quote)}</dd>
          </dl>
          {confirmation.quote.replacements.length > 0 && (
            <>
              <p>Files to replace</p>
              <ul className="voice-files">
                {confirmation.quote.replacements.flatMap(({ path, metadataPath }) => [path, metadataPath])
                  .map((path) => <li key={path}>{path}</li>)}
              </ul>
            </>
          )}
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
  const { operation, confirmation, quote } = voice;
  return (
    <div>
      <div role="status">
        {operation?.kind === "preparing" && "Preparing voice generation…"}
        {operation?.kind === "running" && "Generating voice…"}
        {confirmation && "Waiting for voice confirmation."}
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
