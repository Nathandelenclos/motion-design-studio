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
type Permission = Extract<AgentEvent, { type: "permission" }>;
type Session = { id: string; working: boolean; output: string; outputTurn?: number; permissions: Permission[]; result?: Result };

export function applyAgentEvent(current: Session | undefined, event: Exclude<AgentEvent, { type: "ready" }>): Session | undefined {
  if (event.type === "started") return { id: event.session, working: true, output: "", permissions: [] };
  if (!current || current.id !== event.session) return current;
  switch (event.type) {
    case "message":
    case "tool-step": return current;
    case "output": {
      const separator = current.output && current.outputTurn !== event.turn ? "\n" : "";
      return { ...current, output: current.output + separator + event.text, outputTurn: event.turn };
    }
    case "working":
    case "idle": return { ...current, working: event.type === "working" };
    case "permission": return { ...current, permissions: [...current.permissions, event] };
    case "permission-ended": return { ...current, permissions: current.permissions.filter(({ id }) => id !== event.id) };
    case "finished": return { ...current, working: false, permissions: [], result: event };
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
      else setSession((current) => applyAgentEvent(current, event));
    }).then(
      () => disconnect("Agent stream closed."),
      (failure: unknown) => disconnect(failure instanceof StudioCommandFailure
        ? failure.message : "The agent stream failed. Try reconnecting."),
    );
    function disconnect(message: string) {
      if (abort.signal.aborted) return;
      setController(undefined);
      setLaunch(undefined);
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
    answer(permission: string, allow: boolean) {
      if (controller && session) return submit(() => client.command("agent-permission", { controller, session: session.id, permission, allow }));
    },
    stop() {
      if (controller && session) return submit(() => client.command("agent-stop", { controller, session: session.id }));
    },
  };
}
