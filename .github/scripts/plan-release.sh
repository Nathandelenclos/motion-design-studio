#!/usr/bin/env bash
set -euo pipefail

tag_pattern='^v[0-9]+\.[0-9]+\.[0-9]+$'
existing=$(git tag --points-at HEAD | awk -v pattern="$tag_pattern" '$0 ~ pattern && !found++ { print }')
if [[ -n "$existing" ]]; then
  echo "::notice::This commit already has release tag $existing. Rerun failed jobs in the original Release run if needed."
  exit 0
fi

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

# Reconcile untagged npm releases before choosing a fallback version.
published_versions=$(jq -er '
  .versions | keys | map(select(test("^(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})$"))
  | split(".") | map(tonumber)) | sort | reverse | map(join(".")) | join("\n")
' "$2")
published=${published_versions%%$'\n'*}
head=$(git rev-parse HEAD)
verifier="$(dirname "${BASH_SOURCE[0]}")/release-provenance.jq"
while IFS= read -r version; do
  if [[ -z "$version" ]]; then
    break
  fi
  if [[ -n "$previous" && "$(printf '%s\n' "$previous" "v$version" | sort -V | tail -n 1)" == "$previous" ]]; then
    break
  fi

  package="motion-design-studio@$version"
  if ! source_commit=$(
    curl -fsS --max-time 15 --max-filesize 1000000 "https://registry.npmjs.org/-/npm/v1/attestations/$package" |
      jq -er --arg subject "pkg:npm/$package" --arg digest '' \
        --arg repo "https://github.com/$GITHUB_REPOSITORY" -f "$verifier"
  ) || [[ ! "$source_commit" =~ ^[0-9a-f]{40}$ ]]; then
    echo "::error::Cannot verify provenance for untagged npm version $version. Check the original Release run before retrying."
    exit 1
  fi
  if [[ "$source_commit" == "$head" ]]; then
    echo "::notice::This commit is already on npm as $version. Rerun failed jobs in the original Release run to finish tagging."
    exit 0
  fi
  if ! git merge-base --is-ancestor "$source_commit" "$head"; then
    if git merge-base --is-ancestor "$head" "$source_commit"; then
      echo "::notice::npm version $version already releases a newer commit. Skipping this older run."
      exit 0
    fi
    echo "::error::npm version $version is outside the verified main history."
    exit 1
  fi
done <<< "$published_versions"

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
