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
export GITHUB_REPOSITORY=fixture/release-tests
export RELEASE_TEST_ATTESTATIONS="$fixture/attestations"
mkdir -p "$fixture/bin" "$RELEASE_TEST_ATTESTATIONS"
cat > "$fixture/bin/curl" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
url=${!#}
[[ "$url" == https://registry.npmjs.org/-/npm/v1/attestations/motion-design-studio@* ]]
cat "$RELEASE_TEST_ATTESTATIONS/${url##*@}.json"
STUB
chmod +x "$fixture/bin/curl"
export PATH="$fixture/bin:$PATH"
echo '{"versions":{}}' > registry.json

attest() {
  local version=$1 revision=$2
  jq -n --arg package "pkg:npm/motion-design-studio@$version" \
    --arg digest "$(printf '%0128d' 0)" --arg repo "https://github.com/$GITHUB_REPOSITORY" \
    --arg revision "$revision" '
    {subject: [{name: $package, digest: {sha512: $digest}}],
      predicate: {
        runDetails: {builder: {id: "https://github.com/actions/runner/github-hosted"}},
        buildDefinition: {
          externalParameters: {workflow: {
            repository: $repo, ref: "refs/heads/main", path: ".github/workflows/release.yml"
          }},
          resolvedDependencies: [{
            uri: ("git+" + $repo + "@refs/heads/main"), digest: {gitCommit: $revision}
          }]
        }
      }}
    | {attestations: [{
        predicateType: "https://slsa.dev/provenance/v1",
        bundle: {dsseEnvelope: {payload: (tojson | @base64)}}
      }]}' > "$RELEASE_TEST_ATTESTATIONS/$version.json"
}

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
check ''
git commit -qm 'docs: update setup' --allow-empty
check ''
git commit -qm 'fix(cli): handle missing arguments' --allow-empty
check 'tag=v0.1.1'
grep -qF 'handle missing arguments' notes.md
echo '{"versions":{"0.1.1":{},"0.1.10":{},"0.0.0-stage":{}}}' > registry.json
attest 0.1.1 "$(git rev-parse HEAD^)"
attest 0.1.10 "$(git rev-parse HEAD^)"
check 'tag=v0.1.11'
grep -qF 'handle missing arguments' notes.md
echo '{"versions":{}}' > registry.json
git tag v0.1.1
git commit -qm 'feat(cli): add a flag' --allow-empty
check 'tag=v0.2.0'
echo '{"versions":{"0.2.0":{}}}' > registry.json
attest 0.2.0 "$(git rev-parse HEAD)"
check ''
git commit -qm 'feat(cli): add another flag' --allow-empty
check 'tag=v0.3.0'
attest 0.2.0 "$(git rev-parse HEAD)"
git checkout -q --detach HEAD^
check ''
git checkout -q -
echo '{"attestations":[]}' > "$RELEASE_TEST_ATTESTATIONS/0.2.0.json"
: > "$GITHUB_OUTPUT"
if bash "$scripts/plan-release.sh" notes.md registry.json; then
  echo 'Missing provenance must block a release' >&2
  exit 1
fi
test ! -s "$GITHUB_OUTPUT"
echo '{"versions":{}}' > registry.json
git tag v0.2.0
git commit -qm 'refactor: rename a command' -m 'BREAKING CHANGE: use the new name' --allow-empty
check 'tag=v1.0.0'
grep -qF 'Breaking:' notes.md
git tag v1.0.0
git checkout -q --detach v0.1.1^
check ''
