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
The mainnet proposal of 2026-12-19 was the first one paged by the fixed code (below).

## Mainnet, 2026-12-19 and 20

The owner's `ops/mainnet-owner.sh next` installed LumenDrop 0.3.0 in one step over 0.2.0 and then proposed 0.4.0
(`mainnet-owner.md`). Times are UTC; ledger close times are read from Horizon.

| Event | Ledger (closed) | Seen by | Page |
|---|---|---|---|
| `upgrade()` to `a51afdd3...` (0.3.0), in one step over 0.2.0, which emits no event | 66,086,557 (23:49:15) | the second watcher's OpenZeppelin rules, run of 23:52:32 | matched; its page went out on 2026-12-20 at 03:37:33, once the watcher had its token (issue #95) |
| `upgrade_proposed` for `f09e9f14...` (0.4.0) | 66,086,596 (23:52:30) | the mainnet Worker's watchdog, run of 00:00:17, mailed 00:00:21 (7 min 51 s after the ledger); the second watcher, run of 23:57:33 | **CRITICAL**, with the install date (2026-12-26T23:52:30Z) and the cancel instruction; the second watcher's page went out on 2026-12-20 at 02:52:32, once it had its token (issue #95) |

The Worker's watchdog did not page the 0.3.0 install. Its last run before it was at 23:45:16, and at 23:55:15 the Worker
was deployed again, pinned to 0.3.0 (`6d486ae6`). Its first run after that, at 00:00:17, found the code it expects.
Until that deploy, the Worker announced 0.3.0 in `LUMENDROP_WASM_NEXT`, so an earlier run would have paged the
install and would not have halted. The one watcher that saw the install itself is the second one: its rule for
`upgrade(Bytes32,Address)` exists for exactly this call.

![The 00:00 UTC mail of 2026-12-20 as it arrived: the CRITICAL page for the 0.4.0 proposal on mainnet](mainnet-critical-page.png)

The mail as it arrived (`mainnet-critical-page.png`, the message only, from the operator's inbox, captured
2026-12-20 00:02 UTC; the inbox shows local time, 03:00 in UTC+3).

## Mainnet, 2026-12-27: the install of 0.4.0

The owner's `ops/mainnet-owner.sh next` installed LumenDrop 0.4.0 after its seven days and set the first limits
(`mainnet-owner.md`). Times are UTC; ledger close times are read from Horizon. The Worker that ran was `7c3e35f8` (tag
`2405f61a`), which had announced 0.4.0 in `LUMENDROP_WASM_NEXT`: such an install pages a re-pin and does not halt the service.

| Event | Ledger (closed) | Seen by | Page |
|---|---|---|---|
| `upgraded` to `f09e9f14...` (0.4.0) | 66,220,903 (18:26:33) | the mainnet Worker's watchdog, run of 18:30:17, mailed 18:30:21 (3 min 48 s after the ledger); the second watcher, run of 18:27:06 | "Escrow governance event: upgraded", with the hash and the block; the second watcher's page is issue #124 |
| The live code is no longer the pinned one, but the announced one | the same | the same run of the Worker's watchdog | "Escrow runs the announced new code: re-pin the Worker". It comes again every six hours for as long as the old pin stands; the deploy of 2026-12-28 18:22:25 UTC ended that |
| `limits_lowered`, the first limits: 5 USDC a link, 50 USDC in total | 66,220,913 (18:27:23) | the same Worker, run of 18:30:17, mailed 18:30:21; the second watcher, run of 18:32:06 | "Escrow governance event: limits_lowered" |
| Three links of July past their time, listed by the owner's command at 18:27 | none, it is the service's own list | the Worker's watchdog, run of 18:30:17 | "Expired links are overdue for their return" |

`/health` answered `halt.halted = false` at every read of the night. The service was deployed again at 2026-12-28 18:22:25 UTC with
0.4.0 as its pin (version `a736c483-2789-45c2-8f87-27405e62fc59`), and the run after it, at 18:30:17, found the code it expects.
