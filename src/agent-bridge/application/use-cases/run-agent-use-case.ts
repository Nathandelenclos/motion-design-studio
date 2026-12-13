import {
  type AgentConnection,
  type AgentEvent,
  type AgentLaunch,
  type FrameComment,
  type Permission,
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
  before?: Worktree;
  connection?: AgentConnection;
  connecting?: Promise<AgentConnection>;
  finishing?: Promise<void>;
  busy: boolean;
  permissions: Map<string, (allow: boolean) => void>;
};

export class RunAgentUseCase {
  private session?: Session;
  private closed = false;
  private readonly streams = new Map<string, (event: AgentEvent) => void>();

  constructor(private readonly ports: {
    project: string;
    id(): string;
    digest(input: unknown): string;
    configure(): Promise<AgentLaunch>;
    comments(videoSlug: string): Promise<{ revision: string | null; comments: FrameComment[] }>;
    worktree(): Promise<Worktree | undefined>;
    audit(session: string, decision: string): void;
    expirePermission(deny: () => void): () => void;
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
        project: launch.redact(this.ports.project),
        video: launch.redact(input.videoSlug),
        request: input.request,
        comments,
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
      before, busy: true, permissions: new Map(),
    };
    this.session = session;
    this.ports.audit(session.id, "approved");
    this.send(session, { type: "started", session: session.id });
    try {
      session.connecting = snapshot.launch.connect({
        output: (text) => this.send(session, { type: "output", session: session.id, text }),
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
    this.send(session, { type: "working", session: session.id });
    void session.connection?.prompt(text, comments).then(
      () => {
        if (session.finishing) return;
        session.busy = false;
        this.send(session, { type: "idle", session: session.id });
      },
      () => { void this.finish(session, "The agent turn failed."); },
    );
  }

  private permission(session: Session, request: Permission): Promise<boolean> {
    if (session.finishing || session.permissions.size >= 16) return Promise.resolve(false);
    const id = this.ports.id();
    return new Promise((resolve) => {
      const answer = (allow: boolean) => {
        cancelExpiry();
        session.permissions.delete(id);
        const permitted = allow && request.canAllow;
        this.ports.audit(session.id, permitted ? "permission-allowed" : "permission-denied");
        this.send(session, { type: "permission-ended", session: session.id, id });
        resolve(permitted);
      };
      const cancelExpiry = this.ports.expirePermission(() => answer(false));
      session.permissions.set(id, answer);
      this.send(session, { type: "permission", session: session.id, id, request });
    });
  }

  answer(controller: string, id: string, permission: string, allow: boolean) {
    const answer = this.current(controller, id).permissions.get(permission);
    if (!answer) throw new AgentSessionError("This permission request has ended.");
    answer(allow);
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
      for (const answer of session.permissions.values()) answer(false);
      const connection = session.connection ?? await session.connecting?.catch(() => undefined);
      const cleaned = await connection?.close().catch(() => false);
      const review = reviewChanges(session.before, await this.ports.worktree().catch(() => undefined));
      const { redact } = session;
      this.ports.audit(session.id, cleaned === false ? "cleanup-uncertain" : reason);
      this.send(session, {
        type: "finished", session: session.id, reason, cleanupUncertain: cleaned === false,
        review: {
          ...review,
          staged: review.staged === null ? null : redact(review.staged),
          unstaged: review.unstaged === null ? null : redact(review.unstaged),
          untracked: review.untracked.map(redact),
        },
      });
      if (cleaned === false) this.closed = true;
      if (this.session === session) this.session = undefined;
    });
    return session.finishing;
  }
}
