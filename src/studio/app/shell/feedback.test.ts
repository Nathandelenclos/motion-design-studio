import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { connectionNotice, ToastStack, updateNotices } from "./feedback.js";

it("announces connection changes once, with severity determined by the new state", () => {
  expect(connectionNotice("connected", "connected")).toBeUndefined();
  expect(connectionNotice("connected", "reconnecting")?.role).toBe("status");
  expect(connectionNotice("reconnecting", "reconnecting")).toBeUndefined();
  expect(connectionNotice("reconnecting", "connected")).toMatchObject({
    role: "status",
    message: "Reconnected to project changes.",
  });
  expect(connectionNotice("reconnecting", "expired")?.role).toBe("alert");
  expect(connectionNotice("expired", "expired")).toBeUndefined();
  expect(connectionNotice("reconnecting", "disconnected")?.role).toBe("alert");
});

it("mounts both live regions before feedback and keeps actions outside announcements", () => {
  const render = (notices: Parameters<typeof ToastStack>[0]["notices"]) =>
    renderToStaticMarkup(createElement(ToastStack, { notices, dismiss: () => {}, focusTarget: { current: null } }));
  expect(render({})).toContain('role="status" data-testid="studio-status-announcements" aria-atomic="false"></div>');
  expect(render({})).toContain('role="alert" data-testid="studio-alert-announcements" aria-atomic="false"></div>');
  const html = render({
    connection: { role: "status", message: "Reconnected", version: 1 },
    project: {
      role: "alert", message: "Could not read", version: 1,
      action: createElement("button", { type: "button" }, "Retry"),
    },
  });
  expect(html).toMatch(/role="status"[^>]*><span>Reconnected<\/span><\/div>/);
  expect(html).toMatch(/role="alert"[^>]*><span>Could not read<\/span><\/div>/);
  expect(html).toContain(">Retry</button>");
  expect(html).toContain('aria-label="Dismiss project notification"');
});

it("keeps an error through unrelated updates and can announce the same failure on retry", () => {
  const failure = { role: "alert", message: "Project unavailable" } as const;
  const failed = updateNotices({}, "project", failure);
  const reconnected = updateNotices(failed, "connection", connectionNotice("reconnecting", "connected"));
  expect(reconnected.project).toBe(failed.project);
  const retried = updateNotices(reconnected, "project", failure);
  expect(retried.project).toEqual({ ...failure, version: 2 });
  const cleared = updateNotices(retried, "project");
  expect(cleared.project).toBeUndefined();
  expect(cleared.connection).toBe(retried.connection);
  expect(updateNotices(cleared, "project", failure).project).toEqual({ ...failure, version: 1 });
});
