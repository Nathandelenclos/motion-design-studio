import {
  type AgentConnection,
  type AgentEvent,
  type AgentLaunch,
  type FrameComment,
  type Permission,
  type PermissionOutcome,
  reviewChanges,
  type Worktree,
} from "../agent-session.js";

export class AgentSessionError extends Error {}

type Start = { controller: string; videoSlug: string; request: string };
type Session = {
  id: string;
  controller: string;
  abort: AbortController;
  redact: AgentLaunch["redact"];
  display: AgentLaunch["display"];
  before?: Worktree;
  connection?: AgentConnection;
  connecting?: Promise<AgentConnection>;
  finishing?: Promise<void>;
  busy: boolean;
  turn: number;
  permissions: Map<string, (outcome: PermissionOutcome) => void>;
};

export class RunAgentUseCase {
  private session?: Session;
  private closed = false;
  private readonly streams = new Map<string, (event: AgentEvent) => void>();

  constructor(private readonly ports: {
    project: string;
    projectLabel: string;
    id(): string;
    digest(input: unknown): string;
    configure(): Promise<AgentLaunch>;
    comments(videoSlug: string): Promise<{ revision: string | null; comments: FrameComment[] }>;
    worktree(): Promise<Worktree | undefined>;
    audit(session: string, decision: string): void;
    expirePermission(deny: () => void): { cancel(): void; expired(): boolean };
  }) {}

  subscribe(send: (event: AgentEvent) => void) {
    if (this.closed || this.streams.size >= 16) return;
    const controller = this.ports.id();
    this.streams.set(controller, send);
    send({ type: "ready", controller });
    return () => {
      this.streams.delete(controller);
      if (this.session?.controller === controller) void this.finish(this.session, "Controller disconnected.");
    };
  }

  private send(session: Session, event: AgentEvent) {
    this.streams.get(session.controller)?.(event);
  }

  private checkStart({ controller }: Start) {
    if (this.closed || !this.streams.has(controller)) throw new AgentSessionError("Connect the agent panel to Studio first.");
    if (this.session) throw new AgentSessionError("Studio already has an agent session.");
  }

  private async snapshot(input: Start) {
    const [launch, { revision, comments }] = await Promise.all([
      this.ports.configure(), this.ports.comments(input.videoSlug),
    ]);
    this.checkPrompt(launch.redact, input.request, comments);
    return {
      launch, comments,
      revision: this.ports.digest([this.ports.project, input, launch.revision, revision]),
    };
  }

  async preview(input: Start) {
    this.checkStart(input);
    const { launch, comments, revision } = await this.snapshot(input);
    this.checkStart(input);
    return {
      revision,
      details: {
        agent: launch.name,
        project: launch.display(this.ports.projectLabel),
        video: launch.display(input.videoSlug),
        request: launch.display(input.request),
        comments: comments.map((comment) => ({ ...comment, text: launch.display(comment.text) })),
      },
    };
  }

  async start(input: Start, revision: string) {
    this.checkStart(input);
    const before = await this.ports.worktree();
    const snapshot = await this.snapshot(input);
    if (snapshot.revision !== revision) throw new AgentSessionError("The launch changed. Review it again.");
    this.checkStart(input);
    const session: Session = {
      id: this.ports.id(), controller: input.controller, abort: new AbortController(), redact: snapshot.launch.redact,
      display: snapshot.launch.display, before, busy: true, turn: 0, permissions: new Map(),
    };
    this.session = session;
    this.ports.audit(session.id, "approved");
    this.send(session, { type: "started", session: session.id });
    try {
      session.connecting = snapshot.launch.connect({
        output: (text) => this.send(session, { type: "output", session: session.id, turn: session.turn, text }),
        step: (step) => this.send(session, { type: "tool-step", session: session.id, turn: session.turn, ...step }),
        permission: (request) => this.permission(session, request),
        permissionDenied: () => this.ports.audit(session.id, "permission-denied"),
        terminated: (reason) => { void this.finish(session, reason); },
      }, session.abort.signal);
      session.connection = await session.connecting;
      if (!session.finishing) this.prompt(session, input.request, snapshot.comments);
    } catch {
      void this.finish(session, "Could not start the configured agent.");
    }
    return { session: session.id };
  }

  private current(controller: string, id: string) {
    const session = this.session;
    if (!session || session.controller !== controller || session.id !== id || session.finishing)
      throw new AgentSessionError("This agent session is unavailable.");
    return session;
  }

  private checkPrompt(redact: AgentLaunch["redact"], text: string, comments: FrameComment[] = []) {
    if (redact(text) !== text || comments.some((comment) => redact(comment.text) !== comment.text)) {
      throw new AgentSessionError("Remove the credential from the request or frame comments before sending it to the agent.");
    }
  }

  message(controller: string, id: string, text: string) {
    const session = this.current(controller, id);
    if (session.busy) throw new AgentSessionError("Wait for the current agent turn.");
    this.checkPrompt(session.redact, text);
    this.prompt(session, text);
  }

  private prompt(session: Session, text: string, comments?: FrameComment[]) {
    session.busy = true;
    const turn = ++session.turn;
    this.send(session, { type: "message", session: session.id, turn, text: session.display(text) });
    this.send(session, { type: "working", session: session.id });
    void session.connection?.prompt(text, comments).then(
      () => {
        if (session.finishing) return;
        for (const answer of session.permissions.values()) answer("expired");
        session.busy = false;
        this.send(session, { type: "idle", session: session.id });
      },
      () => { void this.finish(session, "The agent turn failed."); },
    );
  }

  private permission(session: Session, request: Permission) {
    if (session.finishing) return;
    if (session.permissions.size >= 16) {
      this.ports.audit(session.id, "permission-denied");
      return;
    }
    const id = this.ports.id();
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const answer = (decision: PermissionOutcome) => {
      if (!session.permissions.delete(id)) return;
      const outcome = expiry.expired() ? "expired" : decision;
      expiry.cancel();
      const permitted = outcome === "approved" && request.canAllow;
      this.ports.audit(session.id, outcome === "expired" ? "permission-expired" : permitted ? "permission-allowed" : "permission-denied");
      this.send(session, {
        type: "permission-ended", session: session.id, id,
        outcome: outcome === "approved" && !permitted ? "denied" : outcome,
      });
      resolve(permitted);
    };
    const expiry = this.ports.expirePermission(() => answer("expired"));
    session.permissions.set(id, answer);
    this.send(session, { type: "permission", session: session.id, id, request });
    return { decision: promise, deny: () => answer("denied") };
  }

  answer(controller: string, id: string, permission: string, allow: boolean) {
    const answer = this.current(controller, id).permissions.get(permission);
    if (!answer) throw new AgentSessionError("This permission request has ended.");
    answer(allow ? "approved" : "denied");
  }

  async stop(controller: string, id: string) {
    await this.finish(this.current(controller, id), "Stopped.");
  }

  async close() {
    this.closed = true;
    if (this.session) await this.finish(this.session, "Studio closed.");
    this.streams.clear();
  }

  private finish(session: Session, reason: string) {
    session.finishing ??= Promise.resolve().then(async () => {
      session.abort.abort();
      for (const answer of session.permissions.values()) answer("expired");
      const connection = session.connection ?? await session.connecting?.catch(() => undefined);
      const cleaned = await connection?.close().catch(() => false);
      const review = reviewChanges(session.before, await this.ports.worktree().catch(() => undefined), session);
      this.ports.audit(session.id, cleaned === false ? "cleanup-uncertain" : reason);
      this.send(session, {
        type: "finished", session: session.id, reason, cleanupUncertain: cleaned === false,
        review,
      });
      if (cleaned === false) this.closed = true;
      if (this.session === session) this.session = undefined;
    });
    return session.finishing;
  }
}
