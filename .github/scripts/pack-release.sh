#!/usr/bin/env bash
set -euo pipefail

release_dir=$1
version=$2
repository=$3
commit=$(git rev-parse HEAD)

# The CLI embeds this metadata in init's generated project.
npm pkg set "version=$version" "repository.type=git" "repository.url=git+https://github.com/$repository.git" "gitHead=$commit"
npm pkg delete private
pnpm build
pnpm pack --config.ignore-scripts=true --out "$release_dir/package.tgz"
digest=$(openssl dgst -sha512 -binary "$release_dir/package.tgz" | openssl base64 -A)
printf 'integrity=sha512-%s\n' "$digest" >> "$GITHUB_OUTPUT"
