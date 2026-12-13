import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useCurrentFrame } from "remotion";
import { expect, it, vi } from "vitest";
import { type PhysicsBake, useBakedTransform } from "./physics-replay.js";

vi.mock("remotion", () => ({ useCurrentFrame: vi.fn() }));

function Box({ bake }: { bake: PhysicsBake }) {
  const { position } = useBakedTransform(bake, 0);
  return createElement("span", null, position[1]);
}

it("selects a baked transform from the current Remotion frame after a seek", () => {
  const bake: PhysicsBake = {
    frameCount: 3,
    bodyCount: 1,
    fingerprint: "a".repeat(64),
    bakeKey: "b".repeat(64),
    transform: (frame) => ({ position: [0, [4, 3, 1][frame], 0], rotation: [0, 0, 0, 1] }),
  };
  const render = (frame: number) => {
    vi.mocked(useCurrentFrame).mockReturnValue(frame);
    return renderToStaticMarkup(createElement(Box, { bake }));
  };
  expect([render(1), render(2), render(1)]).toEqual([
    "<span>3</span>",
    "<span>1</span>",
    "<span>3</span>",
  ]);
});
