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
eligible=$(jq 'any(.[].commits[]; .conventional and (.breaking or .group == "Features" or .group == "Fixes"))' <<< "$context")
if [[ "$eligible" != true ]]; then
  exit 0
fi

tag=$(git-cliff --unreleased --bumped-version)
if [[ ! "$tag" =~ $tag_pattern || "$tag" == "$previous" ]]; then
  echo '::error::git-cliff did not produce a new release tag.'
  exit 1
fi
git-cliff --unreleased --bump --output "$1"
printf 'tag=%s\n' "$tag" >> "$GITHUB_OUTPUT"
