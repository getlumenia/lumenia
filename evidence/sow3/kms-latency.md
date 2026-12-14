# Sponsor signing latency (SOW 3 D1)

Recorded by `lib/sign-latency.ts` on the live Worker, read back by `pnpm -C apps/sponsor sign-latency`. Percentiles are bucket bounds (5, 10, 25, 50, 100, 250, 500, 1000, 2500 ms). On Workers the clock advances only across I/O, so the hot-key signer reads 0 ms; a KMS signature is one HTTPS call, measured end to end.

## Read 2026-12-13 20:05 UTC

| Day (UTC) | Network | Signer | Signatures | Failed | Mean ms | Median | 95th percentile |
|---|---|---|---|---|---|---|---|
| 2026-12-12 | testnet | env | 31 | 0 | 0 | <= 5 ms | <= 5 ms |
| 2026-12-13 | testnet | env | 5 | 0 | 0 | <= 5 ms | <= 5 ms |

Hourly: 2026-12-12 env: 00h 20 @ 0 ms, 20h 11 @ 0 ms; 2026-12-13 env: 20h 5 @ 0 ms
