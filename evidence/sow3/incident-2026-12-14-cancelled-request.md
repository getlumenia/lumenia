# One cancelled request stopped a whole copy of the Worker (2026-12-14)

Found while testing the web app against the live testnet Worker, fixed and redeployed on testnet the
same morning. The mainnet Worker has carried the same fault since its 2026-10-10 deploy and gets the
fix with its next deploy, which is the owner's step. In the remediation log this is PK-21.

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

The sharing came in with `227db3f` (2026-10-08), which is also in the mainnet Worker (`c961c69`,
deployed 2026-10-10). The same commit shared the KMS bootstrap (`lib/service.ts`; no Worker signs with
KMS yet) and the readings behind `/health` the same way. Later code repeated it in the signer probe, the
Base mint's availability, and the caches behind `/near/health` and the name lookups, which only the
testnet Worker runs. The caches drop a dead promise after five to ten seconds. The kill switch, the KMS
bootstrap and the signer probe never did.

Node has no such rule. Every offline suite runs in Node, so none of them could show it.

## The fix (`bb9c132`)

- `apps/sponsor/src/lib/shared-read.ts`: between requests the Worker keeps answers, never promises. A
  read in flight may be joined and is never needed: when its request is gone, the first request to
  notice reads again and the others join that one. A burst on a stale answer still costs one read.
- All seven places use it.
- `test:shared-read` (23 checks, Node) holds the helper to that, and its last section reads the
  Worker's source with the TypeScript checker: no module variable and no class field outside
  `shared-read.ts` may hold a promise.
- `test:cancelled-request` (20 checks) runs the Worker itself in a pinned `workerd`, Cloudflare's own
  runtime, with a stand-in for the edge that cancels a request in the middle of a read. Both run in CI.

## Where it stands

| Network | State |
|---|---|
| Testnet | Fixed. Version `06a5727e`, deployed 2026-12-14 04:54:35 UTC from commit `bb9c132`; `/health` answered 200 four times out of four right after, and the checks are in [deploy-check.md](deploy-check.md). |
| Mainnet | **Open.** The running version still shares the kill switch's read. `/health` answered 200 when it was checked that morning; a visitor who leaves at the wrong moment can stop a copy of it at any time, until the copy is recycled. The fix goes live with the next mainnet deploy. |

**A limit that stays:** the outside checks ask from one place. A fault in one copy of the Worker shows
only to the visitors Cloudflare routes to that copy, so a green heartbeat is not proof that every
visitor is served.

## The same test on the old and on the new code

Both runs: `workerd 1.20261208.1` on the same machine, 2026-12-14. The first uses the sources of
`186a9fc` with the new test file added.

Before (`186a9fc`):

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

After (`bb9c132`):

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

And the source scan of `test:shared-read` on the sources of `186a9fc`:

```
[5] the rule: nothing else in the Worker keeps a promise between requests
  ✔ the scan covers the Worker and its libraries  (52 files, 525 variables and fields)
  ✗ no module variable and no class field holds a promise  (lib/signer-health.ts:45 SignerProbe.inFlight; lib/service.ts:49 cached; lib/service.ts:51 pending; lib/kill-switch.ts:54 inflight; lib/cctp-base-mint.ts:1477 availabilityCache; worker.ts:346 healthCache; worker.ts:417 nearHealthCache; worker.ts:463 lookupCache)
  ✔ the four shapes of the old bug are what it finds, and only they  (pending,inflight,cache,Probe.inFlight)

❌ SHARED READ SELF-TEST 22/23
```
