import { useEffect, useId, useRef, useState } from "react";
import type { Appearance, StudioClient } from "../client.js";
import type { Notify } from "../shell/feedback.js";

export function useAppearance(client: StudioClient, notify: Notify) {
  const [appearance, setAppearance] = useState<Appearance>("dark");
  const [saving, setSaving] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    void client.command("appearance", {}, controller.signal).then(
      ({ appearance }) => {
        if (!controller.signal.aborted) {
          setAppearance(appearance);
          setSaving(false);
          notify("appearance");
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setSaving(false);
          notify("appearance", { role: "alert", message: "Could not load appearance." });
        }
      },
    );
    return () => controller.abort();
  }, [client, notify]);
  useEffect(() => {
    document.documentElement.dataset.appearance = appearance;
  }, [appearance]);

  return {
    appearance, saving,
    change(value: Appearance) {
      setSaving(true);
      void client.command("appearance", { appearance: value }).then(
        ({ appearance }) => {
          setAppearance(appearance);
          notify("appearance");
        },
        () => notify("appearance", { role: "alert", message: "Could not save appearance. Try again." }),
      ).finally(() => setSaving(false));
    },
  };
}

export type AppearanceControls = ReturnType<typeof useAppearance>;

export function AppearanceSelect({ appearance, saving, change, label = "Appearance" }: AppearanceControls & { label?: string }) {
  const id = useId();
  return (
    <div className="appearance">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={appearance} disabled={saving} onChange={(event) => change(event.target.value as Appearance)}
      >
        <option value="dark">Dark</option>
        <option value="light">Light</option>
        <option value="system">System</option>
      </select>
    </div>
  );
}

export function Shortcuts() {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={trigger} type="button" onClick={() => dialog.current?.showModal()}>
        Shortcuts
      </button>
      <dialog ref={dialog} aria-labelledby="shortcut-title" onClose={() => trigger.current?.focus()}>
        <h2 id="shortcut-title">Studio shortcuts</h2>
        <ShortcutList />
        <form method="dialog">
          <button className="primary" type="submit">Close</button>
        </form>
      </dialog>
    </>
  );
}

export function ShortcutList() {
  return (
    <>
      <dl>
        <dt><kbd>Ctrl</kbd> / <kbd>Cmd</kbd> + <kbd>K</kbd></dt>
        <dd>Open the command palette</dd>
        <dt><kbd>Ctrl</kbd> / <kbd>Cmd</kbd> + <kbd>Z</kbd></dt>
        <dd>Undo the last Studio edit outside an editable field</dd>
      </dl>
      <p>Focus the preview transport to use these shortcuts.</p>
      <dl>
        <dt>
          <kbd>Space</kbd>
        </dt>
        <dd>Play or pause</dd>
        <dt>
          <kbd>←</kbd> / <kbd>→</kbd>
        </dt>
        <dd>Step one frame</dd>
        <dt>
          <kbd>J</kbd> / <kbd>K</kbd> / <kbd>L</kbd>
        </dt>
        <dd>Shuttle backward, pause, or shuttle forward</dd>
      </dl>
    </>
  );
}
