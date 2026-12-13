# Releases

The Release workflow runs after CI succeeds for the current `main` SHA. If newer commits land before CI completes, the next successful run for the tip can release the accumulated changes. git-cliff uses Conventional Commits since the previous `vMAJOR.MINOR.PATCH` tag. The first release is `v0.1.0`. After that, fixes bump patch, features bump minor, and breaking changes bump major. A range with only routine changes creates no release.

The workflow sets the calculated version on the package in its build checkout. It installs the packed tarball in a temporary directory, runs `init` and renders a two-second MP4. The verified tarball is published to npm. GitHub then tags the verified commit and creates a release with the git-cliff notes. A Claude summary can precede the complete notes. The workflow retains git-cliff notes when the model step is unavailable.

## Owner setup

1. After `release.yml` lands on `main`, create GitHub environments named `npm-release` and `release-notes`. Restrict both to the protected `main` branch. Keep the GitHub repository and npm package public for npm provenance.
2. npm configures trusted publishers on packages the owner already controls. If the name has no package yet, the owner can [stage a bootstrap package](https://docs.npmjs.com/staged-publishing/) with their interactive npm session and npm 11.15 or later. Stage a minimal public package named `motion-design-studio` under a separate prerelease version and dist-tag. npm creates a registry placeholder. Leave the bootstrap payload unapproved so that the first public CLI payload comes from CI. If the name belongs to another account, resolve ownership before proceeding.
3. On npmjs.com, open the settings for `motion-design-studio` and add a [GitHub Actions trusted publisher](https://docs.npmjs.com/trusted-publishers/). Use owner `Nathandelenclos`, repository `motion-design-studio`, workflow `release.yml`, and environment `npm-release`. Enable **Allow npm publish**. Complete the first successful OIDC publish within two days of adding the publisher. After verifying it, set publishing access to require 2FA and disallow tokens. The workflow has no npm token secret.
4. For AI summaries, set the environment secret `RELEASE_NOTES_API_KEY` in `release-notes` to an Anthropic Messages API key. Use a dedicated key with an owner-managed spending limit and rotate or revoke it in Anthropic's console. The workflow sends bounded git-cliff notes to the API once per release candidate. An unset key skips the request with a notice.

Before merging MDS-6, record the risk-gate approval for the reviewed head as described in the [delivery workflow](workflow.md#risk-gate).

## Verify and recover

- On the first eligible successful release, compare the CI SHA, Git tag, GitHub Release, npm version and provenance source commit. The npm package page links to the provenance attestation. Confirm the GitHub notes contain the full git-cliff list. With no AI secret, check the fallback notice and the original notes.
- If the publish job reports a trusted-publisher error, check package ownership and the exact npm workflow and environment names. Then rerun failed jobs in the original Release run to reuse its verified artifact. The artifact expires after seven days.
- If the npm job succeeded and GitHub release creation failed, rerun failed jobs in the original Release run. The job reuses the tag when it already points at the verified SHA.
- If npm accepted the package but the publish job lost the response, verify the registry tarball's integrity and provenance against the verified artifact and CI SHA before recovering the tag and release. A mismatched digest, source, tag or expired artifact after a partial publish requires investigation. Preserve published versions and tags.
