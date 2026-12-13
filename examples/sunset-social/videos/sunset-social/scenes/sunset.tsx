import { useTheme } from "motion-design-studio/runtime";
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";

export default function Sunset() {
  const { tokens } = useTheme();
  const { background, accent, text, ridge, hill } = tokens.color;
  const highlight = typeof accent === "object" ? accent.$value.hex : text.$value.hex;
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const sunY = interpolate(frame, [0, durationInFrames - 1], [172, 294]);

  return (
    <AbsoluteFill style={{ background: background.$value.hex, color: text.$value.hex, fontFamily: "system-ui" }}>
      <svg viewBox="0 0 360 640" width="100%" height="100%" style={{ position: "absolute" }}>
        <circle cx="180" cy={sunY} r="96" fill={highlight} />
        <path d="M0 346 95 283 168 324 291 246 360 284V640H0Z" fill={typeof ridge === "object" ? ridge.$value.hex : background.$value.hex} />
        <path d="M0 373 104 318 235 393 360 318V640H0Z" fill={typeof hill === "object" ? hill.$value.hex : background.$value.hex} />
      </svg>
      <div style={{ position: "absolute", top: 50, width: "100%", textAlign: "center", fontSize: 16, letterSpacing: 5 }}>VISTA PARK</div>
      <div style={{ position: "absolute", left: 28, top: 396, fontSize: 60, fontWeight: 900, lineHeight: 0.9 }}>
        Sunset<br /><span style={{ color: highlight }}>07 PM</span>
      </div>
    </AbsoluteFill>
  );
}
