import type { ThemeFont } from "../../application/theme.js";
import { loadThemeFont } from "./load-theme-font.js";

export type ThemeFontResult = FontFace[] | Error;

export function startThemeFontRender(
  fonts: readonly ThemeFont[],
  render: {
    delayRender: (label: string) => number;
    continueRender: (handle: number) => void;
    cancelRender: (error: Error) => void;
  },
  publish: (result: ThemeFontResult) => void,
) {
  let pending: number | null = render.delayRender("Loading local theme fonts");
  let active = true;
  let registered: FontFace[] = [];
  let result: ThemeFontResult | null = null;
  const fontSet = document.fonts;

  function release() {
    if (pending === null) return;
    render.continueRender(pending);
    pending = null;
  }

  Promise.all(fonts.map(loadThemeFont))
    .then((faces) => {
      if (!active) return;
      registered = faces;
      for (const face of faces) fontSet.add(face);
      result = faces;
      publish(faces);
    })
    .catch((error: Error) => {
      if (!active) return;
      result = error;
      publish(error);
    });

  return {
    commit(committed: ThemeFontResult) {
      // Suspense can replay effects while React still holds an earlier result.
      if (committed !== result || pending === null) return;
      if (committed instanceof Error) {
        render.cancelRender(committed);
        return;
      }
      release();
    },
    cleanup() {
      active = false;
      result = null;
      for (const face of registered) fontSet.delete(face);
      release();
    },
  };
}
