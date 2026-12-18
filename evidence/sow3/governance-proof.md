# Governance proof: propose, wait, upgrade (SOW 3 D1)

Written by `apps/sponsor/src/lumendrop-governance-proof.ts` against the testnet escrow `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3`. Owner transactions are signed by two of the owner account's three keys (A, B, C); each hash opens on stellar.expert (testnet).

| UTC | Step | Signed by | Transaction | Result |
|---|---|---|---|---|
| 2026-12-11 18:51 | deposit link A (expires in a day) | throwaway GC5ISZLT... | `6a3bda7fcbe57c200e9ddb3134bf41afbc6e9408b7aa948d7121225326d14923` | ok |
| 2026-12-11 18:51 | deposit link B (expires in 20 minutes) | throwaway GC5ISZLT... | `4d1735bb82b530afd44dad19d8c2f7f7be667835f02699814e0dafbf42a8e763` | ok |
| 2026-12-11 18:52 | pause signed by ONE key | A | `96dc208a72c3ebc17dc8855dd15276160d57e40a754931bec7afc95451d91093` | refused: ERROR txBadAuth |
| 2026-12-11 18:52 | pause | A+C | `a0524e76933c0a76e4189b32f449a68faaa2f227d6affc5b19859875aa9133a4` | ok |
| 2026-12-11 18:52 | claim link A while paused | throwaway GC5ISZLT... | `748bf8e2cac58bce6e61d3c6430328a1355b948738b5c54126ff915c769fc5a2` | ok |
| 2026-12-11 18:52 | unpause | B+C | `c57ae826f9de1556a86a23e1bd9f98926cbf649bcb10cdbe9f00ce3ad698509a` | ok |
| 2026-12-18 22:42 | deposit link C under the old code | throwaway GBSBW6IW... | `120c94409abc002657951b642d350366fd69d010c72a4fce796e8a311ba501fd` | ok |
| 2026-12-18 22:42 | upgrade (install the proposal) | B+C | `e1de6ba5d24a9e89732fe11983d722d848674fbfc120555bc6aba63fe2b65c33` | ok |
| 2026-12-18 22:42 | claim link C under the new code | throwaway GBSBW6IW... | `a02635dffc27c3584dcddf73d1b62e1a1b9c80d04b5fc696ad16e75acae2e243` | ok |
| 2026-12-18 22:43 | return link B to its sender (a stranger calls) | throwaway GBSBW6IW... | `a3a093b60e757f5e39e3eecfca12233423df83e6e789b5ab50f099a4caed6b0d` | ok |
