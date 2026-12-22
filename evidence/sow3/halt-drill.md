# Halt drills (SOW 3 D1)

Written by `apps/sponsor/src/cli/halt-drill.ts` (lib/halt-drill.ts). A halt answer is HTTP 503; the tool counts
nothing else.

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

## Halt drill, mainnet, 2026-12-20 18:05 UTC

Sponsor https://lumenia-sponsor-mainnet.avakit.workers.dev (version 6d486ae6-2e3e-4d78-b2ec-4d3b87cfe17f). Result: **FAIL**.

- decision to the halt key written: 0.51 s
- decision to a halt answer on every value and grant route: **3.10 s**
- /health during the halt: halted=false, source=null, reason=""
- resume to every route answering normally again: **4.68 s**
- /health after the resume: halted=false

| Route | Halt answer after | Normal answer after resume | Status after resume |
|---|---|---|---|
| `/create-account` | 2.77 s | 4.68 s | 404 |
| `/feebump` | 3.10 s | 0.37 s | 404 |
| `/send-link` | 1.06 s | 0.73 s | 404 |
| `/payout` | 1.07 s | 1.09 s | 404 |
| `/sweep` | 1.00 s | 1.42 s | 404 |
| `/v2-claim` | 1.21 s | 1.80 s | 404 |
| `/v2-deposit` | 1.06 s | 2.18 s | 404 |
| `/v2-reclaim` | 1.05 s | 2.61 s | 404 |
| `/v2-return` | 1.05 s | 2.74 s | 404 |
| `/faucet` | 1.08 s | 2.69 s | 404 |
| `/demo-link` | 1.00 s | 2.69 s | 404 |
| `/cctp-relay` | 1.08 s | 3.07 s | 404 |
| `/cctp-burn` | 1.07 s | 3.09 s | 403 |
| `/near/relay` | 1.00 s | 3.06 s | 503 |
| `/near/practice-link` | 1.00 s | 3.08 s | 503 |
| `/pilot-approve` | 1.07 s | 3.27 s | 400 |
| `/pilot-reject` | 1.27 s | 3.17 s | 400 |

- NOTE: /health did not report the halt

The routes all halted, and resumed, as they must; the FAIL is the drill's own. /health keeps the store's
halt verdict for up to 5 s per isolate (`apps/sponsor/src/lib/kill-switch.ts`), and the drill read it once,
right after the last route halted, then resumed at once, so /health had no time to catch up. The testnet
drill of 2026-12-11 passed the same read by timing alone. Since `9da82a8` the drill reads /health until it
reports the halt (and, after the resume, until it reports none), within 15 s, and records both times. The
drill was repeated three minutes later on the same Worker version, below.

## Halt drill, mainnet, 2026-12-20 18:08 UTC

Sponsor https://lumenia-sponsor-mainnet.avakit.workers.dev (version 6d486ae6-2e3e-4d78-b2ec-4d3b87cfe17f). Result: **PASS**.

- decision to the halt key written: 0.27 s
- decision to a halt answer on every value and grant route: **3.77 s**
- decision to /health reporting the halt: 3.95 s (/health keeps the store's answer for up to 5 s per isolate)
- /health during the halt: halted=true, source=store, reason="2026-12-20T18:08:36.745Z halt drill (SOW 3 D1) 2026-12-20T18:08:34.709Z"
- resume to every route answering normally again: **4.92 s**
- resume to /health reporting no halt: 5.08 s
- /health after the resume: halted=false

| Route | Halt answer after | Normal answer after resume | Status after resume |
|---|---|---|---|
| `/create-account` | 3.47 s | 4.62 s | 404 |
| `/feebump` | 3.77 s | 4.92 s | 404 |
| `/send-link` | 0.57 s | 1.88 s | 404 |
| `/payout` | 0.61 s | 1.90 s | 404 |
| `/sweep` | 0.57 s | 0.81 s | 404 |
| `/v2-claim` | 0.57 s | 1.88 s | 404 |
| `/v2-deposit` | 0.68 s | 1.88 s | 404 |
| `/v2-reclaim` | 0.87 s | 1.88 s | 404 |
| `/v2-return` | 0.59 s | 1.92 s | 404 |
| `/faucet` | 0.57 s | 1.89 s | 404 |
| `/demo-link` | 0.56 s | 1.88 s | 404 |
| `/cctp-relay` | 0.57 s | 1.89 s | 404 |
| `/cctp-burn` | 0.68 s | 1.91 s | 403 |
| `/near/relay` | 0.58 s | 1.88 s | 503 |
| `/near/practice-link` | 0.58 s | 1.88 s | 503 |
| `/pilot-approve` | 0.58 s | 2.04 s | 400 |
| `/pilot-reject` | 0.67 s | 1.46 s | 400 |

