# The escrow's books (SOW 3 D3)

Written by `pnpm -C apps/sponsor escrow-books --network <net> --write`: every movement of the escrow's USDC next to the escrow's own event for it, and each link's payments against what was paid into it. The watchdog keeps the same books every fifteen minutes (`apps/sponsor/src/lib/escrow-books.ts`).

## testnet, 2026-12-14 14:45 UTC: PASS

Escrow `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3`, ledgers 6126275 to 6247174 (about 7.0 days).

| The escrow's event | Times | USDC |
|---|---|---|
| deposit (in) | 102 | 20.82 USDC |
| newpool (in) | 19 | 3.33 USDC |
| claim (out) | 80 | 18.02 USDC |
| share (out) | 30 | 2.42 USDC |
| reclaim (out) | 0 | 0 USDC |
| repool (out) | 0 | 0 USDC |
| returned (out) | 0 | 0 USDC |
| pool_returned (out) | 0 | 0 USDC |

- The USDC contract moved the escrow's balance 231 times: 24.15 USDC in, 20.44 USDC out.
- Every movement has its event with the same amount, and every event its movement.
- 102 links and 19 group links: none was paid more than it held; 32 still hold money.
- Held at ledger 6247174: 15.81 USDC, so 12.1 USDC at ledger 6126274.
- The Worker's books: last compared at ledger 6247173 on 15.81 USDC, nothing missing.

## mainnet, 2026-12-14 14:45 UTC: PASS

Escrow `CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4`, ledgers 65872750 to 65993649 (about 7.0 days).

| The escrow's event | Times | USDC |
|---|---|---|
| deposit (in) | 0 | 0 USDC |
| newpool (in) | 0 | 0 USDC |
| claim (out) | 0 | 0 USDC |
| share (out) | 0 | 0 USDC |
| reclaim (out) | 0 | 0 USDC |
| repool (out) | 0 | 0 USDC |
| returned (out) | 0 | 0 USDC |
| pool_returned (out) | 0 | 0 USDC |

- The USDC contract moved the escrow's balance 0 times: 0 USDC in, 0 USDC out.
- Every movement has its event with the same amount, and every event its movement.
- No link was made or paid in these ledgers.
- Held at ledger 65993649: 1.5 USDC, so 1.5 USDC at ledger 65872749.

## testnet, 2026-12-15 17:01 UTC: PASS

Escrow `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3`, ledgers 6145182 to 6266081 (about 7.0 days).

| The escrow's event | Times | USDC |
|---|---|---|
| deposit (in) | 168 | 31.92 USDC |
| newpool (in) | 31 | 5.73 USDC |
| claim (out) | 131 | 27.32 USDC |
| share (out) | 47 | 4.12 USDC |
| reclaim (out) | 0 | 0 USDC |
| repool (out) | 0 | 0 USDC |
| returned (out) | 0 | 0 USDC |
| pool_returned (out) | 0 | 0 USDC |

- The USDC contract moved the escrow's balance 377 times: 37.65 USDC in, 31.44 USDC out.
- Every movement has its event with the same amount, and every event its movement.
- 168 links and 31 group links: none was paid more than it held; 54 still hold money.
- Held at ledger 6266081: 18.31 USDC, so 12.1 USDC at ledger 6145181.
- The Worker's books: last compared at ledger 6266074 on 18.11 USDC, nothing missing.

## mainnet, 2026-12-23 03:08 UTC: PASS

Escrow `CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4`, ledgers 66019875 to 66140774 (about 7.0 days).

| The escrow's event | Times | USDC |
|---|---|---|
| deposit (in) | 8 | 0.08 USDC |
| newpool (in) | 0 | 0 USDC |
| claim (out) | 8 | 0.08 USDC |
| share (out) | 0 | 0 USDC |
| reclaim (out) | 0 | 0 USDC |
| repool (out) | 0 | 0 USDC |
| returned (out) | 0 | 0 USDC |
| pool_returned (out) | 0 | 0 USDC |

- The USDC contract moved the escrow's balance 16 times: 0.08 USDC in, 0.08 USDC out.
- Every movement has its event with the same amount, and every event its movement.
- 8 links and 0 group links: none was paid more than it held; 0 still hold money.
- Held at ledger 66140774: 1.5 USDC, so 1.5 USDC at ledger 66019874.

## testnet, 2026-12-23 03:08 UTC: PASS

Escrow `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3`, ledgers 6273430 to 6394329 (about 7.0 days).

| The escrow's event | Times | USDC |
|---|---|---|
| deposit (in) | 45 | 6.93 USDC |
| newpool (in) | 2 | 0.6 USDC |
| claim (out) | 41 | 5.73 USDC |
| share (out) | 2 | 0.2 USDC |
| reclaim (out) | 0 | 0 USDC |
| repool (out) | 0 | 0 USDC |
| returned (out) | 33 | 14.4 USDC |
| pool_returned (out) | 11 | 1.3 USDC |

- The USDC contract moved the escrow's balance 134 times: 7.53 USDC in, 21.63 USDC out.
- Every movement has its event with the same amount, and every event its movement.
- 75 links and 11 group links: none was paid more than it held (39 of them were made before these ledgers, so nothing here says what they held); 1 still hold money.
- Held at ledger 6394329: 4.51 USDC, so 18.61 USDC at ledger 6273429.

## mainnet, 2026-12-27 18:59 UTC: PASS

Escrow `CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4`, ledgers 66100398 to 66221297 (about 7.0 days).

| The escrow's event | Times | USDC |
|---|---|---|
| deposit (in) | 16 | 0.16 USDC |
| newpool (in) | 0 | 0 USDC |
| claim (out) | 16 | 0.16 USDC |
| share (out) | 0 | 0 USDC |
| reclaim (out) | 0 | 0 USDC |
| repool (out) | 0 | 0 USDC |
| returned (out) | 3 | 1.5 USDC |
| pool_returned (out) | 0 | 0 USDC |

- The USDC contract moved the escrow's balance 35 times: 0.16 USDC in, 1.66 USDC out.
- Every movement has its event with the same amount, and every event its movement.
- 19 links and 0 group links: none was paid more than it held (3 of them were made before these ledgers, so nothing here says what they held); 0 still hold money.
- Held at ledger 66221297: 0 USDC, so 1.5 USDC at ledger 66100397.
