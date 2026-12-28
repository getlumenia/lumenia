# Monitoring: what runs, and where

Two watchers, on two different hosts with two different schedulers (SOW 3 D3, "no single
scheduler, no single node"):

1. **The Worker watchdog** (primary): `apps/sponsor/src/lib/watchdog.ts`, inside each sponsor
   Worker, on a Cloudflare Cron Trigger every 15 minutes. Section 1 below.
2. **The second watcher** (a separate Linux host): a heartbeat that reads both Workers' `/health`
   every 15 minutes, a canary that funds and claims one cent twice a day, and OpenZeppelin Monitor
   running the rules in this directory. Section 2 below; the host kit (systemd units, install
   script, pager) is [second-watcher/README.md](second-watcher/README.md).

Either one alone sees value leaving the sponsor and every governance call on the escrow. A change of an
account's signers only the Worker watchdog sees ("What these rules cannot see" below). The second watcher
also pages when the first one stops (a stale watchdog stamp in `/health`). It runs since 2026-12-15, and since
2026-12-20 it has its pager token and opens a GitHub issue for what it finds
([second-watcher.md](../../evidence/sow3/second-watcher.md), section 8).

## 1. The Worker watchdog

`apps/sponsor/src/lib/watchdog.ts`, on a Cloudflare Cron Trigger every 15 minutes (`[triggers]
crons` in `apps/sponsor/wrangler.toml`). It runs on infrastructure we already operate. Its checks:

| Check | Fires when | Why it matters |
|---|---|---|
| **Sponsor float** | native balance < `SPONSOR_MIN_XLM` (default 50 XLM), fewer than `SPONSOR_MIN_RECIPIENTS` (default 25) onboardings left in the spendable balance, or the account is unreadable | Top-ups stopped, or something is spending faster than expected. |
| **Sponsor sourced an operation outside its allowlist** | the sponsor account is the SOURCE of anything but `begin_sponsoring_future_reserves`, `end_sponsoring_future_reserves`, `create_account` with exactly 0 XLM, `invoke_host_function` (a contract call on the escrow, a superseded escrow or the CCTP forwarder that moves nothing out of the sponsor's own balance), `extend_footprint_ttl` or `restore_footprint` (`SPONSOR_ALLOWED_OPS`) | The sponsor only creates accounts, relays escrow calls and pays fees and rent. Anything else is the signature of a stolen key; `set_options` is how a stolen key adds a signer before it moves anything. |
| **Escrow governance** | one of the escrow's governance events: `paused`, `unpaused`, `ownership_transfer`, `ownership_transfer_completed`, `ownership_renounced`, `upgrade_proposed`, `upgrade_cancelled`, `upgraded`, `limits_lowered`, `limits_proposed`, `limits_cancelled`, `limits_applied`; **or the deployed wasm hash changes** | These are rare and human-initiated. An unexpected one means the owner key is compromised. `upgrade_proposed` and `limits_proposed` page at the highest severity: the seven-day notice is the window in which a stolen owner key can still be stopped. |
| **Escrow state expiry** | the instance, the code, or the escrow's USDC balance entry archives within `SPONSOR_MIN_TTL_DAYS` (default 21) | Archived state stops every claim and reclaim until someone restores it. |
| **Fee budget** | 75 percent of the day's `MAX_DAY_FEE_XLM` is spent | From 80 percent on new links are refused, so that the last fifth is left for claims, take-backs and cash-outs; at the whole of it every value route refuses until UTC midnight. |

The wasm-hash check exists because **LumenDrop 0.2.0's `upgrade` emits no event**: OpenZeppelin's
implementation just calls `update_current_contract_wasm`, so watching events alone would miss the
single most serious action anyone can take against the contract. Mainnet ran it until 2026-12-19. From
0.3.0 on (testnet since 2026-12-11, mainnet since 2026-12-19) an install goes through the seven-day
timelock and emits `upgraded`, and the hash check confirms it. The expected hash is pinned in
`LUMENDROP_WASM_HASH`; a mismatch HALTS the sponsor (below), except when the running wasm is the one
`LUMENDROP_WASM_NEXT` announced: that planned install pages once ("re-pin the Worker") and never halts.

Alerts go to `wrangler tail` (always) and by email when `RESEND_API_KEY` + `ALERT_NOTIFY_TO` are
set. Cursors live in the same Upstash store as the rate limiter. With a cursor the
forbidden-operation scan walks forward from it, up to 10 pages of 100 operations a run, and pages
"scan is behind" when more remain (payments TO the sponsor are listed too, so incoming traffic can
bury an operation). With no cursor (a first run, no store, or a key the store lost) it reads the
account's newest 100 operations, and a forbidden operation there that is older than 24 hours pages
without halting. The channel accounts are held to the same rule, ten a run. What the first run of
new code would raise on a live network: `pnpm -C apps/sponsor watchdog-preflight --network mainnet`
(read-only).

### The auto-halt

The watchdog halts the sponsor on its own on exactly two findings, the two signatures of a key in
someone else's hands: **the sponsor SOURCED a forbidden operation** (the allowlist above) created
in the last 24 hours, and **the escrow wasm hash changed** to anything but the announced next
release, confirmed by a second read about 2 seconds after the first. It writes
`sponsor:halt:<network>` and `sponsor:halt:<network>:reason` in the store, for the network of the
Worker's own config; every value route and both approval routes of that network answer 503 within
about 5 seconds, exits included. Everything else (the float, the capacity floor, state expiry, a
governance event, an older forbidden operation, an unconfirmed wasm read, a check that failed to
run) pages a person and never halts. A halt that is new, because the key was absent before the run
wrote it, is emailed at once whatever the alert cooldown says.

To resume: `curl -H "authorization: Bearer $KV_REST_API_TOKEN" "$KV_REST_API_URL/del/sponsor:halt:<network>"`
and the same for `sponsor:halt:<network>:reason`. **After a wasm halt for an upgrade you made, set
`LUMENDROP_WASM_HASH` to the new hash and deploy that Worker FIRST, and only then delete the halt
key**: the pin wins over everything else, so deleting the key first lasts only until the next run
compares the new wasm with the old pin and halts again. The page names the exact hash to pin. Every
sponsor-sourced `SetOptions` (the KMS cutover, each step of a rotation) trips the first finding by
design. Runbook: `ops/RUNBOOK_SPONSOR_KEY.md` section 4.

**What has run live, and what has not.** On testnet on 2026-07-25 a live `pause` produced the
governance page naming the transaction hash (a page only: governance events never halt), and a
deliberately wrong pinned hash produced the wasm-changed page. The forbidden-operation tripwire and
the auto-halt behind it ran live twice, both times on the KMS cutover's own `SetOptions`, as planned
(runbook section 2, step 3): testnet on 2026-12-20 at 00:45:21 UTC and mainnet on 2026-12-22 at
21:00:16 UTC ([testnet](../../evidence/sow3/kms-cutover-testnet.md),
[mainnet](../../evidence/sow3/kms-cutover-mainnet.md)). A halt on a changed wasm hash has not run live.
Offline, every tripwire and the halt are held by `test:watchdog-offline`. Verify yours with:

```bash
SPONSOR_SECRET=S... pnpm --filter @lumenia/sponsor test:watchdog        # runs every check, prints findings
SPONSOR_SECRET=S... LUMENDROP_WASM_HASH=deadbeef pnpm --filter @lumenia/sponsor test:watchdog   # prints the wasm page
```

This smoke test is READ-ONLY: it runs the watchdog without `autoHalt` and `heartbeat`, so even from
a shell that holds the production `KV_REST_API_*` variables it writes no halt key, no heartbeat
stamp, no scan cursor and no alert cooldown, and sends no email (it fails if it wrote anything to
the store). The deadbeef command therefore pages on the console and halts nothing: only a run
started with `autoHalt`, which only the Worker's scheduled handler passes, can halt.

## 2. The OpenZeppelin Monitor rules (this directory)

Written for **OpenZeppelin Monitor v1.7.0** (released 2026-10-22; still the latest release on
2026-12-11), run as its native Linux binary under systemd on the second watcher host.
`second-watcher/install.sh` downloads the release archive (sha256-pinned), links this directory's
files into the monitor's working directory and runs `openzeppelin-monitor --check`.

### How they run

Every 5 minutes `apps/sponsor/src/cli/oz-follow.ts` asks each network's RPC which ledgers since the last
run hold an event of the escrow a rule knows by name, a change of its code, or XLM or USDC leaving the
sponsor. An upgrade of 0.2.0 emits no event of its own, but the network does (`executable_update`, a system
event), and the ledger in which the escrow's instance entry last changed is looked at as well. The monitor is
run once on each of those (`--block`), judges it with the rules below and pages.

An answer counts only for what it covers: the endpoint has to serve the right network, a node that is a few
ledgers behind is believed up to the ledger it has seen, and a ledger the monitor could not judge, or whose
page did not go out, waits and is tried again (every run for an hour, then once an hour for a day, then every
six hours). The checkpoint that `oz-liveness.sh` watches moves only when nothing is open. A host that was away
for more than the RPC's seven days goes on where the RPC begins, and a page (`oz-monitor-lost`) names the
ledgers that can only be read by hand. A change of the escrow's code that the monitor did not match is paged
by the follower itself.

Two reasons the monitor is not left to its own loop:

- **What it downloads** ("RPC load" below).
- **It cannot read what a current RPC answers.** v1.7.0 requires the field `inSuccessfulContractCall` on
  every event and the RPC no longer sends it, so with any endpoint of today it judges no ledger at all
  ("missing field", seen with the released binary on 2026-12-15 on testnet). The follower gives the monitor
  an address on its own machine that passes its requests on and puts that field back
  (`apps/sponsor/src/lib/oz-relay.ts`). `LUMENIA_OZ_MODE=stream`, the monitor's own loop, waits for a release
  that reads today's answers.

Proven with the released binary against testnet on 2026-12-15, in a dry run: the seven governance ledgers of
2026-12-11 (pause, unpause, two proposals, one cancellation, and the second pause and unpause) each gave one
match and one page, and so did ledger 6197546, the one-step install of 0.3.0, through the `upgrade()` rule.
The follower finds all eight by itself.

| File | What it does |
|---|---|
| `networks/stellar_testnet.json`, `networks/stellar_mainnet.json` | One RPC endpoint each, read from `LUMENIA_OZ_TESTNET_RPC_URL` / `LUMENIA_OZ_MAINNET_RPC_URL` (`~/etc/oz.env` on the host, so a private provider's key never lands in this public repository). In the monitor's own loop: a tick every minute; after downtime at most 720 ledgers (one hour) are caught up, older ones are skipped; failed ledgers are retried by the recovery job. |
| `monitors/lumendrop_governance_testnet.json`, `..._mainnet.json` | The escrow's 12 governance events and every successful `upgrade()` call. |
| `monitors/sponsor_outflow_testnet.json`, `..._mainnet.json` | Any XLM or USDC leaving the sponsor account. |
| `triggers/github_issue.json`, `triggers/scripts/github_issue.js` | A match becomes a GitHub issue (label `oz-monitor-testnet` or `oz-monitor-mainnet`) through the sponsor's page CLI, the same pager as the heartbeat and the canary (`second-watcher/README.md`, "The pager"). |

The four July drafts this replaces (`lumendrop_governance.json`, `lumendrop_activity.json`,
`sponsor_account.json`, `ops_webhook.json`) could not have loaded: every file carried `_comment`
keys, which v1.7.0 rejects (`deny_unknown_fields`), and lacked required fields. They also pointed
at a superseded escrow, used function signatures that never match (`upgrade(BytesN<32>,Address)`;
v1.7.0 writes `Bytes32`), and `sponsor_account.json` would have matched every transaction on the
network (see "Sponsor outflow" below).

### The addresses (2026-12-11, from apps/sponsor/wrangler.toml and apps/web/lib/network.ts)

| | Testnet | Mainnet |
|---|---|---|
| Escrow (LumenDrop) | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` (0.4.0) | `CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4` (0.4.0) |
| Superseded escrow with governance | `CDVZN53VEPNE4IFGOUBHOFDYF4N5XJXI5L7LWSN72HPB6ITJCHY4ST6S` (archived; watched in case it is restored) | none |
| Sponsor account | `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL` | `GBLBAKFVTS2GSEOUK3AKOZAO3I6T34YHNJPG4DMF5JODVWJDJIPDYZZ2` |
| Native XLM asset contract | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | `CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA` |
| USDC asset contract | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (Circle testnet USDC, issuer `GBBD47IF...LFLA5`) | `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` (issuer `GA5ZSEJY...KZVN`) |

The two older testnet escrows in `LUMENDROP_LEGACY_CONTRACTS` (`CDYEDHBP...`, `CAKEJAGC...`) have no
governance functions or events, so there is nothing to watch on them. The asset contract ids were
computed with `Asset.contractId()` from `@stellar/stellar-sdk`. When an escrow or a sponsor account
changes, update the monitors (the address and, for the sponsor, the expressions) and run
`second-watcher/install.sh` again.

### Escrow governance: how the rules match

OpenZeppelin Monitor names a Stellar event by a signature it builds from the event itself. With a
contract spec that describes the event, v1.7.0 uses the spec's struct name (`UpgradedEvent`) and
**drops every event whose data has no field**, logging "Failed to unpack for event ... Skipping this
event": `Paused`, `Unpaused`, `UpgradeCancelledEvent` and `UpgradedEvent` would never match, and the
monitor fetches exactly such a spec from the chain when none is given. So each escrow address
carries a `contract_spec` holding the `upgrade` function only. Without event entries the monitor
falls back to decoding by topic: the name is the first topic, the remaining topics are positional
parameters, and the data is one parameter whose kind lists the map's value types in key order. The
resulting signatures, with positional names `0`, `1`, ... for expressions:

| Event | Signature the monitor builds | Seen on chain |
|---|---|---|
| `paused`, `unpaused` | `paused(Map<String,Void>)`, `unpaused(Map<String,Void>)` | testnet 2026-12-11, ledgers 6197549/6197550 and 6198294/6198296 |
| `upgrade_proposed` | `upgrade_proposed(Bytes32,Map<String,U64>)` | testnet ledgers 6197553 and 6197780 |
| `upgrade_cancelled` | `upgrade_cancelled(Bytes32,Map<String,Void>)` | testnet ledger 6197778 |
| `upgraded` | `upgraded(Bytes32,Map<String,Void>)` | testnet ledger 6322022 (2026-12-18), mainnet ledger 66,220,903 (2026-12-27) |
| `ownership_transfer` | `ownership_transfer(Map<String,U32,Address>)` | not yet |
| `ownership_transfer_completed`, `ownership_renounced` | `...(Map<String,Address>)` | not yet |
| `limits_lowered`, `limits_cancelled`, `limits_applied` | `...(Map<String,I128>)` | the first: testnet ledger 6391386 (2026-12-22, a throwaway escrow on 0.4.0), mainnet ledger 66,220,913 (2026-12-27); the others not yet |
| `limits_proposed` | `limits_proposed(Map<String,U64,I128>)` | not yet (LumenDrop 0.4.0) |

"Seen on chain" means the signature was rebuilt from the real event's XDR with the same algorithm
(name from the first topic, kinds from `StellarValue::get_type` in v1.7.0's
`src/services/filter/filters/stellar/helpers.rs`). The others follow from the contract's event
structs (`contracts/lumen-drop/src/lib.rs`, the OpenZeppelin `ownable`/`pausable` crates) by the
same rules. All 12 are listed on both networks. Mainnet emitted only the first five until 2026-12-19,
when it ran 0.2.0; the three upgrade events match there since 0.3.0, and the four limits events since 0.4.0 (2026-12-27). The deposit and claim events
(`deposit(Bytes32,Map<String,I128,U64,Address>)`, `claim(Bytes32,Map<String,I128,Address>)`) stay
quiet.

The function rule `upgrade(Bytes32,Address)` (the spec's `BytesN<32>` is written `Bytes32`) is the
only one of these rules that an upgrade of 0.2.0 matches, and catches the timelocked install of 0.3.0+ a second time.
Both monitors require `"status": "Success"`, so a failed or unauthorized call pages nothing.

### Sponsor outflow: how the rules match

Transaction conditions cannot watch one account in v1.7.0: they ignore `addresses`, read only the
`payment` and `invoke_host_function` operations of plain (not fee-bump) envelopes, and their `from`
is the transaction's source, which for most sponsor transactions is a channel account. The July
draft's `"transactions": [{"status": "Success"}]` therefore matched every transaction on the
network. Since protocol 23 (CAP-67) every movement of XLM or of a classic asset emits a `transfer`
event from the asset's contract (or `burn` when it goes to the issuer), with the debited account in
topic 1, whatever the operation or envelope: a payment, a path payment, a merge, a claimable
balance, an offer that fills, a pool deposit, a `create_account` starting balance, a contract call.
The rules watch the native XLM and USDC asset contracts for exactly that:

| Signature | Expression |
|---|---|
| `transfer(Address,Address,String,I128)` | `0 == '<sponsor>' AND 3 > 0` |
| `transfer(Address,Address,String,Map<String,I128,U64>)` (and `...Bytes32>`, `...String>`: a muxed or memo destination) | `0 == '<sponsor>'` |
| `burn(Address,String,I128)` | `0 == '<sponsor>' AND 2 > 0` |

The sponsor's own 0-XLM `create_account` emits a `transfer` of 0 (11 of them in the 3,000 testnet
ledgers before 2026-12-11 21:00 UTC, every one 0), which `3 > 0` keeps quiet. Fees are separate
`fee` events and are not watched.

### What these rules cannot see (the Worker watchdog's job)

- **Operations that move nothing**: `set_options` (a new signer, new thresholds), `change_trust`,
  `manage_data`, `bump_sequence`, the sponsorship operations. They emit no event, so only the
  watchdog's Horizon allowlist scan sees them. A stolen sponsor key adding a signer is exactly
  this case.
- A sponsor-sourced contract call that moves no value, escrow state expiry, the float and the fee
  budget.
- **Protocol 30 envelopes.** v1.7.0 links `stellar-xdr` 23.0.0. Measured on 2026-12-11 with that
  crate on 707 real protocol 30 transactions from both networks (`TransactionEnvelope`,
  `TransactionResult`, `TransactionMeta` from `getTransactions`) and 4,336 event topics and values
  from `getEvents`: every result, every meta and every event value decoded; 26 testnet envelopes
  did not, every one of them carrying `sorobanCredentialsAddressV2` authorization, which protocol
  30 added. Events come from `getEvents` and are unaffected. The `upgrade()` function rule needs
  the envelope, so it misses a call authorized with the new credentials; the seven testnet
  governance transactions of 2026-12-11 and the 0.3.0 install decoded fine. When a release built
  on protocol 30 XDR ships, raise `OZ_VERSION` and its checksums in `second-watcher/install.sh`.

### RPC load

In its own loop the monitor reads every ledger in full (`getLedgers`), every transaction of it
(`getTransactions`, 200 per page, with envelope, result and meta XDR) and every contract event
(`getEvents` with no contract filter), then filters locally. Measured on 2026-12-15 by replaying those
calls for four ledgers of each network: 4.1 MB a testnet ledger and 6.4 MB a mainnet one, so about
**70 GB a day for testnet and 110 GB for mainnet** (the measurement of 2026-12-11, 40 and 50 GB, had left
out `getLedgers`). After an hour offline one answer it loads is about 90 MB on testnet and 400 MB on
mainnet. That needs a host and a private RPC provider of its own.

The follower asked both networks about a whole day with 39 calls and 0.2 MB each, and downloads about 5 MB
for a ledger the monitor has to judge; on most days there is none.

### Testing a rule against a past ledger

`second-watcher/install.sh` runs `--check` on the host. Past ledgers are replayed through the follower with
`--dry-run`: it prints the page instead of sending it, and writes down neither a place nor a checkpoint. It
wants a `--state-dir` without a place in it:

```bash
set -a; . ~/etc/oz.env; set +a      # only if oz.env holds no URL with & or ; in it
LUMENIA_HOME=$HOME ~/repo/ops/monitor/second-watcher/run.sh oz-follow --oz-dir ~/oz --state-dir "$(mktemp -d)" --from LEDGER --dry-run
```

It starts at LEDGER on every configured network, so give it an `--oz-dir` that links only one
(`config/networks`, `config/monitors`) when the number belongs to that one. The RPC keeps seven days.

Ledgers 6197546 (the `upgrade()` that installed 0.3.0), 6197549 (`paused`), 6197550 (`unpaused`),
6197553 (`upgrade_proposed`) and 6197778 (`upgrade_cancelled`) are all on testnet on 2026-12-11 and
left the public RPC's seven-day window around 2026-12-18. They were replayed on 2026-12-15 on the
watcher's host, with the released binary, and each matched. The 0.4.0 install on testnet (ledger
6322022, 2026-12-18) was matched live at 22:47:22 UTC. The newest real case, the 0.4.0 install on mainnet
(ledger 66220903, 2026-12-27), was matched live by the run of 18:27:06 UTC (issue #124); it stays in the
window until about 2027-01-03. Evidence: `evidence/sow3/second-watcher.md`, section 6, and
`evidence/sow3/watchdog-pages.md`.
