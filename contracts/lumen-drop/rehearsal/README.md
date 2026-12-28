# Upgrade rehearsal on the live escrow (SOW 3 D2)

Before the owner installs new code on a network, this rehearsal runs the same path on a copy of what
that network's escrow holds today, and checks that nothing a sender is owed changes on the way.

```bash
contracts/lumen-drop/rehearsal/run.sh testnet     # SKIP_SNAPSHOT=1 reuses the last .snap
WASM=evidence/sow3/mainnet-owner/lumen_drop-0.4.0.wasm contracts/lumen-drop/rehearsal/run.sh mainnet
```

It is read-only on the network: no key is read, nothing is signed or sent.

| Step | What happens | Where |
|---|---|---|
| 1 | The wasm that is to be installed: the file `WASM` names, or this crate's own build (`stellar contract build --locked`). While a proposal waits, it has to be the file that was proposed | `run.sh` |
| 2 | The escrow's live state is written to `<network>.snap`: the instance and its code, the code of a proposal that waits, every link record found, the USDC contract's instance, the escrow's USDC balance, each sender's account and trustline, the issuer, the state-archival settings | `apps/sponsor/src/cli/escrow-snapshot.ts` |
| 3 | The opt-in test loads that state and walks what comes next: the proposal that waits on the network (or one made here), refused one second early and installed at its notice; the first limits, and a link one unit over them refused by the contract; a return of every link still open, with no signature; then a new link within the limits, there and back | `src/rehearsal.rs` |

After the install the test checks that each record, the owner, the pause flag and the escrow's USDC
balance read back unchanged; the returns must pay exactly what each link holds to the sender it
stores, and the escrow must stay solvent. A return whose sender can no longer hold USDC (the account
was merged or the trustline removed) is reported as BLOCKED: nobody can pay it, and the sweep parks
it. A return refused while the sender CAN hold USDC fails the test.

**How the links are found.** Soroban storage cannot be listed, so the collector finds link ids in
transaction history: that of the sponsor account and of the one it was before (they pay the fee of
every relayed deposit and claim), of the account that uploaded the running code, of every account
the sponsor created, and of every sender found. `--account G...` and `--link drop:<hex>` after the
network add more. The collector compares what the records it found owe with the escrow's USDC balance
and prints a NOTE when they differ, so a missed record shows up.

**What it does not prove.** The host is the soroban-sdk's (protocol 26 today), not the network's
(the snapshot records the network's protocol). Time moves past the seven days, the ledger sequence
does not, so no entry's TTL runs out inside the test. On the ledger the records of mainnet's three links
of July had run out: they were archived on 2026-11-29. A call that needs such a record restores it in the same
transaction, as the sweep did for two links on testnet (`evidence/sow3/returns-testnet.md`, `7a85102f...` and
`176d63ee...`) and for those three on 2026-12-27 (`evidence/sow3/returns-mainnet.md`, 0.052 XLM each, restore
included). A group link's per-payout flags are not
collected and no claim is replayed (a claim needs the link's secret key).

The outputs (`*.snap`, `*.wasm`) are gitignored: they hold public ledger data, but bundled, and they
are regenerated on every run.

## Results

| Date (UTC) | Network | Ledger | Live code | Records | Open before | Returned | Blocked | Result |
|---|---|---|---|---|---|---|---|---|
| 2026-12-11 | mainnet | 65,943,801 | `38941538...` (0.2.0) | 9 | 3 links, 1.50 USDC | 3, 1.50 USDC | 0 | pass |
| 2026-12-11 | testnet | 6,197,435 | `4b5780eb...` (0.2.0) | 250 | 20 links, 12.10 USDC | 19, 11.10 USDC | 1 (1.00 USDC: its sender's account no longer exists) | pass |
| 2026-12-15 | mainnet, **the two released files** | 66,014,218 | `38941538...` (0.2.0) | 9 | 3 links, 1.50 USDC | 3, 1.50 USDC | 0 | pass |
| 2026-12-22 | mainnet, **the proposal that waits there** | 66,137,283 | `a51afdd3...` (0.3.0) | 17 | 3 links, 1.50 USDC | 3, 1.50 USDC | 0 | pass |
| 2026-12-22 | testnet, which runs this version (nothing to install) | 6,391,009 | `29828751...` (0.4.0) | 399 | 5 links, 2.00 USDC | 4, 1.00 USDC | 1 (the same link as in the second row) | pass |

**The run of 2026-12-22** is the rehearsal of the install that ran on mainnet on 2026-12-27 at
18:26:33 UTC (`evidence/sow3/mainnet-owner.md`), on a snapshot taken at 22:16:58 UTC. The escrow had run the released 0.3.0 since
2026-12-19, and the proposal it stored was the released 0.4.0 (`f09e9f14...`, the file in
`evidence/sow3/mainnet-owner/`; its code is on the ledger, paid until ledger 68,160,109). It was
refused one second before its notice ends (#15) and installed at that second; all 17 records, the
owner, the pause flag and the 1.50 USDC were unchanged, and nothing was pending afterwards. Then the
first limits, 5 USDC for one link and 50 USDC in the escrow, in force at once: a link of 50,000,001
units was refused by the contract (#17). The three links of 2026-07-26 went home with nobody's
signature, and a new link of 2.700383 USDC went in under the limits, stayed its seven days and came
home the same way. The same rehearsal passed again at 23:10:25 UTC, ledger 66,137,924; what it printed
is saved in [`security/tool-outputs/32-rehearsal-mainnet-2026-12-22.txt`](../../../security/tool-outputs/32-rehearsal-mainnet-2026-12-22.txt).

The three runs before it began with the one-step install of 0.3.0 over 0.2.0. Both networks have made
that step, so it is gone from the script and the test.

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
returns went as before.

What the mainnet runs found: the 1.50 USDC the escrow has held is three 0.50 USDC links deposited
on 2026-07-26, the day the escrow was installed, and never claimed. Every pilot link from August
was claimed or taken back. A first pass on 2026-12-22 missed those three and said so in its NOTE:
mainnet's sponsor account was replaced on 2026-08-08, and only the earlier account's history names
them. The collector, `return-backfill` and `return-proof` read both accounts since that day.
