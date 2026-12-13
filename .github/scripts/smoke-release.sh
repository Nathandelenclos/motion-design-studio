#!/usr/bin/env bash
set -euo pipefail

archive=$1
integrity=$2
locked_modules="$PWD/node_modules"
offline_init="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/test/fixtures/offline-init.mjs"
smoke=$(mktemp -d)
trap 'rm -rf "$smoke"' EXIT

cd "$smoke"
cp "$archive" package.tgz
digest=$(openssl dgst -sha512 -binary package.tgz | openssl base64 -A)
test "sha512-$digest" = "$integrity"

# Give the packed CLI and the generated project the same locked runtime modules.
link_dependencies() {
  local manifest=$1 names dependency
  names=$(jq -r '[(.dependencies // {}), (.peerDependencies // {})] | add | keys[]' "$manifest")
  while IFS= read -r dependency; do
    if [[ -z "$dependency" || "$dependency" == motion-design-studio ]]; then
      continue
    fi
    if [[ ! "$dependency" =~ ^(@[a-z0-9._-]+/)?[a-z0-9][a-z0-9._-]*$ ]]; then
      echo '::error::Invalid dependency name in release smoke test.'
      return 1
    fi
    test -e "$locked_modules/$dependency"
    mkdir -p "$(dirname "$smoke/node_modules/$dependency")"
    ln -sfn "$locked_modules/$dependency" "$smoke/node_modules/$dependency"
  done <<< "$names"
}

package="$smoke/node_modules/motion-design-studio"
mkdir -p "$package"
tar -xzf package.tgz --strip-components=1 -C "$package"
link_dependencies "$package/package.json"
cli="$package/dist/main.mjs"
node --import "$offline_init" "$cli" init fixture --no-install
cd fixture
link_dependencies package.json

# Keep the release check short and independent of browser WebGL support.
video=videos/example/video.json
script=videos/example/script.json
jq '.format = {width: 320, height: 180} | del(.musicBeds)' "$video" > video.tmp
mv video.tmp "$video"
jq '.scenes = [.scenes[0] | .targetDurationSeconds = 2]' "$script" > script.tmp
mv script.tmp "$script"
output=videos/example/out/example.mp4
node "$cli" render example --json | jq -se --arg output "$output" '
  length == 1 and .[0] == {path: $output, durationSeconds: 2}'
test -s "$output"
