#!/usr/bin/env bash
set -euo pipefail

cli="$PWD/node_modules/.bin/motion-design-studio"
offline_init="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/test/fixtures/offline-init.mjs"
ffprobe=$(node --input-type=module -e '
  import { RenderInternals } from "@remotion/renderer";
  console.log(RenderInternals.getExecutablePath({
    type: "ffprobe", indent: false, logLevel: "error", binariesDirectory: null,
  }));
')
NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--import=\"$offline_init\"" "$cli" init fixture --no-install
cd fixture

node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const videoPath = "videos/example/video.json";
const scriptPath = "videos/example/script.json";
const video = JSON.parse(readFileSync(videoPath, "utf8"));
const script = JSON.parse(readFileSync(scriptPath, "utf8"));
video.format = { width: 320, height: 180 };
delete video.musicBeds;
script.scenes = [{ ...script.scenes[0], targetDurationSeconds: 2 }];
writeFileSync(videoPath, JSON.stringify(video));
writeFileSync(scriptPath, JSON.stringify(script));
JS

render() {
  local extension=$1 codec=$2
  local artifact="videos/example/out/example.$extension"
  "$cli" render example --json | jq -se --arg artifact "$artifact" '
      length == 1 and .[0] == {path: $artifact, durationSeconds: 2}'
  local fields=stream=codec_name,width,height,nb_frames,duration
  "$ffprobe" -v error -select_streams v:0 -show_entries "$fields" -of json "$artifact" | jq -e --arg codec "$codec" '
      .streams[0] | .codec_name == $codec and .width == 320 and .height == 180
      and (.nb_frames | tonumber) == 60 and (.duration | tonumber) == 2'
}

render mp4 h264
jq '.render.codec = "gif"' videos/example/video.json > videos/example/video.tmp
mv videos/example/video.tmp videos/example/video.json
render gif gif
