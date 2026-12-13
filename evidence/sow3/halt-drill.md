# Halt drills (SOW 3 D1)

Written by `apps/sponsor/src/cli/halt-drill.ts` (lib/halt-drill.ts).

## Halt drill, testnet, 2026-12-11 18:58 UTC

Sponsor https://lumenia-sponsor.avakit.workers.dev (version e9990d9f-5110-4044-8281-2928cdb57254). Result: **PASS**.

- decision to the halt key written: 0.36 s
- decision to a halt answer on every value and grant route: **3.61 s**
- /health during the halt: halted=true, source=store, reason="2026-12-11T18:58:29.811Z halt drill (SOW 3 D1) 2026-12-11T18:58:26.952Z"
- resume to every route answering normally again: **4.94 s**
- /health after the resume: halted=false

| Route | Halt answer after | Normal answer after resume | Status after resume |
|---|---|---|---|
| `/create-account` | 2.96 s | 4.29 s | 404 |
| `/feebump` | 3.29 s | 4.62 s | 404 |
| `/send-link` | 0.95 s | 2.16 s | 404 |
| `/payout` | 1.34 s | 2.69 s | 404 |
| `/sweep` | 1.79 s | 3.07 s | 404 |
| `/v2-claim` | 2.14 s | 3.51 s | 404 |
| `/v2-deposit` | 2.50 s | 3.84 s | 404 |
| `/v2-reclaim` | 0.94 s | 2.26 s | 404 |
| `/v2-return` | 2.83 s | 4.17 s | 404 |
| `/faucet` | 1.00 s | 2.21 s | 404 |
| `/demo-link` | 1.37 s | 2.73 s | 404 |
| `/cctp-relay` | 3.61 s | 4.94 s | 404 |
| `/near/relay` | 1.36 s | 2.73 s | 405 |
| `/near/practice-link` | 0.95 s | 2.16 s | 405 |
| `/pilot-approve` | 0.96 s | 2.37 s | 503 |
| `/pilot-reject` | 1.82 s | 3.18 s | 503 |

