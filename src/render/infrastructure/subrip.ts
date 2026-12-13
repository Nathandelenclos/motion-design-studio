import type { Caption } from "../../narration/index.js";

export function toSubRip(captions: readonly Caption[]): string {
  const cues: string[] = [];
  for (const { text, startSeconds, endSeconds } of captions) {
    const start = Math.round(startSeconds * 1000);
    const end = Math.round(endSeconds * 1000);
    if (start >= end) continue;
    const plainText = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    cues.push(`${cues.length + 1}\n${timestamp(start)} --> ${timestamp(end)}\n${plainText}\n`);
  }
  return cues.join("\n");
}

function timestamp(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  const fields = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return `${fields.map((field) => String(field).padStart(2, "0")).join(":")},${String(milliseconds % 1000).padStart(3, "0")}`;
}
