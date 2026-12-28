# One cancelled request stopped a whole copy of the Worker (2026-12-14)

Found while testing the web app against the live testnet Worker, fixed and redeployed on testnet the
same morning. The mainnet Worker carried the same fault from its deploy of 2026-10-08 on, and got the fix
with the deploy of 2026-12-15 at 19:42:07 UTC. In the remediation log this is PK-21.

A second fault of the same family was found and fixed later that morning: what the visitor who leaves
had asked for was left half done (PK-27). It has its own section at the end.

## What a visitor saw

Every request to `https://lumenia-sponsor.avakit.workers.dev` from one location answered HTTP 400,
`/health` included, with this text:

> This promise was created by a request that has since ended, so it can never settle.

Making a link, claiming one and adding practice money all failed there. It began at about 04:35 UTC,
in the middle of a browser test run: two specs had just made and claimed a link through the same
Worker, the test browser closed, and the next spec's first request was refused. The test's own closing
browser is the likely trigger; a visitor who closes the tab does the same. `/health` failed four times
out of four at 04:36 and 04:37 UTC, and three out of three at 04:54 UTC, just before the redeploy, so it
lasted at least 19 minutes and would have gone on until Cloudflare recycled that copy. The GitHub-run
checks stayed green, because Cloudflare serves them from other copies of the Worker.

No money was at risk: the Worker refused, it signed and sent nothing. Money in links stayed in the
escrow, and the contract's own exits do not need the Worker.

## Why

A Worker runs as many copies (isolates), and one copy serves many requests. A promise belongs to the
request that created it. When that request ends early, because the visitor closed the tab, whatever it
was waiting for stops, and the promise never settles. Awaiting it from another request throws.

The kill switch is read on every request. To keep a burst of visitors from costing a burst of store
reads, its read in flight was shared: the first request started it, the others awaited the same
promise. If the first visitor left during those few milliseconds, the dead promise stayed behind and
every later request of that copy awaited it, until Cloudflare recycled the copy.

The sharing came in with `227db3f` (2026-10-08). The mainnet Worker had it from its deploy of that day on,
and in `c961c69` (deployed 2026-10-10) as well. The same commit shared the KMS bootstrap (`lib/service.ts`; no Worker
signs with KMS yet) and the readings behind `/health` the same way. Later code repeated it in the signer
probe, the Base mint's availability, and the caches behind `/near/health` and the name lookups, which only
the testnet Worker ran then. The caches drop a dead promise after five to ten seconds. The kill switch, the
KMS bootstrap and the signer probe never did.

Node has no such rule. Every offline suite runs in Node, so none of them could show it.

## The fix (`58850ad` to `6b4cd48`)

- `apps/sponsor/src/lib/shared-read.ts`: between requests the Worker keeps answers, never promises. A
  read in flight may be joined and is never needed: when its request is gone, the first request to
  notice reads again and the others join that one. A burst on a stale answer still costs one read.
- All seven places use it.
- `test:shared-read` (23 checks, Node) holds the helper to that, and its last section reads the
  Worker's source with the TypeScript checker: no module variable and no class field outside
  `shared-read.ts` may hold a promise.
- `test:cancelled-request` (20 checks then, 30 since the second fault) runs the Worker itself in a
  pinned `workerd`, Cloudflare's own runtime, with a stand-in for the edge that cancels a request in the
  middle of a read. Both run in CI.

## Where it stands

| Network | State |
|---|---|
| Testnet | Fixed. Version `06a5727e`, deployed 2026-12-14 04:54:35 UTC from the tree of `6b4cd48` (`/health` named it `bb9c132`); `/health` answered 200 four times out of four right after, and the checks are in [deploy-check.md](deploy-check.md). |
| Mainnet | **Fixed on 2026-12-15 at 19:42:07 UTC**, a day and a half after testnet: version `550fe84f`, from commit `46afaf4`. `/health` answered and the first full watchdog run followed at 19:45:17 ([deploy-check.md](deploy-check.md)). What shows that the fix holds is the test below and the testnet Worker; mainnet runs the same code. Until then the running version (`dd9408b4`) shared the kill switch's read. `/health` answered 200 when it was checked on the morning of 2026-12-14, but a visitor who left at the wrong moment could stop a copy of it at any time, until the copy was recycled. |

**A limit that stays:** the outside checks ask from one place. A fault in one copy of the Worker shows
only to the visitors Cloudflare routes to that copy, so a green heartbeat is not proof that every
visitor is served.

## The same test on the old and on the new code

Both runs: `workerd 1.20261208.1` on the same machine, 2026-12-14. The first uses the sources of
`5043819` with the new test file added.

Before (`5043819`):

```
workerd 1.20261208.1 (WORKERD_BIN), the Worker is 1971 KB

[0] the trap is real in this runtime: a Worker that shares a promise the old way
  ✔ its visitor left
  ✔ and the next visitor gets the runtime's refusal  (500 This promise was created by a request that has since ended, so it can never settle. With t)

[1] /health: the visitor who started the store reads leaves
  ✔ a first look works and reads the store  (6 store requests)
  ✔ the visitor left
  ✗ the next /health is answered  (400 {"error":"This promise was created by a request that has since ended, so it can never sett)
  ✗ and so is the next claim  (400 {"error":"This promise was created by a request that has since ended, so it can never sett)
  ✔ and a name lookup  (404 {"available":true})

[2] a claim: the visitor leaves while the kill switch is being read
  ✔ the visitor left
  ✗ the next claims are judged on their own  (400 {"error":"This promise was created by a request that has since ended, so it can never sett | 400 {"error":"This promise was created by a request that has since ended, so it can never sett | 400 {"error":"This promise was created by a request that has since ended, so it can never sett)
  ✗ /health too

[3] others are already waiting for that read when its visitor leaves
  ✔ twelve more claims wait for the same read  (1 store requests)
  ✔ the visitor left

the suite could not run to its end: Error: waited 15 s for: a read to replace it
    at World.until (apps/sponsor/src/test-cancelled-request.ts:119:40)
    at async <anonymous> (apps/sponsor/src/test-cancelled-request.ts:367:5)

❌ CANCELLED REQUEST SELF-TEST 8/13
exit 1
```

After (`6b4cd48`):

```
workerd 1.20261208.1 (WORKERD_BIN), the Worker is 1945 KB

[0] the trap is real in this runtime: a Worker that shares a promise the old way
  ✔ its visitor left
  ✔ and the next visitor gets the runtime's refusal  (500 This promise was created by a request that has since ended, so it can never settle. With t)

[1] /health: the visitor who started the store reads leaves
  ✔ a first look works and reads the store  (6 store requests)
  ✔ the visitor left
  ✔ the next /health is answered  (200 {"ok":true,"service":"lumenia-sponsor","network":"testnet","sponsorPublicKey":"GD2OHHQEX7C)
  ✔ and so is the next claim  (400 {"error":"method, linkHex, payout and sigHex are required"})
  ✔ and a name lookup  (404 {"available":true})

[2] a claim: the visitor leaves while the kill switch is being read
  ✔ the visitor left
  ✔ the next claims are judged on their own  (400 {"error":"method, linkHex, payout and sigHex are required"} | 400 {"error":"method, linkHex, payout and sigHex are required"} | 400 {"error":"xdr, recipientPublicKey and balanceId are required"})
  ✔ /health too

[3] others are already waiting for that read when its visitor leaves
  ✔ twelve more claims wait for the same read  (1 store requests)
  ✔ the visitor left
  ✔ exactly one of them reads again  (2 store requests)
  ✔ and all twelve are answered  (12 of 12, 5 ms after the store answered)

[4] a burst on a cold isolate still costs one refresh
  ✔ 40 looks at /health make the store requests of one  (6 store requests, one look makes 6)

[5] KMS signing: the first visitor of a fresh isolate leaves before KMS answers
  ✔ others wait for the same GetPublicKey  (1 KMS requests)
  ✔ the visitor left
  ✔ the isolate starts all the same, with the KMS key  ({"kind":"kms","publicKey":"GBPEZBYMBNDLTXJAQEG3DNY6ZEWJL6LVIISGMK3SQNIRFB5EUGQRICSQ","available":true})
  ✔ and the claims that waited are judged  (400 {"error":"method, linkHex, payout and sigHex are required"} | 400 {"error":"method, linkHex, payout and sigHex are required"})
  ✔ on two GetPublicKey calls in all  (2)

✅ CANCELLED REQUEST SELF-TEST 20/20
exit 0
```

And the source scan of `test:shared-read` on the sources of `5043819`:

```
[5] the rule: nothing else in the Worker keeps a promise between requests
  ✔ the scan covers the Worker and its libraries  (52 files, 525 variables and fields)
  ✗ no module variable and no class field holds a promise  (lib/signer-health.ts:45 SignerProbe.inFlight; lib/service.ts:49 cached; lib/service.ts:51 pending; lib/kill-switch.ts:54 inflight; lib/cctp-base-mint.ts:1477 availabilityCache; worker.ts:346 healthCache; worker.ts:417 nearHealthCache; worker.ts:463 lookupCache)
  ✔ the four shapes of the old bug are what it finds, and only they  (pending,inflight,cache,Probe.inFlight)

❌ SHARED READ SELF-TEST 22/23
```

## The second fault, found later the same morning: the visitor's own work

The fix above protects the requests after the one that was cancelled. It does nothing for the cancelled
one. Cloudflare stops the work of a request whose connection drops, unless that work was handed to
`ctx.waitUntil`, which carries it on for up to 30 seconds
([the platform's documentation](https://developers.cloudflare.com/workers/runtime-apis/context/)). The
Worker handed over two small pieces, and nothing else.

**What that did to a sender.** Making a link takes the Worker about four seconds: it checks the signed
deposit, sends it, waits for the ledger and then writes the link on its return list. A sender who closed
the app two seconds in had a funded link, because the transaction was already out, and no row on the
list. Once LumenDrop 0.4.0 runs, such a link would not have come home by itself. The money was never
out of reach: the link worked, the sender could take it back, and anybody may call the contract's
return.

**What it did to a recipient on Base.** A claim screen closed a quarter of a second into its poll left
an attested burn unminted until the Worker's own 15-minute run.

**The fix (`4167f2d` to `9476cda`)** is two rules:

- every request's whole work is handed to `waitUntil` at the door of the Worker, so a visitor who leaves
  no longer stops it;
- what has to hold even past those 30 seconds is written down when a transaction is sent, not when it is
  seen to land: the link on the return list, a plain burn on the mint list. A row for a deposit that never
  landed is dropped the first time the sweep looks at it.

`test:cancelled-request` (30 checks) cuts the connection in the real Workers runtime while a deposit is
being sent, while the ledger is awaited, and while the kill switch or the KMS is being read. Without the
first rule six of its checks fail; without the second, two of them and five of `test:soroban-relay`.

**The same test on the live testnet Worker, before and after.** `spike15`
(`apps/sponsor/src/spike15-closed-app-deposit.ts`) puts 0.1 practice USDC into the shared testnet escrow
through `/v2-deposit`, drops the connection, and asks the escrow and the Worker what became of it:

| | Before | After | After |
|---|---|---|---|
| Worker, and the commit behind it | `48a45609`, `be31f84` | `bf59be91`, `9476cda` | `bf59be91`, `9476cda` |
| Connection dropped | 2,006 ms after the request | 2,006 ms | 708 ms |
| The Worker's request | cancelled, stopped after 1,983 ms | cancelled, worked on for 4,411 ms | cancelled, worked on for 4,267 ms |
| Link | `092c1adaff191f0c9b67157dba6a9fd80c2d919d5c41331c0f4bb74ca8743f0d` | `4904c59e7706d885f9792710007202aaad61ee00c7240e64697cf22d34b6952c` | `8c57b392fd8ac5bd90dc87ffaaead993bd62eb05ab6193baf44259dfff7d0173` |
| In the escrow | yes, 0.1 USDC | yes | yes |
| Asked about its return | `404 {"status":"not-listed",...}` | `200 {"status":"waiting",...}` | `200 {"status":"waiting",...}` |
| Links on the return list | 44 before, 44 after | 44, then 45 | 45, then 46 |

The first three were made with a scratch copy of the script. The one in the repository was run at 10:10
UTC on the same version, dropped after 707 ms: link
`a471e80a721971613482d7cbf93aa32d4f3afdc123151ca558664e92c8b68d5c` is on the list, with the expiry the
escrow stores.

The Base half of the same test, both sides of the fix, is run 6 of
[cctp-outbound-testnet.md](cctp-outbound-testnet.md).

| Network | State of the second fault |
|---|---|
| Testnet | Fixed. Version `bf59be91`, deployed 2026-12-14 09:51:54 UTC from the tree of `9476cda`. The first of the three links above was not on the list that day. `return-backfill --apply`, run after the 0.4.0 install of 2026-12-18, listed the open links that were missing from it, and this one went home that evening at 22:48:35 UTC ([returns-testnet.md](returns-testnet.md)). |
| Mainnet | **Fixed on 2026-12-15 at 19:42:07 UTC**, with the same deploy (version `550fe84f`): the work of a visitor who leaves goes on, and a link is listed when its deposit is sent. The version before it kept no return list at all. The escrow there ran LumenDrop 0.2.0 that day and ran 0.3.0 from 2026-12-19; neither returned links. Since 2026-12-27 it runs 0.4.0, which does: the three links that were still open were listed with the backfill and went home on 2026-12-27 ([returns-mainnet.md](returns-mainnet.md)). |
