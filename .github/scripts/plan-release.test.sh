#!/usr/bin/env bash
set -euo pipefail

scripts=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cd "$fixture"
git init -q
git config user.name "Release test"
git config user.email "release@example.test"
cp "$scripts/../../cliff.toml" .
export GITHUB_OUTPUT="$fixture/outputs"
echo '{"versions":{}}' > registry.json

check() {
  : > "$GITHUB_OUTPUT"
  bash "$scripts/plan-release.sh" notes.md registry.json
  test "$(cat "$GITHUB_OUTPUT")" = "$1"
}

git commit -qm 'docs: explain setup' --allow-empty
check ''
git commit -qm 'feat: add a command' --allow-empty
check 'tag=v0.1.0'
grep -qF 'add a command' notes.md
grep -qF 'explain setup' notes.md
git tag v0.1.0
git commit -qm 'docs: update setup' --allow-empty
check ''
git commit -qm 'fix(cli): handle missing arguments' --allow-empty
check 'tag=v0.1.1'
grep -qF 'handle missing arguments' notes.md
echo '{"versions":{"0.1.1":{},"0.1.10":{},"0.0.0-stage":{}}}' > registry.json
check 'tag=v0.1.11'
grep -qF 'handle missing arguments' notes.md
echo '{"versions":{}}' > registry.json
git tag v0.1.1
git commit -qm 'feat(cli): add a flag' --allow-empty
check 'tag=v0.2.0'
echo '{"versions":{"0.2.0":{}}}' > registry.json
check 'tag=v0.3.0'
echo '{"versions":{}}' > registry.json
git tag v0.2.0
git commit -qm 'refactor: rename a command' -m 'BREAKING CHANGE: use the new name' --allow-empty
check 'tag=v1.0.0'
grep -qF 'Breaking:' notes.md
git tag v1.0.0
git checkout -q --detach v0.1.1
check ''
