# Tool outputs: LumenDrop 0.4.0

Rows 1 to 13 were run on 2026-12-11 between 18:58 and 19:16 UTC, in `contracts/lumen-drop`,
against the source this package is frozen at (see [README.md](README.md)). Row 16 (is heapless code
in the wasm?) was added on 2026-12-12. Rows 17 to 21 were run on 2026-12-13 between 21:37 and 21:56
UTC, after one test was added to `src/test.rs`: they repeat the tests, the coverage, the mutation
run and the clean build. Rows 14, 15 and 22 are the contract-security workflow, run by hand on the
public Linux runner that night, from 23:14 to 23:28 UTC: the fuzzer and the scanner had not seen
0.4.0 before. Row 23 is the same workflow on 2026-12-14, after it was changed so that it can fail.
Rows 25 and 26 were run on 2026-12-14 at 17:12 UTC, after the tests about archived links were added
in a file of their own (`tests/archived_links.rs`; `src/test.rs` did not change).
`src/lib.rs` and `Cargo.lock` are the same bytes in every run.

The raw output of each run is in [`tool-outputs/`](tool-outputs/), with local paths redacted and
nothing else edited. These are our own runs of free tools. They are a self-assessment: there has
been no third-party audit yet.

## Environment

| | |
|---|---|
| Source | `src/lib.rs` sha256 `3ac0fea7514d7fa14d420d817b8564658e31bfd1e58221b7255842dc2852f2c6` and `Cargo.lock` sha256 `07977371af6bd3e1f9ad286ef00e6a737db4bfd62c1654f5d86912f71274f291` in every run (Cargo version 0.4.0). `src/test.rs` has had three states; see the table below |
| Machine | Darwin arm64 |
| Toolchain | rustc 1.96.0, cargo 1.96.0, stellar-cli 30.0.1 (`f2a7b741`), called as `/opt/homebrew/bin/stellar` |
| Tools | cargo-audit 0.22.2, cargo-deny 0.20.2, cargo-scout-audit 0.3.16, cargo-llvm-cov 0.8.7, cargo-mutants 27.1.0 |

Raw: [`00-environment.txt`](tool-outputs/00-environment.txt) for 2026-12-11 and
[`18-environment-2026-12-13.txt`](tool-outputs/18-environment-2026-12-13.txt) for 2026-12-13 (the
same machine and the same rustc, cargo, stellar-cli, cargo-llvm-cov and cargo-mutants versions).

`src/test.rs` is the only source file that changed between the runs:

| `src/test.rs` sha256 | What it is | Runs made with it |
|---|---|---|
| `6c376341f6c94b5ffd84da44facd5c38c6e941170a43d4f52b17c7814f510c0d` | The working tree on 2026-12-11 at 18:58 UTC. | Rows 1 to 13 (raw 00 to 15). |
| `91418e8975c1c792646968b953d56ee7f338cb43e8260655a1ec37c3483d167e` | The same file after the doc comment for invariant 16 was moved onto the test that proves it, on 2026-12-11 at 23:47 UTC ([REMEDIATION_LOG.md](REMEDIATION_LOG.md), PK-4). This is the file commit `0dee5f1` carries. Undoing that one move on the committed file gives `6c376341...` again, so the two differ by that comment alone. | No test run in this package. CI ran its tests on 2026-12-13 (run 49163629932: 61 passed, 2 ignored). |
| `692b5a1f2f5b799558f86e52246b9ffc2fa4ab112b18fc4c923f6f576bcfb538` | The committed file plus one test, `pool_with_a_leftover_refuses_a_claim_past_its_slots`, added on 2026-12-13 (P1-55). | Rows 17 to 21 (raw 18 to 25). |

Until 2026-12-13 this page and [README.md](README.md) gave only the first hash, which the
committed file never had (PK-20). Test code is compiled under `#[cfg(test)]` and is not in the
wasm: row 21 rebuilds the contract with the third file in the tree and gets the hash of row 1.

## Summary

| # | Check | Result (2026-12-11 unless the row gives another date) | Raw output |
|---|---|---|---|
| 1 | `stellar contract build --locked` | exit 0; wasm sha256 `29828751e4a31fd8f6cd7c3d88ea48e4e26fc3e065e9179e47a4476552c89b06`, 34,602 bytes (38,994 before optimization), 29 exported functions; a macOS arm64 build, the hash proposed on testnet on 2026-12-11 and installed there on 2026-12-18. The release pin is the public runner's build of the same source, `f09e9f14...` (see Build and reproducibility) | [00](tool-outputs/00-stellar-contract-build.txt) |
| 2 | The same build in a fresh, empty target directory | exit 0; the same hash, byte for byte | [12](tool-outputs/12-clean-rebuild-wasm.txt) |
| 3 | `cargo test` | exit 0; 63 tests: **61 passed, 0 failed, 2 ignored** (both opt-in, run separately in rows 4 and 5), 4.59 s. Repeated with one more test in row 17 | [01](tool-outputs/01-cargo-test.txt) |
| 4 | `cargo test -- --ignored upgrade_into_this_crates_own_wasm` | exit 0; 1 passed: the escrow upgrades itself through the timelock into the wasm from row 1 and its drops stay claimable | [08](tool-outputs/08-cargo-test-ignored-real-wasm-upgrade.txt) |
| 5 | Upgrade rehearsal on recorded ledger state (`rehearsal/run.sh`, both snapshots) | pass on both; details below | [09](tool-outputs/09-rehearsal-mainnet-snapshot.txt), [10](tool-outputs/10-rehearsal-testnet-snapshot.txt) |
| 6 | `cargo clippy --all-targets -- -D warnings -W clippy::arithmetic_side_effects -W clippy::unwrap_used -W clippy::panic` | exit 0; no warnings | [02](tool-outputs/02-cargo-clippy.txt) |
| 7 | `cargo audit` | exit 0; **0 vulnerabilities reported**; 11 allowed warnings (1 unmaintained, 10 unsound); 3 advisories ignored by configuration | [03](tool-outputs/03-cargo-audit.txt) |
| 8 | `cargo deny check` | exit 0; `advisories ok, bans ok, licenses ok, sources ok` | [04](tool-outputs/04-cargo-deny.txt) |
| 9 | `cargo scout-audit` | **could not run** (exit 1, detector build failure); no findings were produced, which is not the same as finding none | [05](tool-outputs/05-cargo-scout-audit.txt) |
| 10 | `cargo llvm-cov --summary-only --ignore-filename-regex 'src/rehearsal\.rs$'` | `lib.rs` **95.26 % lines** (232 lines, 11 missed), 94.99 % regions; total 95.68 % lines; CI gate (90 % lines) passes. Repeated in row 18 | [06](tool-outputs/06-cargo-llvm-cov.txt), [11](tool-outputs/11-cargo-llvm-cov-missing-lines.txt) |
| 11 | `PROPTEST_CASES=16 cargo mutants -f src/lib.rs` | 127 mutants: **111 caught, 1 missed, 15 unviable, 0 timeouts**, 9 min (exit 2, which cargo-mutants returns when a mutant is missed). Repeated in row 20, where none is missed | [07](tool-outputs/07-cargo-mutants.txt), [15](tool-outputs/15-cargo-mutants-outcomes.txt) |
| 12 | Is the missed mutant equivalent? (scratch copy, repository untouched) | **No.** A deterministic test kills it; the existing property test does not in practice. That test is in the repository since 2026-12-13 (rows 19 and 20) | [14](tool-outputs/14-surviving-mutant-check.txt) |
| 13 | `cargo tree --target wasm32v1-none` for every flagged crate | only `heapless 0.8.0` reaches the wasm graph (through `stellar-strkey 0.0.16`) | [13](tool-outputs/13-cargo-tree-wasm-graph.txt) |
| 16 | Is heapless or stellar-strkey code in the contract's wasm? (2026-12-12) | **No.** soroban-sdk 26.1.1 names stellar-strkey only under `cfg(not(target_family = "wasm"))`; nothing else in the wasm graph depends on it or on heapless; a build with full debug information names neither | [17](tool-outputs/17-heapless-not-in-wasm.txt) |
| 14 | Fuzzing, `cargo fuzz run escrow_solvency`, 600 s on Linux (CI run 49177441232, 2026-12-13) | **77,488 runs, no crash**, coverage 9,416, corpus 800 | [26](tool-outputs/26-ci-contract-security-2026-12-13-v0.4.0.txt) |
| 15 | OpenZeppelin `soroban-scanner` (the same CI run) | `errors: []`; the two findings 0.3.0 had, read as not applicable to this layout (below) | [26](tool-outputs/26-ci-contract-security-2026-12-13-v0.4.0.txt) |
| 17 | `cargo test` with the new test (2026-12-13) | exit 0; 64 tests: **62 passed, 0 failed, 2 ignored** (the same two), 6.03 s | [19](tool-outputs/19-cargo-test-2026-12-13.txt) |
| 18 | Coverage with the new test, the commands of row 10 (2026-12-13) | `lib.rs` **95.26 % lines**, unchanged (232 lines, the same 11 missed); total 95.74 % lines | [20](tool-outputs/20-cargo-llvm-cov-2026-12-13.txt), [24](tool-outputs/24-cargo-llvm-cov-missing-lines-2026-12-13.txt) |
| 19 | Does the new test catch the mutant row 11 missed? (2026-12-13, scratch copy, repository untouched) | **Yes.** It passes on the real code and fails on the mutant, which pays a fourth claim where `DropEmpty` is expected | [21](tool-outputs/21-leftover-test-against-the-mutant-2026-12-13.txt) |
| 20 | `PROPTEST_CASES=16 cargo mutants -f src/lib.rs` with the new test (2026-12-13) | 127 mutants: **112 caught, 0 missed, 15 unviable, 0 timeouts**, 9 min (exit 0) | [22](tool-outputs/22-cargo-mutants-2026-12-13.txt), [23](tool-outputs/23-cargo-mutants-outcomes-2026-12-13.txt) |
| 21 | The build of row 2, in a fresh, empty target directory, with the new test in the tree (2026-12-13) | exit 0; wasm sha256 `29828751e4a31fd8f6cd7c3d88ea48e4e26fc3e065e9179e47a4476552c89b06`, 34,602 bytes: the hash of rows 1 and 2, so the test file is not an input to the wasm | [25](tool-outputs/25-clean-rebuild-wasm-2026-12-13.txt) |

| 22 | The mutation run and Scout on the public Linux runner (the same CI run, 2026-12-13) | Mutation: 127 mutants, **112 caught, 0 missed, 15 unviable**, 14 min, the result of row 20. Scout **could not run** (its detector library does not build, as in row 9) | [26](tool-outputs/26-ci-contract-security-2026-12-13-v0.4.0.txt) |
| 23 | The whole workflow again, now that a surviving mutant and an unread finding fail it (CI run 49284789437 on `3d2a305`, 2026-12-14) | Fuzzing: **95,781 runs, no crash**, coverage 9,417. Mutation: 127 mutants, **112 caught, 0 missed, 15 unviable**, 8 min. Scanner: `errors: []`, the same findings as in row 15 and no other. Scout **could not run** | [27](tool-outputs/27-ci-contract-security-2026-12-14-v0.4.0.txt) |
| 24 | `ops/wasm-program.py` on the public builds and on the files testnet has (CI run 49310424834 on `a043667`, 2026-12-14) | **The same program**, for 0.4.0 (`f09e9f14...` and `29828751...`) and for 0.3.0 (`a51afdd3...` and `eaa7113b...`): other bytes, the functions in another order, every other section equal | [28](tool-outputs/28-same-program-2026-12-14.txt) |
| 25 | `cargo test` with `tests/archived_links.rs` (2026-12-14) | exit 0; the 64 tests of row 17 as before, and **3 more passed**: each lets every entry of the escrow run out, then claims, returns and replays | [29](tool-outputs/29-cargo-test-2026-12-14.txt) |
| 26 | Would those tests notice a lost record? (2026-12-14, scratch copy, repository untouched) | **Yes.** On a copy that keeps the group link's per-payout flag in temporary storage, the same signature buys a second share once the flag has run out. The new test fails there; the other 62 tests pass | [30](tool-outputs/30-archived-flag-mutant-2026-12-14.txt) |
| 27 | CI on `main` (run 51190770260 on `0ac436b`, 2026-12-22) | Every offline suite and both contract crates pass; the contract's **62 and 3 tests passed**; coverage on the public Linux runner: `lib.rs` **95.13 % lines** (226 lines, 11 missed; row 18 is a Mac's figure), 95.60 % in total; both release pins reproduced | [31](tool-outputs/31-ci-2026-12-22.txt) |
| 28 | `rehearsal/run.sh mainnet`, the upgrade that is due on mainnet, on what its escrow held at ledger 66,137,924 (2026-12-22) | exit 0: 17 records read, 3 of them open; the released 0.4.0 (`f09e9f14...`) refused one second before its notice ends (#15) and installed at that second with every record, the owner and the balance unchanged; one unit over the limit refused (#17); **the three open links returned to their senders with nobody signing** | [32](tool-outputs/32-rehearsal-mainnet-2026-12-22.txt) |

The 0.4.0 source was committed on 2026-12-13 (`591efb3` to `0dee5f1`), after rows 1 to 13. CI's `contract-pin`
job has built it since (see below), and the `contract-security` workflow, which carries the fuzzer
and the scanner, ran on the branch tip `186a9fc` that night (rows 14, 15 and 22) and on `3d2a305`
the day after (row 23). It is a weekly workflow of the default branch: its own schedule sees 0.4.0
since the merge of 2026-12-14. A commit named next to a run is the one the run's page shows; what it became when
the branch was cut into small commits is in [commit-map.md](../evidence/sow3/commit-map.md).

## Details

### Build and reproducibility (rows 1, 2, 21 and 24)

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

What differs is the order of the functions, and with it the number every call names (row 24).
`ops/wasm-program.py` gives each function a value made of its own instructions and of the values of
the functions it calls, whatever their numbers, and hashes all of them with the exports, the imports,
the memory, the globals and the data. The public build and the Mac build of each version have the same
result, and their spec and metadata sections are byte for byte the same. The tool's self-test runs in
the same job: five random orders of the same functions keep the value, and 300 single-bit changes in
the code each move it. The order also moves with `Cargo.lock`, so a dependency update of this crate
changes the hash even when the compiled code stays the same (`release-pins.txt`).

Row 21 repeats row 2 on 2026-12-13 with the added test in the tree: an empty target directory, the
same macOS machine, and the hash of row 1 again. The runner has built `f09e9f14...` three times
from the 0.4.0 source, each on a fresh machine: in run 49162706681 (the pin still held the macOS
hash, so that run failed and the pin was corrected), and in runs 49163629932 and 49167091252, which
reproduce the corrected pin. None of the three had the added test in the tree.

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

### Coverage (rows 10 and 18)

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

With the new test (row 18, raw 20 and 24) `lib.rs` reads the same: 232 lines, the same 11 missed,
95.26 %. `test.rs` is 1,201 lines with 50 missed (95.84 %), and the total is 1,433 lines with 61
missed (95.74 %). The uncovered `test.rs` lines are the same ones, 32 lines further down: 1056 and
1386 to 1442.

### Mutation testing (rows 11, 12, 19 and 20)

| Date | Source | Mutants | Caught | Missed | Unviable | Timeouts |
|---|---|---|---|---|---|---|
| 2026-10 (local) | 0.2.0 | 58 | 51 | 1 | 6 | 0 |
| 2026-12-07 (CI weekly) | 0.3.0 | 70 | 62 | 1 | 7 | 0 |
| 2026-12-11 (local, an earlier 0.4.0 working copy) | 0.4.0 before the 14-day proposal window | 115 | 99 | 1 | 15 | 0 |
| 2026-12-11 (local, this package, row 11) | 0.4.0 | 127 | 111 | 1 | 15 | 0 |
| **2026-12-13 (local, this package, with the new test, row 20)** | **0.4.0** | **127** | **112** | **0** | **15** | **0** |

Until 2026-12-13 the missed mutant was the same one every time: replacing `||` with `&&` in the `DropEmpty`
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
(`src/test.rs:804` today) does assert `claimed <= slots`, but its random search rarely builds a pool with
such a leftover: it caught the mutant with 4,096 cases (shrunk to amount 6, slots 4, claims 5), and
in 0 of 8 fresh runs with the default 256 cases and 0 of 8 with the 16 cases the mutation runs use.

The shipped code is correct: the `||` form refuses the extra claim. What was missing was a
deterministic test for invariant 7 on a pool with a leftover. It was added on 2026-12-13:
`pool_with_a_leftover_refuses_a_claim_past_its_slots` (`src/test.rs:523`) puts 5 over 3 slots,
takes the three shares, checks that a fourth distinct payout is refused with `DropEmpty` and paid
nothing while the leftover of 2 stays in the pool, and that the sender takes back exactly that
leftover after the expiry.

- Row 19 (raw 21) runs it on a scratch copy: it passes on the real code and fails on the mutant.
- Row 20 (raw 22 and 23) is the full run with it: all 112 viable mutants are caught. The 15
  unviable mutants are the same as on 2026-12-11, and the caught list is that day's list plus
  this one mutant.

What stays open is the comment at `src/lib.rs:575-580`, which still calls the mutant equivalent.
`lib.rs` is frozen at the pinned build, which testnet runs since 2026-12-18, so the comment is corrected with the next
contract version ([REMEDIATION_LOG.md](REMEDIATION_LOG.md), P1-55, partly fixed).

### Fuzzing and soroban-scanner (rows 14, 15, 22 and 23)

Both run only on Linux, in `.github/workflows/contract-security.yml`. Run 49177441232 was started
by hand on 2026-12-13 at 23:14 UTC, on commit `186a9fc`, whose `src/lib.rs` and `src/test.rs` are
the files this package is frozen at (raw 26):

- **Fuzzing**, target `escrow_solvency`, 601 s: 77,488 runs, coverage 9,416, a corpus of 800 inputs,
  no crash and no sanitizer report. The target was extended for 0.4.0 with the two returns anyone
  may call (`fuzz/fuzz_targets/escrow_solvency.rs`), and this is the first run of that version. It
  does not drive the limits, which the unit and property tests cover. Ten minutes on one input
  format is a smoke test of the solvency invariant, not a proof of it.
- **soroban-scanner:** `errors: []`, the same two findings as on 0.3.0. `contract-without-functions`
  on the `LumenDrop` contract struct (its 29 functions live in `#[contractimpl]` blocks, as the
  build output in row 1 lists), and `file-without-no-std` on `src/test.rs` and `src/rehearsal.rs`
  (`#[cfg(test)]` host modules under `lib.rs`'s `#![no_std]`, `src/lib.rs:1` and `:1050-1053`). We
  read both as not applicable to this layout.
- **Mutation testing** gave the result of row 20 on a second platform.
- **Scout** did not run: its detector library fails to build from the nightly it pins, as it has
  since 2026-07-27 (P1-52). No findings were produced, which is not the same as finding none.

Run 49284789437 (raw 27) repeated all four on 2026-12-14 at 12:20 UTC, on commit `3d2a305` with the
same `src/lib.rs` and `src/test.rs`, and from a new seed: 95,781 fuzzing runs in 601 s, again
without a crash. It is the first run of the workflow after the change that lets it fail. Until then
the mutation step ended in `|| true` and the scanner's report was stored without being read, so a
green run said little about either (P1-52).

The weekly run before them, on 2026-12-07 at commit `02ca480`, built the **0.3.0** source (raw 16):
96,952 fuzzing runs without a crash, and the same two scanner findings.

## What this page does not cover

- The off-chain test suites (sponsor, web, extension) were not re-run for this package; CI runs
  them on every push (`.github/workflows/ci.yml`). The threat model points at the suites that
  hold each off-chain control.
- Network checks (testnet integration, the live claim regression, the watchdog against real
  endpoints) are deliberately outside the offline gate and were not run here.
- No tool on this page is an audit, and none replaces one.
