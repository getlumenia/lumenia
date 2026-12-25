# LumenDrop - the Lumenia v2 Soroban escrow

Send USDC by link. The sender escrows a fixed amount behind a link's **ephemeral Ed25519
public key**; the recipient picks a payout address **at claim time**, the link key signs it, and
the contract releases exactly that amount to exactly that address. Anyone (a gas-paying relayer)
may submit the claim - the funds can only ever reach the payout the link key signed, enforced in
the contract's own bytecode. A link can be claimed only before its `expiry`; from then on
**anyone may send the unclaimed money back to its sender, and nobody has to sign for it**
(`return_drop` / `return_pool`, since 0.4.0).

Group drops work the same way with `slots` equal shares to the first N **distinct** payouts.

The contract itself refuses more than its limits: a maximum per link and a maximum for the whole
escrow, checked against the contract's own token balance (since 0.4.0).

New bytecode cannot be installed on a whim: an upgrade must be **proposed on chain and can only
execute seven days later, with the same hash** (the timelock, since 0.3.0). Pause stays instant.

- Contract source: [`src/lib.rs`](src/lib.rs), tests + invariants: [`src/test.rs`](src/test.rs), the upgrade rehearsal on live state: [`src/rehearsal.rs`](src/rehearsal.rs) + [`rehearsal/`](rehearsal/README.md)
- Security policy + disclosure: [`../../SECURITY.md`](../../SECURITY.md)
- **Status: no professional audit yet** - the tooling below is self-assessment. The crate runs on
  testnet and, as a hand-approved capped pilot, on mainnet; the hashes those deployments actually
  run are pinned in `apps/sponsor/wrangler.toml`; the hashes the public release workflow builds
  for 0.3.0 and 0.4.0 are pinned in [`release-pins.txt`](release-pins.txt) (testnet runs macOS
  builds of the same source, named there as comments; mainnet runs the released files themselves)
  and the hash of 0.2.0, mainnet's code until 2026-12-19, is recorded in `EVIDENCE.md`.
  Read from the ledger on 2026-12-18 (testnet) and @@MAINNET-0.4.0-DATE@@ (mainnet): **testnet runs 0.4.0 (this
  source: self-returning links and the limits, wasm `29828751...`), installed 2026-12-18 22:42:45 UTC
  after its seven-day notice, with nothing proposed; mainnet runs 0.4.0 as well (the released wasm
  `f09e9f14...`), installed @@MAINNET-0.4.0-DATE@@ after its seven-day notice (proposed 2026-12-19 23:52:30 UTC)
  over 0.3.0 (the released wasm `a51afdd3...`, installed 2026-12-19 23:49:15 UTC in one step over 0.2.0,
  wasm `38941538...`), with nothing proposed.** (Mainnet:
  `evidence/sow3/mainnet-owner.md`, `evidence/sow3/watchdog-pages.md`,
  `evidence/sow3/attestation-mainnet.md`.) Check the pins
  and the escrow's own `pending_upgrade` before trusting any sentence here about what is live.

## Interface

| Function | Authorization | What it does |
|---|---|---|
| `__constructor(token, owner)` | deploy | pins the ONE USDC SAC address + sets the governance owner |
| `deposit(from, link, amount, expiry)` | `from` (`require_auth`) | escrows `amount` behind `link` |
| `claim(link, payout, sig)` | **in-contract Ed25519 signature** | before `expiry`, releases the escrow to the link-signed `payout` |
| `return_drop(link)` | **none: anyone** | from `expiry` on, pays the stored amount back to the stored sender |
| `reclaim(link)` | recorded `sender` | from `expiry` on, the same refund with the sender's signature (kept for existing clients) |
| `create_drop(from, link, amount, slots, expiry)` | `from` | funds a pool of `slots` equal shares |
| `claim_share(link, payout, sig)` | **in-contract Ed25519 signature** | claims one share to a distinct signed payout |
| `return_pool(link)` | **none: anyone** | from `expiry` on, pays the unclaimed remainder back to the stored sender |
| `reclaim_pool(link)` | recorded `sender` | from `expiry` on, the same refund with the sender's signature (kept for existing clients) |
| `claim_message(kind, link, payout)` | view | the exact bytes the link key must sign |
| `get_drop(link)` / `get_pool(link)` / `paused()` / `get_owner()` | view | state reads |
| `propose_upgrade(new_wasm_hash, operator)` | `owner` | step one of an upgrade: records the hash, executable from `now + 7 days` |
| `cancel_upgrade(operator)` | `owner` | withdraws the pending proposal |
| `upgrade(new_wasm_hash, operator)` | `owner`, **and a 7-day-old proposal of the same hash** | step two: installs the proposed wasm |
| `pending_upgrade()` | view | the pending proposal (`wasm_hash`, `not_before`, `proposed_at`), if any |
| `limits()` / `pending_limits()` | view | the limits in force (none until first set) and the pending proposal, if any |
| `lower_limits(per_link, total, operator)` | `owner` | tightens the limits at once; neither value may be above the one in force |
| `propose_limits(per_link, total, operator)` | `owner` | step one of loosening: records the pair, applicable from `now + 7 days` |
| `cancel_limits(operator)` | `owner` | withdraws the pending limits proposal |
| `apply_limits(per_link, total, operator)` | `owner`, **and a 7-day-old proposal of the same pair** | step two: puts the proposed limits in force |
| `pause(caller)` / `unpause(caller)` | `owner` | instant brake on NEW escrow only - see governance |
| `transfer_ownership` / `accept_ownership` / `renounce_ownership` | `owner` / pending owner | two-step handover and renounce (OpenZeppelin `Ownable`) |

`operator` on the upgrade and limits functions is kept for shape parity with OpenZeppelin's
`Upgradeable` trait; what gates every owner function is the stored owner's authorization.

### Errors

| Code | Name | Raised by |
|---|---|---|
| 1 | `AlreadyExists` | `deposit` / `create_drop` on a link that already has a record |
| 2 | `NothingHere` | a claim or reclaim on an unknown link |
| 3 | `AlreadyClaimed` | `claim` / `reclaim` / `return_drop` on a closed drop |
| 4 | `NotExpired` | a refund (`reclaim`, `return_drop`, `reclaim_pool`, `return_pool`) before `expiry` |
| 5 | `NotSender` | reserved (unused; the sender check is `require_auth`) |
| 6 | `BadInput` | `amount <= 0`, `slots == 0`, `amount < slots` |
| 7 | `DropEmpty` | `claim_share` on a full pool, `reclaim_pool` / `return_pool` with nothing left |
| 8 | `AlreadyClaimedThis` | a second `claim_share` by the same payout |
| 9 | `Expired` | `claim` or `claim_share` at or after `expiry` (single links since 0.4.0) |
| 10 | `Overflow` | checked arithmetic that would wrap (unreachable in practice) |
| 11 | `NotInitialized` | the token was never pinned |
| 12 | `BadExpiry` | `expiry` outside `(now, now + 7 days + 1 hour]` |
| 13 | `UpgradePending` | `propose_upgrade` while a proposal is pending |
| 14 | `NoPendingUpgrade` | `upgrade` / `cancel_upgrade` with nothing proposed |
| 15 | `UpgradeTooEarly` | `upgrade` before the proposal's `not_before` |
| 16 | `UpgradeHashMismatch` | `upgrade` with a hash other than the proposed one |
| 17 | `OverLinkLimit` | `deposit` / `create_drop` for more than the per-link limit |
| 18 | `OverEscrowLimit` | `deposit` / `create_drop` that would lift the escrow's balance above its limit |
| 19 | `LimitRaiseNeedsDelay` | `lower_limits` with a value above the one in force |
| 20 | `LimitsPending` | `propose_limits` while a limits proposal is pending |
| 21 | `NoPendingLimits` | `apply_limits` / `cancel_limits` with nothing proposed |
| 22 | `LimitsTooEarly` | `apply_limits` before the proposal's `not_before` |
| 23 | `LimitsMismatch` | `apply_limits` with values other than the proposed ones |
| 24 | `UpgradeLapsed` | `upgrade` more than 14 days after the proposal's `not_before` (cancel and propose again) |
| 25 | `LimitsLapsed` | `apply_limits` more than 14 days after the proposal's `not_before` |

`upgrade` keeps the OpenZeppelin trait's unit-returning shape, so it raises 14-16 and 24 with
`panic_with_error!`; on the wire that is the same `Error(Contract, #code)` a `Result` gives.

### The signed message

```
tag(1) ++ network_id(32) ++ contract_address_xdr ++ link_pubkey(32) ++ payout_xdr
```

`tag` separates single (`0x01`) from group (`0x02`) claims. Binding the network id and the
contract address makes a signature useless on any other network or any other deployment; binding
the payout makes redirection impossible; the one-time `claimed` flag (and the per-payout
`PoolClaimed` key for groups) makes it single-use. Soroban's in-contract signature path does
**not** inherit the host's automatic nonce/replay protection, so this replay defense is the
contract's own and is deliberately explicit.

## Governance: a seven-day timelock on upgrades, an instant brake, immutable after audit

The contract uses OpenZeppelin's Stellar contracts for `Ownable`, `Pausable` and `Upgradeable`,
with the upgrade delay written into this bytecode (OpenZeppelin 0.7.2 ships no timelock for a
contract's own upgrade; its separate `stellar-governance` controller would also put pause behind
the delay, which this design refuses).

- **Upgrades are two-step.** `propose_upgrade(hash)` records `PendingUpgrade { wasm_hash,
  not_before = now + 7 days, proposed_at = now }` in instance storage (enum-versioned as
  `UpgradeEntry::V1`) and emits `upgrade_proposed`. `upgrade(hash)` installs it only at or after
  `not_before`, only for that hash, clears the slot, bumps the schema marker and emits `upgraded`;
  `cancel_upgrade` withdraws it (`upgrade_cancelled`). A second proposal is refused while one is
  pending, so a hash can never be swapped silently under a running delay. The delay is a constant,
  not a setting: an owner-settable delay is one more thing a stolen owner quorum could shorten.
- **The owner is intended to be a multisig account**, and the delay still applies to it: a stolen
  quorum must announce new code seven days ahead, where the sponsor's watchdog and anyone else
  can see it, and the honest signers can `cancel_upgrade` or `pause` in the meantime.
- **Pause is instant and stops only `deposit` and `create_drop`.** Claims, returns and reclaims
  are never pausable and never wait on the timelock, so no reachable state can trap escrowed
  funds.
- **The owner has no path that moves escrowed funds** - the only `transfer`s out of the contract
  are in `claim`/`claim_share` (link-signature gated, to the signed payout) and in the two refund
  helpers behind `reclaim`/`return_drop` and `reclaim_pool`/`return_pool` (expiry gated, to the
  stored sender).
- **Limits tighten at once and loosen with the same seven days as an upgrade (0.4.0).**
  `lower_limits` takes effect immediately and can only bring a value down (the first limits are
  set this way, from "none"). Anything else is `propose_limits`, a seven-day wait, then
  `apply_limits` with the same pair; `limits_proposed` is on chain the whole time, and
  `cancel_limits` withdraws it. The limits gate new links only, never an exit.
- **Drop expiry is bounded by the delay.** A drop may live at most 7 days + 1 hour, so every drop
  alive when an upgrade is proposed has expired, and can be sent home by anyone, by the time that
  upgrade can execute, to within the one-hour clock grace (the apps compute `expiry` as "now + 7 days" on the
  sender's device). A drop created after the proposal has notice: the event, and
  `pending_upgrade()`, which an app can read to warn the sender. The horizon was 30 days before
  0.3.0; a client that asks for more now gets `BadExpiry`.
- Storage records are wrapped in versioned enums (`DropEntry::V1`, `PoolEntry::V1`,
  `UpgradeEntry::V1`, `LimitsEntry::V1`, `PendingLimitsEntry::V1`) so a future upgrade can extend them without the host trapping on old
  records. OpenZeppelin's schema marker (`get_schema_version`) starts at 1 and is incremented by
  each executed `upgrade`; a future wasm that changes a record layout still ships its own
  migration guard.
- The intended end state is a final upgrade that **removes the upgrade entrypoint**, making the
  bytecode genuinely immutable.

### Upgrade procedure (for a multisig owner)

Run on testnet on 2026-12-11 with two of three owner keys: steps 1 and 2, the refusals of step 3
(an early install, a different hash, a second proposal) and step 5, then the 0.4.0 proposal
(`evidence/sow3/testnet-owner-rehearsal.md`, `evidence/sow3/governance-proof.md`). Step 4 ran on
testnet on 2026-12-18: 0.4.0 was installed with two of three keys at 22:42:45 UTC, seven days after
its proposal (`evidence/sow3/governance-proof.md`).
On mainnet, on 2026-12-19, `ops/mainnet-owner.sh next` ran step 1 with the released files of 0.3.0
and 0.4.0 instead of a local build (the uploads paid by a payer account), installed 0.3.0 in one step
with two of three owner keys (see *First install of the timelock itself* below), then ran step 2 for
0.4.0 the same way, at 23:52:30 UTC; the refusals of step 3 (an early install, a different hash, a
second proposal) were simulated right after, and each was refused (#15, #16, #13)
(`evidence/sow3/mainnet-owner.md`, `evidence/sow3/watchdog-pages.md`). Step 4 ran there on @@MAINNET-0.4.0-DATE@@ at
@@MAINNET-0.4.0-TIME@@ UTC: 0.4.0 was installed with two of three keys, and its first limits were set
after it, 5 USDC for one link and 50 USDC in the whole escrow (`evidence/sow3/mainnet-owner.md`).

1. **Build and upload the new wasm.** `stellar contract build --locked`, then
   `stellar contract upload --wasm target/wasm32v1-none/release/lumen_drop.wasm --network <net>
   --source <any funded key>`; it prints the hash. Anyone may pay for the upload, and the hash is
   public before anything is proposed. Record the stellar-cli and rustc versions that built it
   (see Build below: the CLI stamps itself into the wasm).
2. **Propose.** `stellar contract invoke --id <escrow> --network <net> --source <owner> --
   propose_upgrade --new_wasm_hash <hash> --operator <owner>`. With a 2-of-3 owner account, build
   the transaction instead of sending it (`--build-only`), collect two signatures (`stellar tx
   sign`), then submit (`stellar tx send`); the owner runbook holds the signing pipeline. Watch
   for the `upgrade_proposed` event; `pending_upgrade` (a read-only invoke) shows `not_before`.
3. **Wait seven days.** Earlier attempts fail with `UpgradeTooEarly`; a different hash fails with
   `UpgradeHashMismatch`; nothing changes on a failed attempt.
4. **Install.** The same invoke with `upgrade --new_wasm_hash <hash> --operator <owner>` at or
   after `not_before` and no more than 14 days after it (later fails with `UpgradeLapsed`: cancel,
   propose again, wait again), signed the same way. The `upgraded` event names the hash; the swap takes
   effect when the invocation completes. Then re-pin the hash the sponsor's watchdog expects
   (`LUMENDROP_WASM_HASH` on each Worker), or it will page about the owner's own upgrade.
5. **To abort at any point:** `cancel_upgrade --operator <owner>`. A later proposal starts a fresh
   seven days from its own time.

**First install of the timelock itself.** The 0.2.0 bytecode has only the one-step
`upgrade`, so installing 0.3.0 is one last instant `upgrade(new_hash, operator)` under the old
code: no proposal is possible there and no event is emitted beyond the hash change the watchdog
polls. Nothing migrates (the slot is simply absent until the first proposal). Testnet first
(done 2026-12-11), then mainnet (done 2026-12-19 at 23:49:15 UTC with the released file,
`evidence/sow3/mainnet-owner.md`, `evidence/sow3/watchdog-pages.md`); the
first timelocked upgrade on any network necessarily takes a real seven-day wait to prove its
positive path, while the refusals and the cancel path are provable the same day.

**Emergency.** `pause` is instant whether or not a proposal is pending; it stops new escrow and
nothing else. There is no owner path to escrowed funds, so there is nothing to "rescue".

## Events

Every state change emits one event. Topics are `[name, key]`; data is a map keyed by field name
(the `#[contractevent]` default), empty for the two hashless governance events. The names are a
contract with the sponsor's watchdog, which decodes them by name.

| Topic 0 | Topic 1 | Data |
|---|---|---|
| `deposit` | `link` | `sender`, `amount`, `expiry` |
| `claim` | `link` | `payout`, `amount` |
| `reclaim` | `link` | `sender`, `amount` |
| `newpool` | `link` | `sender`, `amount`, `slots` |
| `share` | `link` | `payout`, `amount`, `claimed` |
| `repool` | `link` | `sender`, `amount` |
| `returned` | `link` | `sender`, `amount` |
| `pool_returned` | `link` | `sender`, `amount` |
| `limits_lowered` | (none) | `per_link`, `total` |
| `limits_proposed` | (none) | `per_link`, `total`, `not_before` |
| `limits_cancelled` | (none) | `per_link`, `total` |
| `limits_applied` | (none) | `per_link`, `total` |
| `upgrade_proposed` | `wasm_hash` | `not_before` |
| `upgrade_cancelled` | `wasm_hash` | (empty map) |
| `upgraded` | `wasm_hash` | (empty map) |

OpenZeppelin's modules add their own (0.7.2 names, from their source): `paused` / `unpaused`,
and `ownership_transfer` / `ownership_transfer_completed` / `ownership_renounced`.

## Invariant specification

These are the properties the test suite exists to defend. Numbers are referenced from the tests.

1. **Global solvency.** `USDC.balance(contract) == sum of unclaimed single-drop amounts + sum of
   pool remainings`, after every operation.
2. **Single-drop exactly-once.** At most one of `{claim, reclaim, return_drop}` ever transfers,
   for exactly `amount`, once.
3. **Payout integrity.** A signature for `payout` can never pay any other address.
4. **Cross-context replay resistance.** Changing the contract, network, tag or link invalidates
   the signature.
5. **Reclaim gating.** `reclaim`/`reclaim_pool` succeed only when `now >= expiry` **and** the
   recorded sender authorizes. (Since 0.4.0 the signature buys nothing that `return_drop` /
   `return_pool` do not give for free, see 18; the two entrypoints stay for existing clients.)
6. **Group per-payout uniqueness.** `claim_share` succeeds at most once per `(link, payout)`.
7. **Group slot bound.** At most `slots` successful `claim_share` calls per pool.
8. **Pool conservation.** `remaining == amount - amount_per * claimed`, and `remaining >= 0`.
9. **Claim/reclaim mutual exclusion across expiry.** No interleaving lets a pool be reclaimed and
   its shares also claimed (which would drain other drops from the shared balance).
10. **Local => global non-over-draw.** No drop or pool can withdraw more than its own escrow.
11. **Input validity.** `amount > 0`, `slots > 0`, `amount >= slots`, and
    `now < expiry <= now + 7 days + 1 hour` (the upgrade delay plus the clock grace; 30 days
    before 0.3.0).
12. **Verify-or-revert atomicity.** A failed claim changes nothing (effects precede the transfer,
    and a bad signature traps the transaction).
13. **Admin cannot move funds, in this bytecode.** No owner entrypoint transfers escrow: the only
    `token.transfer` sites that pay out are `claim`/`claim_share` (link-signature-gated, to the
    signed payout) and the two refund helpers behind `reclaim`/`return_drop` and
    `reclaim_pool`/`return_pool` (expiry-gated, to the stored sender); the owner surface is
    propose/cancel/upgrade, the limits, pause/unpause and the ownership functions. `upgrade` is deliberately **outside** this
    invariant, because replacing the wasm can replace the rules. That is precisely why the posture
    is upgradeable-with-safety-net now and renounce-to-immutable after the professional audit, why
    the delay lives in the bytecode (15-17), and why ownership belongs to a multisig.
14. **Pause and limits never trap funds.** All exits succeed regardless of pause state and of
    the limits, including limits far below what the escrow already holds.
15. **Upgrade notice.** `upgrade` succeeds only for a hash that `propose_upgrade` recorded at least
    7 days (`UPGRADE_DELAY`) earlier: no proposal, a different hash, or `now < not_before` each
    fail with their own error, and a failed attempt changes nothing. On success the executable
    hash is the proposed one and every escrow record is untouched.
16. **One proposal at a time; cancel clears.** `propose_upgrade` is refused while a proposal is
    pending, so a hash can never be swapped under a running delay; `cancel_upgrade` removes it,
    after which `upgrade` fails until a NEW proposal has waited its own full delay; a proposal's
    `not_before` never moves.
17. **Governance never delays an exit or the brake.** `pause`/`unpause` act instantly, proposal
    pending or not; the timelock gates nothing but `upgrade`; and with invariant 11 a drop alive
    at a proposal is reclaimable before that proposal can execute, to within the one-hour clock
    grace.
18. **Self-return pays only the sender (0.4.0).** From `now >= expiry` on, `return_drop` and
    `return_pool` succeed for any caller with no authorization at all, and the only transfer
    they can make is the stored amount (a pool's whole remainder) to the stored sender, at most
    once. They are never pausable.
19. **The expiry splits the exits (0.4.0).** A single link can be claimed only while
    `now < expiry` and can go back to its sender only from `now >= expiry` on, as group links
    always worked. The two windows never overlap, so a return and a late claim cannot race, and
    a claim refused as `Expired` changes nothing.
20. **Limits bind every new link (0.4.0).** With limits set, `deposit`/`create_drop` succeed
    exactly when `amount <= per_link` and `USDC.balance(contract) + amount <= total`; a refusal
    moves nothing. The escrow-wide check reads the token's own balance entry for this contract,
    so USDC that arrived outside the two entrypoints counts against the room. With no limits set
    (the state right after an upgrade from 0.3.0) nothing is capped.
21. **Limits tighten at once and loosen only with notice (0.4.0).** `lower_limits` succeeds only
    when neither value is above the one in force; any other change needs `propose_limits`, seven
    days (`UPGRADE_DELAY`), then `apply_limits` with exactly the proposed pair. One proposal at a
    time; `cancel_limits` clears it; a tightening never moves a pending proposal's `not_before`.
22. **Payee integrity (0.4.0, the master property).** Under any sequence of calls by anyone,
    every token that leaves the escrow lands on a payout the link key signed or on the link's
    original sender. Checked by a model that tracks every party's balance and requires those
    balances plus the escrow to add up to everything ever minted.
23. **Notice is recent (0.4.0).** `upgrade` and `apply_limits` succeed only up to
    `not_before + 14 days` (`PROPOSAL_WINDOW`) and fail after it (`UpgradeLapsed`,
    `LimitsLapsed`) without changing anything, so whatever runs was announced between 7 and 21
    days earlier. A lapsed proposal reads back and blocks a new one until it is cancelled; the
    new one waits its own seven days. (Compound's timelock has the same grace period; without
    it, a proposal left pending for months could be applied at any moment, by a later owner too.)

Known limits of these properties, stated plainly:

- **20 is about new links, not about the balance itself.** Anyone can send USDC straight to the
  contract address. That money belongs to no link, can never leave (no entrypoint pays it out)
  and uses up room under `total`, so a sender willing to lose `total` dollars can stop new links
  until the owner's raise has waited its seven days. It cannot touch any existing link.
- **A return needs a sender that can still receive USDC.** If the stored sender removed its
  trustline or was frozen by the issuer, the transfer fails and the money stays in the escrow
  until that account can receive again (only the sender's own key can add the trustline back).
  If the sender's account was merged, it has to be created again first, which any funded account
  can do, and then needs that trustline too: with the sender's own key lost the money never
  leaves. From 0.4.0 a single link past its expiry has no other exit (a group link never had
  one), so Lumenia's apps never close an account a link was sent from (apps/web
  `lib/sent-links.ts` `sentFrom`, used by the home sweep). One testnet link is in this state
  today: `2ec39dd2...`, 1.00 test USDC, whose sending account the web app's sweep closed on
  2026-09-19, before that guard existed; the mainnet escrow holds none (see
  `rehearsal/README.md`).
- **`claimed` does not say how.** The stored flag is the same after a claim, a take-back and a
  return; the event (`claim`, `reclaim`, `returned`) is what tells them apart.

## Testing and tooling

```bash
cargo test                      # 65 tests: unit, the invariants above as property tests, and links the network archived
cargo clippy --all-targets -- -D warnings \
  -W clippy::arithmetic_side_effects -W clippy::unwrap_used -W clippy::panic
cargo audit && cargo deny check  # advisories, licenses, bans, sources
cargo llvm-cov --summary-only --ignore-filename-regex 'src/rehearsal\.rs$'   # line coverage (CI gate: 90%; the opt-in rehearsal is not measured)
# the real self-upgrade through the timelock, into the wasm built from this source (opt-in,
# because CI runs the tests before the wasm build):
stellar contract build --locked && cargo test -- --ignored upgrade_into_this_crates_own_wasm
# the upgrade rehearsal on a network's LIVE escrow state: the proposal that waits there (or one made
# here) -> its install after seven days -> the first limits -> every open link returned (read-only on
# the network; WASM=<file> names the proposed file; see rehearsal/README.md):
rehearsal/run.sh testnet
# Soroban-specific static analysis (CoinFabrik Scout). Scout drives its own pinned nightly and
# defaults to wasm32-unknown-unknown, which soroban-sdk 26 rejects - pin the host target:
CARGO_BUILD_TARGET=$(rustc -vV | awk '/^host:/{print $2}') cargo scout-audit
cargo +nightly fuzz run escrow_solvency -- -max_total_time=300   # solvency fuzzing
PROPTEST_CASES=16 cargo mutants -f src/lib.rs                    # mutation testing
```

The timelock tests need no compiled fixture: they upload a minimal wasm module built in-process
(header plus the SDK's `contractenvmetav0` section) and read the instance's executable hash back
from the test ledger, so a passing "late upgrade" test means the host really swapped the code.

The fast checks run in CI on every push; Scout, the OpenZeppelin `soroban-scanner` and mutation
testing run on a weekly workflow. Free tooling is **not** an audit and we do not describe it as
one. Ignored advisories are listed with a dated reason in `.cargo/audit.toml` and `deny.toml`;
today those are RUSTSEC-2026-0387 (crypto-bigint) and RUSTSEC-2026-0620 (curve25519-dalek, AVX-512
backend), both reachable on the host side only, not in the wasm, and RUSTSEC-2024-0436 (`paste`
unmaintained, a warning).

## Build

```bash
stellar contract build --locked # -> target/wasm32v1-none/release/lumen_drop.wasm
stellar contract deploy --wasm target/wasm32v1-none/release/lumen_drop.wasm \
  --source <key> --network testnet -- --token <USDC-SAC> --owner <owner-address>
```

The crate version (`Cargo.toml`, 0.4.0) is stamped into the wasm as the `binver` meta entry,
next to `source_repo=github:getlumenia/lumenia` (SEP-55), which lets an explorer find the GitHub
build attestation for the wasm's sha256 and show the commit it was built from.

Toolchain: stellar-cli 30.0.1 (`brew install stellar-cli`; CI downloads the same release binary,
sha256-pinned in `.github/workflows/ci.yml`, and runs this build on every push) with rustc 1.96.0
and the `wasm32v1-none` target. The CLI writes its own version into the wasm's `contractmetav0`
section (`cliver`, shown by `stellar contract info meta --wasm ...`), so the same source and rustc
give a different sha256 under a different CLI: on 2026-11-10 one checkout of 0.2.0 built
`4b5780eb...cb68b` with 27.1.0 (the testnet pin in `apps/sponsor/wrangler.toml` until 2026-12-11) and
`956cb6ee...a72a` with 30.0.1, the two files differing in nothing but that string. To
source-verify a deployed hash, build with the CLI and rustc that deployment recorded
(`EVIDENCE.md`). Mainnet's 0.2.0 bytecode, its code until 2026-12-19, was reproduced this way on
2026-11-10: its on-chain meta read `cliver: 25.2.0#` (a 25.2.0 build that stamped no commit), and the
0.2.0 escrow built from that source with stellar-cli 25.2.0 and rustc 1.96.0, with that stamp
normalized by `ops/wasm-normalize-cliver.py`, is byte-identical to the mainnet pin of that time,
`38941538...ec6a` (21,323 bytes). The 0.3.0 that mainnet ran from then to
@@MAINNET-0.4.0-DATE@@ was the release's own file: the code read from the ledger hashed to the release pin
`a51afdd3...`, and GitHub's attestation for that digest verifies (`evidence/sow3/attestation-mainnet.md`).
So is the 0.4.0 it runs since (`f09e9f14...`).

The platform the build runs on is part of it as well. On 2026-12-13 CI's `contract-pin` job
built 0.3.0 to `a51afdd3...` and 0.4.0 to `f09e9f14...` on the Linux runner (ubuntu-24.04,
x86_64), where macOS arm64 gives `eaa7113b...` and `29828751...` for the same commits, rustc and
CLI: the same sizes (23,108 and 34,602 bytes), other bytes. [`release-pins.txt`](release-pins.txt)
therefore pins what the public runner builds, which is what the release workflow attests and
the only wasm proposed on mainnet; to reproduce a pin, build on Linux x86_64. Testnet ran the
macOS build of 0.3.0 and runs that of 0.4.0 since 2026-12-18, both made before the public build existed. They are the same programs
with their functions in another order: `python3 ops/wasm-program.py A.wasm B.wasm` compares two
builds that way, and CI does it on every push.
