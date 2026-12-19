# The watchdog's pages for the testnet governance rehearsal (2026-12-11)

The testnet Worker's watchdog runs every 15 minutes and mails governance events from the escrow
`CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3`. Times are UTC; ledger close times
are read from Horizon testnet.

| Event | Ledger (closed) | Mailed by the run of | Delay | Page |
|---|---|---|---|---|
| `paused` (rehearsal) | 6,197,549 | 18:00 | under 15 min | PAGE |
| `unpaused` (rehearsal) | 6,197,550 | 18:00 | under 15 min | PAGE |
| `upgrade_proposed` for `04d04e67...` | 6,197,553 (17:50:16) | 18:00 | 9 min 44 s | **CRITICAL**, with the install date (2026-12-18 17:50:16) and the cancel instruction |
| `upgrade_cancelled` for `04d04e67...` | 6,197,778 (18:09:01) | 18:15 | 6 min | PAGE |
| `upgrade_proposed` for `29828751...` (0.4.0) | 18:09:11 | **not mailed** | | see below |
| `paused` (governance proof, tx `a0524e76...`) | 6,198,294 | 18:52 | under 15 min | PAGE |
| `unpaused` (governance proof, tx `c57ae826...`) | 6,198,296 | 18:52 | under 15 min | PAGE |

The 18:00 mail also carried a state-expiry page (the running code had 7.0 days left), which the
keeper now handles on its own (`expiry-keeper.md`).

![The 18:00 UTC mail as it arrived: the CRITICAL page for the proposal, the two rehearsal pages and the state-expiry page](watchdog-critical-page.png)

The mail as it arrived (`watchdog-critical-page.png`, the message only, captured from the
operator's inbox on 2026-12-11; the inbox shows local time, 21:00 in UTC+3, which is 18:00 UTC).

## The page that was lost, and the fix

The 0.4.0 proposal at 18:09:11 was the second `upgrade_proposed` inside six hours. The Worker then
deployed (version `44defea1`) counted alerts by title only, with a six-hour cooldown per title, so
the second proposal was recorded and never mailed: a CRITICAL page swallowed by the page before it.
For a stolen owner key, that is the one page that matters.

The fix (`apps/sponsor/src/lib/watchdog.ts`, `Alert.key` and `mailEventAlerts`) counts a one-shot
event by its own key (the RPC's event id, else the transaction that emitted it), so every event is
mailed once, inside the cooldown or not; conditions keep the cooldown. It went live with version
`e9990d9f` at 18:43:52, and the governance proof's second pause and unpause of the day, at 18:52,
were mailed (they would have been swallowed by the 18:00 ones before the fix). Offline:
`pnpm -C apps/sponsor test:watchdog-offline` (396/396, including a second proposal inside the
cooldown being mailed and a re-read of the same event not).

The 0.4.0 proposal was on chain and readable by anyone until its install on 2026-12-18 at 22:42:45
UTC (since then `pending_upgrade` returns nothing). Until the install it returned
`{wasm_hash: 29828751..., proposed_at: 1797012551 (18:09:11), not_before: 1797617351 (2026-12-18 18:09:11)}`.
The mainnet proposal will be the first one paged by the fixed code.
