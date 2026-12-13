import { describe, expect, it } from "vitest";
import { clampFrame, frameAtTime, shortcutAction } from "./transport.js";

describe("Preview transport", () => {
  it("restores the saved position within the replacement duration", () => {
    expect(clampFrame(41, 90)).toBe(41);
    expect(clampFrame(41, 14)).toBe(13);
    expect(clampFrame(-1, 14)).toBe(0);
  });

  it("converts typed time to the nearest frame and rejects invalid input", () => {
    expect(frameAtTime("1.37", 30, 90)).toBe(41);
    expect(frameAtTime("12", 30, 90)).toBe(89);
    expect(frameAtTime(" ", 30, 90)).toBeUndefined();
    expect(frameAtTime("1:37", 30, 90)).toBeUndefined();
  });

  it("leaves typing and native control behavior alone", () => {
    expect(shortcutAction(" ", "DIV")).toBe("toggle");
    expect(shortcutAction("ArrowLeft", "DIV")).toBe("previous");
    expect(shortcutAction("j", "DIV")).toBe("backward");
    expect(shortcutAction("ArrowRight", "INPUT")).toBeUndefined();
    expect(shortcutAction(" ", "BUTTON")).toBeUndefined();
  });
});
