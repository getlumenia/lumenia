# Tool outputs: LumenDrop 0.4.0

Every check below was run on 2026-12-11 between 18:58 and 19:16 UTC, in `contracts/lumen-drop`,
against the source this package is frozen at (see [README.md](README.md)). The raw output of each
run is in [`tool-outputs/`](tool-outputs/), with local paths redacted and nothing else edited.
These are our own runs of free tools. They are a self-assessment: there has been no third-party
audit yet. Row 16 (is heapless code in the wasm?) was added on 2026-12-12, on the same source.

## Environment

| | |
|---|---|
| Source | `src/lib.rs` sha256 `3ac0fea7514d7fa14d420d817b8564658e31bfd1e58221b7255842dc2852f2c6`, `src/test.rs` sha256 `6c376341f6c94b5ffd84da44facd5c38c6e941170a43d4f52b17c7814f510c0d`, `Cargo.lock` sha256 `07977371af6bd3e1f9ad286ef00e6a737db4bfd62c1654f5d86912f71274f291` (Cargo version 0.4.0, on top of commit `02ca480`) |
| Machine | Darwin arm64 |
| Toolchain | rustc 1.96.0, cargo 1.96.0, stellar-cli 30.0.1 (`f2a7b741`), called as `/opt/homebrew/bin/stellar` |
| Tools | cargo-audit 0.22.2, cargo-deny 0.20.2, cargo-scout-audit 0.3.16, cargo-llvm-cov 0.8.7, cargo-mutants 27.1.0 |

Raw: [`00-environment.txt`](tool-outputs/00-environment.txt).

## Summary

| # | Check | Result on 2026-12-11 | Raw output |
|---|---|---|---|
| 1 | `stellar contract build --locked` | exit 0; wasm sha256 `29828751e4a31fd8f6cd7c3d88ea48e4e26fc3e065e9179e47a4476552c89b06`, 34,602 bytes (38,994 before optimization), 29 exported functions; a macOS arm64 build, the hash proposed on testnet. The release pin is the public runner's build of the same source, `f09e9f14...` (see Build and reproducibility) | [00](tool-outputs/00-stellar-contract-build.txt) |
| 2 | The same build in a fresh, empty target directory | exit 0; the same hash, byte for byte | [12](tool-outputs/12-clean-rebuild-wasm.txt) |
| 3 | `cargo test` | exit 0; 63 tests: **61 passed, 0 failed, 2 ignored** (both opt-in, run separately in rows 4 and 5), 4.59 s | [01](tool-outputs/01-cargo-test.txt) |
| 4 | `cargo test -- --ignored upgrade_into_this_crates_own_wasm` | exit 0; 1 passed: the escrow upgrades itself through the timelock into the wasm from row 1 and its drops stay claimable | [08](tool-outputs/08-cargo-test-ignored-real-wasm-upgrade.txt) |
| 5 | Upgrade rehearsal on recorded ledger state (`rehearsal/run.sh`, both snapshots) | pass on both; details below | [09](tool-outputs/09-rehearsal-mainnet-snapshot.txt), [10](tool-outputs/10-rehearsal-testnet-snapshot.txt) |
| 6 | `cargo clippy --all-targets -- -D warnings -W clippy::arithmetic_side_effects -W clippy::unwrap_used -W clippy::panic` | exit 0; no warnings | [02](tool-outputs/02-cargo-clippy.txt) |
| 7 | `cargo audit` | exit 0; **0 vulnerabilities reported**; 11 allowed warnings (1 unmaintained, 10 unsound); 3 advisories ignored by configuration | [03](tool-outputs/03-cargo-audit.txt) |
| 8 | `cargo deny check` | exit 0; `advisories ok, bans ok, licenses ok, sources ok` | [04](tool-outputs/04-cargo-deny.txt) |
| 9 | `cargo scout-audit` | **could not run** (exit 1, detector build failure); no findings were produced, which is not the same as finding none | [05](tool-outputs/05-cargo-scout-audit.txt) |
| 10 | `cargo llvm-cov --summary-only --ignore-filename-regex 'src/rehearsal\.rs$'` | `lib.rs` **95.26 % lines** (232 lines, 11 missed), 94.99 % regions; total 95.68 % lines; CI gate (90 % lines) passes | [06](tool-outputs/06-cargo-llvm-cov.txt), [11](tool-outputs/11-cargo-llvm-cov-missing-lines.txt) |
| 11 | `PROPTEST_CASES=16 cargo mutants -f src/lib.rs` | 127 mutants: **111 caught, 1 missed, 15 unviable, 0 timeouts**, 9 min (exit 2, which cargo-mutants returns when a mutant is missed) | [07](tool-outputs/07-cargo-mutants.txt), [15](tool-outputs/15-cargo-mutants-outcomes.txt) |
| 12 | Is the missed mutant equivalent? (scratch copy, repository untouched) | **No.** A deterministic test kills it; the existing property test does not in practice | [14](tool-outputs/14-surviving-mutant-check.txt) |
| 13 | `cargo tree --target wasm32v1-none` for every flagged crate | only `heapless 0.8.0` reaches the wasm graph (through `stellar-strkey 0.0.16`) | [13](tool-outputs/13-cargo-tree-wasm-graph.txt) |
| 16 | Is heapless or stellar-strkey code in the contract's wasm? (2026-12-12) | **No.** soroban-sdk 26.1.1 names stellar-strkey only under `cfg(not(target_family = "wasm"))`; nothing else in the wasm graph depends on it or on heapless; a build with full debug information names neither | [17](tool-outputs/17-heapless-not-in-wasm.txt) |
| 14 | Fuzzing (`cargo fuzz run escrow_solvency`) | **not run for 0.4.0**: cargo-fuzz builds on Linux only and this machine is macOS. Last run: CI, 2026-12-07, on the 0.3.0 source | [16](tool-outputs/16-ci-weekly-contract-security-2026-12-07-v0.3.0.txt) |
| 15 | OpenZeppelin `soroban-scanner` | **not run for 0.4.0** (not built on this machine). Last run: CI, 2026-12-07, on the 0.3.0 source | [16](tool-outputs/16-ci-weekly-contract-security-2026-12-07-v0.3.0.txt) |

The 0.4.0 source was committed on 2026-12-13 (`2a5e0ba`), after these runs. CI's `contract-pin`
job has built it since (see below); the weekly `contract-security` workflow, which carries the
fuzzer and the scanner, has not seen it. Rows 14 and 15 therefore have no 0.4.0 result until its
first run on the merged commit.

## Details

### Build and reproducibility (rows 1 and 2)

The built wasm carries this contract metadata (raw output 00): `binver: 0.4.0`,
`source_repo: github:getlumenia/lumenia`, `rsver: 1.96.0`, `rssdkver: 26.1.1#8ac18efb...` and
`cliver: 30.0.1#f2a7b741...`. The `cliver` entry is stamped by the CLI, so a build with another
stellar-cli version gives another sha256 even when the code bytes are identical; the pin in
`contracts/lumen-drop/release-pins.txt` is for stellar-cli 30.0.1 with rustc 1.96.0. The release
workflow `.github/workflows/contract-release.yml` builds a `lumen-drop-v<version>` tag with the
pinned CLI and fails unless the sha256 equals the pin.

The platform is part of the build as well. Row 1 is a macOS arm64 build. On 2026-12-13 CI's
`contract-pin` job ran the release's build on the public Linux runner (ubuntu-24.04, x86_64, the
same rustc and CLI) and got other bytes of the same size: 0.3.0 `a51afdd3...` against
`eaa7113b...` (23,108 bytes; runs 49161640680 and 49162532961, the second reproducing the
first), and 0.4.0 `f09e9f14...` against `29828751...` (34,602 bytes; run 49162706681). The pins
were corrected to the runner's hashes that day. The runner printed the same `binver`,
`source_repo`, `rsver` and `cliver` entries as above.

### Tests (rows 3 to 5)

The two ignored tests are opt-in by design: `upgrade_into_this_crates_own_wasm_keeps_drops_claimable`
needs the wasm from row 1, and `rehearsal::upgrade_rehearsal_on_the_live_escrow` needs a ledger
snapshot and two wasm files. Both were run separately and passed.

The rehearsal (raw 09 and 10) loads a snapshot of a live escrow, installs 0.3.0 over the running
0.2.0 in one step, proposes 0.4.0, checks that an install one second before the notice ends is
refused, installs it after the notice and then sends every open link home with `return_drop` /
`return_pool`:

| Snapshot | Ledger | Records | Open links | Returned | Blocked | Escrow balance after |
|---|---|---|---|---|---|---|
| mainnet (`rehearsal/mainnet.snap`) | 65,943,801 | 9 | 3 (1.50 USDC) | 3 | 0 | 0 |
| testnet (`rehearsal/testnet.snap`) | 6,197,435 | 250 | 20 (12.10 test USDC) | 19 (11.10) | 1 (1.00) | 1.00 |

The one blocked testnet link is the known case in [INVARIANTS.md](INVARIANTS.md) ("A return needs
a sender that can still receive USDC"): its sending account was closed on 2026-09-19.

### Advisories (rows 7, 8 and 13)

`cargo audit` loaded 1,641 advisories and scanned 222 crates. It reports no vulnerability. It
lists 11 allowed warnings:

| Crate | Advisory | Kind | In the wasm graph? |
|---|---|---|---|
| chrono 0.4.45 | RUSTSEC-2026-0543 | unmaintained | no |
| heapless 0.8.0 | RUSTSEC-2026-0574, 0575, 0576, 0577, 0578, 0579, 0580, 0581, 0582 | unsound | **yes**, through `stellar-strkey 0.0.16` (a dependency of soroban-sdk 26.1.1) |
| rustix 1.1.4 | RUSTSEC-2026-0486 | unsound | no |

Three advisories are ignored on purpose, with the same dated entries in `.cargo/audit.toml` and
`deny.toml`:

| Advisory | Crate | Why it is ignored (from the configuration files) |
|---|---|---|
| RUSTSEC-2026-0387 | crypto-bigint 0.5.5, timing variability | Host-only: it reaches the crate through soroban-env-host's k256/p256 (the test and simulation host); `cargo tree --target wasm32v1-none -i crypto-bigint` is empty, so it is not in the bytecode on the ledger. No soroban-env-host release up to 30.0.0 moves to the fixed 0.7 line. Ignored 2026-11-10. |
| RUSTSEC-2026-0620 | curve25519-dalek 4.1.3, a scalar multiplication bug in the AVX-512 backend | Host-only: it reaches the crate through soroban-env-host's ed25519-dalek 2.2; not in the wasm32v1-none graph. The fix is only in 5.1, which ed25519-dalek 2 cannot take. Ignored 2026-12-11; re-checked on every SDK bump. |
| RUSTSEC-2024-0436 | paste, unmaintained | A warning, not a vulnerability; transitive through soroban-sdk. |

Row 13 confirms the host-only claims on this lockfile: `crypto-bigint`, `curve25519-dalek`,
`paste`, `chrono` and `rustix` are absent from the `wasm32v1-none` graph.

**heapless is in the dependency graph and not in the contract.** `heapless 0.8.0` is in the wasm
graph because soroban-sdk 26.1.1 declares `stellar-strkey 0.0.16` without a target condition, and
nine unsound advisories stand against it. Checked on 2026-12-12 (row 16, raw output
[17](tool-outputs/17-heapless-not-in-wasm.txt)):

- soroban-sdk 26.1.1 names `stellar_strkey` in three lines of its source, in the `Debug`
  implementations of `Address` and `MuxedAddress`, and all three sit under
  `#[cfg(not(target_family = "wasm"))]`. Compiled for `wasm32v1-none` those implementations print
  `Address(..)` and call nothing in stellar-strkey.
- Nothing else in the wasm graph depends on stellar-strkey or on heapless (`cargo tree --target
  wasm32v1-none -e normal -i heapless` names soroban-sdk alone), and neither this crate nor the
  three OpenZeppelin crates name either.
- A build of the same source with full debug information contains the name `lumen_drop` 506 times
  in its debug sections, `soroban_sdk` 659 times, `stellar_access` 112 times and
  `stellar_contract_utils` 70 times, and `heapless` or `strkey` not once. Neither string occurs
  anywhere in that build or in the shipped wasm. That build's code section is 16,804 bytes against
  the shipped 16,295, so it is a different binary: it corroborates the reading of the source and
  does not replace it.

So no heapless code and no stellar-strkey code is in the bytecode, and the advisories cannot reach
it. Both configuration files now carry a dated note and leave the advisories unignored on purpose:
`cargo audit` keeps printing them, because the reading rests on where the SDK calls stellar-strkey
and has to be repeated on every SDK bump. The upstream fix is heapless 0.9.4 or later, which is not
reachable while `stellar-strkey 0.0.16` pins 0.8. Should a later SDK call stellar-strkey on wasm,
the second line of defence is what that crate uses:

- `stellar-strkey` uses only `heapless::String` and `heapless::Vec` (its `convert.rs`, `ed25519.rs`
  and `strkey.rs`). The advisories concern `Deque`, `IndexMap`, `SortedLinkedList`, `Spsc`, the
  Treiber-stack pool, `FindMutView` and `HistoryBuf`, none of which it uses.
- RUSTSEC-2026-0577 (a panicking `Drop` in `vec::IntoIter`) needs an element type whose `Drop`
  panics. The strkey vectors hold `u8`, and the release profile sets `panic = "abort"`.

`cargo deny check` does not report heapless, chrono or rustix at all. That is cargo-deny's default
scope, not a gap in the lockfile: its `unmaintained` and `unsound` settings default to `workspace`,
which fails only on advisories against a direct dependency of a workspace crate, and `deny.toml`
sets neither. The three ignored advisories appear in its output as notes. Its other warnings are
license entries in the allowlist that no crate uses (CC0-1.0, ISC, MPL-2.0) and duplicate crate
versions (darling, darling_core, darling_macro, hashbrown, stellar-strkey, syn); `multiple-versions`
is set to `warn`.

### Scout (row 9)

`CARGO_BUILD_TARGET=aarch64-apple-darwin cargo scout-audit` fails while compiling its own detector
library (`Failed to build detector library ... nightly/2025-08-07/detectors/soroban`). The weekly CI
job fails the same way on Linux (`nightly/2025-09-18/detectors/soroban` and `.../rust`, raw 16), and
has recorded "could not run" since 2026-07-27. A newer cargo-scout-audit (0.3.19) exists; it was not
installed for this package because that changes a global toolchain. Scout has produced no result for
any version of this contract since July 2026.

### Coverage (row 10)

| File | Lines | Missed lines | Line coverage | Region coverage | Function coverage |
|---|---|---|---|---|---|
| `src/lib.rs` | 232 | 11 | 95.26 % | 94.99 % | 71.05 % |
| `src/test.rs` | 1,180 | 50 | 95.76 % | 95.12 % | 98.73 % |
| total | 1,412 | 61 | 95.68 % | 95.11 % | 89.74 % |

The 11 uncovered `lib.rs` lines (raw 11) are lines 140, 149, 162, 173, 184, 198, 204, 211, 217, 223
and 372. Every one is a `#[contracttype]` attribute line (`Drop`, `Pool`, `PendingUpgrade`, `Limits`,
`PendingLimits`, the five versioned entries and `DataKey`): code the macro generates, not code we
wrote. Every hand-written line of `lib.rs` executed. The low function figure has the same cause. The
uncovered lines of `test.rs` are 1024 and 1354 to 1410, the body of the opt-in real-wasm test from
row 4.

### Mutation testing (rows 11 and 12)

| Date | Source | Mutants | Caught | Missed | Unviable | Timeouts |
|---|---|---|---|---|---|---|
| 2026-10 (local) | 0.2.0 | 58 | 51 | 1 | 6 | 0 |
| 2026-12-07 (CI weekly) | 0.3.0 | 70 | 62 | 1 | 7 | 0 |
| 2026-12-11 (local, an earlier 0.4.0 working copy) | 0.4.0 before the 14-day proposal window | 115 | 99 | 1 | 15 | 0 |
| **2026-12-11 (local, this package)** | **0.4.0** | **127** | **111** | **1** | **15** | **0** |

The missed mutant has been the same one every time: replacing `||` with `&&` in the `DropEmpty`
guard of `claim_share` (`src/lib.rs:581`, `if p.claimed >= p.slots || p.remaining < p.amount_per`).
The comment above it (`src/lib.rs:575-580`) calls the second arm deliberately redundant and the
mutant equivalent. The arm is redundant, but the `&&` mutant is **not** equivalent:

- `create_drop` accepts any `amount >= slots` (`src/lib.rs:529`) and stores
  `amount_per = amount / slots` (`:538`), so a pool can keep a leftover of at least one share after
  all its slots are claimed (5 over 3 slots: share 1, leftover 2).
- On such a pool the mutated guard lets an (N+1)th distinct payout claim one more share.

Row 12 shows it on a scratch copy of the crate, with the repository untouched (raw 14): a
deterministic test (5 over 3 slots, three claims, a fourth must fail with `DropEmpty`) passes on the
real code and fails on the mutant. The existing property test `pool_conservation_holds`
(`src/test.rs:772`) does assert `claimed <= slots`, but its random search rarely builds a pool with
such a leftover: it caught the mutant with 4,096 cases (shrunk to amount 6, slots 4, claims 5), and
in 0 of 8 fresh runs with the default 256 cases and 0 of 8 with the 16 cases the mutation runs use.

The shipped code is correct: the `||` form refuses the extra claim. What is missing is a
deterministic test for invariant 7 on a pool with a leftover, and the code comment overstates the
equivalence. Both are listed in [REMEDIATION_LOG.md](REMEDIATION_LOG.md) (open, contract tests).

### Fuzzing and soroban-scanner (rows 14 and 15)

Both run only in the weekly CI workflow (`.github/workflows/contract-security.yml`). The last run,
on 2026-12-07 at commit `02ca480`, built the **0.3.0** source (raw 16):

- Fuzzing, target `escrow_solvency`, 600 s: 96,952 runs, coverage 9,266, no crash.
- soroban-scanner: `errors: []`, two findings. `contract-without-functions` on the `LumenDrop`
  contract struct (its 29 functions live in `#[contractimpl]` blocks, as the build output in row 1
  lists), and `file-without-no-std` on `src/test.rs` (a `#[cfg(test)]` host module under `lib.rs`'s
  `#![no_std]`, `src/lib.rs:1` and `:1050-1051`). We read both as not applicable to this layout.
- Mutation testing on 0.3.0: the table above.

The fuzz target was extended for 0.4.0 in the working tree (`fuzz/fuzz_targets/escrow_solvency.rs`);
that version has not run anywhere yet.

## What this page does not cover

- The off-chain test suites (sponsor, web, extension) were not re-run for this package; CI runs
  them on every push (`.github/workflows/ci.yml`). The threat model points at the suites that
  hold each off-chain control.
- Network checks (testnet integration, the live claim regression, the watchdog against real
  endpoints) are deliberately outside the offline gate and were not run here.
- No tool on this page is an audit, and none replaces one.
