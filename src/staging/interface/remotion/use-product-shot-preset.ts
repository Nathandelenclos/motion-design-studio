import { Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import type { ThemeTokens } from "../../../theme/index.js";

export function useProductShotPreset(tokens: ThemeTokens) {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const { value, unit } = tokens.motion.entrance.$value;
  const entranceFrames = Math.max(1, Math.round(value * fps * (unit === "ms" ? 0.001 : 1)));
  const cameraEasing = tokens.motion.camera;
  const curve =
    typeof cameraEasing === "object" && cameraEasing.$type === "cubicBezier"
      ? cameraEasing.$value
      : tokens.motion.linear.$value;
  const progress = interpolate(frame, [0, entranceFrames], [0, 1], {
    easing: Easing.bezier(...curve),
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const { background, text, light, accent } = tokens.color;
  // Keep the square frame's horizontal coverage when the canvas gets narrower.
  const fit = Math.max(1, height / width);
  const position: [number, number, number] = [
    (2.4 - 1.6 * progress) * fit,
    1.1 * fit,
    (7 - 2 * progress) * fit,
  ];
  const lightPosition: [number, number, number] = [3, 5, 6];
  return {
    background: background.$value.hex,
    camera: { fov: 34, position },
    ambientLight: { intensity: 1.1 },
    keyLight: {
      color: typeof light === "object" ? light.$value.hex : text.$value.hex,
      intensity: 2.8,
      position: lightPosition,
    },
    material: {
      color: typeof accent === "object" ? accent.$value.hex : text.$value.hex,
      metalness: 0.2,
      roughness: 0.32,
    },
  };
}
