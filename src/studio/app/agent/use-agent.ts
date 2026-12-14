import { useEffect, useState } from "react";
import { z } from "zod";
import { agentEvent, type AgentEvent } from "../../../agent-bridge/index.js";
import { StudioApprovalRequired, StudioCommandFailure, type StudioClient } from "../client.js";

const launchDetails = z.object({
  agent: z.enum(["Claude Code", "Codex"]), project: z.string(), video: z.string(), request: z.string(),
  comments: z.array(z.object({ id: z.uuid(), startFrame: z.int(), endFrame: z.int(), text: z.string() })),
});
type Launch = { input: { controller: string; videoSlug: string; request: string }; approval: string; warning: string; details: z.infer<typeof launchDetails> };
type Result = Extract<AgentEvent, { type: "finished" }>;
type PermissionOutcome = Extract<AgentEvent, { type: "permission-ended" }>["outcome"];
export type Entry = {
  at: number;
  event: Extract<AgentEvent, { type: "message" | "output" | "tool-step" | "permission" | "finished" }>;
  outcome?: PermissionOutcome;
};
type Session = { id: string; working: boolean; entries: Entry[]; result?: Result };

function expirePermissions(entries: Entry[]): Entry[] {
  return entries.map((entry) => entry.event.type === "permission" && !entry.outcome
    ? { ...entry, outcome: "expired" } : entry);
}

export function applyAgentEvent(current: Session | undefined, event: Exclude<AgentEvent, { type: "ready" }>, at: number): Session | undefined {
  if (event.type === "started") {
    if (current && (!current.result || current.id === event.session)) return current;
    return { id: event.session, working: true, entries: [] };
  }
  if (!current || current.id !== event.session || current.result) return current;
  const { entries } = current;
  switch (event.type) {
    case "message": return { ...current, entries: [...entries, { at, event }] };
    case "output": {
      const index = entries.findLastIndex(({ event: previous }) => previous.type === "output" && previous.turn === event.turn);
      const previous = entries[index];
      return { ...current, entries: previous?.event.type === "output"
        ? entries.with(index, { ...previous, event: { ...event, text: previous.event.text + event.text } })
        : [...entries, { at, event }] };
    }
    case "tool-step": {
      const index = entries.findIndex(({ event: previous }) => previous.type === "tool-step" && previous.id === event.id);
      const previous = entries[index];
      if (!previous) return { ...current, entries: [...entries, { at, event }] };
      if (previous.event.type !== "tool-step" || previous.event.turn !== event.turn ||
          previous.event.kind !== event.kind || previous.event.status === "completed" ||
          previous.event.status === "failed" || (previous.event.status === "in_progress" && event.status === "pending")) return current;
      return { ...current, entries: entries.with(index, { ...previous, event }) };
    }
    case "working":
    case "idle": return { ...current, working: event.type === "working" };
    case "permission": return entries.some(({ event: previous }) => previous.type === "permission" && previous.id === event.id)
      ? current : { ...current, entries: [...entries, { at, event }] };
    case "permission-ended": return { ...current, entries: entries.map((entry) =>
      entry.event.type === "permission" && entry.event.id === event.id && !entry.outcome ? { ...entry, outcome: event.outcome } : entry) };
    case "finished": return { ...current, working: false, entries: [...expirePermissions(entries), { at, event }], result: event };
  }
}

export function useAgent(client: StudioClient, videoSlug: string) {
  const [controller, setController] = useState<string>();
  const [session, setSession] = useState<Session>();
  const [launch, setLaunch] = useState<Launch>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [connection, retry] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Reconnect opens a new controlling stream.
  useEffect(() => {
    const abort = new AbortController();
    void client.watchAgent(abort.signal, (value) => {
      const parsed = agentEvent.safeParse(value);
      if (abort.signal.aborted || !parsed.success) return;
      const event = parsed.data;
      if (event.type === "ready") setController(event.controller);
      else {
        const at = performance.now();
        setSession((current) => applyAgentEvent(current, event, at));
      }
    }).then(
      () => disconnect("Agent stream closed."),
      (failure: unknown) => disconnect(failure instanceof StudioCommandFailure
        ? failure.message : "The agent stream failed. Try reconnecting."),
    );
    function disconnect(message: string) {
      if (abort.signal.aborted) return;
      setController(undefined);
      setLaunch(undefined);
      setSession((current) => current && { ...current, working: false, entries: expirePermissions(current.entries) });
      setError(message);
    }
    return () => abort.abort();
  }, [client, connection]);

  async function submit(action: () => Promise<unknown>) {
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Studio could not complete the agent command.");
    } finally {
      setBusy(false);
    }
  }

  return {
    session, launch, error, busy, connected: Boolean(controller),
    reconnect() {
      setSession(undefined);
      setError("");
      retry((value) => value + 1);
    },
    cancel() { setLaunch(undefined); },
    preview(request: string) {
      if (!controller) return;
      const input = { controller, videoSlug, request };
      return submit(async () => {
        try {
          await client.command("agent-start", input);
        } catch (failure) {
          if (!(failure instanceof StudioApprovalRequired)) throw failure;
          const details = launchDetails.safeParse(failure.preview);
          if (!details.success) throw new Error("Studio returned an invalid launch preview.");
          setLaunch({ input, details: details.data, approval: failure.approval, warning: failure.message });
        }
      });
    },
    start() {
      if (!launch) return;
      setLaunch(undefined);
      return submit(() => client.command("agent-start", launch.input, undefined, launch.approval));
    },
    message(text: string) {
      if (controller && session) return submit(() => client.command("agent-message", { controller, session: session.id, text }));
    },
    answer(sessionId: string, permission: string, allow: boolean) {
      if (!controller || busy || session?.id !== sessionId || session.result) return;
      const pending = session.entries.find(({ event, outcome }) => event.type === "permission" && event.id === permission && !outcome);
      if (pending?.event.type === "permission" && (!allow || pending.event.request.canAllow)) {
        return submit(() => client.command("agent-permission", { controller, session: sessionId, permission, allow }));
      }
    },
    stop() {
      if (controller && session) return submit(() => client.command("agent-stop", { controller, session: session.id }));
    },
  };
}
