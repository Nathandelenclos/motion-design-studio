import { type ReactNode, useCallback, useState } from "react";
import type { ConnectionState } from "../client.js";

export type Notice = { role: "status" | "alert"; message: string; action?: ReactNode };
type Source = "connection" | "project" | "appearance" | "undo";
type Notices = Partial<Record<Source, Notice & { version: number }>>;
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
  return { notices, notify };
}

function restoreToastFocus(node: HTMLDivElement | null) {
  return () => {
    if (node?.contains(document.activeElement)) {
      document.getElementById("studio-options-trigger")?.focus();
    }
  };
}

export function ToastStack({ notices, dismiss }: { notices: Notices; dismiss(source: Source): void }) {
  const items = (["connection", "project", "appearance", "undo"] as const).flatMap((source) => {
    const notice = notices[source];
    return notice ? [{ source, ...notice }] : [];
  });
  return (
    <>
      {(["status", "alert"] as const).map((role) => (
        <div key={role} className="toast-announcements" role={role} aria-atomic="false">
          {items.filter((notice) => notice.role === role).map(({ source, message, version }) => (
            <span key={`${source}-${version}`}>{message}</span>
          ))}
        </div>
      ))}
      {items.length > 0 && (
        <section className="toast-stack" aria-label="Studio notifications">
          {items.map(({ source, message, role, action, version }) => (
            <div className="toast" data-priority={role} key={`${source}-${version}`} ref={restoreToastFocus}>
              <p>{message}</p>
              <div className="toast-actions">
                {action}
                <button type="button" aria-label={`Dismiss ${source} notification`} onClick={() => dismiss(source)}>
                  Dismiss
                </button>
              </div>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
