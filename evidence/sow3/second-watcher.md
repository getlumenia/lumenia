# The second watcher (SOW 3 D3)

What was built, what ran on the build machine on 2026-12-11 (sections 1 to 4, all times UTC), what
runs on a separate host since 2026-12-15 (section 6), and what is left for the owner (section 5). The
kit is `ops/monitor/second-watcher/` (README, `install.sh`, `run.sh`, `oz-liveness.sh`, eleven systemd
user units, three env templates); the OpenZeppelin Monitor rules are in `ops/monitor/` (README section
2). Nothing was signed on mainnet and no mainnet key was used: every mainnet call below is a read.

## 1. Heartbeat, both Workers, read-only (2026-12-11 20:58 UTC)

```
$ ops/monitor/second-watcher/run.sh heartbeat --no-page --state-dir apps/sponsor/.heartbeat
[heartbeat] testnet: ok
[heartbeat] mainnet: ok
exit=0   (1.6 s)
```

`heartbeat-last.json`: `{"checkedAt": "2026-12-11T20:58:07.230Z", "findings": [], "fingerprint": ""}`.
What `/health` said at that minute (public fields):

| | Testnet Worker | Mainnet Worker |
|---|---|---|
| version | `e9990d9f` (2026-12-11 18:43) | `dd9408b4`, tag `c961c69` (2026-10-10 13:16) |
| halted | no | no |
| watchdog last run / last full run | 20:45:21, 776 s before | 20:45:16, 781 s before |
| alerting configured | yes | yes |
| escrow | `CAMCI5VP...3HP3` | `CAC5JYQ2...WGR4` |

## 2. Testnet canary, two fresh accounts (20:58 to 20:59 UTC)

Setup (`run.sh canary-setup --network testnet --dir apps/sponsor/.canary`; the key files are 0600
in a 0700 folder that `.gitignore` now covers with `**/.canary/`):

| Step | Result |
|---|---|
| Account A | `GBPWAOZDT3BT7HVFLN4RKW6VTX4KHX2SOK4YOB5WOUPOPNIOMNRGIPVG`, funded from friendbot |
| Account B | `GCOS6CUG2WEP4LMHGIAUKBDHMJHAOC7DQYX3TWCONXPJEK5OSSNRCMQV`, funded from friendbot |
| USDC trustline (Circle testnet issuer `GBBD47IF...LFLA5`, as the sponsor's `/health` names it) | A `9d1038b989b7e1e560e3d9901e4c946e5759724a03d7cea24023158b0d107f78`, B `3eea9d3aab8cf005452d1968209a08ccb776fd4e1518959074f2aa6d429417e3` |
| One test dollar from the testnet sponsor's `/faucet` to A | `1ffcb5583490f195a4e7f61dfd5a20c0b0a0393ecbb4ef60c1edc82ecdbe3836` |

Two canary runs (`run.sh canary --network testnet --key-a ... --key-b ... --no-page`), through the
public routes `/v2-deposit` and `/v2-claim` of `https://lumenia-sponsor.avakit.workers.dev`:

| Run (UTC) | Direction | Deposit (ledger) | Claim (ledger) | Funded to claimed | Deposit / claim | Balances after (A / B) |
|---|---|---|---|---|---|---|
| 20:59:07 | A->B | `1bc7e5de48f5cca62dacd8723b85c046b8667f1e8094e110d2511b1329fb1005` (6199820) | `d40d2d34bd3f78e496ca030a82e0b266e09fb0f20773d306d2abb4699ffeb95c` (6199821) | **9 s** | 4.2 s / 4.8 s | 0.99 / 0.01 |
| 20:59:27 | B->A | `f300ee652de188fa13cf1fcf19d6af47c067f25bc16af363858a3a75d90b16a2` (6199824) | `ff33b6e602bbf95a1c8974ff733b6d9db2c9b6f07d6baffd8c3a0acd577365bc` (6199825) | **9 s** | 4.2 s / 4.8 s | 1.00 / 0.00 |

Both exited 0; the cent went out and came back. Each run appended one line to
`canary-testnet.jsonl` and left `canary-testnet-state.json` with no pending link.

Two more runs at 22:59 UTC, after the canary and the browser stopped signing the claim message an
RPC returns and began signing one they build themselves (PK-1 in `security/REMEDIATION_LOG.md`).
After each claim the canary now reads the escrow's own `claim_message` and compares:

| Run (UTC) | Direction | Deposit | Claim | Funded to claimed | Deposit / claim | The signed message |
|---|---|---|---|---|---|---|
| 22:59:29 | A->B | `166ab5525dc5d50c218694269d25c20c5d2eb34829b4b6e5ecf78ccb60d4d7c4` | `ba80caa33af52357e58f7d9be881403d270d225df75f70e9916b1055851cfae2` | **11.8 s** | 5.8 s / 6.0 s | equals the escrow's own |
| 22:59:45 | B->A | `b102b084b621e186c9ae885c0f4d97031f81c56cf1b2205ff4f97c7bb31874ce` | `0ec0c1572bb631b15a122d5f1daea1cc34b256e5ac9cd2402341b10977d62da7` | **10.2 s** | 5.8 s / 4.3 s | equals the escrow's own |

Both exited 0. These two claims are the ledger's word that the escrow accepts a signature over
bytes built on the signer's side: the deployed testnet sponsor relayed them through `/v2-claim`
unchanged. The offline suite `npx tsx src/test-canary.ts` (apps/sponsor): **102/102**, with six
vectors read from the deployed escrows and the cases where an RPC answers with other bytes.

## 3. OpenZeppelin Monitor rules

Target: **OpenZeppelin Monitor v1.7.0** (2026-10-22, the latest release on 2026-12-11). The config
schema was read from that release's documentation and source (`src/models/core/{monitor,network,
trigger}.rs`, the Stellar filter in `src/services/filter/filters/stellar/`).

**The binary itself was not run on the build machine** (unpacking and running the downloaded
release was refused by the agent's permission policy there), so `openzeppelin-monitor --check` and
a replayed ledger are the owner's first step on the host (`install.sh` runs `--check` before every
start; `ops/monitor/README.md`, "Testing a rule against a past ledger", has the commands). In its
place:

- **A schema check** that mirrors v1.7.0's config structs (every required and allowed key under
  `deny_unknown_fields`, the enums, network/trigger references, the script path and extension,
  every contract and account address): 2 networks, 2 triggers, 4 monitors, **no problems**.
- **The rules against real testnet data**, with OpenZeppelin's topic-name decoding rebuilt from its
  source (name from the first topic, kinds from `StellarValue::get_type`):

| Testnet escrow events, ledger 6197500 to 2026-12-11 21:00 | Count | The governance monitor |
|---|---|---|
| `paused(Map<String,Void>)` | 2 | pages |
| `unpaused(Map<String,Void>)` | 2 | pages |
| `upgrade_proposed(Bytes32,Map<String,U64>)` | 2 | pages |
| `upgrade_cancelled(Bytes32,Map<String,Void>)` | 1 | pages |
| `deposit(Bytes32,Map<String,I128,U64,Address>)` (including the canary's) | 6 | quiet |
| `claim(Bytes32,Map<String,I128,Address>)` (including the canary's) | 5 | quiet |

  The 0.3.0 install (`6a90311a2d924aa853de12ba4a87a9712504a80187e3fc187c19ed49cf88de4b`, ledger
  6197546), which went through 0.2.0's one-step `upgrade` and emitted no event, decodes to
  `upgrade(Bytes32,Address)` on `CAMCI5VP...`: the function rule pages for it. The testnet sponsor's
  11 native `transfer` events in the 3,000 ledgers before 21:00 all decode to
  `transfer(Address,Address,String,I128)` with amount 0 (its 0-XLM `create_account`s): the outflow
  rule's `3 > 0` keeps every one quiet.
- **Protocol 30 decoding.** Both networks run protocol 30 (RPC 30.0.1); v1.7.0 links `stellar-xdr`
  23.0.0. A probe built against that exact crate decoded 707 real transactions (200 mainnet, 507
  testnet, including the seven governance transactions and the 0.3.0 install) and 4,336 event
  topics and values: every `TransactionResult`, every `TransactionMeta` and every event value
  decoded; 26 testnet envelopes did not, all of them carrying `sorobanCredentialsAddressV2`
  authorization (new in protocol 30). Events are unaffected; the `upgrade()` function rule cannot
  see a call authorized that way. Recorded as a known limit in `ops/monitor/README.md`.

## 4. The pager and the liveness check, without touching GitHub

- `triggers/scripts/github_issue.js`, run the way the monitor runs it (`node -e <file>`, the match
  JSON on stdin, here shaped after the 6197553 `upgrade_proposed` match): with
  `LUMENIA_PAGE_DRY_RUN=1` it printed label `oz-monitor-testnet`, the title
  `LumenDrop governance (testnet): upgrade_proposed in ledger 6197553 (tx b3e4d6dbc285)`, the
  fingerprint and the body (exit 0); without it, against a home whose `pager.env` has no token, it
  reached `run.sh page`, which refused ("no LUMENIA_PAGER_TOKEN"), and exited 1 with that reason,
  which is what the monitor logs.
- `oz-liveness.sh` against a scratch monitor directory: a fresh checkpoint is ok (exit 0); a
  checkpoint 40 minutes old is STALLED and goes to the pager (here without a token, so exit 3,
  "the pager failed"); a non-numeric threshold is refused (exit 2); no configured network is
  nothing to check (exit 0).
- `shellcheck` 0.11.0 on `install.sh`, `run.sh`, `oz-liveness.sh`: clean. `tsc --noEmit` on
  apps/sponsor (strict, including the new `src/cli/canary-setup.ts`): 0 errors.

## 5. What is left for the owner

Steps 1, 3, 4 and 5 of this list are done (section 6).

1. Done 2026-12-15: the host, its user with hard limits, the repository, `install.sh`.
2. Done 2026-12-20, 02:41 UTC (section 8): the pager token (fine-grained, this repository only, Issues read
   and write) is in `~/etc/pager.env`. Until then the watcher logged and could not page.
3. Done: the public RPC endpoints are enough for the way the rules run now.
4. Done: the testnet canary's two accounts and its timer.
5. Done: the replays. The next governance event, the testnet install of 0.4.0 (ledger 6322022,
   2026-12-18 22:42:45 UTC), was matched by the rules at 22:47:22 UTC. Its page could not go out
   without the token (step 2), and the unit reported itself failed until it could: 2026-12-20 04:52:32 UTC
   (section 8).
6. The mainnet canary, in the order of the kit README's "Enabling the mainnet canary": the two
   accounts and their XLM and cent, pilot approval, `CANARY_ACCOUNTS` on the mainnet Worker (since
   2026-12-14 an account listed there has six transactions a UTC day instead of five for life, so the
   canary no longer runs out on its sixth day), one run by hand, then the timer. Its log lines became
   `canary-mainnet.md` on 2026-12-27. Running since 2026-12-20 02:50 UTC (section 8).

## 6. On a separate host (2026-12-15)

A separate Linux host that the watcher shares. It got its own
unprivileged user with a ceiling of 600 MB of memory and 30 % of one core (1000 MB and 50 % during the
install, which peaked at 945 MB). Before and after, every other service there had the same process id and
the same start time, and the list of open ports was the same.

| UTC | What | Result |
|---|---|---|
| 19:40:42 | `install.sh` | 50 seconds, 0.65 GB; 0.75 GB with the monitor |
| 19:41:04 | Heartbeat, started by hand | both networks ok |
| 19:42:50 | Testnet canary, A to B, through the public routes | ok, funded to claimed in 12.3 s: deposit `e04515526ed0078c6a8171692e37f9bf2d2faba1642f1b44a71aa553cd70bbab` (ledger 6268025), claim `2454ef75c6a943f97bd72dc222ebcd5fdeba8cc3e90ad4656bc1a94a7ff4a3b0` (ledger 6268026) |
| 19:52:26 | Heartbeat, the first one by its timer | both networks ok |
| 19:56:22 | `openzeppelin-monitor --check`, the released v1.7.0 binary | passed: 4 active monitors, 2 networks |
| 19:57:10, 20:02:10, 20:07:11 | The monitor's rules by their timer | both networks looked through to the newest ledger, nothing to judge |

**The binary cannot read today's RPC, and now gets help.** Its first run on a known ledger ended with
"missing field `inSuccessfulContractCall`": v1.7.0 requires it on every event and the RPC no longer sends
it, so the rules had never been able to match anything, in any mode. The follower gives the monitor an
address on its own machine that puts the field back (`apps/sponsor/src/lib/oz-relay.ts`).

**The rules match what they are for.** Replayed at 20:05 with the same binary, in a dry run (a page is
written and not sent):

| Testnet ledger, 2026-12-11 | Event or call | Result |
|---|---|---|
| 6197546 | `upgrade()`, the one-step install of 0.3.0, which emits no event | 1 match (`upgrade(Bytes32,Address)`) |
| 6197549, 6197550 | `paused`, `unpaused` | 1 match each |
| 6197553 | `upgrade_proposed` | 1 match (`upgrade_proposed(Bytes32,Map<String,U64>)`), transaction `b3e4d6db...` |
| 6197778 | `upgrade_cancelled` | 1 match |
| 6197780 | `upgrade_proposed`, the 0.4.0 proposal (installed on 2026-12-18) | 1 match |
| 6198294, 6198296 | `paused`, `unpaused` | 1 match each |

The follower found the seven ledgers with events among 70,000 by itself. 6197546 was given by hand at
20:05, because the instance entry had changed again since. Since `5ea0a95` it also asks for the network's own
event for a change of code and finds all eight: asked again at 20:48 UTC from this repository, read only,
about the 78,814 ledgers from 6190000 on, it named those eight and no other.

**Updated at 22:29 UTC** to `main` at `8036bba`, which has the repairs of PK-83: the rules stood still for the
second it took to link their files, went on from their old place, and looked both networks through to the
newest ledger. The configuration check passed, and every other service on the host had the same process id and
start time afterwards.

**The first live match, 2026-12-18.** LumenDrop 0.4.0 was installed on the testnet escrow at 22:42:45 UTC
(ledger 6322022, transaction `e1de6ba5...`). The rules' run of 22:47:22 UTC on the watcher's host logged:

```
[oz-follow] testnet: ledger 6322022, lumendrop_governance: WAITS, its page did not go out (try 1)
[oz-follow] testnet: looked through ledger 6322075 of 6322075, 1 judged, 1 waiting
```

The rule matched within five minutes of the ledger; the page has nowhere to go until the token is there, so
the follower keeps it waiting, goes on with newer ledgers, and its unit reports itself failed on every run
until the page is out (by design: a page that cannot go out is a fault). The first page the token lets out
is likely to be this one. (It was the third, on 2026-12-20 at 04:52:32 UTC: section 8.)

**Not yet:** a page that went out (the token is the owner's), and the mainnet canary, whose two accounts were
made on the host at 21:33 UTC and wait for their first XLM. (Both came on 2026-12-20: section 8.)

## 7. Run history next to the first heartbeat's (2026-12-15 19:40 to 2026-12-19 00:07 UTC)

The first heartbeat is the GitHub workflow `watchdog-heartbeat.yml`, scheduled at minutes 7 and 37 of every
hour. The second is the timer on the separate host, every 15 minutes. Both ask each Worker's `/health`.
Read on 2026-12-19 at 00:10 UTC: the host's from its own journal (read-only, as its unprivileged user), GitHub's
from `gh run list --workflow watchdog-heartbeat.yml`.

| Day (UTC) | Second watcher, runs | GitHub heartbeat, runs |
|---|---|---|
| 2026-12-15, from 19:40 | 18 | 0 |
| 2026-12-16 | 96 | 2 |
| 2026-12-17 | 96 | 5 |
| 2026-12-18 | 96 | 5 |
| 2026-12-19, to 00:07 | 1 | 0 |
| **Total** | **307**, each "testnet: ok" and "mainnet: ok", none failed | **12**, all `success`, all by the schedule |
| Time between two runs | median 15 min, longest 15.5 min | median 6.0 h, longest 10.9 h (from 2026-12-16 07:58) |

GitHub runs a schedule when it has room, not when it is asked: 48 runs a day were asked for and between two and
five came. The second watcher closes that gap. It still cannot page: every run says that no pager token is
configured (section 5, step 2), so a problem it saw would be in its journal, and nobody would be told.
(Since 2026-12-20 02:41 UTC it can: section 8.)

## 8. The pager on, and the pages that went out (2026-12-20)

The owner put the pager token on the host on 2026-12-20 at 02:41 UTC with `second-watcher/pager-token.sh`
(fine-grained, this repository only, Issues read and write, 90 days). The script's test page is issue #93
(opened 02:41:34 UTC, closed 02:43:58 UTC).

Three governance ledgers were waiting. The OpenZeppelin Monitor rules had matched each within five minutes
of its close and kept it, because no page could go out. The follower asks again on every run for twelve
tries, then every 55 minutes, then every 355 minutes, so each page left on its own next turn after the
token arrived:

| Network | Ledger, closed (UTC) | What it was | First matched (UTC) | Page out (UTC) | Where |
|---|---|---|---|---|---|
| mainnet | 66086596, 2026-12-19 23:52:30 | the proposal of 0.4.0 (`c7640ff6...`) | 2026-12-19 23:57:33 | 2026-12-20 02:52:32, try 14 | issue #95 |
| mainnet | 66086557, 2026-12-19 23:49:15 | the install of 0.3.0 (`26cb72fa...`) | 2026-12-19 23:52:32 | 2026-12-20 03:37:33, try 15 | issue #95, comment of 03:37:32 |
| testnet | 6322022, 2026-12-18 22:42:45 | the install of 0.4.0 (`e1de6ba5...`) | 2026-12-18 22:47:22 | 2026-12-20 04:52:32, try 37 | issue #98 |

From the host's journal:

```
2026-12-20T01:52:27+00:00 [oz-follow] mainnet: ledger 66086596, lumendrop_governance: WAITS, its page did not go out (try 13)
2026-12-20T02:52:32+00:00 [oz-follow] mainnet: ledger 66086596, lumendrop_governance: 1 match
2026-12-20T03:37:33+00:00 [oz-follow] mainnet: ledger 66086557, lumendrop_governance: 1 match
2026-12-20T04:52:32+00:00 [oz-follow] testnet: ledger 6322022, lumendrop_governance: 1 match
```

The page for the mainnet install names the call the monitor read from the ledger, `upgrade(Bytes32,Address)`
with `new_wasm_hash = a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366`: the released 0.3.0.

The sponsor Worker's own watchdog paged the same proposal by mail at 00:00:21 UTC (`watchdog-pages.md`), so
two watchers on two hosts saw one event. The second one matched it first (23:57:33 against 00:00:21) and
could say so only once it had a token. The three pages are late by the days the watcher had no pager
(2026-12-15 to 2026-12-20 02:41 UTC, sections 5 and 7), not by the rules.

**The liveness check paged as well, and resolved itself.** While a page waits, the follower keeps the
monitor's checkpoint before that ledger, on purpose, and goes on looking through newer ledgers on every
run. With the token there, the liveness check could say what it had been seeing: issue #96, opened at
02:56:13 UTC, "last ledger 66086532 was processed 188 minutes ago" on mainnet and "last ledger 6322015 was
processed 1693 minutes ago" on testnet. Once the last waiting page was out, the next liveness run found both
checkpoints three minutes old and closed #96 itself at 04:56:14 UTC:

```
2026-12-20T04:56:06+00:00 oz-liveness: stellar_mainnet: ok, last ledger 66090192 processed 3 min ago
2026-12-20T04:56:06+00:00 oz-liveness: stellar_testnet: ok, last ledger 6343736 processed 3 min ago
```

Nothing waits now, and the follower's unit exits 0. Issues #95 and #98 are the owner's own planned steps
(`mainnet-owner.md`, `governance-proof.md`) and were closed by hand with that note.

**The mainnet canary runs.** Its two accounts were opened at 02:41 UTC and hold 0.3547089 USDC between them
(`24ae46c4d381a5cf4aa33e489ea31e1fd0d53c98b03ec27fcfc9d1f6962a4159`, 02:48:47 UTC). The
owner started the first run on the host at 02:50:47 UTC: A to B, deposit
`23522a8c6dd2773ab3e72b8a63b6f28364b38ba0ab0a426ebfd31f78365f366a` in ledger 66088736, claim
`f9bbd78bd3c20b9c22f6a1edc7688a42bf812dc3af8fe035cd0a837eeff16438` in ledger 66088737, 11 seconds from
funding to claim, and 0.01 USDC on B after it. The timer's first own run followed at 07:39:33 UTC and sent the
same cent back, B to A (deposit `b93937a2f7703818d6558fca0ba650dedfed71cca4b3d9c839815d4466169d16`, claim
`4c629200b10857547561f47aec50a1a51648baf8a2b9bb78f199e5caf5cbf1b3`). The timer runs at 05:40 and 17:40 UTC plus up to two hours. Its log became
[canary-mainnet.md](canary-mainnet.md) on 2026-12-27: 13 of the 14 scheduled runs of 2026-12-20 to 2026-12-26 passed, and the one of
2026-12-24 at 18:51 UTC failed.

## 9. Two more pages (2026-12-21 and 2026-12-22)

**The liveness check, issue #104, opened 2026-12-21 19:11:14 UTC and closed by itself at 19:26:14.** "last
ledger 66117548 was processed 18 minutes ago (limit 15)", on mainnet. In four runs in a row the endpoint's
answers ended one ledger before the newest one, and the follower counts a run only when it has seen the
newest ledger too. From the host's journal:

```
[oz-follow] mainnet: looked through ledger 66117607 of 66117608, 0 judged, 0 waiting; LumenDrop governance (mainnet) was looked through up to ledger 66117607: the newest ledger is 66117608
```

The fifth run saw its newest ledger and the page closed. No ledger was skipped: every run begins where the
last one ended. It was a false alarm, and the rule that caused it stays as it is until the canary's seven
days are over, because the canary runs from the same checkout.

**The testnet canary, issue #107, opened 2026-12-22 17:03:36 UTC, five seconds after the run failed.** The
sponsor refused the deposit: "inner fee 122954801 exceeds cap 20000000". Testnet asked 12.3 XLM for one
deposit at that moment, about 400 times what the canary had paid that morning (0.0294 XLM at 04:07 UTC), and
the sponsor pays at most 2 XLM for one. No money moved.

The cause was the network's price for storing a record. It rises steeply once all stored data together passes a
target the network sets. Testnet's had passed its 7 GB that day (7,183,980,126 bytes at 17:03 UTC), and its
operators raised the target twice the same evening, to 9 GB in ledger 6,388,230 (18:40:07 UTC) and to 11 GB in
ledger 6,391,398 (23:04:07 UTC). At 23:19 UTC the same call was priced at 0.005 XLM on testnet and 0.06 XLM on
mainnet, whose stored data was at 56 % of its own target and had not moved for a week. Anybody can read both
numbers: `stellar network settings --network <net> --internal`, `soroban_state_target_size_bytes` and
`live_soroban_state_size_window`. The nightly run of 12:49 UTC that day failed for the same reason.

The next run, 2026-12-23 03:50:57 UTC, passed: funded to claimed in 14.1 s (deposit
`7a3e15a22ac76a653ea146a72dd6f8b504835a314788addc12acc586d4b5ece3`, ledger 6,394,842; claim
`cbb3758abe6b62899fb6306e2676a5abe3b2abf649dd9816a4ce094519fda045`, ledger 6,394,843). It wrote both hashes
into the issue and closed it at 03:51:18 UTC, with nobody involved.

The heartbeat went on beside it: 95 runs on 2026-12-19, 96 on 2026-12-20, 96 on 2026-12-21 and 93 on
2026-12-22 to 23:17 UTC, each reading both Workers.
