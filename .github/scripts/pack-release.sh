#!/usr/bin/env bash
set -euo pipefail

release_dir=$1
version=$2
repository=$3
smoke=$(mktemp -d)
trap 'rm -rf "$smoke"' EXIT

# The CLI embeds this metadata in init's generated project.
npm pkg set "version=$version" "repository.type=git" "repository.url=git+https://github.com/$repository.git"
npm pkg delete private
pnpm build
archive=$(npm pack --ignore-scripts --pack-destination "$release_dir")
mv "$release_dir/$archive" "$release_dir/package.tgz"

cd "$smoke"
npm install --ignore-scripts "$release_dir/package.tgz"
cli="$smoke/node_modules/.bin/motion-design-studio"
"$cli" init fixture --no-install
cd fixture
npm install --ignore-scripts "$release_dir/package.tgz"

# Keep the release check short and independent of browser WebGL support.
video=videos/example/video.json
script=videos/example/script.json
jq '.format = {width: 320, height: 180}' "$video" > video.tmp
mv video.tmp "$video"
jq '.scenes = [.scenes[0] | .targetDurationSeconds = 2]' "$script" > script.tmp
mv script.tmp "$script"
output=videos/example/out/example.mp4
"$cli" render example --json | jq -se --arg output "$output" '
  length == 1 and .[0] == {path: $output, durationSeconds: 2}'
test -s "$output"
