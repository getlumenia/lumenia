# Security review package: LumenDrop 0.4.0 and the sponsor policy surface

This folder is Lumenia's security review package. Lumenia sends USDC by link on Stellar:

- The sender funds a Soroban escrow contract, **LumenDrop**.
- The recipient claims with the link's secret key, and the recipient pays no gas.
- A Cloudflare Worker, **the sponsor**, pays fees and reserves. It checks every transaction it is
  asked to pay for.

**This package is our own work, written with AI assistance. No third-party audit has been done
yet.** Nothing here is an audit, and no tool output replaces one.

## What is in the package

| File | What it holds |
|---|---|
| [THREAT_MODEL.md](THREAT_MODEL.md) | STRIDE threat model, in the Stellar docs' STRIDE template, with the data-flow diagram. Covers threats, mitigations with file references, and residual risk. |
| MONITORING_PLAN.md (not in the repository) | On-chain monitoring plan, in the Stellar docs' builder template. Separates what runs from what is prepared. The template advises keeping a filled-in plan out of public view, so it goes to the chapter lead and to reviewers on request, and the other files name it without a link. |
| [INVARIANTS.md](INVARIANTS.md) | Invariant specification of LumenDrop 0.4.0: each invariant, and the code and tests that hold it. |
| [TOOL_OUTPUTS.md](TOOL_OUTPUTS.md) and [tool-outputs/](tool-outputs/) | Every tool run on the 0.4.0 source on 2026-12-11, with the raw outputs (one check, row 16, added on 2026-12-12). The tests, the coverage, the mutation run and the clean build were repeated on 2026-12-13, after one test was added (rows 17 to 21), and the fuzzer and the scanner ran on 0.4.0 that night (rows 14, 15 and 22) and again on 2026-12-14 (row 23). |
| [REMEDIATION_LOG.md](REMEDIATION_LOG.md) | Every finding of our own reviews (since 2026-10-11), with its fix and status. Open findings are stated as open. |

## Scope

In scope:

- **The contract** `contracts/lumen-drop`, version 0.4.0: `src/lib.rs`, its tests, `Cargo.lock`.
- **Its build and release:**
  - `.github/workflows/contract-release.yml`;
  - `contracts/lumen-drop/release-pins.txt`;
  - the SEP-55 build attestation.
- **The sponsor's policy surface** in `apps/sponsor`:
  - the anti-drain validator (`src/lib/anti-drain.ts`) and the relay policies
    (`src/lib/soroban-relay.ts`, `src/lib/cctp-outbound.ts`);
  - caps and budgets;
  - the kill switch;
  - the signer: an AWS KMS key on both Workers (testnet since 2026-12-20, mainnet since 2026-12-22;
    an environment hot key until then);
  - the watchdog and the state-expiry keeper.
- **The web client and the extension,** where they hold keys and sign. The threat model's
  data-flow diagram draws these boundaries.

Out of scope: listed in THREAT_MODEL.md, section 1.5.

## The frozen tag

The package is frozen at the tag **`lumen-drop-v0.4.0`**, pushed on 2026-12-14 on the commit `2e3a8e8`,
after the merge of pull request #72. The release workflow ran for it and for `lumen-drop-v0.3.0`
(`27215e0`) that evening: runs 49367060377 and 49366643393 built the pinned hashes, attested them and
published the two files. What was corrected after the tag is on `main`, and REMEDIATION_LOG.md dates it.

When the package was first written, on 2026-12-11:

- no `lumen-drop-v*` tag existed;
- the 0.4.0 source, the release workflow, `release-pins.txt` and this package were uncommitted, on
  top of commit `02ca480`;
- the release workflow had never run.

On 2026-12-13 all of it was committed on the branch `sow3/engineering` (pull request #72), in
this order: `eea47e9` adds the release workflow and `release-pins.txt` on top of `02ca480`, and
`a6ba5d8` CI's `contract-pin` job; `27215e0` corrects the 0.3.0 pin to the hash the public runner
builds, so it is the commit `lumen-drop-v0.3.0` names (the 0.3.0 source and its lock file, the
workflow and a pin the workflow reaches); `0cfb22c` to `0dee5f1` move the contract to 0.4.0; the
commits after them carry the 0.4.0 pin, the rest and this package, and the tip of that branch is what
`lumen-drop-v0.4.0` names. Where this package says "uncommitted" or "the working tree", it means
those commits: the words were left as they were checked, and committing deployed nothing.

Later commits on the branch touch what this package covers without touching `src/lib.rs` or
`Cargo.lock`: `dbd8585` and `8706919` add a JSON copy of the risk page's reads, and `b91c904` to
`c51ca80` one contract test (`src/test.rs`), the runs repeated with it, and corrections to this
package (REMEDIATION_LOG.md, P1-55 and PK-20). A test file is not an input to the wasm, so the build
and its pin are the same; TOOL_OUTPUTS.md, row 21, measures that on macOS. The commits of 2026-12-14
are about the sponsor, the web client, the extension, the tools and this package's words; none touches
the contract's source, its tests or its lock file. REMEDIATION_LOG.md names the ones that closed a
finding.

Commits are named here as they are since 2026-12-14 at 14:19 UTC, when the branch's 26 large commits
were cut into small ones with the same trees. Next to a CI run or a Worker version stands the earlier
name; [commit-map.md](../evidence/sow3/commit-map.md) has both.

On a `lumen-drop-v<version>` tag `.github/workflows/contract-release.yml` does the following:

1. It checks that the tag names the crate's version.
2. It builds with the sha256-checked stellar-cli 30.0.1 release binary and rustc 1.96.0, on
   `ubuntu-24.04`.
3. It fails unless the wasm's sha256 equals the 0.4.0 line of `release-pins.txt`.
4. It checks the SEP-55 `source_repo` metadata.
5. It attests the build (`actions/attest-build-provenance`) and publishes a GitHub release.

The pins are the public runner's hashes. They were first written from macOS arm64 builds. On
2026-12-13 CI's `contract-pin` job ran the release's build on the Linux runner and got other
bytes of the same size for the same source, rustc and CLI: 0.3.0 `a51afdd3...` (two runs) against
`eaa7113b...` on macOS, and 0.4.0 `f09e9f14...` against `29828751...`. The pins were corrected to
the runner's hashes that day (REMEDIATION_LOG.md, PK-19). Testnet has the macOS builds, which carry no
attestation; mainnet has had only released files since 2026-12-19.

**Both builds of a version are the same program.** `ops/wasm-program.py` gives a wasm one fingerprint
whatever order its functions are in, and since 2026-12-14 CI checks on every push that the public
builds of 0.3.0 and 0.4.0 have the fingerprints of the files testnet has (TOOL_OUTPUTS.md, row 24).
What was tested and rehearsed on testnet is what mainnet runs since 2026-12-27, its functions in another
order.

### Hashes

| Item | Value |
|---|---|
| LumenDrop 0.4.0 wasm, the public build (release pin; mainnet since 2026-12-27), sha256 | `f09e9f14258250732aad9c82be0c07892e5fbff66d325cb461a0f421bbf05dcc` (34,602 bytes) |
| LumenDrop 0.4.0 wasm, the macOS arm64 build (testnet since 2026-12-18), sha256 | `29828751e4a31fd8f6cd7c3d88ea48e4e26fc3e065e9179e47a4476552c89b06` (34,602 bytes) |
| Wasm metadata | `binver: 0.4.0`, `source_repo: github:getlumenia/lumenia`, `rsver: 1.96.0`, `cliver: 30.0.1#f2a7b741...` |
| `contracts/lumen-drop/src/lib.rs`, sha256 | `3ac0fea7514d7fa14d420d817b8564658e31bfd1e58221b7255842dc2852f2c6` |
| `contracts/lumen-drop/src/test.rs`, sha256 | `692b5a1f2f5b799558f86e52246b9ffc2fa4ab112b18fc4c923f6f576bcfb538` (two earlier values, see below) |
| `contracts/lumen-drop/Cargo.lock`, sha256 | `07977371af6bd3e1f9ad286ef00e6a737db4bfd62c1654f5d86912f71274f291` |
| LumenDrop 0.3.0 wasm, the public build (release pin; mainnet from 2026-12-19 to 2026-12-27), sha256 | `a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366` (23,108 bytes) |
| LumenDrop 0.3.0 wasm, the macOS arm64 build (testnet from 2026-12-11 to 2026-12-18), sha256 | `eaa7113b4ee75b8228caf161b8b5b29a99322d4ab4e29b513b191c7dbd1289e1` (23,108 bytes) |
| LumenDrop 0.2.0 wasm (mainnet until 2026-12-19), sha256 | `38941538b964af2110a6fd2fae4c1c3de2ff6585ef0da5d1a59de2ce29edec6a`, the mainnet pin in `apps/sponsor/wrangler.toml` until the re-pin in `329e6cb` (deployed 2026-12-19 23:55:15 UTC; on `main` with the merge `bad969d`, 2026-12-20 00:09:52 UTC) |

`src/lib.rs` and `Cargo.lock` have not changed since the first tool run on 2026-12-11. `src/test.rs`
has, twice, and until 2026-12-13 this table missed it (REMEDIATION_LOG.md, PK-20):

- the tool outputs of 2026-12-11 were recorded with `6c376341...`;
- later that evening the doc comment for invariant 16 was moved onto the test that proves it
  (PK-4), which gave `91418e89...`, the file commit `0dee5f1` carries. Undoing that one move on
  the committed file gives `6c376341...` again;
- on 2026-12-13 one test was added (P1-55), which gives the value in the table.

[TOOL_OUTPUTS.md](TOOL_OUTPUTS.md) gives the three full values and says which run was made with
which file.

### What runs where (2026-12-28)

| | Testnet | Mainnet |
|---|---|---|
| Escrow | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` | `CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4` |
| Code running | 0.4.0, installed 2026-12-18 22:42:45 UTC by two of three keys after its seven-day notice. Nothing proposed. | 0.4.0, the released file, installed 2026-12-27 18:26:33 UTC by two of three keys after its seven-day notice: returns with nobody signing, and limits of 5 USDC for one link and 50 USDC in the whole escrow since 2026-12-27. Nothing proposed. Before it 0.3.0, the released file, from 2026-12-19 23:49:15 UTC |
| Owner | 2-of-3 account `GDASCEED...SSKI` | 2-of-3 account `GBHB3NAY...BUK2`; one person holds all three keys |
| Sponsor Worker | version `b4e34198` (tag `fc79274b`, pinned to 0.4.0, with the fix of PK-89), deployed 2026-12-24 21:22:45 UTC; before it `60c05426` (tag `fb4169e5`) from 2026-12-23 02:11:15 UTC; before that `7bf1381c` (tag `4ed98ec`) from 2026-12-22 20:47:53 UTC, right after the old key left the Worker; before that `a1cc253a` (tag `bad969d`) from 2026-12-20 00:52:16 UTC, the first tagged version on KMS; before it, from 00:49:21, the versions the three `wrangler secret put` calls of the KMS cutover made (the last `bd43003e`: the code of `0ea5978` with the KMS secrets, which signed the first KMS fee bump), and `b48e3ee9` (tag `0ea5978`) from 2026-12-18 22:44:29 UTC | version `a736c483-2789-45c2-8f87-27405e62fc59` (tag `753e4a46`, pinned to 0.4.0, nothing announced, no route to Base), deployed 2026-12-28 18:22:25 UTC; before it `7c3e35f8` (tag `2405f61a`, pinned to 0.3.0, 0.4.0 announced, with the fix of PK-89) from 2026-12-25 15:36:12 UTC; before that `fdd817c9` (tag `a93f6f7`, the same pins) from 2026-12-22 21:25:55 UTC, right after the old key left the Worker; that evening before it `148f75e9` and `509617d4` (both tag `4ed98ec`, from 21:14:01 and 21:03:44) and the versions the secret changes of the KMS cutover deployed by themselves; before them `b3972e2c` (tag `e38d22c`, the same pins, with transfers to Base open for the project's payer account alone, at most 1 USDC each) from 2026-12-20 19:18:27 UTC; before it `6d486ae6` (tag `329e6cb`, the same pins, no route to Base) from 2026-12-19 23:55:15 UTC, and `550fe84f` (tag `46afaf4`) from 2026-12-15 19:42:07 UTC |
| Sponsor signer | AWS KMS key since 2026-12-20 00:49:22 UTC. The old environment key left the Worker on 2026-12-22 at 20:47:23 UTC; it stays a signer of the account as the way back until the owner lowers its weight (not before 2026-12-29), with the owner (still in the laptop's local settings file) | AWS KMS key since 2026-12-22 21:02:52 UTC; the first fee bump it signed landed at 21:24:12. The old environment key left the Worker at 21:25:24 UTC; it stays a signer of the account as the way back until the owner lowers its weight (not before 2026-12-29), with the owner |

**The mainnet escrow does not lag this package any more.** It runs the released 0.4.0 since 2026-12-27
(`5d6a0a95567d40a1168602fecb8494de7869e6b9dfc46446bcf948e4a84bf93d`), with its first limits, 5 USDC for one link and 50 USDC in the whole escrow, and the three
links that were open since 2026-07-26 went home by the sweep after it
(`evidence/sow3/mainnet-owner.md`, `evidence/sow3/returns-mainnet.md`).
THREAT_MODEL.md and MONITORING_PLAN.md say, row by row, where mainnet differs.

**The mainnet Worker does not lag any more.** It ran `46afaf4` from 2026-12-15, 19:42:07 UTC, and
`329e6cb` from 2026-12-19, 23:55:15 UTC (`main`'s code pinned to the 0.3.0 installed minutes before, with
0.4.0 announced). It ran `e38d22c` from 2026-12-20, 19:18:27 UTC (version `b3972e2c`): the same Worker
code and pins, with transfers to Base opened for the project's payer account alone, at most 1 USDC each,
for the owner's $1.00 proof, which ran on 2026-12-21 (`evidence/sow3/cctp-mainnet-proof.md`;
`apps/sponsor/wrangler.toml` at `e38d22c`). It ran `a93f6f7` from 2026-12-22, 21:25:55 UTC (version
`fdd817c9`): `main`'s code with the same pins and that route closed again. From 2026-12-25,
15:36:12 UTC it ran `2405f61a` (version `7c3e35f8`): the same pins, with the fix of PK-89. It runs `753e4a46` since
2026-12-28 18:22:25 UTC (version `a736c483-2789-45c2-8f87-27405e62fc59`), pinned to 0.4.0 (`evidence/sow3/deploy-check.md`).
The Worker's own mint on Base stays off there: it has no minter key. Both Workers sign with AWS KMS,
testnet since 2026-12-20 and mainnet since 2026-12-22, and neither holds the old key any more
(`evidence/sow3/kms-cutover-testnet.md`, `evidence/sow3/kms-cutover-mainnet.md`); the testnet Worker ran `4ed98ec` from 2026-12-22 (version `7bf1381c`)
and `fb4169e5` from 2026-12-23 (version `60c05426`), and runs `fc79274b` since 2026-12-24 (version `b4e34198`). Until 2026-12-15 mainnet's ran
the 2026-10-10 build, without
the 2026-11-10 fixes or any later one (REMEDIATION_LOG.md, PK-10). Until that evening older versions also
went on answering, each at an address of its own; that is switched off on both networks (PK-79).

## How to reproduce

### The wasm hash

Requirements: rustc 1.96.0 with the `wasm32v1-none` target, and stellar-cli 30.0.1. The `cliver`
metadata is stamped by the CLI, so another CLI version gives another hash for the same code. The
platform is part of the build too: the pins are what Linux x86_64 gives (CI and the release
workflow run on `ubuntu-24.04`).

```bash
cd contracts/lumen-drop
stellar contract build --locked
sha256sum target/wasm32v1-none/release/lumen_drop.wasm
# Linux x86_64: f09e9f14...5dcc, the pin. macOS arm64 (shasum -a 256): 29828751...9b06.
stellar contract info meta --wasm target/wasm32v1-none/release/lumen_drop.wasm
```

### The attestation

```bash
gh attestation verify lumen_drop-0.4.0.wasm --repo getlumenia/lumenia
# or by hash, without the file:
# https://api.github.com/repos/getlumenia/lumenia/attestations/sha256:f09e9f14258250732aad9c82be0c07892e5fbff66d325cb461a0f421bbf05dcc
# the file itself: https://github.com/getlumenia/lumenia/releases/tag/lumen-drop-v0.4.0
```

### What the networks run

```bash
# testnet (macOS builds): 29828751... (0.4.0) since 2026-12-18; eaa7113b... (0.3.0) before
stellar contract fetch --id CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3 \
  --network testnet --out-file testnet.wasm
shasum -a 256 testnet.wasm

# mainnet: f09e9f14...5dcc (0.4.0, the released file) since 2026-12-27; a51afdd3...1366 (0.3.0) from 2026-12-19
stellar contract fetch --id CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4 \
  --rpc-url https://mainnet.sorobanrpc.com \
  --network-passphrase "Public Global Stellar Network ; September 2015" --out-file mainnet.wasm
shasum -a 256 mainnet.wasm
```

Mainnet's 0.2.0, its code until 2026-12-19, was built with stellar-cli 25.2.0, which stamped no commit in
`cliver`. `ops/wasm-normalize-cliver.py` removes the commit stamp, so that its pin can be reproduced
from source with that CLI. The 0.3.0 and the 0.4.0 that followed are the release's own files,
so their hashes are the release pins.

### Every tool output

[TOOL_OUTPUTS.md](TOOL_OUTPUTS.md) lists each command with its environment, result and raw output.
All commands run in `contracts/lumen-drop`:

| Check | Command |
|---|---|
| Build, then a clean rebuild | `stellar contract build --locked`, then `CARGO_TARGET_DIR=<empty dir> stellar contract build --locked` |
| Tests | `cargo test` |
| Upgrade into its own wasm | `cargo test -- --ignored upgrade_into_this_crates_own_wasm --nocapture` (after the build) |
| Upgrade rehearsal on recorded ledger state | `rehearsal/run.sh testnet` and `rehearsal/run.sh mainnet` (read-only; while a proposal waits on the network, `WASM=<file>` names the file that was proposed; see `rehearsal/README.md`) |
| Lints | `cargo clippy --all-targets -- -D warnings -W clippy::arithmetic_side_effects -W clippy::unwrap_used -W clippy::panic` |
| Advisories and policy | `cargo audit`; `cargo deny check` |
| Static analysis | `cargo scout-audit` (could not run on 2026-12-11 or 2026-12-13; see TOOL_OUTPUTS.md); OpenZeppelin `soroban-scanner` in `.github/workflows/contract-security.yml` |
| Coverage | `cargo llvm-cov --summary-only --ignore-filename-regex 'src/rehearsal\.rs$'` |
| Mutation testing | `PROPTEST_CASES=16 cargo mutants -f src/lib.rs` |
| Which flagged crates reach the wasm | `cargo tree --target wasm32v1-none -e normal -i <crate>` |
| Fuzzing | `cargo fuzz run escrow_solvency` (Linux only; CI runs it weekly) |

## Known limits of this package

- **Off-chain suites were not re-run while it was written.** The sponsor, web and extension test
  suites run in CI on every push (`.github/workflows/ci.yml`). The whole offline gate (69 commands:
  those suites, the type checks, the contract tests and the web build) was then run on the working
  tree on 2026-12-11 at 23:56 UTC, before the testnet Worker was redeployed; none failed. The
  threat model names the suite behind each off-chain control.
- **Nearly every off-chain suite runs in Node, not in Cloudflare's runtime.** Two faults could not show
  there and reached the deployed Workers: what a cancelled request did to the ones after it (PK-21) and
  what it left undone itself (PK-27), both fixed on testnet on 2026-12-14 and on mainnet with the deploy
  of 2026-12-15. Since 2026-12-14 one suite,
  `test:cancelled-request`, runs the Worker in a pinned `workerd`. A third could show only from
  Cloudflare's own network (BM-22), and no suite can hold that.
- **Static analysis of LumenDrop 0.4.0 rests on one scanner.** The fuzzer and OpenZeppelin's
  `soroban-scanner` ran on it on 2026-12-13; Scout has not run on any version since 2026-07-27,
  because its detectors do not build (REMEDIATION_LOG.md, PK-3 and P1-52).
- **The working tree was being edited while the package was written.** Facts were read between
  20:38 and 21:15 UTC on 2026-12-11; REMEDIATION_LOG.md ("How the statuses were checked") lists
  what was changed on 2026-12-12. The source hashes above pin the contract; for the sponsor and
  the web client, the tag is the reference.
- **The monitoring plan maps what is and is not monitored.** The Stellar template advises keeping
  a filled-in plan internal, and so it is: MONITORING_PLAN.md is not in the repository or the tag, and
  goes to the chapter lead and to reviewers on request.
- **Open findings are open.** REMEDIATION_LOG.md has 228 rows: 3 are open, 13 partly fixed, and 11 wait
  for a step of the owner's. Each of those rows says what is left and why. 22 more are closed on testnet
  only.

## Reporting a vulnerability

See [SECURITY.md](../SECURITY.md) at the root of the repository.
