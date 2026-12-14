# Failover to a second Horizon and RPC: the live check (SOW 3 D3)

SOW 3 D3: "A second RPC and Horizon provider with automatic failover in the Worker and the web
client, proven by a test that takes the primary away."

## What was run

Both halves, on 2026-12-11 at 22:34 UTC, against the real testnet and mainnet. Every primary was
pointed at a host that cannot resolve (an RFC 6761 `.invalid` name), with the researched second
provider behind it, and each network was read through the second providers by the same modules the
products use. Reads only: nothing was signed, nothing was sent, and no key was used (the Worker
check's config carries a throwaway secret generated for the run).

| Network | Horizon behind the taken-away primary | RPC behind the taken-away primary |
|---|---|---|
| testnet | `https://rpc.ankr.com/http/stellar_testnet_horizon` (Ankr) | `https://rpc.ankr.com/stellar_testnet_soroban` (Ankr) |
| mainnet | `https://horizon.stellar.lobstr.co` (LOBSTR) | `https://soroban-rpc.mainnet.stellar.gateway.fm` (Gateway) |

- Web client: `apps/web/lib/failover.livetest.ts` (`cd apps/web && npx tsx lib/failover.livetest.ts`).
  The primaries are the four `NEXT_PUBLIC_*` variables lib/network.ts reads; the readers are
  failoverRpc, failoverHorizon and failoverFetch as the app builds them, plus two app readers
  (lib/payout.ts checkDestination, lib/swap.ts quoteStrictSend), and one CORS preflight per second
  provider from a neutral origin (what a browser asks before the app's own request). Result:
  **PASS 26/26**.
- Worker: `apps/sponsor/src/live-failover-check.ts` (`pnpm -C apps/sponsor check:live-failover`).
  The primaries are the config's (`makeConfig`, as `HORIZON_URL` / `SOROBAN_RPC_URL` set them);
  the readers are lib/stellar.ts `horizon(config)`, `failoverRpc` and the watchdog's raw
  `failoverFetch` reads, inside a subrequest meter like one Worker request. Result: **PASS 22/22**.
  Six reads cost eight subrequests on each network: the first RPC read and the first Horizon read
  each also tried the taken-away primary, and every read after that skipped it for the sticky
  minute.

## What a second provider may not do

A review of the failover layer on 2026-12-11 found that a second provider's answer was believed
like the primary's, which is wrong in one direction. The second providers are public services that
can lag a few ledgers behind, and one of them (LOBSTR's Horizon) keeps about a month of history. A
record they hold is a fact. A record they do not hold is not: the account may be new, the payment
may have landed seconds ago, the operation may be older than their history. The layer now holds
that line (`lib/failover.ts` rules 7 to 9, the same in both copies), and each run above proves the
two halves of it live, on both networks, with reads that are expected to fail:

- **An account the second provider does not know is never "not found" on its word.** A freshly
  generated address was asked for with the primary away. The second provider answered 404; the
  layer logged `HTTP 404 from a second provider is not an answer`, asked the primary (which cannot
  be reached), and the read ended in the primary's failure. Before the fix this read returned
  "not found", which the claim flow, the cash-out check and the submit-outcome reader each treat as
  a fact about the ledger.
- **An account's history is never read from a second provider.** A list of operations was asked
  for with the primary away. The read failed, and the log shows the second provider was not tried.
  The watchdog's scan of the sponsor's operations is such a list: read from a provider with a
  shorter history, it could have skipped the one operation it exists to find. With the primary
  away the scan now reports a busy source and the run is not counted as a full run.

Everything else a read needs still fails over: balances, an account by address, a claimable
balance, a transaction by hash, the newest ledger, fee statistics, path quotes, and every Soroban
RPC read.

## History of this check

- 2026-12-11 20:55 UTC: the first runs, before the review. Web 22/22, Worker 18/18 (a first Worker
  run at 20:55:03 failed 1 of 18 on the script's own comparison of a root URL with and without its
  trailing slash; every read in it went through the second providers; the comparison was fixed and
  the check re-run once).
- 2026-12-11 22:34 UTC: the runs below, on the reviewed layer, with the four reads per half that
  prove the section above.

The offline proofs take the primary away on local servers (down, 503, 429, reset, never answering,
a body that stalls) and prove that a send which may have reached the network is never sent twice,
that a second provider's 404, 410 or 403 is never an answer, that a list of history and a caller's
"nothing happened" are the primary's alone, and that the Worker's subrequest budget holds:
`apps/web/lib/failover.selftest.ts` **115/115** and `apps/sponsor/src/test-failover.ts` **93/93**
(both 2026-12-11, after the review).

## Base, behind the Worker's own mint (2026-12-14)

The Worker asks Base too: for the quote, for the state of a burn and for its own mint. Until
2026-12-14 it asked one endpoint per network, Base's public one. Setting the testnet Worker's minter key
that morning showed what no laptop had: from Cloudflare's network that endpoint turned most of the
requests away. It allows 25 a second per address, and a Worker's requests leave from addresses shared
with other people's Workers. Base says so itself: its public endpoints are rate limited and
["not suitable for production apps"](https://docs.base.org/base-chain/quickstart/connecting-to-base).

| Asked from Cloudflare's network, the mint's batch of eight reads | Served |
|---|---|
| `sepolia.base.org`, the primary | 58 of 69 |
| `base-sepolia-rpc.publicnode.com`, second | 29 of 29 |
| `base-sepolia-public.nodies.app`, third | 23 of 23 |
| `mainnet.base.org`, the primary | 2 of 30 |
| `base-mainnet.g.alchemy.com/public`, second | 23 of 23 |
| `base-public.nodies.app`, third | 23 of 23 |

Every read of Base and the send of a mint now go through the same layer. One rule is new. The endpoint
counts calls, not requests, so it can serve half a batch and refuse the rest inside an HTTP 200: of 120
batches of the quote's five reads, 74 came back whole, 31 as HTTP 429 and 15 half refused. The caller
tells the layer what a refusal looks like in an answer (`turnedAway`), and a refusal there counts as a
429: the whole batch goes to the next endpoint, and the first one rests for ten seconds. A send moves
on only after such a refusal, as the same signed bytes.

On the deployed testnet Worker the quote offered the Worker's mint in 1 read of 29 before, in 14 of 16
with the failover, and in 30 of 30 once half an answer counted as a refusal. `CCTP_BASE_RPC_URL` and
`CCTP_BASE_RPC_FALLBACK_URL` choose the endpoints; for real money the owner names their own first.

Offline: `apps/sponsor/src/test-failover.ts` 109/109 and `test-cctp-base-mint.ts` 302/302. Live, with
Base's endpoints taken away on both networks, the whole check again at 2026-12-14 10:12 UTC, **PASS
29/29**; its Stellar part repeats the one below, and its Base part says:

```
[Base Sepolia] primary base-testnet.primary-taken-away.invalid: taken away; behind it: base-sepolia-rpc.publicnode.com, base-sepolia-public.nodies.app
    log [failover] base-testnet.primary-taken-away.invalid: unreachable; trying base-sepolia-rpc.publicnode.com, base-testnet.primary-taken-away.invalid skipped for 60 s
  ok   a batch of reads with the primary away: answered by the next endpoint, on the pinned chain  (HTTP 200, chain 84532, block 71606299, 191 ms)
  ok   base-sepolia-rpc.publicnode.com alone: the pinned chain  (HTTP 200, chain 84532, block 71606299, 63 ms)
  ok   base-sepolia-public.nodies.app alone: the pinned chain  (HTTP 200, chain 84532, block 71606301, 288 ms)
  ok   the status reader (usedNonces) with the primary away: the burn minted on 2026-12-11 is minted  (true, 64 ms)

[Base] primary base-mainnet.primary-taken-away.invalid: taken away; behind it: base-mainnet.g.alchemy.com, base-public.nodies.app
    log [failover] base-mainnet.primary-taken-away.invalid: unreachable; trying base-mainnet.g.alchemy.com, base-mainnet.primary-taken-away.invalid skipped for 60 s
  ok   a batch of reads with the primary away: answered by the next endpoint, on the pinned chain  (HTTP 200, chain 8453, block 70263768, 264 ms)
  ok   base-mainnet.g.alchemy.com alone: the pinned chain  (HTTP 200, chain 8453, block 70263769, 50 ms)
  ok   base-public.nodies.app alone: the pinned chain  (HTTP 200, chain 8453, block 70263770, 316 ms)

PASS LIVE FAILOVER CHECK 29/29
```

## Web client output

```
============================================================
 LIVE TEST - failover to the second Horizon and RPC (web client), read-only
============================================================
  run at 2026-12-11T22:34:28.695Z
  ok   mainnet is configured for this run (lib/network.ts mainnetConfig)

[testnet] Horizon primary horizon-testnet.primary-taken-away.invalid, RPC primary soroban-testnet.primary-taken-away.invalid: both taken away
    Horizon endpoints: horizon-testnet.primary-taken-away.invalid -> rpc.ankr.com; RPC endpoints: soroban-testnet.primary-taken-away.invalid -> rpc.ankr.com
  ok   the second providers are registered behind the taken-away primaries (rpc.ankr.com for Horizon, rpc.ankr.com for the RPC)
    log [failover] soroban-testnet.primary-taken-away.invalid: unreachable; trying rpc.ankr.com, soroban-testnet.primary-taken-away.invalid skipped for 60 s
  ok   RPC getHealth through the second provider  (status healthy, latestLedger 6200963, 399 ms)
  ok   RPC getNetwork: the second provider serves this network  ("Test SDF Network ; September 2015", protocol 30, 196 ms)
  ok   RPC getLatestLedger through the second provider  (ledger 6200963, protocol 30, 967 ms)
    log [failover] horizon-testnet.primary-taken-away.invalid: unreachable; trying rpc.ankr.com, horizon-testnet.primary-taken-away.invalid skipped for 60 s
  ok   Horizon account read (the USDC issuer) through the second provider  (GBBD47...FLA5, sequence 2920577761306, 206 ms)
  ok   Horizon latest ledger by plain fetch (failoverFetch) through the second provider  (HTTP 200, ledger 6200963, closed 2026-12-11T22:34:26Z, protocol 30, 206 ms)
  ok   app reader lib/payout.ts checkDestination (testnet, the active network) through the second provider  ({"exists":true,"canHoldDollars":false,"memoRequired":false}, 200 ms)
  ok   app reader lib/swap.ts quoteStrictSend (testnet) through the second provider  (10 XLM buys 23.9185290 USDC over 0 hop(s), 209 ms)
    log [failover] rpc.ankr.com: HTTP 404 from a second provider is not an answer; asking horizon-testnet.primary-taken-away.invalid
    log [failover] horizon-testnet.primary-taken-away.invalid: unreachable and no other endpoint is left to try; skipped for 60 s
  ok   an account the second provider does not know, with the primary away: no answer, never "not found" on its word  (Error: fetch failed)
    log [failover] horizon-testnet.primary-taken-away.invalid: unreachable and no other endpoint is left to try; skipped for 60 s
  ok   an account's history, with the primary away: the read fails and the second provider is not asked  (TypeError: fetch failed)
  ok   the taken-away primaries are cooling down, so the calls after the first went straight to the second provider  (soroban-testnet.primary-taken-away.invalid, horizon-testnet.primary-taken-away.invalid)
  ok   CORS preflight at rpc.ankr.com (Horizon) allows a browser's request  (HTTP 204, allow-origin *, allow-headers DNT,Keep-Alive,User-Agent,X-Requested-With,If-Modified-Since,Cache-Control,Content-Type,Range,Authorization,solana-client,client-sdk-version,client-sdk-type,client-target-api-version,x-ton-client-version,x-client-name,x-client-version,Accept-Token-Tier,Rpc-Compress,Rpc-Decode)
  ok   CORS preflight at rpc.ankr.com (RPC) allows a browser's request  (HTTP 204, allow-origin *, allow-headers DNT,Keep-Alive,User-Agent,X-Requested-With,If-Modified-Since,Cache-Control,Content-Type,Range,Authorization,solana-client,client-sdk-version,client-sdk-type,client-target-api-version,x-ton-client-version,x-client-name,x-client-version,Accept-Token-Tier,Rpc-Compress,Rpc-Decode)

[public] Horizon primary horizon-mainnet.primary-taken-away.invalid, RPC primary soroban-mainnet.primary-taken-away.invalid: both taken away
    Horizon endpoints: horizon-mainnet.primary-taken-away.invalid -> horizon.stellar.lobstr.co; RPC endpoints: soroban-mainnet.primary-taken-away.invalid -> soroban-rpc.mainnet.stellar.gateway.fm
  ok   the second providers are registered behind the taken-away primaries (horizon.stellar.lobstr.co for Horizon, soroban-rpc.mainnet.stellar.gateway.fm for the RPC)
    log [failover] soroban-mainnet.primary-taken-away.invalid: unreachable; trying soroban-rpc.mainnet.stellar.gateway.fm, soroban-mainnet.primary-taken-away.invalid skipped for 60 s
  ok   RPC getHealth through the second provider  (status healthy, latestLedger 65947438, 345 ms)
  ok   RPC getNetwork: the second provider serves this network  ("Public Global Stellar Network ; September 2015", protocol 30, 83 ms)
  ok   RPC getLatestLedger through the second provider  (ledger 65947438, protocol 30, 549 ms)
    log [failover] horizon-mainnet.primary-taken-away.invalid: unreachable; trying horizon.stellar.lobstr.co, horizon-mainnet.primary-taken-away.invalid skipped for 60 s
  ok   Horizon account read (the USDC issuer) through the second provider  (GA5ZSE...KZVN, sequence 144373126631784461, 395 ms)
  ok   Horizon latest ledger by plain fetch (failoverFetch) through the second provider  (HTTP 200, ledger 65947439, closed 2026-12-11T22:34:31Z, protocol 30, 125 ms)
  ok   app reader lib/swap.ts quoteStrictSend (public) through the second provider  (10 XLM buys 1.2257785 USDC over 1 hop(s), 157 ms)
    log [failover] horizon.stellar.lobstr.co: HTTP 404 from a second provider is not an answer; asking horizon-mainnet.primary-taken-away.invalid
    log [failover] horizon-mainnet.primary-taken-away.invalid: unreachable and no other endpoint is left to try; skipped for 60 s
  ok   an account the second provider does not know, with the primary away: no answer, never "not found" on its word  (Error: fetch failed)
    log [failover] horizon-mainnet.primary-taken-away.invalid: unreachable and no other endpoint is left to try; skipped for 60 s
  ok   an account's history, with the primary away: the read fails and the second provider is not asked  (TypeError: fetch failed)
  ok   the taken-away primaries are cooling down, so the calls after the first went straight to the second provider  (soroban-testnet.primary-taken-away.invalid, horizon-testnet.primary-taken-away.invalid, soroban-mainnet.primary-taken-away.invalid, horizon-mainnet.primary-taken-away.invalid)
  ok   CORS preflight at horizon.stellar.lobstr.co (Horizon) allows a browser's request  (HTTP 204, allow-origin https://example.com, allow-headers x-client-name,x-client-version)
  ok   CORS preflight at soroban-rpc.mainnet.stellar.gateway.fm (RPC) allows a browser's request  (HTTP 200, allow-origin *, allow-headers *)

PASS FAILOVER LIVE TEST 26/26
```

## Worker output

```
============================================================
 LIVE CHECK - the Worker's failover to the second Horizon and RPC, read-only
============================================================
  run at 2026-12-11T22:34:33.974Z

[testnet] Horizon primary horizon-testnet.primary-taken-away.invalid, RPC primary soroban-testnet.primary-taken-away.invalid: both taken away
    behind them: rpc.ankr.com (Horizon), rpc.ankr.com (RPC)
  ok   makeConfig registers the researched second provider behind each taken-away primary
    log [failover] soroban-testnet.primary-taken-away.invalid: unreachable; trying rpc.ankr.com, soroban-testnet.primary-taken-away.invalid skipped for 60 s
  ok   RPC getHealth through the second provider  (status healthy, latestLedger 6200964, 341 ms)
  ok   RPC getNetwork: the second provider serves this network  ("Test SDF Network ; September 2015", 199 ms)
  ok   RPC getLatestLedger through the second provider  (ledger 6200964, protocol 30, 454 ms)
  ok   the watchdog's raw JSON-RPC read (failoverFetch POST getLatestLedger) through the second provider  (HTTP 200, ledger 6200964, 880 ms)
    log [failover] horizon-testnet.primary-taken-away.invalid: unreachable; trying rpc.ankr.com, horizon-testnet.primary-taken-away.invalid skipped for 60 s
  ok   lib/stellar.ts horizon(config): the USDC issuer's account through the second provider  (GBBD47...FLA5, sequence 2920577761306, 202 ms)
  ok   the watchdog's raw Horizon read (failoverFetch GET /ledgers) through the second provider  (HTTP 200, ledger 6200964, closed 2026-12-11T22:34:31Z, 199 ms)
  ok   both taken-away primaries are cooling down  (soroban-testnet.primary-taken-away.invalid, horizon-testnet.primary-taken-away.invalid)
    log [failover] rpc.ankr.com: HTTP 404 from a second provider is not an answer; asking horizon-testnet.primary-taken-away.invalid
    log [failover] horizon-testnet.primary-taken-away.invalid: unreachable and no other endpoint is left to try; skipped for 60 s
  ok   an account the second provider does not know, with the primary away: no answer, never "not found" on its word  (Error: fetch failed)
    log [failover] horizon-testnet.primary-taken-away.invalid: unreachable and no other endpoint is left to try; skipped for 60 s
  ok   the watchdog's scan of an account's operations, with the primary away: the read fails and the second provider is not asked  (TypeError: fetch failed)
  ok   one Worker request's subrequests: six reads cost eight (two primary attempts, then sticky)  (8 subrequests)

[mainnet] Horizon primary horizon-mainnet.primary-taken-away.invalid, RPC primary soroban-mainnet.primary-taken-away.invalid: both taken away
    behind them: horizon.stellar.lobstr.co (Horizon), soroban-rpc.mainnet.stellar.gateway.fm (RPC)
  ok   makeConfig registers the researched second provider behind each taken-away primary
    log [failover] soroban-mainnet.primary-taken-away.invalid: unreachable; trying soroban-rpc.mainnet.stellar.gateway.fm, soroban-mainnet.primary-taken-away.invalid skipped for 60 s
  ok   RPC getHealth through the second provider  (status healthy, latestLedger 65947439, 131 ms)
  ok   RPC getNetwork: the second provider serves this network  ("Public Global Stellar Network ; September 2015", 81 ms)
  ok   RPC getLatestLedger through the second provider  (ledger 65947439, protocol 30, 517 ms)
  ok   the watchdog's raw JSON-RPC read (failoverFetch POST getLatestLedger) through the second provider  (HTTP 200, ledger 65947439, 184 ms)
    log [failover] horizon-mainnet.primary-taken-away.invalid: unreachable; trying horizon.stellar.lobstr.co, horizon-mainnet.primary-taken-away.invalid skipped for 60 s
  ok   lib/stellar.ts horizon(config): the USDC issuer's account through the second provider  (GA5ZSE...KZVN, sequence 144373126631784461, 194 ms)
  ok   the watchdog's raw Horizon read (failoverFetch GET /ledgers) through the second provider  (HTTP 200, ledger 65947439, closed 2026-12-11T22:34:31Z, 100 ms)
  ok   both taken-away primaries are cooling down  (soroban-testnet.primary-taken-away.invalid, horizon-testnet.primary-taken-away.invalid, soroban-mainnet.primary-taken-away.invalid, horizon-mainnet.primary-taken-away.invalid)
    log [failover] horizon.stellar.lobstr.co: HTTP 404 from a second provider is not an answer; asking horizon-mainnet.primary-taken-away.invalid
    log [failover] horizon-mainnet.primary-taken-away.invalid: unreachable and no other endpoint is left to try; skipped for 60 s
  ok   an account the second provider does not know, with the primary away: no answer, never "not found" on its word  (Error: fetch failed)
    log [failover] horizon-mainnet.primary-taken-away.invalid: unreachable and no other endpoint is left to try; skipped for 60 s
  ok   the watchdog's scan of an account's operations, with the primary away: the read fails and the second provider is not asked  (TypeError: fetch failed)
  ok   one Worker request's subrequests: six reads cost eight (two primary attempts, then sticky)  (8 subrequests)

PASS LIVE FAILOVER CHECK 22/22
```
