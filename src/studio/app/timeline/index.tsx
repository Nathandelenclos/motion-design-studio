import { snapToBeat } from "../../../music/index.js";
import { type CSSProperties, memo, useEffect, useRef, useState } from "react";
import type { Comments, Preview } from "../client.js";
import "./timeline.css";

type AudioTrackItem = Preview["audio"][number];
type Waveforms = Readonly<Partial<Record<number, readonly number[] | null>>>;
const trackLabels = {
  narration: "Narration",
  music: "Music",
  "sound-effects": "Sound effects",
} satisfies Record<AudioTrackItem["track"], string>;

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

const AudioTrack = memo(function AudioTrack({
  track,
  audio,
  waveforms,
  duration,
  musicDucking,
}: {
  track: AudioTrackItem["track"];
  audio: Preview["audio"];
  waveforms: Waveforms;
  duration: number;
  musicDucking: number;
}) {
  const items = audio
    .map((item, index) => ({ ...item, index }))
    .filter((item) => item.track === track)
    .sort((left, right) => left.from - right.from);
  const laneEnds: number[] = [];
  return (
    <div className="timeline-row">
      <span className="timeline-label">{trackLabels[track]}</span>
      <div className="timeline-axis">
        {items.length === 0 && (
          <span className="timeline-empty muted">
            {emptyTracks[track]}
          </span>
        )}
        {items.map((item) => {
          const row = placeInRow(laneEnds, item.from, item.from + item.duration);
          const peaks = waveforms[item.index];
          const label = `${item.label}, ${frameRange(item.from, item.duration)}`;
          return (
            <figure
              key={item.index}
              className="timeline-clip timeline-audio"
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
              ) : (
                <span className="timeline-clip-label muted" role="status">
                  {peaks === null ? "Waveform unavailable" : "Loading waveform…"}
                </span>
              )}
              {item.track === "music" &&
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
    </div>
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
}) {
  const [follow, setFollow] = useState(true);
  const scroll = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const duration = preview.video.durationInFrames;
  const scenes = preview.scenes.filter(({ duration }) => duration > 0);
  const axisUnits = Math.max(1, (duration / preview.video.fps) * 2);
  const sceneRows: number[] = [];
  const pins = new Map<number, { open: number; resolved: number }>();
  for (const { startFrame, status: state } of comments ?? []) {
    if (startFrame < duration) {
      const pin = pins.get(startFrame) ?? { open: 0, resolved: 0 };
      pin[state]++;
      pins.set(startFrame, pin);
    }
  }
  const pinRows: number[] = [];
  const markerWidth = (2 * duration) / axisUnits;
  const end = duration - 1;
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
      <div ref={scroll} className="timeline-scroll">
        <div
          className="timeline-content"
          style={{ "--timeline-units": axisUnits } as CSSProperties}
        >
          <div className="timeline-row">
            <span className="timeline-label">Frames</span>
            <div className="timeline-axis timeline-ruler">
              <span>0</span>
              <span>{end}</span>
            </div>
          </div>
          <div className="timeline-row">
            <span className="timeline-label">Scenes</span>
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
          </div>
          <AudioTrack
            track="narration"
            audio={preview.audio}
            duration={duration}
            waveforms={waveforms}
            musicDucking={0}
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
          {pins.size > 0 && (
            <div className="timeline-row">
              <span className="timeline-label">Comments</span>
              <div className="timeline-axis">
                {[...pins]
                  .sort(([left], [right]) => left - right)
                  .map(([at, { open, resolved }]) => {
                    const count = open + resolved;
                    const state = open && resolved ? "mixed" : resolved ? "resolved" : "open";
                    const label = `${count} ${count === 1 ? "comment" : "comments"} at frame ${at} (${open} open, ${resolved} resolved)`;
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
                        style={{
                          insetInlineStart: framePosition(at, duration),
                          gridRow: row,
                        }}
                        aria-label={label}
                        title={label}
                        disabled={!ready}
                        onClick={() => seek(at)}
                      >
                        <span aria-hidden="true">
                          {state === "mixed" ? "◐" : state === "resolved" ? "✓" : "●"}
                        </span>
                        {count}
                      </button>
                    );
                  })}
              </div>
            </div>
          )}
          <div ref={cursor} className="timeline-cursor" aria-hidden="true">
            <div
              className="timeline-playhead"
              style={{ insetInlineStart: framePosition(frame, duration) }}
            />
          </div>
        </div>
      </div>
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
