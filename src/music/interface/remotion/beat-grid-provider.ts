import { createContext, createElement, type ReactNode, useContext } from "react";
import type { BeatGrid } from "../../application/music-library.js";

const context = createContext<readonly BeatGrid[]>([]);

export function BeatGridProvider({ grids, children }: { grids?: readonly BeatGrid[]; children?: ReactNode }) {
  return createElement(context.Provider, { value: grids ?? [] }, children);
}

export function useBeatGrid(): readonly BeatGrid[] {
  return useContext(context);
}
