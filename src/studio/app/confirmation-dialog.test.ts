import { type ComponentProps, type ReactElement, useLayoutEffect, useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ConfirmationDialog } from "./confirmation-dialog.js";

vi.mock("react", async (importOriginal) => ({
  ...await importOriginal<typeof import("react")>(),
  useLayoutEffect: vi.fn(),
  useRef: vi.fn(),
}));

afterEach(() => vi.clearAllMocks());

it("focuses Cancel, handles the native Escape cancel event and restores focus on dismissal", () => {
  const modal = { showModal: vi.fn(), close: vi.fn() };
  const cancel = { focus: vi.fn() };
  vi.mocked(useRef).mockReturnValueOnce({ current: modal }).mockReturnValueOnce({ current: cancel });
  const trigger = { focus: vi.fn() };
  const onCancel = vi.fn();
  const onConfirm = vi.fn();
  const dialog = ConfirmationDialog({
    title: "Confirm voice generation", confirmLabel: "Generate voice-over", children: "Voice estimate",
    trigger: { current: trigger as unknown as HTMLButtonElement }, onCancel, onConfirm,
  }) as ReactElement<ComponentProps<"dialog">>;
  expect(dialog.type).toBe("dialog");
  const cleanup = vi.mocked(useLayoutEffect).mock.calls[0][0]();
  expect(modal.showModal).toHaveBeenCalledBefore(cancel.focus);
  expect(cancel.focus).toHaveBeenCalledOnce();

  const cancelEvent = { preventDefault: vi.fn() } as unknown as Parameters<NonNullable<typeof dialog.props.onCancel>>[0];
  dialog.props.onCancel?.(cancelEvent);
  expect(cancelEvent.preventDefault).toHaveBeenCalledOnce();
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onConfirm).not.toHaveBeenCalled();

  cleanup?.();
  expect(modal.close).toHaveBeenCalledBefore(trigger.focus);
  expect(trigger.focus).toHaveBeenCalledOnce();
});
