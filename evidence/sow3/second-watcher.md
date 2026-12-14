# The second watcher (SOW 3 D3)

What was built, what ran on the build machine on 2026-12-11 (all times UTC), and what is left for
the owner. The kit is `ops/monitor/second-watcher/` (README, `install.sh`, `run.sh`,
`oz-liveness.sh`, nine systemd user units, three env templates); the OpenZeppelin Monitor rules are
in `ops/monitor/` (README section 2). Nothing was installed on any remote host, nothing was signed
on mainnet, and no mainnet key was used: every mainnet call below is a read.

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

## 5. What the owner does

1. On the watcher host, as root: create the `lumenia-monitor` user and enable lingering; as that
   user: clone the repository and run `install.sh` (`ops/monitor/second-watcher/README.md`,
   "One-time setup").
2. Create the pager token (fine-grained, this repository only, Issues read and write) and put it in
   `~/etc/pager.env`; watch the repository's issues in GitHub.
3. Choose the RPC endpoints in `~/etc/oz.env` (about 50 GB a day for mainnet through the monitor),
   or start with `LUMENIA_OZ_NETWORKS=testnet`.
4. Testnet canary accounts on the host (`run.sh canary-setup --network testnet --dir ~/keys`), then
   `install.sh` again: `--check`, the monitor and its liveness check start, the testnet canary timer
   is enabled.
5. Replay ledger 6197553 and 6197546 through the monitor with the dry-run switch before
   2026-12-18 (they then leave the public RPC's window), and record the first real monitor alert.
6. The mainnet canary, in the order of the kit README's "Enabling the mainnet canary": the two
   accounts and their XLM and cent, pilot approval, `CANARY_ACCOUNTS` on the mainnet Worker (since
   2026-12-14 an account listed there has six transactions a UTC day instead of five for life, so the
   canary no longer runs out on its sixth day), one run by hand, then the timer. Seven consecutive days
   of its log lines become `canary-mainnet.md`.
