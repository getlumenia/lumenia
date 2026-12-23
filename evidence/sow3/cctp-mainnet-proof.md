# Stellar to Base proof, mainnet (SOW 3 D3)

Written by `pnpm -C apps/sponsor cctp-proof`, one block per run, newest last.

### mainnet PASS: 1.0000000 USDC to 0xe3130ca9061fc911b7f05e66d76ff44761fefb7e (Circle's Forwarding Service)

| Step | Value |
|---|---|
| Sponsor | https://lumenia-sponsor-mainnet.avakit.workers.dev |
| Max fee | 0.0525950 USDC |
| Approve | 9e1864fbb812e381c0a0a95f2095cf9415bc1a24857e65b29301fcb71a362fac |
| Burn | [46ea768ea84f5b4aba9a6dda61d4185475a931c32c404a58445db0cdedb32f6d](https://stellar.expert/explorer/public/tx/46ea768ea84f5b4aba9a6dda61d4185475a931c32c404a58445db0cdedb32f6d) |
| Burn ledger close | 2026-12-21T17:34:25.000Z |
| Attestation first seen | 2026-12-21T17:34:34.673Z |
| Mint first seen | 2026-12-21T17:34:34.673Z |
| Mint on Base | n/a (by unknown) |
| Base block time | n/a |
| Received on Base | 0.947405 USDC |
| Burn close to Base block | n/a |
| Burn seen to mint seen (wall clock) | 7.0 s |
| Circle's record (Iris) | status complete, domains 27 to 6, finality 2000, amount 1000000, fee 52595 of at most 52595, forwardState CONFIRMED, mint 0xd81bd9ec9a6eba2e4c3685c34758f8bcfc84bf2aee1b31f08b43c78605b7dddd (no mint named) |
| USDC of the account on Stellar, before and after | 1.0000000 -> 0.0000000 |
| USDC of the recipient on Base, before and after | 0.000000 -> 0.947405 |

**Read on Base after the run** (2026-12-21, from Circle's record and Base mainnet). The Worker's status
route answered `minted` by `unknown` at 17:34:34: Circle's record did not name the mint yet, and the Worker
had seen on Base that the message's nonce was spent. So the tool left those cells empty. The record it saved
right after ([iris-mainnet-46ea768e.json](iris-mainnet-46ea768e.json), `forwardState` `CONFIRMED`) names the
mint. Read again at 17:46 UTC, the same record says `COMPLETE`:

| Step | Value |
|---|---|
| Mint on Base | [0xd81bd9ec9a6eba2e4c3685c34758f8bcfc84bf2aee1b31f08b43c78605b7dddd](https://basescan.org/tx/0xd81bd9ec9a6eba2e4c3685c34758f8bcfc84bf2aee1b31f08b43c78605b7dddd), status 1, sent by Circle's relayer |
| Base block | 73,420,488, 2026-12-21 17:34:33 UTC |
| **Burn close to Base block** | **8 s** (17:34:25 to 17:34:33) |
| Circle's USDC on Base (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`) | 0.947405 to the recipient, 0.052595 to Circle's fee recipient |

**Whose money, and how it was made.** $1.00 of the owner's own money, moved by the owner with one command
on 2026-12-21: the project's payer account opened a USDC line (17:33:40,
`acbad4ebf59a1638b00c93bd43540feeb16424dc0294a2d839549669e5f176cd`) and bought exactly 1.00 USDC with its XLM
(17:33:45, `2c4c2af9559ab34c70835c5a0a6ed25bb82c8c05d5e3cdc0d4f9b22c922ab0e4`); the approve and the burn followed at 17:34:20 and 17:34:25.
The mainnet Worker paid the fees of the approve and the burn (7,966 and 14,718 stroops on Horizon). The payer
account paid for its own line and purchase (100 stroops each) and 8.9790067 XLM for the dollar. Inside the caps: the Worker accepted at most
1 USDC a transfer from this account and none from any other (`apps/sponsor/wrangler.toml` at `e38d22c`).
