import { describe, expect, it } from "vitest";
import { receiveMessage, studioMessage, previewMessage } from "./protocol.js";

describe("Preview message boundary", () => {
  const frame = {} as Window;
  const origin = "http://127.0.0.1:8002";
  const event = { origin, source: frame, data: { type: "frame", frame: 17 } };

  it("accepts a frame only from the preview window at the expected origin", () => {
    expect(receiveMessage(event, frame, origin, previewMessage)).toEqual(event.data);
    expect(
      receiveMessage({ ...event, origin: "http://127.0.0.1:8003" }, frame, origin, previewMessage),
    ).toBeUndefined();
    expect(
      receiveMessage({ ...event, source: {} as Window }, frame, origin, previewMessage),
    ).toBeUndefined();
    expect(
      receiveMessage(
        { ...event, data: { type: "frame", frame: -1 } },
        frame,
        origin,
        previewMessage,
      ),
    ).toBeUndefined();
    expect(
      receiveMessage(
        { ...event, data: { type: "command", name: "render" } },
        frame,
        origin,
        previewMessage,
      ),
    ).toBeUndefined();
  });

  it("validates playback messages before touching the player", () => {
    expect(studioMessage.safeParse({ type: "seek", frame: 8 }).success).toBe(true);
    expect(studioMessage.safeParse({ type: "seek", frame: 8, approval: "ignored" }).success).toBe(
      false,
    );
    expect(studioMessage.safeParse({ type: "rate", rate: Infinity }).success).toBe(false);
  });
});
