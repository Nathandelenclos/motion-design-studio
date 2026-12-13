type SceneEnd = Readonly<{ seconds: number; frame: number }>;

export function endScene(
  previous: SceneEnd,
  scene: { seconds: number; narration: "clip" | "script" | "silent" },
  fps: number,
): SceneEnd {
  const roundedFrames = (seconds: number) => Math.ceil(Number((seconds * fps).toFixed(6)));
  const seconds = previous.seconds + scene.seconds;
  const cumulativeEnd = roundedFrames(seconds);
  // A clip has to fit from its actual first frame, even after the previous scene rounded up.
  const minimumLength = scene.narration === "clip" ? roundedFrames(scene.seconds) : Number(scene.narration === "script");
  const requiredEnd = previous.frame + minimumLength;
  return {
    seconds: requiredEnd > cumulativeEnd ? requiredEnd / fps : seconds,
    frame: Math.max(1, cumulativeEnd, requiredEnd),
  };
}
