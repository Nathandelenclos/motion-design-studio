# Project spending

Set the budget in the project's `motion.json`. Amounts are integer millionths of a US dollar. For example, a $10 budget is `"budget": { "usdMicros": 10000000 }`. The guard requires a valid budget before it can reserve paid calls.

Run `motion-design-studio costs` from the project directory to show estimated totals per video and provider and list open claims. Open claims count toward the budget. The totals use the estimates recorded before the requests. Any usage the provider reports is recorded separately.

Run `motion-design-studio spending-grant 2000000` from an interactive terminal to authorize up to $2 of unattended spending for that project. The tool asks you to confirm the amount. The grant lives under `~/.motion-design-studio/spending-grants/`. Unattended requests also need an explicit cost ceiling and available project budget.

If a paid call stops without a confirmed outcome, use the call ID from `costs` and check its outcome with the provider. Run `motion-design-studio costs-settle <call-id>` from an interactive terminal to record the estimate as uncertain and release the claim. The estimate continues to count toward the project budget.

The project ledger is `.mds/costs.jsonl`. Open claims and the project lock are local state under `.mds/`.

If a process stops between debiting a grant and publishing its batch, the grant can retain that debit. Create a fresh grant in a terminal to authorize a new amount.
