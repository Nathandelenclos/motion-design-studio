import { createElement } from "react";
import { useCurrentFrame } from "remotion";
import type { Caption } from "../../../narration/index.js";
import type { ThemeTokens } from "../../../theme/index.js";

export function SubtitleOverlay({ captions, fps, tokens }: {
  captions: readonly Caption[];
  fps: number;
  tokens: ThemeTokens;
}) {
  const frame = useCurrentFrame();
  const cueFrame = (seconds: number) => Number((seconds * fps).toFixed(6));
  const caption = captions.find(({ startSeconds, endSeconds }) =>
    cueFrame(startSeconds) <= frame && frame < cueFrame(endSeconds),
  );
  if (!caption) return null;

  const font = tokens.type.body.$value;
  const { value, unit } = tokens.space.inset.$value;
  const inset = `${value}${unit}`;
  return createElement("div", {
    style: {
      position: "absolute",
      zIndex: 1,
      bottom: inset,
      left: inset,
      right: inset,
      pointerEvents: "none",
      textAlign: "center",
      fontFamily: typeof font === "string" ? font : font.join(", "),
      fontSize: "clamp(24px, 5vmin, 80px)",
      lineHeight: 1.2,
    },
  }, createElement("span", {
    style: {
      color: tokens.color.text.$value.hex,
      backgroundColor: tokens.color.background.$value.hex,
      boxDecorationBreak: "clone",
      paddingInline: "0.35em",
      overflowWrap: "anywhere",
    },
  }, caption.text));
}
