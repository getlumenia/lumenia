# State-expiry keeper (SOW 3 D3)

The scheduled job reads when the escrow's instance, running code, pending code and USDC balance
entry expire, extends what is under 28 days to 120 days inside a monthly budget, and pages instead
of paying when the simulated cost is above it (`apps/sponsor/src/lib/expiry-keeper.ts`, runbook
`ops/RUNBOOK_STATE_EXPIRY.md`). It runs at minute 48 of 03:00, 09:00, 15:00 and 21:00 UTC on the
sweep crons. Budgets: testnet 250 XLM a month and per run; mainnet 0 (dry run: it pages, never
pays) with at most 50 XLM an extension until the owner sets a monthly budget.

## Mainnet dry run, 2026-12-11 19:27 UTC (read-only: nothing signed or sent)

`KEEPER_MONTHLY_BUDGET_XLM=0 KEEPER_MAX_RUN_XLM=50 pnpm -C apps/sponsor expiry-keeper --network mainnet`

| Entry | Expires at ledger | Days left | Due (under 28 days)? |
|---|---|---|---|
| instance of `CAC5JYQ2...WGR4` | 67,352,276 | 81.4 | no |
| running code `38941538...` (0.2.0) | 66,952,291 | 58.3 | no |
| the escrow's USDC balance entry | 68,409,016 | 142.6 | no |

Ledger 65,945,185. Result: nothing is due; a keeper run would do nothing. Priced as if every entry
under the 120-day target were due (`--all`): extending the instance and the code to 120 days would
cost **13.2882945 XLM** (simulated).

## Testnet dry run, 2026-12-11 (before the first unattended run)

Due: the running code `eaa7113b...` (0.3.0, 7 days left, until ledger 6,318,485) and the pending
code `29828751...` (0.4.0, 7 days left, until ledger 6,318,736); the instance had 77.6 days and the
USDC balance 29.1 days. Simulated cost of the run: **157.4674412 XLM**, inside the 250 XLM budget.

## First unattended extension on testnet, 2026-12-11 21:48 UTC

The Worker's scheduled run (version `e9990d9f`, budget 250 XLM a month and per run) found the two
code entries under 28 days and extended all four watched entries in one transaction. Nobody was at
the keyboard for it; the figures below were read from Horizon, the RPC and the mailbox afterwards.

| | |
|---|---|
| Transaction | [`0983b0d89b4f138eec4baebceec1daf00f611d1884b70286c0f0cf2b23a4a4ec`](https://stellar.expert/explorer/testnet/tx/0983b0d89b4f138eec4baebceec1daf00f611d1884b70286c0f0cf2b23a4a4ec) |
| Ledger, close time | 6,200,413, 2026-12-11 21:48:36 UTC |
| Shape | a fee bump: the inner transaction `d8a6bbe1...56de` is sourced by channel account `GCLGOQJT...INBN` and holds one `extend_footprint_ttl` operation (extend to 2,073,600 ledgers, 120 days); the sponsor `GDQFGINJ...XDLL` pays the fee |
| Time bound | the inner transaction could not land after 21:50:31 UTC |
| Fee charged | **139.3361835 XLM** (bid at most 160.2568809; the dry run above had simulated 157.4674412) |
| Mail | "Lumenia testnet alert: Escrow state extended by the keeper", received 21:48:39 UTC, 3 s after the ledger closed |

| Entry | Before the run | After the run (read 21:51 UTC at ledger 6,200,451) |
|---|---|---|
| instance of `CAMCI5VP...3HP3` | 77.5 days (until ledger 7,539,961) | 120 days (until ledger 8,274,013) |
| running code `eaa7113b...` (0.3.0) | 6.8 days (until ledger 6,318,485) | 120 days (until ledger 8,274,013) |
| pending code `29828751...` (0.4.0) | 6.8 days (until ledger 6,318,736) | 120 days (until ledger 8,274,013) |
| the escrow's USDC balance entry | 30 days (see the note below) | 120 days (until ledger 8,274,013) |

The mail's own words: "The keeper extended 4 entries of the testnet escrow (...) in transaction
0983b0d8...a4ec, for 139.3361835 XLM. This month it has spent 139.3361835 of 250 XLM. Nothing to do."
A dry run three minutes later (`pnpm -C apps/sponsor expiry-keeper --network testnet`) answered
"nothing is due; a keeper run would do nothing".

**Why this run mattered.** A wasm uploaded on testnet starts with 7 days to live, the same length
as the upgrade delay, and both code entries had been uploaded on 2026-12-11. Testnet closed a
ledger every 5.0 s that day (2,860 ledgers in 14,300 s), so before the run:

- the running 0.3.0 code would have been archived at about 2026-12-18 17:47 UTC (after ledger
  6,318,485), and every claim and reclaim would have failed until someone restored it;
- the pending 0.4.0 code would have been archived at about 18:08 UTC (after ledger 6,318,736),
  within a minute of the moment it becomes installable (18:09:11 UTC), so the install would
  probably have needed a restore first.

Both now live until about 2027-04-10. Mainnet does not have this trap: a new entry there starts
with 120 days (2,073,600 ledgers), far longer than the 7-day delay.

**The USDC balance figure.** Three hours earlier the entry had 29.1 days (until ledger 6,700,986);
the mail says 30. The token contract extends a balance entry to 30 days by itself whenever a
transfer touches it with under 29 days left (`BALANCE_EXTEND_AMOUNT` and `BALANCE_TTL_THRESHOLD` in
the Stellar host's `stellar_asset_contract/storage_types.rs`), and test deposits into the escrow
ran in the minutes before the keeper. So on a busy escrow this entry keeps itself alive; the keeper
is what covers an idle one, as mainnet was from 2026-08-30.

**Cost, for budgeting.** 139.34 XLM is testnet's price for two code entries (23,108 and 34,602
bytes) from 7 days to 120, plus the two small entries. Mainnet prices rent differently and moves:
the mainnet dry run above priced its instance and code at 13.29 XLM. Simulate again before setting
`KEEPER_MONTHLY_BUDGET_XLM` on mainnet (`ops/RUNBOOK_STATE_EXPIRY.md`).

## Not proven here

- **A mainnet run.** The mainnet Worker has the keeper since 2026-12-15, 19:42:07 UTC (version
  `550fe84f`; the build before it had none). Its monthly budget is 0: when an entry is due it pages
  with the simulated cost, and it pays nothing until the owner sets a budget. No entry is due there yet.
  The escrow's code runs out first, and on 2026-12-15 it had 54 days left
  ([mainnet-worker-preflight.md](mainnet-worker-preflight.md)). So this file holds neither an extension
  nor a page of the keeper's from mainnet.
- **The refusal paths on a live network** (cost above the per-run cap, the month's budget spent, a
  signer that cannot be reached). They are covered offline: `pnpm --filter @lumenia/sponsor
  test:expiry-keeper`, 75 checks.
