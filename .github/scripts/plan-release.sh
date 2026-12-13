#!/usr/bin/env bash
set -euo pipefail

tag_pattern='^v[0-9]+\.[0-9]+\.[0-9]+$'
previous=$(git tag --sort=-version:refname | awk -v pattern="$tag_pattern" '$0 ~ pattern && !found++ { print }')

if [[ -n "$previous" ]] && ! git merge-base --is-ancestor "$previous" HEAD; then
  if git merge-base --is-ancestor HEAD "$previous"; then
    exit 0
  fi
  echo '::error::The latest release tag is outside the verified main history.'
  exit 1
fi

context=$(git-cliff --unreleased --context)
bump=$(jq '[.[].commits[] | select(.conventional) |
  if .breaking then 3 elif .group == "Features" then 2 elif .group == "Fixes" then 1 else 0 end]
  | max // 0' <<< "$context")
if [[ "$bump" == 0 ]]; then
  exit 0
fi

tag=$(git-cliff --unreleased --bumped-version)
if [[ ! "$tag" =~ $tag_pattern || "$tag" == "$previous" ]]; then
  echo '::error::git-cliff did not produce a new release tag.'
  exit 1
fi

# A previous publish may have succeeded before its Git tag was created.
published=$(jq -er '
  .versions | keys | map(select(test("^(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})$"))
  | split(".") | map(tonumber)) | max // [] | join(".")
' "$2")
if [[ -n "$published" && "$(printf '%s\n' "$tag" "v$published" | sort -V | tail -n 1)" == "v$published" ]]; then
  IFS=. read -r major minor patch <<< "$published"
  case "$bump" in
    3) tag="v$((major + 1)).0.0" ;;
    2) tag="v$major.$((minor + 1)).0" ;;
    1) tag="v$major.$minor.$((patch + 1))" ;;
  esac
  echo '::notice::Using the highest published npm version as the release version floor.'
fi
git-cliff --unreleased --tag "$tag" --output "$1"
printf 'tag=%s\n' "$tag" >> "$GITHUB_OUTPUT"
