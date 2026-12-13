import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { staticFile, useDelayRender } from "remotion";
import {
  type BakedPhysicsAsset,
  decodePhysicsBake,
  type PhysicsBake,
} from "../../application/physics-replay.js";

const context = createContext<ReadonlyMap<string, PhysicsBake> | null>(null);

export async function loadPhysicsBakes(
  assets: readonly BakedPhysicsAsset[],
  resolve: (path: string) => string,
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, PhysicsBake>> {
  const bakes = new Map<string, PhysicsBake>();
  for (const { path, simulation, fingerprint } of assets) {
    const response = await fetch(resolve(path), { signal });
    if (!response.ok) throw new Error(`Could not load physics bake ${simulation}.`);
    bakes.set(
      simulation,
      decodePhysicsBake(new Uint8Array(await response.arrayBuffer()), fingerprint),
    );
  }
  return bakes;
}

export function PhysicsBakesProvider({
  bakes,
  children,
}: {
  bakes: ReadonlyMap<string, PhysicsBake>;
  children?: ReactNode;
}) {
  return createElement(context, { value: bakes }, children);
}

export function usePhysicsBake(simulation = "main"): PhysicsBake {
  const bake = useContext(context)?.get(simulation);
  if (!bake) throw new Error(`Missing physics bake ${simulation}. Run bake first.`);
  return bake;
}

export function PhysicsRenderGate({
  assets,
  children,
}: {
  assets: readonly BakedPhysicsAsset[];
  children?: ReactNode;
}) {
  const [bakes, setBakes] = useState<ReadonlyMap<string, PhysicsBake>>();
  const handle = useRef<number | null>(null);
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  useLayoutEffect(() => {
    const controller = new AbortController();
    handle.current = delayRender("Loading physics bakes");
    void loadPhysicsBakes(assets, staticFile, controller.signal).then(
      (loaded) => {
        if (!controller.signal.aborted) setBakes(loaded);
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          cancelRender(error instanceof Error ? error : "Could not load physics bakes.");
      },
    );
    return () => {
      controller.abort();
      if (handle.current !== null) continueRender(handle.current);
      handle.current = null;
    };
  }, [assets, cancelRender, continueRender, delayRender]);
  useLayoutEffect(() => {
    if (bakes && handle.current !== null) {
      continueRender(handle.current);
      handle.current = null;
    }
  }, [bakes, continueRender]);
  return bakes ? createElement(PhysicsBakesProvider, { bakes }, children) : null;
}
