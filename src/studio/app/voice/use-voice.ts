import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { type StudioClient, StudioCommandFailure, type VoiceInput, type VoiceQuote } from "../client.js";
import type { Route } from "../shell/model.js";

type Reply = Awaited<ReturnType<StudioClient["generateVoice"]>>;
type QuoteRead = { route: Route; revision: number; quote: VoiceQuote | null; signal: AbortSignal };
export type VoiceApproval = {
  id: number;
  at: number;
  quote: VoiceQuote;
  ceiling: number;
  status: "pending" | "confirming" | "approved" | "cancelled" | "expired" | "refused" | "unconfirmed";
};
type Operation =
  | { kind: "preparing"; read: QuoteRead }
  | { kind: "running" }
  | (Extract<Reply, { kind: "confirm" }> & { input: VoiceInput; read: QuoteRead; card: VoiceApproval })
  | Extract<Reply, { kind: "succeeded" }>
  | { kind: "failed" | "uncertain"; message: string };
type VideoVoice = { operation?: Operation; approvals: VoiceApproval[] };

export function useVoice(client: StudioClient, route: Route, quoteNeeded: boolean, revision: number, refresh: () => void) {
  const [read, setRead] = useState<QuoteRead>();
  const [operations, setOperations] = useState<ReadonlyMap<string, VideoVoice>>(new Map());
  const current = useRef(new Map<string, VideoVoice>());
  const videoSlug = route.videoId;
  const displayedRead = quoteNeeded && read?.route === route ? read : undefined;
  const freshRead = displayedRead?.revision === revision && !displayedRead.signal.aborted ? displayedRead : undefined;
  const quote = displayedRead?.quote;
  const voice = videoSlug ? operations.get(videoSlug) : undefined;
  const active = voice?.operation;
  const operation = active && "read" in active && active.read !== freshRead ? undefined : active;
  const confirmation = operation?.kind === "confirm" ? operation : undefined;
  const pending = operation?.kind === "preparing" || operation?.kind === "running" || !!confirmation;
  const record = useCallback((slug: string, operation?: Operation, card?: VoiceApproval) => {
    const approvals = current.current.get(slug)?.approvals ?? [];
    current.current.set(slug, { operation, approvals: !card ? approvals : card.id > approvals.length
      ? [...approvals, card] : approvals.with(card.id - 1, card) });
    setOperations(new Map(current.current));
  }, []);

  useLayoutEffect(() => {
    if (!videoSlug || !quoteNeeded) return;
    const controller = new AbortController();
    const recordQuote = (quote: VoiceQuote | null) => {
      if (!controller.signal.aborted) setRead({ route, revision, quote, signal: controller.signal });
    };
    void client.readVoiceQuote(videoSlug, controller.signal).then(recordQuote, () => recordQuote(null));
    return () => {
      controller.abort();
      const active = current.current.get(videoSlug)?.operation;
      if (active?.kind === "confirm" && active.read.signal === controller.signal) {
        record(videoSlug, undefined, { ...active.card, status: "expired" });
      }
    };
  }, [client, route, videoSlug, revision, quoteNeeded, record]);

  async function send(read: QuoteRead, input: VoiceInput, confirmed?: typeof confirmation) {
    const slug = input.videoSlug;
    const attempt: Operation = confirmed ? { kind: "running" } : { kind: "preparing", read };
    const isCurrent = () => current.current.get(slug)?.operation === attempt;
    const updateCard = (status: VoiceApproval["status"]) => confirmed && { ...confirmed.card, status };
    record(slug, attempt, updateCard("confirming"));
    try {
      const reply = await client.generateVoice(input, confirmed?.approval);
      if (!isCurrent()) return;
      if (reply.kind === "confirm") {
        if (read.signal.aborted) record(slug);
        else {
          const card: VoiceApproval = {
            id: (current.current.get(slug)?.approvals.length ?? 0) + 1, at: performance.now(),
            quote: reply.quote, ceiling: input.maxCost, status: "pending",
          };
          record(slug, { ...reply, input, read, card }, card);
        }
        return;
      }
      record(slug, reply, updateCard("approved"));
    } catch (error) {
      if (!isCurrent()) return;
      if (!confirmed && read.signal.aborted) {
        record(slug);
        return;
      }
      const code = error instanceof StudioCommandFailure ? error.code : undefined;
      const invoked = error instanceof StudioCommandFailure && error.invocationId !== undefined;
      if (confirmed && code === "provider-outcome-uncertain") {
        record(slug, {
          kind: "uncertain",
          message: "Voice billing is uncertain. Reconcile the charge before generating voice again.",
        }, updateCard(invoked ? "approved" : "unconfirmed"));
      } else if (confirmed && (!code || code === "internal")) {
        record(slug, {
          kind: "uncertain",
          message: "Studio could not confirm the voice outcome. Check the clips and spending before generating voice again.",
        }, updateCard(invoked ? "approved" : "unconfirmed"));
      } else {
        record(slug, {
          kind: "failed",
          message: error instanceof StudioCommandFailure ? error.message : "Studio could not prepare voice generation. Try again.",
        }, updateCard(invoked ? "approved" : code === "conflict" ? "expired" : "refused"));
        if (!confirmed && (!code || code === "internal")) return;
      }
    }
    refresh();
  }

  return {
    quote, quoteReady: !!freshRead, operation: operation?.kind === "confirm" ? { kind: "confirm" as const } : operation,
    approvals: voice?.approvals ?? [], pending,
    start() {
      if (!videoSlug || !freshRead?.quote?.canExecute || freshRead.signal.aborted) return;
      const active = current.current.get(videoSlug)?.operation;
      if (active?.kind === "running" || active?.kind === "uncertain" ||
          (active && "read" in active && active.read === freshRead)) return;
      void send(freshRead, { videoSlug, maxCost: freshRead.quote.estimate });
    },
    cancel(id: number) {
      if (confirmation?.card.id === id && current.current.get(confirmation.input.videoSlug)?.operation === confirmation)
        record(confirmation.input.videoSlug, undefined, { ...confirmation.card, status: "cancelled" });
    },
    confirm(id: number) {
      if (confirmation?.card.id === id && !confirmation.read.signal.aborted &&
          current.current.get(confirmation.input.videoSlug)?.operation === confirmation)
        void send(confirmation.read, confirmation.input, confirmation);
    },
  };
}
