# Contributing to motion-design-studio

Thanks for your interest. motion-design-studio is maintained by one person with the help of coding agents, so the process below is strict about scope and tests.

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Issues

Open issues with the [bug](.github/ISSUE_TEMPLATE/bug.yml) or [feature](.github/ISSUE_TEMPLATE/feature.yml) form.

- **Bug:** current behaviour, expected behaviour, numbered steps to reproduce, version, OS, Node version and the agent you used.
- **Feature:** the problem to solve first, then measurable acceptance criteria and what is out of scope.
- One issue, one problem.
- Security issues: do not open a public issue. Follow [SECURITY.md](SECURITY.md).

## Pull requests

1. Open or pick an issue first, and wait for the maintainer to agree on the approach.
2. Keep the PR small: one change, about 400 changed lines at most.
3. Write tests with the code. Every new function, route and component is covered.
4. Title in [Conventional Commits](https://www.conventionalcommits.org/) format, for example `feat: add ElevenLabs voice provider`. It becomes the squash commit and drives the version.
5. Fill in the [pull request template](.github/pull_request_template.md) and reference the issue: `Closes #123`.

PRs from forks get an automated review. They are never merged automatically: the maintainer reviews and merges them.

## Development

Use Node 26 and pnpm 11. Match the repository pins in `.node-version` and `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm lint:architecture
pnpm test:architecture
pnpm test:ci-scripts
pnpm build
node dist/main.mjs --help
```

To try the npm binary, run `npm pack --ignore-scripts` from the repository after building. In an empty directory, install the resulting tarball with `npm install --ignore-scripts /path/to/motion-design-studio-0.0.0.tgz` and run `npx --offline --no -- motion-design-studio --help`.

`pnpm install` also installs the git hooks: Biome and [gitleaks](https://github.com/gitleaks/gitleaks) on staged files, commitlint on the commit message. Without a local gitleaks binary the secret scan is skipped with a warning; CI runs it in any case.

The full workflow is described in [docs/development/workflow.md](docs/development/workflow.md), significant decisions in [docs/adr](docs/adr/README.md), and the product scope in [docs/product/vision.md](docs/product/vision.md).

## License

By contributing, you agree that your contributions are licensed under the Apache License 2.0, like the rest of the project.
