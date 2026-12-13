# Testnet owner rehearsal (SOW 3 D1)

The testnet escrow `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` and its owner account `GDASCEEDNNHMJPYPTWXG65NFDSJKSEUIWSEV7EKRIEL67F4XN3HMSSKI`, put through the owner's
steps before mainnet. After the multisig step every owner transaction is signed by two of three
keys (A = the account's master key, B, C), the way the mainnet owner signs. Written by
`ops/testnet-owner-rehearsal.sh`; each hash opens on stellar.expert (testnet).

| UTC | Stage | Signed by | Transaction | Result |
|---|---|---|---|---|
| 2026-12-11 17:48 | multisig step 1: add B | A | `0861986ea6243d906ce751a91d073390bbde604d7c6caf750cf1bdb9860f7884` | ok |
| 2026-12-11 17:48 | multisig step 1: add C | A | `51b87e08744c3cf9798ee4de81fe98f07b77b1b73a676d94fcbc034493d2911b` | ok |
| 2026-12-11 17:48 | multisig step 2: thresholds 2/2/2 | A | `89ec3204c02633acb6017e22b4939d24811820584d8e2e96bd774d1a6b08f618` | ok |
| 2026-12-11 17:48 | multisig step 3: one key alone | A | `d04bc469a4ad0cc50c9dc8b934152abb3e186a9f13ab775ac01f700aa5f53557` | refused, as it must be: signed by A alone it never reached the ledger; the same transaction landed with A and C (next row) |
| 2026-12-11 17:48 | multisig step 3: A and C | A+C | `d04bc469a4ad0cc50c9dc8b934152abb3e186a9f13ab775ac01f700aa5f53557` | ok |
| 2026-12-11 17:48 | multisig step 3: B and C, no master | B+C | `fa768465244d677bd7a45a472a6294ac296dd3cb02909fd6fddc6cb61414c124` | ok |
| 2026-12-11 17:49 | install 0.3.0 (one step, over 0.2.0) | A+B | `6a90311a2d924aa853de12ba4a87a9712504a80187e3fc187c19ed49cf88de4b` | ok |
| 2026-12-11 17:49 | pause | A+C | `f796bc2239e089bc70d603eb3a8b4f3a04cf00e06f22e4dce2881c94de2cc4e4` | ok |
| 2026-12-11 17:50 | unpause | B+C | `cb93f83e4a1f70ad5a4ab8f36937760d727e55d982f943b4612f590287487114` | ok |
| 2026-12-11 17:50 | propose lumen_drop-next 04d04e67d1e0 | A+B | `b3e4d6dbc2858c3ddb67108480fea40f6d4fdccf5670fa3771c3c32ed5c399e6` | ok |
| 2026-12-11 18:08 | refusal: early install of the proposed hash | none (simulated) | `ledger 6197773, no transaction` | refused, as it must be: Error(Contract, #15) |
| 2026-12-11 18:08 | refusal: install of another hash (eaa7113b4ee7) | none (simulated) | `ledger 6197773, no transaction` | refused, as it must be: Error(Contract, #16) |
| 2026-12-11 18:08 | refusal: second proposal while one is pending | none (simulated) | `ledger 6197773, no transaction` | refused, as it must be: Error(Contract, #13) |
| 2026-12-11 18:09 | cancel the pending proposal | A+C | `6e9757269acdcb9339c79b47522e9fc801aa8c3f1cb2a3694c169e538ce39f3a` | ok |
| 2026-12-11 18:09 | propose lumen_drop-next 29828751e4a3 | B+C | `d1cf18837a5747527fc6bb1261086891d7f162242e078cc163cf7b059a20cb20` | ok |
