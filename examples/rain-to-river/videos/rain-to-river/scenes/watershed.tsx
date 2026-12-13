import { useTheme } from "motion-design-studio/runtime";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";

export default function Watershed() {
  const { tokens } = useTheme();
  const { background, accent, text, mountain, channel } = tokens.color;
  const highlight = typeof accent === "object" ? accent.$value.hex : text.$value.hex;
  const frame = useCurrentFrame();
  const river = interpolate(frame, [5, 48], [0, 100], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  return (
    <AbsoluteFill style={{ background: background.$value.hex, color: text.$value.hex, fontFamily: "system-ui" }}>
      <div style={{ position: "absolute", top: 54, left: 36 }}>
        <div style={{ fontSize: 14, letterSpacing: 4 }}>THE WATER CYCLE</div>
        <div style={{ fontSize: 64, lineHeight: 1.05, fontWeight: 800, marginTop: 16 }}>Rain to<br />river</div>
      </div>
      <svg viewBox="0 0 350 280" width="350" height="280" style={{ position: "absolute", right: 12, bottom: 22 }}>
        <path d="M0 249 119 92 179 158 224 112 350 249Z" fill={typeof mountain === "object" ? mountain.$value.hex : background.$value.hex} />
        <path d="m87 135 32-43 39 43-27-7-12 11-11-8Z" fill={text.$value.hex} />
        <path d="M119 137 C119 186 240 179 224 207 S137 231 167 250 S257 255 280 271"
          fill="none" stroke={typeof channel === "object" ? channel.$value.hex : background.$value.hex} strokeWidth="12" strokeLinecap="round" />
        <path d="M119 137 C119 186 240 179 224 207 S137 231 167 250 S257 255 280 271"
          fill="none" stroke={highlight} strokeWidth="9" strokeLinecap="round"
          pathLength="100" strokeDasharray="100" strokeDashoffset={100 - river} />
        {[87, 109, 131, 153].map((x, index) => {
          const y = 55 + (frame * 3 + index * 13) % 46;
          return <line key={x} x1={x} x2={x - 5} y1={y} y2={y + 10} stroke={highlight} strokeWidth="3" />;
        })}
        <path d="M80 50a16 16 0 0 1 4-31 23 23 0 0 1 45-3 17 17 0 1 1 8 34Z" fill={text.$value.hex} />
      </svg>
    </AbsoluteFill>
  );
}
