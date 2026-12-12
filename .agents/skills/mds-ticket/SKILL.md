---
name: mds-ticket
description: Start a motion-design-studio ticket. Read it, prepare the Grace talents it touches, post the plan as the first comment, then stop until the maintainer approves. Use when picking up an issue or a MDS-n board ticket.
---

# Start a ticket

The stages and gates are in [docs/development/workflow.md](../../../docs/development/workflow.md). Read the Ticket and Plan sections first. This skill only lists the steps.

1. Read the ticket and its comments:
   - GitHub issue: `gh issue view <n> --comments`;
   - board ticket: `kaneo task view MDS-<n>`.
   If a section is missing (acceptance criteria, out of scope, depends on, touched areas) or a criterion is not verifiable, ask the maintainer instead of guessing.
2. Check that every issue under "Depends on" is merged. If not, stop and say which one blocks.
3. Read the code and docs the ticket touches.
4. Call `grace_prepare_task` with the smallest set of talents the change touches. Keep the `resolutionId` for the review.
5. Write the plan with the sections listed under [Plan](../../../docs/development/workflow.md#plan): outcome and scope with exclusions, steps, touched files, tests and checks, ADR needed or not, risk gate hit or not. Keep the change near 400 changed lines; propose a split if it is larger.
6. Post it as the first comment on the ticket:
   - GitHub: `gh issue comment <n> --body-file plan.md`;
   - board: `kaneo task comment MDS-<n> < plan.md`.
7. Stop. Write no code, branch or ADR until the maintainer approves the plan on the ticket.

Board commands read `KANEO_PROFILE` and `KANEO_WORKSPACE` from `mise.toml`. If your shell does not activate mise, run them through `mise exec -- kaneo ...` (run `mise trust` once). Never run `kaneo profile use`.

Next: [mds-adr](../mds-adr/SKILL.md) if the approved plan calls for an ADR, then implement, then [mds-ship](../mds-ship/SKILL.md).
