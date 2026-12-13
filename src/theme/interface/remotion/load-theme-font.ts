import { staticFile } from "remotion";
import type { ThemeFont } from "../../application/theme.js";

export async function loadThemeFont({ family, file, style, weight }: ThemeFont): Promise<FontFace> {
  try {
    return await new FontFace(family, `url(${JSON.stringify(staticFile(file))})`, {
      style,
      weight: weight?.toString(),
    }).load();
  } catch (cause) {
    throw new Error(`Could not load theme font "${family}" from ${file}`, {
      cause,
    });
  }
}
