# Upgrade rehearsal on the live escrow (SOW 3 D2)

Before the owner proposes an upgrade on a network, this rehearsal runs the same path on a copy of
what that network's escrow holds today, and checks that nothing a sender is owed changes on the way.

```bash
contracts/lumen-drop/rehearsal/run.sh mainnet     # or testnet; SKIP_SNAPSHOT=1 reuses the last .snap
```

It is read-only on the network: no key is read, nothing is signed or sent.

| Step | What happens | Where |
|---|---|---|
| 1 | LumenDrop 0.3.0 is built from git (`FROM_REF`, default `da04a00`) with the pinned stellar-cli; `FROM_SHA256=...` makes a different build stop the run | `run.sh` |
| 2 | This crate's wasm is built (`stellar contract build --locked`) | `run.sh` |
| 3 | The escrow's live state is written to `<network>.snap`: the instance and its code, every link record found, the USDC contract's instance, the escrow's USDC balance, each sender's account and trustline, the issuer, the state-archival settings | `apps/sponsor/src/cli/escrow-snapshot.ts` |
| 4 | The opt-in test loads that state and walks: live code, one-step install of 0.3.0, the seven-day proposal (refused one second early, installed at the notice), then a return of every link still open, with no signature | `src/rehearsal.rs` |

At every step the test checks that each record, the owner, the pause flag and the escrow's USDC
balance read back unchanged; the returns must pay exactly what each link holds to the sender it
stores, and the escrow must stay solvent. A return whose sender can no longer hold USDC (the account
was merged or the trustline removed) is reported as BLOCKED: nobody can pay it, and the sweep parks
it. A return refused while the sender CAN hold USDC fails the test.

**How the links are found.** Soroban storage cannot be listed, so the collector finds link ids in
transaction history: the sponsor account's (it pays the fee of every relayed deposit and claim), the
history of the account that installed the escrow's code (deploy-day tests live there), the
histories of every account the sponsor created, and those of every sender found. `--account G...`
and `--link drop:<hex>` add more. The collector compares what the records it found owe with the
escrow's USDC balance and prints a NOTE when they differ, so a missed record shows up.

**What it does not prove.** The host is the soroban-sdk's (protocol 26 today), not the network's
(the snapshot records the network's protocol). Time moves past the seven days, the ledger sequence
does not, so no entry's TTL runs out inside the test. A group link's per-payout flags are not
collected and no claim is replayed (a claim needs the link's secret key).

The outputs (`*.snap`, `*.wasm`, `.build-*/`) are gitignored: they hold public ledger data, but
bundled, and they are regenerated on every run.

## Results

| Date (UTC) | Network | Ledger | Live code | Records | Open before | Returned | Blocked | Result |
|---|---|---|---|---|---|---|---|---|
| 2026-12-11 | mainnet | 65,943,801 | `38941538...` (0.2.0) | 9 | 3 links, 1.50 USDC | 3, 1.50 USDC | 0 | pass |
| 2026-12-11 | testnet | 6,197,435 | `4b5780eb...` (0.2.0) | 250 | 20 links, 12.10 USDC | 19, 11.10 USDC | 1 (1.00 USDC: its sender's account no longer exists) | pass |
| 2026-12-15 | mainnet, **the two released files** | 66,014,218 | `38941538...` (0.2.0) | 9 | 3 links, 1.50 USDC | 3, 1.50 USDC | 0 | pass |

The two runs of 2026-12-11: 0.3.0 `eaa7113b4ee75b8228caf161b8b5b29a99322d4ab4e29b513b191c7dbd1289e1` (23,108 bytes,
stellar-cli 30.0.1), then 0.4.0. The afternoon runs used
`04d04e67d1e0d4fbcc7a3df2b8f987bee4ec435b8176705d2d0d9f3ffe0c6779` (33,487 bytes); both were
repeated the same evening, on the same snapshots, with
`29828751e4a31fd8f6cd7c3d88ea48e4e26fc3e065e9179e47a4476552c89b06` (34,602 bytes: the review's
14-day window on proposals and the corrected exit text), with the same results. The hash moves
with any change to `src/lib.rs`, doc comments included (they are compiled into the contract's
interface), and with the CLI or rustc version, so what is proposed must be the file the release
workflow builds and attests (`.github/workflows/contract-release.yml`).

Those files are macOS arm64 builds. The release workflow builds the same two versions to other
hashes: the same programs with their functions in another order, which CI checks on every push
([`../release-pins.txt`](../release-pins.txt), `ops/wasm-program.py`). Mainnet gets only the released
files, so the run of 2026-12-15 used those themselves: downloaded with `ops/mainnet-owner.sh fetch 0.3.0`
and `fetch 0.4.0`, which checked each sha256 against its pin and its build attestation
(`a51afdd3...`, 23,108 bytes, and `f09e9f14...`, 34,602 bytes), on a snapshot taken at 19:19:53 UTC.
The one-step install, the proposal refused one second early and installed at its notice, and the three
returns went as before. To repeat it: step 3 of `run.sh`, then step 4 with `LUMENDROP_WASM_FROM` and
`LUMENDROP_WASM_TO` pointing at the two files in `evidence/sow3/mainnet-owner/`.

What the mainnet run found: the 1.50 USDC the escrow has held is three 0.50 USDC links deposited
on 2026-07-26, the day the escrow was installed, and never claimed. Every pilot link from August
was claimed or taken back.
