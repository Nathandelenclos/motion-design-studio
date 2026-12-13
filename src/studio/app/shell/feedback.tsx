import { type ReactNode, type RefObject, useCallback, useEffect, useState } from "react";
import type { ConnectionState } from "../client.js";

export type Notice = { role: "status" | "alert"; message: string; action?: ReactNode };
type Source = "connection" | "project" | "appearance" | "undo";
type ActiveNotice = Notice & { version: number };
type Notices = Partial<Record<Source, ActiveNotice>>;
type Dismiss = (source: Source, notice: ActiveNotice) => void;
export type Notify = (source: Source, notice?: Notice) => void;

export const connectionLabels: Record<ConnectionState, string> = {
  connected: "Connected",
  reconnecting: "Reconnecting",
  expired: "Expired",
  disconnected: "Disconnected",
};

const connectionNotices: Record<ConnectionState, Notice> = {
  connected: { role: "status", message: "Reconnected to project changes." },
  reconnecting: { role: "status", message: "Reconnecting to project changes…" },
  expired: { role: "alert", message: "Studio session expired. Run pnpm dev again to reopen it." },
  disconnected: { role: "alert", message: "Live updates disconnected. Reload Studio to reconnect." },
};

export function connectionNotice(previous: ConnectionState, next: ConnectionState) {
  return previous === next ? undefined : connectionNotices[next];
}

export function updateNotices(current: Notices, source: Source, notice?: Notice): Notices {
  const previous = current[source];
  if (!previous && !notice) return current;
  return { ...current, [source]: notice && { ...notice, version: (previous?.version ?? 0) + 1 } };
}

export function useToasts() {
  const [notices, setNotices] = useState<Notices>({});
  const notify = useCallback<Notify>((source, notice) => {
    setNotices((current) => updateNotices(current, source, notice));
  }, []);
  const dismiss = useCallback<Dismiss>((source, notice) => {
    setNotices((current) => current[source] === notice ? updateNotices(current, source) : current);
  }, []);
  return { notices, notify, dismiss };
}

function Toast({ source, notice, dismiss, restoreFocus }: {
  source: Source;
  notice: ActiveNotice;
  dismiss: Dismiss;
  restoreFocus(node: HTMLDivElement | null): () => void;
}) {
  const { role, message, action } = notice;
  useEffect(() => {
    if (role !== "status") return;
    const timer = setTimeout(() => dismiss(source, notice), 10_000);
    return () => clearTimeout(timer);
  }, [dismiss, notice, role, source]);

  return (
    <div className="toast" data-priority={role} ref={restoreFocus}>
      <p>{message}</p>
      <div className="toast-actions">
        {action}
        <button type="button" aria-label={`Dismiss ${source} notification`} onClick={() => dismiss(source, notice)}>
          Dismiss
        </button>
      </div>
    </div>
  );
}

export function ToastStack({ notices, dismiss, focusTarget }: {
  notices: Notices;
  dismiss: Dismiss;
  focusTarget: RefObject<HTMLElement | null>;
}) {
  const restoreFocus = useCallback((node: HTMLDivElement | null) => () => {
    if (node?.contains(document.activeElement)) focusTarget.current?.focus();
  }, [focusTarget]);
  const items = (["connection", "project", "appearance", "undo"] as const).flatMap((source) => {
    const notice = notices[source];
    return notice ? [{ source, notice }] : [];
  });
  return (
    <>
      {(["status", "alert"] as const).map((role) => (
        <div key={role} className="toast-announcements" role={role} data-testid={`studio-${role}-announcements`} aria-atomic="false">
          {items.filter(({ notice }) => notice.role === role).map(({ source, notice }) => (
            <span key={`${source}-${notice.version}`}>{notice.message}</span>
          ))}
        </div>
      ))}
      {items.length > 0 && (
        <section className="toast-stack" aria-label="Studio notifications">
          {items.map(({ source, notice }) => (
            <Toast key={`${source}-${notice.version}`} source={source} notice={notice} dismiss={dismiss} restoreFocus={restoreFocus} />
          ))}
        </section>
      )}
    </>
  );
}
