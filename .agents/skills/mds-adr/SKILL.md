---
name: mds-adr
description: Write a motion-design-studio architecture decision record from the repository template, with status Proposed, and add it to the ADR index. Use when an approved plan calls for an ADR.
---

# Write an ADR

When an ADR is needed and how it is approved: [docs/development/workflow.md](../../../docs/development/workflow.md#adr). Format, lifecycle and writing rules: [docs/adr/README.md](../../../docs/adr/README.md). Read both before writing.

1. Check the local `docs/adr/NNNN-*.md` files and the changed paths of all open PRs, including drafts. Start with `gh pr list --state open --limit 1000 --json number,files` and look for the same path pattern. If a PR's file list is incomplete, check it with `gh pr diff <number> --name-only`. Resolve any incomplete results before choosing a number. Take the highest number in either source plus one, on four digits.
2. Create `docs/adr/NNNN-<decision-as-an-action-in-kebab-case>.md` from the template in the README. One decision per ADR.
3. Fill it:
   - `Date`: today;
   - `Status`: `Proposed`. Never write `Accepted`: only the maintainer accepts an ADR;
   - context and criteria before the options; only options really considered, compared on the same grid;
   - costs and risks in the consequences; unknown figures marked as unknown.
4. If it replaces an ADR, write `Supersedes: ADR-NNNN` in the new one. Leave the old ADR unchanged: its status changes once the maintainer accepts the new one.
5. Add a row to the index table in `docs/adr/README.md`: number linked to the file, decision, `Proposed`.
6. Check that the links resolve and commit it as `docs: add ADR-NNNN <decision>` on the ticket's branch.

Never rewrite an accepted ADR. A changed decision is a new ADR.
