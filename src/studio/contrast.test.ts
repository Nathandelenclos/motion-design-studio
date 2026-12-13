import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const stylesheet = readFileSync(new URL("./app/studio.css", import.meta.url), "utf8");

function luminance(hex: string) {
  if (!hex) throw new Error("Missing color token");
  const values =
    hex.length === 4
      ? [...hex.slice(1)].map((digit) => digit.repeat(2))
      : hex.slice(1).match(/../g);
  if (values?.length !== 3) throw new Error(`Invalid color ${hex}`);
  const [red, green, blue] = values.map((value) => {
    const channel = Number.parseInt(value, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(front: string, back: string) {
  const a = luminance(front);
  const b = luminance(back);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function colorTokens(selector: string) {
  const declaration = stylesheet.slice(stylesheet.indexOf(`${selector} {`)).split("}")[0];
  return Object.fromEntries(
    [...declaration.matchAll(/--color-([\w-]+):\s*(#[\da-f]+)/gi)].map((match) => [
      match[1],
      match[2],
    ]),
  );
}

describe("Studio design tokens", () => {
  it("uses the Light palette for System when the operating system prefers light", () => {
    const system = '@media (prefers-color-scheme: light) {\n  :root[data-appearance="system"]';
    expect(colorTokens(system)).toEqual(colorTokens(':root[data-appearance="light"]'));
  });

  it.each([
    ["Dark", ":root"],
    ["Light", ':root[data-appearance="light"]'],
    ["System (light preference)", ':root[data-appearance="system"]'],
  ])(
    "%s appearance keeps content, control boundaries and focus legible",
    (_appearance, selector) => {
      const tokens = colorTokens(selector);
      for (const surface of ["canvas", "panel", "raised", "selected", "agent-surface"]) {
        for (const content of [
          "text",
          "muted",
          "selection",
          "selection-hover",
          "agent",
          "agent-hover",
          "danger",
          "warning",
          "success",
          "info",
        ]) {
          expect(
            contrast(tokens[content], tokens[surface]),
            `${content} on ${surface}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
        for (const control of [
          "border",
          "focus",
          "primary",
          "primary-hover",
          "selection",
          "selection-hover",
          "agent",
          "agent-hover",
        ]) {
          expect(
            contrast(tokens[control], tokens[surface]),
            `${control} on ${surface}`,
          ).toBeGreaterThanOrEqual(3);
        }
      }
      for (const role of ["primary", "selection", "agent"]) {
        for (const fill of [role, `${role}-hover`]) {
          expect(
            contrast(tokens[`on-${role}`], tokens[fill]),
            `on-${role} on ${fill}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
      for (const [graphic, ink, surface] of [
        ["scene control marker", "muted", "raised"],
        ["hovered scene control marker", "muted", "selected"],
        ["waveform", "text", "raised"],
        ["ducking hatching", "muted", "raised"],
        ["ducking legend", "muted", "panel"],
        ["budget fill", "success", "raised"],
        ["budget outline", "border", "panel"],
      ]) {
        expect(contrast(tokens[ink], tokens[surface]), graphic).toBeGreaterThanOrEqual(3);
      }
    },
  );
});
