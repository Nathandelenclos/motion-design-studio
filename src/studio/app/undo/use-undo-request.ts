import { useCallback, useRef, useState } from "react";
import {
  StudioApprovalRequired,
  StudioCommandFailure,
  type StudioClient,
} from "../client.js";

type UndoEdit = { id: number; path: string };
type UndoChallenge = { edit: UndoEdit; approval: StudioApprovalRequired };
type UndoState =
  | { kind: "idle" }
  | { kind: "status"; message: string }
  | { kind: "confirm"; challenge: UndoChallenge }
  | { kind: "failure"; message: string; edit?: UndoEdit };

export function useUndoRequest(
  client: StudioClient,
  onRestored: (path: string) => void,
) {
  const [state, setState] = useState<UndoState>({ kind: "idle" });
  const running = useRef(false);

  const submit = useCallback(
    async (confirmed?: UndoChallenge) => {
      if (running.current) return;
      running.current = true;
      setState({ kind: "status", message: "Checking the last Studio edit…" });
      let edit = confirmed?.edit;
      try {
        edit ??= (await client.command("studio-undo-state", {})) ?? undefined;
        if (!edit) {
          setState({ kind: "status", message: "No Studio edit to undo." });
          return;
        }
        const { path } = await client.command(
          "studio-undo",
          { id: edit.id },
          undefined,
          confirmed?.approval.approval,
        );
        setState({
          kind: "status",
          message: `Undid the last edit to ${path}.`,
        });
        onRestored(path);
      } catch (error) {
        if (error instanceof StudioApprovalRequired && edit) {
          setState({ kind: "confirm", challenge: { edit, approval: error } });
        } else {
          setState({
            kind: "failure",
            message:
              error instanceof StudioCommandFailure
                ? error.message
                : "Could not undo the Studio edit.",
            edit,
          });
        }
      } finally {
        running.current = false;
      }
    },
    [client, onRestored],
  );

  function dismiss() {
    setState((current) =>
      current.kind === "confirm" ? { kind: "idle" } : current,
    );
  }
  return { state, submit, dismiss };
}
