import type { Video } from "../client.js";

export function videoMetadata({ format: { width, height }, durationInFrames, fps }: Pick<Video, "format" | "durationInFrames" | "fps">) {
  let divisor = width;
  let remainder = height;
  while (remainder) [divisor, remainder] = [remainder, divisor % remainder];
  const seconds = Number((durationInFrames / fps).toFixed(2));
  return {
    ratio: width / height,
    detail: `${width / divisor}:${height / divisor} · ${width} × ${height} · ${fps} fps · ${seconds} s`,
  };
}
