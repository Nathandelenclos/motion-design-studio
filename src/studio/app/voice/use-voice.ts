import { useEffect, useRef, useState } from "react";
import { type StudioClient, StudioCommandFailure, type VoiceInput, type VoiceQuote } from "../client.js";
import type { Route } from "../shell/model.js";

type Reply = Awaited<ReturnType<StudioClient["generateVoice"]>>;
type Operation =
  | { kind: "preparing" | "running" }
  | (Extract<Reply, { kind: "confirm" }> & { input: VoiceInput; route: Route })
  | Extract<Reply, { kind: "succeeded" }>
  | { kind: "failed" | "uncertain"; message: string };

export function useVoice(client: StudioClient, route: Route, quoteNeeded: boolean, revision: number, refresh: () => void) {
  const [read, setRead] = useState<{ route: Route; revision: number; quote: VoiceQuote | null }>();
  const [operations, setOperations] = useState<ReadonlyMap<string, Operation>>(new Map());
  const current = useRef(new Map<string, Operation>());
  const videoSlug = route.videoId;
  const quote = quoteNeeded && read?.route === route && read.revision === revision ? read.quote : undefined;
  const operation = videoSlug ? operations.get(videoSlug) : undefined;
  const confirmation = operation?.kind === "confirm" && operation.route === route ? operation : undefined;
  const pending = operation?.kind === "preparing" || operation?.kind === "running" || !!confirmation;

  useEffect(() => {
    if (!videoSlug || !quoteNeeded) return;
    const controller = new AbortController();
    const record = (quote: VoiceQuote | null) => {
      if (!controller.signal.aborted) setRead({ route, revision, quote });
    };
    void client.readVoiceQuote(videoSlug, controller.signal).then(record, () => record(null));
    return () => controller.abort();
  }, [client, route, videoSlug, revision, quoteNeeded]);

  function record(slug: string, operation?: Operation) {
    if (operation) current.current.set(slug, operation);
    else current.current.delete(slug);
    setOperations(new Map(current.current));
  }

  async function send(input: VoiceInput, approval?: string) {
    record(input.videoSlug, { kind: approval ? "running" : "preparing" });
    try {
      const reply = await client.generateVoice(input, approval);
      if (reply.kind === "confirm") {
        record(input.videoSlug, { ...reply, input, route });
        return;
      }
      record(input.videoSlug, reply);
    } catch (error) {
      const code = error instanceof StudioCommandFailure ? error.code : undefined;
      if (code === "provider-outcome-uncertain") {
        record(input.videoSlug, {
          kind: "uncertain",
          message: "Voice billing is uncertain. Reconcile the charge before generating voice again.",
        });
      } else if (code && code !== "internal" && error instanceof StudioCommandFailure) {
        record(input.videoSlug, { kind: "failed", message: error.message });
      } else {
        record(input.videoSlug, {
          kind: "uncertain",
          message: "Studio could not confirm the voice outcome. Check the clips and spending before generating voice again.",
        });
      }
    }
    refresh();
  }

  return {
    quote, operation, confirmation, pending,
    start() {
      if (!videoSlug || !quote?.canExecute) return;
      const active = current.current.get(videoSlug);
      if (active?.kind === "preparing" || active?.kind === "running" || active?.kind === "uncertain" ||
          (active?.kind === "confirm" && active.route === route)) return;
      void send({ videoSlug, maxCost: quote.estimate });
    },
    cancel() {
      if (confirmation && current.current.get(confirmation.input.videoSlug) === confirmation)
        record(confirmation.input.videoSlug);
    },
    confirm() {
      if (confirmation && current.current.get(confirmation.input.videoSlug) === confirmation)
        void send(confirmation.input, confirmation.approval);
    },
  };
}
