# The install of 0.4.0 on mainnet, done once from start to end on testnet (SOW 3 D2)

`ops/mainnet-owner.sh next` is the one command the owner runs on or after 2026-12-26 23:52:30 UTC. On
2026-12-22 the whole of it ran on testnet, 22:59:08 to 23:04:37 UTC, with the real Stellar CLI and
real transactions, in macOS's own `/bin/bash` (3.2). It ended with exit 0, and it was started once.

The same install on the state mainnet's escrow holds is another rehearsal, without a network:
[`contracts/lumen-drop/rehearsal/README.md`](../../contracts/lumen-drop/rehearsal/README.md).

## What was not as it will be on mainnet

- **The notice was 180 seconds, not seven days.** The escrow was a new one,
  `CCN5IJ4JOQAERO65J7MQ6YDBHGUH7LCHX2FDVSWPTEHKILDU6OWBAAIM`, and it ran 0.3.0 from its tag with that
  one constant changed (`UPGRADE_DELAY`; wasm
  `6f6999cc5252fc52e11ae632caa058bf68c6c19c9ec4d61596a6bdeff10eb967`). Seven real days between a
  proposal and its install are in [governance-proof.md](governance-proof.md), 2026-12-11 to 2026-12-18.
- **The script was a copy with four lines changed**: the network, the escrow, the owner account and
  the Horizon address. The owner was testnet's 2-of-3 account.
- **The second signature came from the CLI with key B**, not from Stellar Laboratory in a browser. The
  script gave the transaction out and took it back through the clipboard, as it will on mainnet.
  Laboratory itself signed on mainnet on 2026-12-19 ([mainnet-owner.md](mainnet-owner.md)).
- The five links it listed are the open ones of testnet's shared escrow. On mainnet there are three.
- The two steps before the wait, the upload and the proposal, are done on mainnet since 2026-12-19.

The code it installed is the released file, `f09e9f14258250732aad9c82be0c07892e5fbff66d325cb461a0f421bbf05dcc`,
and the Worker it asked before it signed was mainnet's.

## What it did

| UTC | Step | Transaction | Result |
|---|---|---|---|
| 22:59 | upload of the released 0.4.0 | none kept: the CLI prints the code's hash | the code is on the ledger |
| 22:59 | proposal, two of three keys | `2138f3fe60831f86f8968cc77991c2e52db46194499f60ef483ec0d8db4056fe` | ok |
| 22:59 | the same code before its notice ends | simulated | refused, #15 |
| 22:59 | other code than the proposed | simulated | refused, #16 |
| 22:59 | a second proposal while one waits | simulated | refused, #13 |
| 23:02 | install, two of three keys, the same run after its wait | `3bbd6693d7091596ad6afaf8bcb20dc02b6d1f374998568ead4d9020a2fbed05` | ok |
| 23:02 | read back | read | runs `f09e9f14...`, nothing pending, the owner unchanged |
| 23:03 | first limits: 5 USDC for one link, 50 USDC in the escrow, two of three keys | `ad546736d2db5c10fccbfd84018596b41ccb19d30f8f3ca9a6dd4ef221879629` | ok, in force at once |
| 23:03 | read back the limits | read | 50,000,000 and 500,000,000 units |
| 23:03 | a link of 50,000,001 units | simulated | refused, #17 |
| 23:04 | the open links put on the sponsor's return list | the sponsor's store | five |

## The script since then

The version that ran here waits by the clock: it looks every five seconds and keeps the Mac awake
until it ends. Before that day the wait was one `sleep` for all the time that was left, and a Mac that
sleeps stops that count, so the command would have gone on late. After this run
the record also names the ledger of each refusal and each read-back.

Then four reviews looked for ways in which the night could stop halfway, and the script was changed again
(pull request #113, on `main` since 2026-12-23 02:09 UTC). One lost answer from the network no longer ends the
night, a complete pair of signatures is kept and sent as it is, a transaction that Laboratory sent by
itself is taken as done, and what landed without an answer gets its line in the record. These changes came
after the run above and were not part of it: `test:mainnet-owner` holds them offline (126 checks on
2026-12-23).
