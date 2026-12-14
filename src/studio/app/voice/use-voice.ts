import { useLayoutEffect, useRef, useState } from "react";
import { type StudioClient, StudioCommandFailure, type VoiceInput, type VoiceQuote } from "../client.js";
import type { Route } from "../shell/index.js";

type Reply = Awaited<ReturnType<StudioClient["generateVoice"]>>;
type QuoteRead = { route: Route; revision: number; quote: VoiceQuote | null; signal: AbortSignal };
type Operation =
  | { kind: "preparing"; read: QuoteRead }
  | { kind: "running" }
  | (Extract<Reply, { kind: "confirm" }> & { input: VoiceInput; read: QuoteRead })
  | Extract<Reply, { kind: "succeeded" }>
  | { kind: "failed" | "uncertain"; message: string };

export function useVoice(client: StudioClient, route: Route, quoteNeeded: boolean, revision: number, refresh: () => void) {
  const [read, setRead] = useState<QuoteRead>();
  const [operations, setOperations] = useState<ReadonlyMap<string, Operation>>(new Map());
  const current = useRef(new Map<string, Operation>());
  const videoSlug = route.videoId;
  const displayedRead = quoteNeeded && read?.route === route ? read : undefined;
  const freshRead = displayedRead?.revision === revision && !displayedRead.signal.aborted ? displayedRead : undefined;
  const quote = displayedRead?.quote;
  const active = videoSlug ? operations.get(videoSlug) : undefined;
  const operation = active && "read" in active && active.read !== freshRead ? undefined : active;
  const confirmation = operation?.kind === "confirm" ? operation : undefined;
  const pending = operation?.kind === "preparing" || operation?.kind === "running" || !!confirmation;

  useLayoutEffect(() => {
    if (!videoSlug || !quoteNeeded) return;
    const controller = new AbortController();
    const record = (quote: VoiceQuote | null) => {
      if (!controller.signal.aborted) setRead({ route, revision, quote, signal: controller.signal });
    };
    void client.readVoiceQuote(videoSlug, controller.signal).then(record, () => record(null));
    return () => controller.abort();
  }, [client, route, videoSlug, revision, quoteNeeded]);

  function record(slug: string, operation?: Operation) {
    if (operation) current.current.set(slug, operation);
    else current.current.delete(slug);
    setOperations(new Map(current.current));
  }

  async function send(read: QuoteRead, input: VoiceInput, approval?: string) {
    const attempt: Operation = approval ? { kind: "running" } : { kind: "preparing", read };
    const isCurrent = () => current.current.get(input.videoSlug) === attempt;
    record(input.videoSlug, attempt);
    try {
      const reply = await client.generateVoice(input, approval);
      if (reply.kind === "confirm") {
        if (isCurrent()) record(input.videoSlug, read.signal.aborted ? undefined : { ...reply, input, read });
        return;
      }
      if (isCurrent()) record(input.videoSlug, reply);
    } catch (error) {
      if (!isCurrent()) return;
      if (!approval && read.signal.aborted) {
        record(input.videoSlug);
        return;
      }
      const code = error instanceof StudioCommandFailure ? error.code : undefined;
      if (approval && code === "provider-outcome-uncertain") {
        record(input.videoSlug, {
          kind: "uncertain",
          message: "Voice billing is uncertain. Reconcile the charge before generating voice again.",
        });
      } else if (approval && (!code || code === "internal")) {
        record(input.videoSlug, {
          kind: "uncertain",
          message: "Studio could not confirm the voice outcome. Check the clips and spending before generating voice again.",
        });
      } else {
        record(input.videoSlug, {
          kind: "failed",
          message: error instanceof StudioCommandFailure ? error.message : "Studio could not prepare voice generation. Try again.",
        });
        if (!approval && (!code || code === "internal")) return;
      }
    }
    refresh();
  }

  return {
    quote, quoteReady: !!freshRead, operation, confirmation, pending,
    start() {
      if (!videoSlug || !freshRead?.quote?.canExecute || freshRead.signal.aborted) return;
      const active = current.current.get(videoSlug);
      if (active?.kind === "running" || active?.kind === "uncertain" ||
          (active && "read" in active && active.read === freshRead)) return;
      void send(freshRead, { videoSlug, maxCost: freshRead.quote.estimate });
    },
    cancel() {
      if (confirmation && current.current.get(confirmation.input.videoSlug) === confirmation)
        record(confirmation.input.videoSlug);
    },
    confirm() {
      if (confirmation && !confirmation.read.signal.aborted &&
          current.current.get(confirmation.input.videoSlug) === confirmation)
        void send(confirmation.read, confirmation.input, confirmation.approval);
    },
  };
}
