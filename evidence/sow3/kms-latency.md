# Sponsor signing latency (SOW 3 D1)

Recorded by `lib/sign-latency.ts` on the live Worker, read back by `pnpm -C apps/sponsor sign-latency`. Percentiles are bucket bounds (5, 10, 25, 50, 100, 250, 500, 1000, 2500 ms). On Workers the clock advances only across I/O, so the hot-key signer reads 0 ms; a KMS signature is one HTTPS call, measured end to end.

## Read 2026-12-13 20:05 UTC

| Day (UTC) | Network | Signer | Signatures | Failed | Mean ms | Median | 95th percentile |
|---|---|---|---|---|---|---|---|
| 2026-12-12 | testnet | env | 31 | 0 | 0 | <= 5 ms | <= 5 ms |
| 2026-12-13 | testnet | env | 5 | 0 | 0 | <= 5 ms | <= 5 ms |

Hourly: 2026-12-12 env: 00h 20 @ 0 ms, 20h 11 @ 0 ms; 2026-12-13 env: 20h 5 @ 0 ms

## Read 2026-12-22 01:07 UTC

| Day (UTC) | Network | Signer | Signatures | Failed | Mean ms | Median | 95th percentile |
|---|---|---|---|---|---|---|---|
| 2026-12-20 | testnet | kms | 189 | 20 | 341.7 | <= 500 ms | <= 1000 ms |
| 2026-12-21 | testnet | kms | 162 | 0 | 409.8 | <= 500 ms | <= 1000 ms |

Hourly: 2026-12-20 kms: 00h 27 @ 308.8 ms, 02h 75 @ 227.7 ms, 05h 2 @ 170 ms, 10h 22 @ 636.7 ms, 11h 3 @ 248 ms, 15h 2 @ 169.5 ms, 17h 4 @ 32.3 ms, 18h 8 @ 59.4 ms, 19h 23 @ 384.2 ms, 22h 23 @ 621.6 ms; 2026-12-21 kms: 00h 1 @ 82 ms, 01h 8 @ 180.4 ms, 02h 1 @ 62 ms, 03h 4 @ 171.5 ms, 04h 2 @ 169 ms, 05h 3 @ 259.7 ms, 10h 1 @ 481 ms, 13h 23 @ 628.7 ms, 16h 14 @ 55.4 ms, 17h 59 @ 414.1 ms, 18h 46 @ 496.6 ms

The 48 hours since the testnet Worker began to sign with AWS KMS (2026-12-20 00:49:22 UTC): 351 requests to sign, 331 of which gave a signature,
mean 342 ms and 410 ms a day, the median under 500 ms and the 95th percentile under 1 s, against 0 ms for the
environment key (above). The 20 failures of 2026-12-20 fall on the day of the deliberate outage drill, the
one KMS outage known that day (the key was disabled from 02:13:36 to 02:15:02 UTC, and the one route that was
asked, `POST /create-account`, answered 503: [kms-cutover-testnet.md](kms-cutover-testnet.md); that every
route that signs does the same is held by `test:kms`); the record counts failures per day, not per
hour, so it cannot place them inside that window. 2026-12-21: no failure in 162 signatures.
