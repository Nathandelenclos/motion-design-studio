# AGENTS.md

Instructions for coding agents (Claude Code, Codex) working on motion-design-studio. Human contributors: see [CONTRIBUTING.md](CONTRIBUTING.md).

## Project

motion-design-studio lets coding agents make motion design videos as code: theme, script, voice-over, music, 2D and 3D scenes, rendered with Remotion and Three.js. It ships as a CLI and a local studio, with skills, an MCP server, a studio agent bridge and a built-in chat. Apache-2.0. Scope and decisions taken so far: [docs/product/vision.md](docs/product/vision.md).

## Workflow

Read [docs/development/workflow.md](docs/development/workflow.md) before starting a ticket and follow its gates:

1. Write the plan as the first comment on the ticket. Do not write code before the maintainer approves it.
2. Write an ADR when the plan calls for one ([docs/adr/README.md](docs/adr/README.md)). Only the maintainer accepts it.
3. Implement in your own git worktree, on a short-lived branch from `main`.
4. Before the PR: tests green, Grace validation recorded, diff checked against the plan.
5. Open the PR with a Conventional Commits title, then enable auto-merge (`gh pr merge --auto --squash`).

Skills for these steps live in `.agents/skills/` (`.claude/skills` links to the same folder):

- [mds-ticket](.agents/skills/mds-ticket/SKILL.md): read the ticket, prepare Grace, post the plan, stop until approval.
- [mds-adr](.agents/skills/mds-adr/SKILL.md): write a `Proposed` ADR and update the index.
- [mds-ship](.agents/skills/mds-ship/SKILL.md): tests, Grace review, diff against the plan, PR from the [template](.github/pull_request_template.md), auto-merge.

Board commands (`kaneo`) read `KANEO_PROFILE` and `KANEO_WORKSPACE` from `mise.toml`. The board project key is `MDS`. Never run `kaneo profile use`.

## Rules

- English for everything committed: code, docs, ADRs, commit messages, PRs, issues, release notes.
- Pick the technology best suited to the need, not the maintainer's usual stack. Record durable choices in an ADR.
- Code follows [ADR-0002](docs/adr/0002-organize-code-in-bounded-contexts-with-clean-layers.md): bounded contexts with `domain`, `application`, `infrastructure` and `interface` layers behind the command catalog. Names come from the [glossary](docs/product/glossary.md). Designate the matching Grace talents.
- Write tests with the code, first when possible. Every new function, command and component is covered.
- Never weaken tests: no deleted test, no `.skip` or `.only`, no lowered threshold.
- No new dependency, migration of the project file format, CI change or environment file change unless the approved plan says so.
- Changes hitting the [risk gate](docs/development/workflow.md#risk-gate) need the maintainer's `human-approved` label. Say so in the plan.
- Parallelism: up to 4 implementation agents at once, each in its own git worktree. Full renders and end-to-end suites run only in CI; locally, run targeted tests and short renders only.
- Never commit, print or log secrets, including provider API keys in fixtures, renders or snapshots. Tests use fake providers, never real API calls.
- Rebase on `main`; never merge `main` into a branch. Force-push only your own branch, with `--force-with-lease`.
- At most 2 Grace review generations per PR; after the second, apply remaining blocking fixes directly, note them in the PR body, and merge.
- Implementation, including review fixes, is delegated to Codex sub-agents (gpt-6.2-sol); the coordinating agent does not edit branches itself.
- Security-critical reviews, final reviews and ADR drafting go to Codex `gpt-6.3-astra`; avoid Fable.

## Grace

Maintainer agents get architecture and code conventions from the Grace MCP server:

- before code: `grace_prepare_task` with the talents the ticket touches;
- before the PR: `grace_review`, then `grace_record_validation`.
- Delegated sub-agents skip `grace-update` / `grace_check_installation`; only the coordinating agent checks the Grace kit.

Grace rules take precedence over conventions inferred from the code. The Grace project is `motion-design-studio-fe14` (`.mcp.json` for Claude Code, `.codex/config.toml` for Codex).

Codex: the global `hoppr-grace` plugin is disabled for this repository in `.codex/config.toml`; Grace goes through the project MCP server configured there.

## Commands

Use Node 26 and pnpm 11. The repository pins their development versions in `.node-version` and `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm lint                 # Biome lint
pnpm typecheck            # TypeScript without emitting files
pnpm test                 # Vitest
pnpm lint:architecture    # dependency rules of ADR-0002 on src/
pnpm test:architecture    # tests of those rules
pnpm test:ci-scripts      # tests of the CI scripts in .github/scripts
pnpm build                # bundle the CLI into dist/main.mjs
node dist/main.mjs --help  # run help from the local build
```

See [CONTRIBUTING.md](CONTRIBUTING.md#development) to run the packed binary through `npx`.

<!-- grace:begin -->
Au premier échange d’une nouvelle conversation (thread), avant de traiter la demande, suis `grace-update` pour vérifier le kit local : récupère le manifeste avec `grace_check_installation({ harness, locale })`, valide-le et lis sa procédure courante. Si le MCP est indisponible, utilise le repli public prévu par la skill. Une demande explicite de mise à jour autorise son application après sauvegarde ; sinon, propose **Mettre à jour / Plus tard**.

## Talents Grace (MCP)

Les conventions d'architecture et de code proviennent des **Talents Grace et Custom** servis par le MCP `grace`. Elles priment sur les conventions déduites du dépôt et tes habitudes. Ne les devine pas.

Annonce brièvement les talents reçus et les contrôles prévus. Explique les décisions influencées par leurs règles. En cas de blocage, indique la conséquence et la prochaine action. Distingue les consignes reçues des vérifications réellement effectuées ; réserve le bilan à la fin.
Après sélection par le harnais, avant chaque revue ou relance, annonce le niveau demandé, le modèle exact, l’effort natif et le périmètre ; en Auto, ajoute niveau choisi et raison. Regroupe les configurations identiques. Valeur inconnue : « indisponible » et limite, sans déduire l’effort du niveau. Distingue sélection prévue, configuration observée et exécution confirmée ; rectifie tout écart retourné.

1. **Avant tout code** — Après le contrôle du kit, appelle `grace_prepare_task({ talentIds })` avant même de planifier l’implémentation.
   - Cela couvre toute création ou modification de code, y compris tests, configuration-as-code et migrations. La lecture ou l'explication seule est exclue.
   - Désigne tous les talents touchés depuis le répertoire décrit par l'outil ; Grace et Custom se désignent pareil. Ne décris pas la tâche et ne laisse pas la liste vide. Un talent non désigné ne sera ni servi ni vérifié.
   - Conserve le `resolutionId` : il scelle le périmètre de revue.

2. **Si aucun talent n'est actif** — N'écris pas de code. Appelle immédiatement `grace_discover_codebase` et charge la skill homonyme si elle existe. Suis toute la procédure : analyse du dépôt, confirmation des hypothèses par l'utilisateur, validation explicite de la liste, installation, `grace_doctor`, puis installation des prérequis. Ne propose ni ne demande de contourner ce blocage ; une petite tâche ou le silence de l'utilisateur ne sont pas des exceptions. Seule exception : l'utilisateur a spontanément demandé auparavant de travailler sans talents.

3. **Au besoin** — Appelle `grace_deepen({ uri })` sur les adresses `grace://…` fournies. Ajoute le `resolutionId` de la préparation s’il est disponible pour rattacher la lecture à la résolution. Pour plusieurs adresses, utilise `grace_deepen({ uris: [{ uri }, …] })` par lots séquentiels de 20 maximum.

4. **Avant de terminer** — Charge `grace-review`, puis appelle `grace_review({ resolutionId, format: "inline-v1" })` et, si la réponse annonce plusieurs parties, chaque `part` suivante avec son `layoutDigest` : le dossier contient tous les contrôles, règles Grace et consignes Custom. Ne le rappelle ni par talent ni par relecteur ; transmets à chaque relecteur ses critères exacts. Ces outils fournissent des consignes, pas un verdict : vérifie le changement complet et enregistre avec `grace_record_validation` le résultat de chaque contrôle, son explication et les preuves associées, pour toutes les règles Grace vérifiables et tous les Talents Custom du périmètre. Corrige les violations bloquantes, relance les contrôles concernés et enregistre le rapport complet actualisé avec un nouveau `submissionId`.

Charge les skills par leur nom depuis les emplacements prévus par le harnais. Laisse le harnais les charger automatiquement s'il sait le faire. Une skill présente prime sur ce résumé, jamais sur les règles servies par les outils ; sinon, les instructions du serveur MCP font foi.
<!-- grace:end -->
