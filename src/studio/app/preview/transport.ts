export function clampFrame(frame: number, duration: number): number {
  return Math.min(Math.max(0, frame), Math.max(0, duration - 1));
}

export function formatTimecode(frame: number, fps: number): string {
  const seconds = Math.floor(frame / fps);
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}.${String(frame % fps).padStart(2, "0")}`;
}

export function frameAtTime(input: string, fps: number, duration: number): number | undefined {
  if (!/^\d+(?:\.\d+)?$/.test(input.trim())) return;
  const seconds = Number(input);
  if (!Number.isFinite(seconds)) return;
  return clampFrame(Math.round(seconds * fps), duration);
}

export function shortcutAction(key: string, targetTag: string) {
  if (["INPUT", "SELECT", "TEXTAREA", "BUTTON", "A", "SUMMARY"].includes(targetTag)) return;
  switch (key.toLowerCase()) {
    case " ":
      return "toggle";
    case "arrowleft":
      return "previous";
    case "arrowright":
      return "next";
    case "j":
      return "backward";
    case "k":
      return "pause";
    case "l":
      return "forward";
  }
}
