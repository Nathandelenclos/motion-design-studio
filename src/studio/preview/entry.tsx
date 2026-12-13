import { Player, type PlayerRef } from "@remotion/player";
import {
  type ComponentType,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { Sequence, staticFile } from "remotion";
import type * as Runtime from "../../runtime/index.js";
import type { BakedPhysicsAsset } from "../../staging/index.js";
import {
  type LoadPreview,
  type PlaybackRate,
  type PreviewMessage,
  receiveMessage,
  studioMessage,
} from "../protocol.js";
import { readWaveforms } from "./waveform.js";

type ThemeRuntime = Pick<typeof Runtime, "readTheme" | "ThemeProvider" | "BeatGridProvider">;
type ScenesContext = {
  runtime: ThemeRuntime;
  components: Map<string, ComponentType<Runtime.SceneTimingProps>>;
};
type SceneProps = Pick<LoadPreview, "scenes" | "beatGrids"> & { theme: Runtime.Theme };

const context = createContext<ScenesContext | null>(null);

function Scenes({ scenes, theme, beatGrids }: SceneProps) {
  const sources = useContext(context);
  if (!sources) throw new Error("Missing video scenes");
  const { runtime, components } = sources;
  return (
    <runtime.ThemeProvider theme={theme}>
      <runtime.BeatGridProvider grids={beatGrids}>
        {scenes.map(({ id, from, duration, wordTimings }) => {
          const Scene = components.get(id);
          if (!Scene || duration === 0) return null;
          return (
            <Sequence key={id} from={from} durationInFrames={duration}>
              <Scene wordTimings={wordTimings ?? []} sceneStartFrame={from} />
            </Sequence>
          );
        })}
      </runtime.BeatGridProvider>
    </runtime.ThemeProvider>
  );
}

function PreviewPlayer({
  origin,
  runtime,
  reply,
}: {
  origin: string;
  runtime: ThemeRuntime;
  reply(message: PreviewMessage): void;
}) {
  const [video, setVideo] = useState<LoadPreview & { theme: Runtime.Theme }>();
  const [rate, setRate] = useState<PlaybackRate>(1);
  const player = useRef<PlayerRef>(null);
  const pendingRate = useRef<PlaybackRate | undefined>(undefined);

  useEffect(() => {
    const play = (requested: PlaybackRate) => {
      if (requested === rate) player.current?.play();
      else {
        pendingRate.current = requested;
        setRate(requested);
      }
    };
    const receive = (event: MessageEvent) => {
      const message = receiveMessage(event, window.parent, origin, studioMessage);
      if (!message) return;
      switch (message.type) {
        case "load":
          try {
            setVideo({
              ...message,
              theme: runtime.readTheme(message.tokens, message.sounds),
            });
          } catch {
            reply({ type: "error" });
          }
          break;
        case "play":
          play(1);
          break;
        case "pause":
          pendingRate.current = undefined;
          player.current?.pause();
          break;
        case "seek":
          player.current?.seekTo(message.frame);
          break;
        case "rate":
          play(message.rate);
          break;
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [origin, runtime, reply, rate]);

  useEffect(() => {
    reply({ type: "ready" });
  }, [reply]);
  useEffect(() => {
    if (!video) return;
    const controller = new AbortController();
    void readWaveforms(video, staticFile, reply, controller.signal);
    return () => controller.abort();
  }, [video, reply]);
  useEffect(() => {
    if (pendingRate.current !== rate) return;
    pendingRate.current = undefined;
    player.current?.play();
  }, [rate]);

  useLayoutEffect(() => {
    const current = player.current;
    if (!video || !current) return;
    const frame = ({ detail }: { detail: { frame: number } }) =>
      reply({ type: "frame", frame: detail.frame });
    const play = () => reply({ type: "playing", playing: true });
    const pause = () => reply({ type: "playing", playing: false });
    const error = () => reply({ type: "error" });
    current.addEventListener("frameupdate", frame);
    current.addEventListener("play", play);
    current.addEventListener("pause", pause);
    current.addEventListener("ended", pause);
    current.addEventListener("error", error);
    reply({ type: "loaded", musicDucking: video.theme.musicDucking });
    return () => {
      current.removeEventListener("frameupdate", frame);
      current.removeEventListener("play", play);
      current.removeEventListener("pause", pause);
      current.removeEventListener("ended", pause);
      current.removeEventListener("error", error);
    };
  }, [video, reply]);

  if (!video) return null;
  return (
    <Player
      ref={player}
      component={Scenes}
      inputProps={{ scenes: video.scenes, theme: video.theme, beatGrids: video.beatGrids }}
      fps={video.fps}
      compositionWidth={video.width}
      compositionHeight={video.height}
      durationInFrames={video.durationInFrames}
      initialFrame={video.frame}
      playbackRate={rate}
      controls={false}
      clickToPlay={false}
      doubleClickToFullscreen={false}
      spaceKeyToPlayOrPause={false}
      allowFullscreen={false}
      style={{ width: "100%", height: "100%" }}
      errorFallback={() => <p role="alert">This video could not be previewed.</p>}
    />
  );
}

export function mountPreview(
  runtime: ThemeRuntime & Pick<typeof Runtime, "loadPhysicsBakes" | "PhysicsBakesProvider">,
  components: Map<string, ComponentType<Runtime.SceneTimingProps>>,
  physicsBakes: readonly BakedPhysicsAsset[],
) {
  const origin = document.querySelector<HTMLMetaElement>('meta[name="studio-origin"]')?.content;
  const container = document.getElementById("root");
  if (!origin || !container || window.parent === window) return;
  Object.assign(window, {
    remotion_staticBase: location.pathname.split("/bundle/")[0],
  });
  const reply = (message: PreviewMessage) => window.parent.postMessage(message, origin);
  void runtime.loadPhysicsBakes(physicsBakes, (path) => new URL(`./public/${path}`, location.href).href).then(
    (bakes) => createRoot(container).render(
      <runtime.PhysicsBakesProvider bakes={bakes}>
        <context.Provider value={{ runtime, components }}>
          <PreviewPlayer origin={origin} runtime={runtime} reply={reply} />
        </context.Provider>
      </runtime.PhysicsBakesProvider>,
    ),
    () => reply({ type: "error" }),
  );
}
