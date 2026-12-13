import { type CSSProperties, memo, useEffect, useRef, useState } from "react";
import type { Preview } from "../client.js";
import "./timeline.css";

type Clip = Preview["audio"][number];
type Waveforms = Readonly<Partial<Record<number, readonly number[] | null>>>;

function framePosition(frame: number, duration: number) {
	return `${(frame / duration) * 100}%`;
}

const AudioTrack = memo(function AudioTrack({
	track,
	audio,
	waveforms,
	duration,
	musicDucking,
}: {
	track: Clip["track"];
	audio: Preview["audio"];
	waveforms: Waveforms;
	duration: number;
	musicDucking: number;
}) {
	const narration = audio.filter((clip) => clip.track === "narration");
	const clips = audio
		.map((clip, index) => ({ ...clip, index }))
		.filter((clip) => clip.track === track)
		.sort((left, right) => left.from - right.from);
	const laneEnds: number[] = [];
	return (
		<div className="timeline-row">
			<span className="timeline-label">
				{track === "narration" ? "Narration" : "Music"}
			</span>
			<div className="timeline-axis">
				{clips.length === 0 && (
					<span className="timeline-empty muted">No clips</span>
				)}
				{clips.map((clip) => {
					const end = clip.from + clip.duration;
					const lane = laneEnds.findIndex((previous) => previous <= clip.from);
					const row = lane === -1 ? laneEnds.length : lane;
					laneEnds[row] = end;
					const peaks = waveforms[clip.index];
					return (
						<div
							key={clip.index}
							className="timeline-clip timeline-audio"
							style={{
								insetInlineStart: framePosition(clip.from, duration),
								inlineSize: framePosition(clip.duration, duration),
								gridRow: row + 1,
							}}
						>
							<span className="timeline-clip-label" title={clip.label}>
								{clip.label}
							</span>
							{peaks ? (
								<svg
									viewBox={`0 0 ${peaks.length} 2`}
									preserveAspectRatio="none"
									role="img"
									aria-label={`Waveform for ${clip.label}`}
								>
									<path
										fill="none"
										stroke="currentColor"
										vectorEffect="non-scaling-stroke"
										d={`M0 1H${peaks.length}${peaks.map((peak, index) => `M${index + 0.5} ${1 - peak}v${peak * 2}`).join("")}`}
									/>
								</svg>
							) : (
								<span className="timeline-clip-label muted" role="status">
									{peaks === null
										? "Waveform unavailable"
										: "Loading waveform…"}
								</span>
							)}
							{track === "music" &&
								musicDucking > 0 &&
								narration.map((voice) => {
									const start = Math.max(clip.from, voice.from);
									const stop = Math.min(end, voice.from + voice.duration);
									return (
										start < stop && (
											<span
												key={voice.from}
												className="timeline-ducking"
												role="img"
												aria-label={`Ducked from frame ${start} to ${stop - 1}`}
												style={{
													insetInlineStart: framePosition(
														start - clip.from,
														clip.duration,
													),
													inlineSize: framePosition(
														stop - start,
														clip.duration,
													),
												}}
											/>
										)
									);
								})}
						</div>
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
	waveforms,
	musicDucking,
}: {
	preview: Preview;
	frame: number;
	ready: boolean;
	playing: boolean;
	seek(frame: number): void;
	waveforms: Waveforms;
	musicDucking: number;
}) {
	const [follow, setFollow] = useState(true);
	const scroll = useRef<HTMLDivElement>(null);
	const cursor = useRef<HTMLDivElement>(null);
	const duration = preview.video.durationInFrames;
	const scenes = preview.scenes.filter(({ duration }) => duration > 0);
	const smallestScene = scenes.reduce(
		(smallest, scene) => Math.min(smallest, scene.duration),
		duration,
	);
	const axisUnits = Math.max(
		(duration / preview.video.fps) * 2,
		duration / smallestScene,
	);
	const end = duration - 1;
	const markers = end
		? [
				{ label: "Start", frame: 0 },
				{ label: "End", frame: end },
			]
		: [{ label: "Start", frame: 0 }];

	useEffect(() => {
		const viewport = scroll.current;
		const axis = cursor.current;
		if (
			!follow ||
			!viewport ||
			!axis ||
			(playing && viewport.contains(document.activeElement))
		)
			return;
		const visibleWidth = viewport.clientWidth - axis.offsetLeft;
		const position = (axis.offsetWidth * frame) / duration;
		if (
			position < viewport.scrollLeft ||
			position >= viewport.scrollLeft + visibleWidth
		) {
			viewport.scrollLeft = position - visibleWidth / 2;
		}
	}, [duration, follow, frame, playing]);

	return (
		<section className="timeline" aria-labelledby="timeline-title">
			<div className="section-heading">
				<h3 id="timeline-title">Timeline</h3>
				<label className="timeline-follow">
					<input
						type="checkbox"
						checked={follow}
						onChange={(event) => setFollow(event.target.checked)}
					/>
					Follow playhead
				</label>
			</div>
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
							{scenes.map(({ id, from, duration: length }) => (
								<button
									key={id}
									type="button"
									className="timeline-clip timeline-scene"
									aria-current={
										frame >= from && frame < from + length ? "true" : undefined
									}
									aria-label={`${id}, frame ${from}`}
									title={`${id} · Frame ${from}`}
									disabled={!ready}
									style={{
										insetInlineStart: framePosition(from, duration),
										inlineSize: framePosition(length, duration),
									}}
									onClick={() => seek(from)}
								>
									{id}
								</button>
							))}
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
					<div className="timeline-row">
						<span className="timeline-label">Sound effects</span>
						<div className="timeline-axis">
							<span className="timeline-empty muted">No timed cues</span>
						</div>
					</div>
					<div className="timeline-row">
						<span className="timeline-label">Markers</span>
						<div className="timeline-axis">
							{markers.map((marker) => (
								<button
									key={marker.label}
									type="button"
									className="timeline-marker"
									data-end={marker.frame === end && end > 0}
									style={{
										insetInlineStart: framePosition(marker.frame, duration),
									}}
									aria-label={`${marker.label}, frame ${marker.frame}`}
									disabled={!ready}
									onClick={() => seek(marker.frame)}
								>
									{marker.label}
								</button>
							))}
						</div>
					</div>
					<div ref={cursor} className="timeline-cursor" aria-hidden="true">
						<div
							className="timeline-playhead"
							style={{ insetInlineStart: framePosition(frame, duration) }}
						/>
					</div>
				</div>
			</div>
			{musicDucking > 0 &&
				preview.audio.some((clip) => clip.track === "narration") &&
				preview.audio.some((clip) => clip.track === "music") && (
					<p className="timeline-legend muted">
						<span className="timeline-ducking" /> Music ducked under narration
					</p>
				)}
		</section>
	);
}
