import { type ReactNode, type Ref, useImperativeHandle, useLayoutEffect, useState } from "react";

const tabs = ["Agent", "Script", "Comments", "Details"] as const;
type Tab = (typeof tabs)[number];
const panelId = (tab: Tab) => `inspector-${tab.toLowerCase()}`;

const focusTabs = new Map<string, Tab>([
  ["agent-request", "Agent"],
  ["agent-conversation", "Agent"],
  ["script-title", "Script"],
  ["comments-title", "Comments"],
]);

export type InspectorHandle = { focus(target: string): boolean };

export function Inspector({
  ref,
  announcement,
  panel,
}: {
  ref?: Ref<InspectorHandle>;
  announcement: string;
  panel(tab: Tab, active: boolean): ReactNode;
}) {
  const [selection, select] = useState<{ tab: Tab; target?: string }>({ tab: "Agent" });
  useImperativeHandle(ref, () => ({
    focus(target) {
      const tab = focusTabs.get(target);
      if (!tab) return false;
      select({ tab, target });
      return true;
    },
  }), []);
  useLayoutEffect(() => {
    const { target, tab } = selection;
    if (!target) return;
    const destination = document.getElementById(target) ??
      (tab === "Agent" ? document.getElementById("agent-title") : null) ??
      document.getElementById(panelId(tab));
    destination?.focus();
  }, [selection]);

  return (
    <aside className="inspector" aria-label="Inspector">
      <p className="agent-announcement" role="status">{announcement}</p>
      <div className="inspector-tabs" role="tablist" aria-label="Inspector sections">
        {tabs.map((tab, index) => (
          <button
            key={tab}
            id={`${panelId(tab)}-tab`}
            type="button"
            role="tab"
            aria-selected={selection.tab === tab}
            aria-controls={panelId(tab)}
            tabIndex={selection.tab === tab ? 0 : -1}
            onClick={() => select({ tab })}
            onKeyDown={(event) => {
              const last = tabs.length - 1;
              let next: number;
              switch (event.key) {
                case "ArrowLeft":
                  next = index === 0 ? last : index - 1;
                  break;
                case "ArrowRight":
                  next = index === last ? 0 : index + 1;
                  break;
                case "Home":
                  next = 0;
                  break;
                case "End":
                  next = last;
                  break;
                default:
                  return;
              }
              const destination = tabs[next];
              event.preventDefault();
              select({ tab: destination });
              document.getElementById(`${panelId(destination)}-tab`)?.focus();
            }}
          >
            {tab}
          </button>
        ))}
      </div>
      {tabs.map((tab) => (
        <div
          key={tab}
          role="tabpanel"
          aria-labelledby={`${panelId(tab)}-tab`}
          id={panelId(tab)}
          hidden={selection.tab !== tab}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: The ARIA tabs pattern puts the panel in the tab order so its leading content is reachable.
          tabIndex={0}
        >
          {panel(tab, selection.tab === tab)}
        </div>
      ))}
    </aside>
  );
}
