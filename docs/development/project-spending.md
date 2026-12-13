# Project spending

Set the budget in the project's `motion.json`. Amounts are integer millionths of a US dollar. For example, a $10 budget is `"budget": { "usdMicros": 10000000 }`. The guard requires a valid budget before it can reserve paid calls.

Run `motion-design-studio costs` from the project directory to show estimated totals per video and provider and list open claims. Open claims count toward the budget. The totals use the estimates recorded before the requests. Any usage the provider reports is recorded separately. Missing keys, rejected keys and rate limits recorded before generation cost zero and release the reserved budget and grant amount. A ledger entry with a grant ID identifies unattended authorization. An entry without a grant ID represents confirmation by a person.

Run `motion-design-studio spending-grant 2000000` from an interactive terminal to authorize up to $2 of unattended spending for that project. The prompt shows the amount and the canonical project directory. The grant stores that directory under `~/.motion-design-studio/spending-grants/`. Use `motion-design-studio spending-grant --revoke` or `motion-design-studio spending-grant 0` to revoke it. Saving and revoking a grant require confirmation with both stdin and stdout connected to a terminal. Unattended requests also need an explicit cost ceiling and available project budget.

If a paid call stops without a confirmed outcome, use the call ID from `costs` and check its outcome with the provider. Run `motion-design-studio costs-settle <call-id>` from an interactive terminal to record the estimate as uncertain and release the claim. The estimate continues to count toward the project budget.

The project ledger is `.mds/costs.jsonl`. Open claims and the project lock are local state under `.mds/`. A lock from the same host is stale when its process has exited or the lock predates the current boot.

After a hostname change, a lock from the previous host may still block commands. Verify that every process using project spending has stopped, then manually remove the lock file named in the error. Check for any live call before settling it after a hostname change. The tool cannot verify liveness on a different hostname.

If a process stops between debiting a grant and publishing its batch, the next unattended reservation returns the debit for each pending call with no claim or ledger entry before checking the grant balance.
