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
import { startThemeFontRender, type ThemeFontResult } from "./theme-font-render.js";

export { readTheme, type Theme, type ThemeTokens } from "../../application/theme.js";

const ThemeContext = createContext<Theme | null>(null);

export function ThemeProvider({
  theme,
  children,
}: {
  theme: Theme;
  children?: ReactNode;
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
  const [result, setResult] = useState<ThemeFontResult | null>(null);
  const attempt = useRef<ReturnType<typeof startThemeFontRender> | null>(null);
  const { delayRender, continueRender, cancelRender } = useDelayRender();

  useLayoutEffect(() => {
    const current = startThemeFontRender(
      declarations,
      { delayRender, continueRender, cancelRender },
      setResult,
    );
    attempt.current = current;
    return () => {
      attempt.current = null;
      current.cleanup();
    };
  }, [declarations, delayRender, continueRender, cancelRender]);

  useLayoutEffect(() => {
    if (result !== null) attempt.current?.commit(result);
  });

  return Array.isArray(result) ? children : null;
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
