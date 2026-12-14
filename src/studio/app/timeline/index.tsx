import { snapToBeat } from "../../../music/index.js";
import { type CSSProperties, memo, type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { Comments, Preview } from "../client.js";
import "./timeline.css";

type AudioTrackItem = Preview["audio"][number];
type NarrationStatus = "loading" | "error";
type Waveforms = Readonly<Partial<Record<number, readonly number[] | null>>>;
const trackLabels = {
  ruler: "Seconds",
  comments: "Comments",
  scenes: "Scenes",
  narration: "Narration",
  music: "Music",
  "sound-effects": "Sound effects",
};

const emptyTracks = { narration: "No narration clips", music: "No music beds", "sound-effects": "No timed cues" };

function framePosition(frame: number, duration: number) {
  return `${(frame / duration) * 100}%`;
}

function frameRange(start: number, duration: number) {
  return `Frames ${start}–${start + duration - 1}`;
}

function placeInRow(ends: number[], start: number, end: number) {
  const available = ends.findIndex((previous) => previous <= start);
  const row = available === -1 ? ends.length : available;
  ends[row] = end;
  return row + 1;
}

function TimelineLane({ lane, children }: { lane: keyof typeof trackLabels; children: ReactNode }) {
  const label = useId();
  return (
    // biome-ignore lint/a11y/useSemanticElements: Timeline lanes group read-only content and seek buttons outside a form.
    <div className="timeline-row" data-lane={lane} role="group" aria-labelledby={label}>
      <span className="timeline-label" id={label}>{trackLabels[lane]}</span>
      {children}
    </div>
  );
}

const SecondsRuler = memo(function SecondsRuler({ duration, fps }: { duration: number; fps: number }) {
  const seconds = duration / fps;
  const interval = Math.ceil(seconds / 60);
  return (
    <TimelineLane lane="ruler">
      <div className="timeline-axis">
        {Array.from({ length: Math.min(60, Math.floor(seconds / interval) + 1) }, (_, index) => {
          const second = index * interval;
          return (
            <span
              key={second}
              className="timeline-tick"
              data-end={second === seconds}
              style={{ insetInlineStart: framePosition(second * fps, duration) }}
            >
              <span>{second}s</span>
            </span>
          );
        })}
      </div>
    </TimelineLane>
  );
});

const AudioTrack = memo(function AudioTrack({
  track,
  audio,
  waveforms,
  duration,
  musicDucking,
  staleSceneIds,
  narrationStatus,
  scenes,
}: {
  track: AudioTrackItem["track"];
  audio: Preview["audio"];
  waveforms: Waveforms;
  duration: number;
  musicDucking: number;
  staleSceneIds?: ReadonlySet<string>;
  narrationStatus?: NarrationStatus;
  scenes?: Preview["scenes"];
}) {
  const placements = audio
    .map((item, index) => ({ ...item, index }))
    .filter((item) => item.track === track);
  const placedScenes = new Set(placements.map(({ label }) => label));
  const staleIntervals = scenes
    ?.filter(({ id, duration }) => duration > 0 && staleSceneIds?.has(id) && !placedScenes.has(id))
    .map(({ id, from, duration }) => ({ label: id, from, duration, index: undefined })) ?? [];
  const items = [...placements, ...staleIntervals].sort((left, right) => left.from - right.from);
  const laneEnds: number[] = [];
  return (
    <TimelineLane lane={track}>
      <div className="timeline-axis">
        {narrationStatus && (
          <span className="timeline-empty muted" role="status">
            {narrationStatus === "loading" ? "Loading narration status…" : "Could not read narration status."}
          </span>
        )}
        {!narrationStatus && items.length === 0 && (
          <span className="timeline-empty muted">
            {emptyTracks[track]}
          </span>
        )}
        {items.map((item) => {
          const row = placeInRow(laneEnds, item.from, item.from + item.duration);
          const { index } = item;
          const stale = staleSceneIds?.has(item.label);
          const peaks = !stale && index !== undefined ? waveforms[index] : undefined;
          const label = `${item.label}, ${frameRange(item.from, item.duration)}${stale ? ", Stale" : ""}`;
          return (
            <figure
              key={index ?? item.label}
              className="timeline-clip timeline-audio"
              data-stale={stale || undefined}
              aria-label={label}
              style={{
                insetInlineStart: framePosition(item.from, duration),
                inlineSize: framePosition(item.duration, duration),
                gridRow: row,
              }}
            >
              <figcaption className="timeline-clip-label" title={label}>
                <span className="timeline-clip-label">{item.label}</span>
                <span className="timeline-clip-label">{frameRange(item.from, item.duration)}</span>
                {stale && <strong>Stale</strong>}
              </figcaption>
              {peaks ? (
                <svg
                  viewBox={`0 0 ${Math.max(1, peaks.length - 1)} 2`}
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={`Waveform for ${item.label}`}
                >
                  <path
                    fill="none"
                    stroke="currentColor"
                    vectorEffect="non-scaling-stroke"
                    d={`M0 1H${Math.max(1, peaks.length - 1)}`}
                  />
                  <path
                    fill="currentColor"
                    d={`M${peaks.map((peak, index) => `${index} ${1 - peak}`).join(" L")} L${peaks
                      .map((_, index) => {
                        const reverse = peaks.length - 1 - index;
                        return `${reverse} ${1 + peaks[reverse]}`;
                      })
                      .join(" L")} Z`}
                  />
                </svg>
              ) : !stale && (
                <span className="timeline-clip-label muted" role="status">
                  {peaks === null ? "Waveform unavailable" : "Loading waveform…"}
                </span>
              )}
              {index !== undefined && item.track === "music" &&
                musicDucking > 0 &&
                item.ducking.map(({ start, end }) => (
                  <span
                    key={start}
                    className="timeline-ducking"
                    role="img"
                    aria-label={`Ducked from frame ${start} to ${end - 1}`}
                    style={{
                      insetInlineStart: framePosition(start - item.from, item.duration),
                      inlineSize: framePosition(end - start, item.duration),
                    }}
                  />
                ))}
            </figure>
          );
        })}
      </div>
    </TimelineLane>
  );
});

export function Timeline({
  preview,
  frame,
  ready,
  playing,
  seek,
  comments,
  commentsError,
  status,
  waveforms,
  musicDucking,
  staleSceneIds,
  narrationStatus,
}: {
  preview: Preview;
  frame: number;
  ready: boolean;
  playing: boolean;
  seek(frame: number): void;
  comments?: Comments["comments"];
  commentsError?: string;
  status?: string;
  waveforms: Waveforms;
  musicDucking: number;
  staleSceneIds?: ReadonlySet<string>;
  narrationStatus?: NarrationStatus;
}) {
  const [follow, setFollow] = useState(true);
  const scroll = useRef<HTMLElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const markerDescription = useId();
  const duration = preview.video.durationInFrames;
  const scenes = preview.scenes.filter(({ duration }) => duration > 0);
  const axisUnits = Math.max(1, (duration / preview.video.fps) * 2);
  const sceneRows: number[] = [];
  const pins = new Map<number, { open: number; resolved: number; ends: Set<number> }>();
  for (const { startFrame, endFrame, status: state } of comments ?? []) {
    if (startFrame < duration) {
      const pin = pins.get(startFrame) ?? { open: 0, resolved: 0, ends: new Set<number>() };
      pin[state]++;
      pin.ends.add(endFrame);
      pins.set(startFrame, pin);
    }
  }
  const pinRows: number[] = [];
  const markerWidth = (2 * duration) / axisUnits;
  useEffect(() => {
    const viewport = scroll.current;
    const axis = cursor.current;
    if (!follow || !viewport || !axis) return;
    const focused = document.activeElement;
    if (playing && viewport.contains(focused) && focused?.matches(":focus-visible")) return;
    const visibleWidth = viewport.clientWidth - axis.offsetLeft;
    const position = (axis.offsetWidth * frame) / duration;
    if (position < viewport.scrollLeft || position >= viewport.scrollLeft + visibleWidth) {
      viewport.scrollLeft = position - visibleWidth / 2;
    }
  }, [duration, follow, frame, playing]);

  return (
    <section className="timeline" aria-labelledby="timeline-title">
      <div className="section-heading">
        <h2 id="timeline-title">Timeline</h2>
        <label className="timeline-follow">
          <input
            type="checkbox"
            checked={follow}
            onChange={(event) => setFollow(event.target.checked)}
          />
          Follow playhead
        </label>
      </div>
      {preview.beatGrids?.length ? (
        <button type="button" disabled={!ready} onClick={() => seek(snapToBeat(frame, preview.beatGrids ?? []))}>
          Snap playhead to beat
        </button>
      ) : null}
      {preview.warnings?.map((warning) => <p key={warning} className="muted">{warning}</p>)}
      {status && (
        <p className="muted" role="status">
          {status}
        </p>
      )}
      <section
        ref={scroll}
        className="timeline-scroll"
        aria-label="Timeline tracks"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users can scroll the read-only tracks.
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          // A native arrow scroll can continue after Tab brings a clip into view.
          event.preventDefault();
          event.currentTarget.scrollBy({
            left: event.key === "ArrowLeft" ? -40 : 40,
            behavior: "instant",
          });
        }}
        onFocusCapture={({ target, currentTarget }) => {
          if (target !== currentTarget && target.matches(":focus-visible")) {
            const { scrollPaddingInlineStart, scrollPaddingInlineEnd } = getComputedStyle(currentTarget);
            const visibleWidth =
              currentTarget.clientWidth - parseFloat(scrollPaddingInlineStart) - parseFloat(scrollPaddingInlineEnd);
            // Nearest leaves clips spanning both edges partially hidden under the sticky label.
            const inline = target.getBoundingClientRect().width > visibleWidth ? "start" : "nearest";
            target.scrollIntoView({ block: "nearest", inline });
          }
        }}
      >
        <div
          className="timeline-content"
          style={{ "--timeline-units": axisUnits } as CSSProperties}
        >
          <SecondsRuler duration={duration} fps={preview.video.fps} />
          <TimelineLane lane="comments">
            <div className="timeline-axis">
              {pins.size === 0 && (
                <span className="timeline-empty muted">
                  {commentsError ? "Unavailable" : comments ? "No comments yet" : "Loading comments…"}
                </span>
              )}
              {[...pins]
                .sort(([left], [right]) => left - right)
                .map(([at, { open, resolved, ends }]) => {
                  const count = open + resolved;
                  const state = open && resolved ? "mixed" : resolved ? "resolved" : "open";
                  const label = `${count} ${count === 1 ? "comment" : "comments"} at frame ${at} (${open} open, ${resolved} resolved)`;
                  const ranges = [...ends].map((last) => frameRange(at, last - at + 1)).join(", ");
                  const description = `${markerDescription}-${at}`;
                  const alignEnd = at > duration / 2 && at + markerWidth > duration;
                  const row = placeInRow(
                    pinRows,
                    alignEnd ? at - markerWidth : at,
                    alignEnd ? at : at + markerWidth,
                  );
                  return (
                    <button
                      key={at}
                      type="button"
                      className="timeline-marker"
                      data-end={alignEnd}
                      style={{ insetInlineStart: framePosition(at, duration), gridRow: row }}
                      aria-label={label}
                      aria-describedby={description}
                      title={`${label}\n${ranges}`}
                      disabled={!ready}
                      onClick={() => seek(at)}
                    >
                      <span aria-hidden="true">
                        {state === "mixed" ? "◐" : state === "resolved" ? "✓" : "●"}
                      </span>
                      {count}
                      <span id={description} hidden>{ranges}</span>
                    </button>
                  );
                })}
            </div>
          </TimelineLane>
          <TimelineLane lane="scenes">
            <div className="timeline-axis">
              {scenes.map(({ id, from, duration: length }) => {
                const label = `${id}, ${frameRange(from, length)}`;
                const row = placeInRow(
                  sceneRows,
                  from,
                  from + Math.max(length, duration / axisUnits),
                );
                return (
                  <button
                    key={id}
                    type="button"
                    className="timeline-clip timeline-scene"
                    aria-current={frame >= from && frame < from + length ? "true" : undefined}
                    title={label}
                    disabled={!ready}
                    style={{
                      insetInlineStart: framePosition(from, duration),
                      inlineSize: framePosition(length, duration),
                      gridRow: row,
                    }}
                    onClick={() => seek(from)}
                  >
                    <span className="timeline-clip-label">{id}</span>{" "}
                    <span className="timeline-clip-label">{frameRange(from, length)}</span>
                  </button>
                );
              })}
            </div>
          </TimelineLane>
          <AudioTrack
            track="narration"
            audio={preview.audio}
            duration={duration}
            waveforms={waveforms}
            musicDucking={0}
            staleSceneIds={staleSceneIds}
            narrationStatus={narrationStatus}
            scenes={preview.scenes}
          />
          <AudioTrack
            track="music"
            audio={preview.audio}
            duration={duration}
            waveforms={waveforms}
            musicDucking={musicDucking}
          />
          <AudioTrack
            track="sound-effects"
            audio={preview.audio}
            duration={duration}
            waveforms={waveforms}
            musicDucking={0}
          />
          <div ref={cursor} className="timeline-cursor" aria-hidden="true">
            <div
              className="timeline-playhead"
              style={{ insetInlineStart: framePosition(frame, duration) }}
            />
          </div>
        </div>
      </section>
      {commentsError && (
        <p className="muted" role="status">
          Comment markers unavailable. {commentsError}
        </p>
      )}
      {musicDucking > 0 &&
        preview.audio.some((item) => item.track === "music" && item.ducking.length > 0) && (
          <p className="timeline-legend muted">
            <span className="timeline-ducking" /> Music ducked under narration
          </p>
        )}
    </section>
  );
}
