import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { VoiceQuote } from "../client.js";
import { VoiceAction, VoiceFeedback } from "./index.js";
import type { useVoice } from "./use-voice.js";

const quote: VoiceQuote = {
  operation: "generate-narration", provider: "openai", scenes: ["intro"], replacements: [],
  estimate: 20, maxCost: null, remainingBudget: 50, canExecute: true,
};
const ready: ReturnType<typeof useVoice> = {
  quote, quoteReady: true, operation: undefined, confirmation: undefined, pending: false,
  start: vi.fn(), cancel: vi.fn(), confirm: vi.fn(),
};

function action(voice: ReturnType<typeof useVoice>) {
  return renderToStaticMarkup(createElement(VoiceAction, {
    voice, trigger: createRef<HTMLButtonElement>(), openScript: vi.fn(),
  }));
}

describe("VoiceAction", () => {
  it("keeps the visible estimate during a refresh and disables the old quote", () => {
    expect(action(ready)).toContain('aria-disabled="false">Generate voice ≈ <span class="voice-cost">$0.00002</span>');
    expect(action({ ...ready, quoteReady: false }))
      .toContain('aria-disabled="true">Generate voice ≈ <span class="voice-cost">$0.00002</span>');
  });

  it("keeps the action available after an unapproved failure and displays the reason", () => {
    const voice: ReturnType<typeof useVoice> = {
      ...ready, operation: { kind: "failed", message: "Could not reach Studio." },
    };
    expect(action(voice)).toContain('aria-disabled="false">Generate voice');
    expect(renderToStaticMarkup(createElement(VoiceFeedback, { voice, refresh: vi.fn() })))
      .toContain('role="alert">Could not reach Studio.</p>');
  });

  it("names the effect and formats every cost in the confirmation", () => {
    const read = { route: { screen: "Video" as const, videoId: "example" }, revision: 1, quote, signal: new AbortController().signal };
    const confirmation = {
      kind: "confirm" as const, input: { videoSlug: "example", maxCost: 30 }, approval: "fixture", read,
      quote: { ...quote, maxCost: 30, replacements: [{
        path: "videos/example/audio/narration-intro.wav", metadataPath: "videos/example/audio/narration-intro.json",
      }] },
    };
    const html = action({ ...ready, operation: confirmation, confirmation, pending: true });
    expect(html).toContain('<dialog aria-label="Confirm voice generation">');
    expect(html).toContain(">Generate voice-over</button>");
    expect(html).toContain('Estimated cost</dt><dd><span class="voice-cost">$0.00002</span>');
    expect(html).toContain('Maximum cost</dt><dd><span class="voice-cost">$0.00003</span>');
    expect(html).toContain('Remaining budget</dt><dd><span class="voice-cost">$0.00005</span>');
    expect(html).toContain('<ul class="voice-files"><li>videos/example/audio/narration-intro.wav</li>');
  });
});
