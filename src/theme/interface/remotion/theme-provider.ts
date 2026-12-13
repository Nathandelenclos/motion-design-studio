import {
  createContext,
  createElement,
  type ReactElement,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Html5Audio, staticFile, useDelayRender } from "remotion";
import { resolveThemeSound, type Theme, type ThemeFont } from "../../application/theme.js";
import { loadThemeFont } from "./load-theme-font.js";

const ThemeContext = createContext<Theme | null>(null);

export function ThemeProvider({
  theme,
  children,
}: {
  theme: Theme;
  children: ReactNode;
}): ReactElement {
  const fonts = theme.tokens.$extensions?.["motion-design-studio"]?.fonts;
  return createElement(
    ThemeContext,
    { value: theme },
    fonts?.length
      ? createElement(ThemeFontGate, {
          key: JSON.stringify(fonts),
          fonts,
          children,
        })
      : children,
  );
}

function ThemeFontGate({
  fonts,
  children,
}: {
  fonts: readonly ThemeFont[];
  children: ReactNode;
}): ReactNode {
  // The key changes when any font declaration changes, starting a fresh load.
  const [declarations] = useState(fonts);
  const [status, setStatus] = useState<"loading" | "ready" | Error>("loading");
  const pending = useRef<number | null>(null);
  const { delayRender, continueRender, cancelRender } = useDelayRender();

  useLayoutEffect(() => {
    let active = true;
    let registered: FontFace[] = [];
    pending.current = delayRender("Loading local theme fonts");
    Promise.all(declarations.map(loadThemeFont)).then(
      (faces) => {
        if (!active) return;
        registered = faces;
        for (const face of faces) document.fonts.add(face);
        setStatus("ready");
      },
      (error: Error) => {
        if (active) setStatus(error);
      },
    );
    return () => {
      active = false;
      for (const face of registered) document.fonts.delete(face);
      if (pending.current !== null) continueRender(pending.current);
      pending.current = null;
    };
  }, [declarations, delayRender, continueRender]);

  useLayoutEffect(() => {
    if (status instanceof Error) cancelRender(status);
    if (status === "ready" && pending.current !== null) {
      // Only release the frame once React has committed the scene with its fonts.
      continueRender(pending.current);
      pending.current = null;
    }
  }, [status, cancelRender, continueRender]);

  return status === "ready" ? children : null;
}

export function useTheme(): Theme {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error("useTheme() needs a ThemeProvider around the scene");
  return theme;
}

export function ThemeSound({ name }: { name: string }): ReactElement {
  return createElement(Html5Audio, {
    src: staticFile(resolveThemeSound(useTheme(), name)),
  });
}
