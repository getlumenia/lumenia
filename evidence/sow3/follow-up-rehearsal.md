# The follow-up branch against testnet, before its deploy and after it

SOW 3. The first part was recorded on 2026-12-14 between 17:57 and 18:13 UTC.

The branch `sow3/open-findings` closes most of the rows the security review had left open
([REMEDIATION_LOG.md](../../security/REMEDIATION_LOG.md)). Its Worker could be deployed only after the
web it belongs to was live (a mailed sign-in link now carries its ticket after the `#`, which only the
new pages read). It was merged on 2026-12-15 at 16:45 UTC (pull request #76, `5972b70`); the testnet Worker
runs it since 16:50, and the mainnet Worker since 19:42 UTC that evening. Everything up to the last section
is what it did before the merge.

## What was run, and what it is not

| | |
|---|---|
| Sponsor | the branch's source at `422ef7e` in `wrangler dev`, with its committed `wrangler.toml`. Changed for the run: the Worker's name and public origin, the sponsor account and its three channel accounts (throwaway testnet keys), a store of its own (`src/cli/fake-kv.ts`, the stand-in the suites use), and the NEAR rail switched off |
| Web | a production build of the same commit (`next build`, `next start`) |
| Ledger | the public testnet: the shared escrow `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3`, Circle's testnet USDC, Base Sepolia |

Not covered here: mail (no mail key on this machine, so emailed codes and the approve and decline links
are tested offline only), the hosted store, Cloudflare's own limits on a Worker, and mainnet.

## In a browser

21 of 21 in 7.7 minutes, nothing stubbed on the money path: `base-landing`, `boot`, `claim`,
`claim-without-home`, `faceid`, `home`, `preview`, `private-variants`, `receive`, `recovery`, `request`
(both kinds), `send`, `spent-link`. Left out: `return-home`, which needs an escrow on 0.4.0.

- A link claimed, then landed on Base Sepolia: $0.30 burned in
  `e9e64ddb8871b02256869e245a47d73fd524e62fc83fade2292f139b79163f3f`, 0.247735 USDC minted in
  `0xe5e1fbade5f9556cce8e7bd4136f76bcb35cfee12adf0216f00509c48738056c`.
- A fresh link claimed by somebody with no account:
  `1261df72144e1670ff88c1edcabadc7fcda1001c2abfbbb70378478a2df1e23e`.

## Over HTTP and from a terminal

| Check | Result |
|---|---|
| `check:live-payout`, against this Worker: money out to an address with a memo, and six ways to misuse the route | 11/11 |
| `check:live-recovery`, against this Worker: a backup is never readable or written without its code | 8/8 |
| `test:integration`, its own service: claim, send onward, a drain refused, a burst refused | 6/6 |
| `test:legacy`: links in a superseded escrow still pay out, nothing new goes in | 9/9 |
| `test:concurrency`: twenty accounts opened at the same moment | 20 of 20, no sequence collision |

## The branch's own rules, seen with real requests

| Row | Rule | Seen |
|---|---|---|
| PK-33 | Demo links nobody opened go back to the practice account | the scheduled run looked at 14, took the 11 old ones back in one transaction (`b3f486c385d33bd476cab7a5420338b7ec85462588acb0707b1ff37fe7a5a677`, ledger 6249587) and left the 3 young ones |
| PK-33 | Ten practice dollars a day for one account | ten paid, the eleventh refused: "this account has taken today's 10 practice dollars; try again tomorrow" |
| P2-30 | No account is ever opened for one of our own channel accounts | refused: "recipient must differ from the sponsor" |
| PK-35 | Another wallet's page can read a name from our federation server | a request from a foreign page gets `Access-Control-Allow-Origin: *` on `/federation`, and only the app's own origin on `/health`, `/handle`, `/handle-of` and `/faucet` |

## The watchdog on this Worker

Its first two runs halted the Worker, as they should: that morning the same three channel accounts had
called the private escrow of the [returns rehearsal](returns-rehearsal.md), a contract that is not on
the sponsor's list. With the halt cleared, the third run was clean: 16.21 USDC in the escrow, exactly
what its events account for, the owner account as pinned, 117 days of rent, no forbidden operation.

## The same again on the last code, with lines that fail (2026-12-15)

Recorded between 14:24 and 15:13 UTC on the code of `1fa1773`. `claim-lost-answer`, `claim` and
`check:live-repeat` ran once more on that of `0c78e62`, and the claims named below are from that second run.
Same set-up as above: the branch's Worker in `wrangler dev` with throwaway testnet keys and a store of its
own, a production build of the web, the public testnet.

Two reviews of the branch had come back to one fault in many places: an answer that is lost. A browser
posts a request again by itself when its connection dies before the answer comes (seen with Chromium 160,
130 to 135 seconds later), and the page gets only the second answer. So these runs stage the line and
nothing else: the test holds the page's POST, hands the very same bytes to the same sponsor itself, and
decides what the page hears. The money is real testnet money.

**In a browser, 25 of 25:** the 21 runs above, and these four.

| Run | What the line did | What the person saw |
|---|---|---|
| `send-once`, first | a payment to a person reached the sponsor, and its answer never came | "We couldn't confirm this one". Left, opened the request again: still that payment, then "on its way". One payment on the ledger |
| `send-once`, second | the page heard a refusal while the first copy was still on its way, and that copy landed | "Your money hasn't moved", and at the next press "Your last $0.20 went through after all, so nothing new was sent". Nothing was posted |
| `base-landing`, second | the answer to a burn towards Base was cut | the page found the burn by what it had signed: `b10d1f0c9471b998cd304affcc73ded83c509153805da6159b079d5ee4fbc255` |
| `claim-lost-answer` | four phones: the repeat's answer alone; a line that died after the claim; one that died before it; the last share of a group link | "It's yours" on all four, with the claim's own transaction: `26d5690a821e9540a431da9880b9ce331acaa3c23fb3350a7e458e80b4a76576`, `ff60f8f00cb0bd8df0c0665a2763fe3a728f9e64d9996bc2c0c052266c059827`, `6190144e42dd66765b0e8db952c8b8690bc258d874ec769ec7c6e48c67057fad`, `749e99f716b4a7e0d94eb9cc045a2ac3ac4ba137835dd774065cb3fe3eaae596` |

`preview` failed once in that list, on a check that names the fields of a counter message: the message has a
new one. The check was corrected (`c7b6f8a`) and passed.

| Check, over HTTP | Result |
|---|---|
| The store's scripts on the hosted testnet store, the one a reservation is made with included (`src/cli/store-scripts.ts`) | 38/38, ten requests at once for each |
| `check:live-payout` | 11/11 |
| `check:live-recovery` | 8/8 |
| `check:live-repeat`: a money link, a payment and a cash-out, each posted three times, the last after its time window had closed | 12/12; each moved once (1.0 before, 0.7 after), and every repeat was answered with the transaction to look up |

Not covered here, as before: a real mailbox, Cloudflare's own limits, and mainnet. That a phone follows
**real** money is held by `test:claimlost` and `test:pilotaccess` alone: nobody claims real money for a test.

## Once more on the code that was merged (2026-12-15)

A third review had changed the code again, so the same runs were made on it, between 16:22 and 16:43 UTC:
the code of `1ba38f7`, to which the merge added documents and one test. Same set-up.

**In a browser, 25 of 25.** Run one after another: started side by side, five of them failed at first, because
the groups shared one sponsor account and the testnet Horizon answered HTTP 504 in those minutes.

| Run | On the ledger |
|---|---|
| `base-landing`, first | $0.30 burned in `2813340c7f73c3d357cce85acb9cc253ddbfbe6dd5eace3a89a051b17d0f04c3`, 0.247808 USDC minted in `0xe9e50d37bab267d3dcd1c3130c6949727fe30778f95e85eb3b5dd0c8c32e1c6c` |
| `base-landing`, its answer lost | the page found the burn: `bbdd6904b585d8e67271e8dad5d0fcb854a4bfc62083ac9294054de5952b9e86` |
| `claim-lost-answer`, four phones | `9756dfadce91ccfe524d2ed92e23ab23e6b8a65a672551b46d6d1dccc58a04b9`, `adf353816488901628b6bb71353b6dbec1aae97971f4111634da17391f33c9ee`, `8b589c71225ee1ee64c9dbc691257a6384c4d6fcac6fe16449cc67402501dcd3`, `6991823ad45ace92b8880ec9aeecaa63d84102180caddcda79364917a4343fb4` |

Over HTTP: `check:live-repeat` 12/12, `check:live-payout` 11/11, `check:live-recovery` 8/8.

## On the deployed Worker (2026-12-15)

Version `d1409c56`, deployed at 16:50:24 UTC from the merge commit, four minutes after the website. Its post-deploy
check passed with the first full watchdog run at 17:00:21 ([deploy-check.md](deploy-check.md)). Now nothing is
local but the browser: the shared sponsor, its hosted store, Cloudflare. (At 19:39:46 UTC the same evening
version `a34fc434` took its place: the same code, and two lines of settings more.)

| Check | Result |
|---|---|
| The live claim regression from GitHub, against getlumenia.com | passed with the new site and the Worker before this one (run 49593603573), and with both new (run 49594543121) |
| `check:live-repeat`: a money link, a payment and a cash-out, each posted three times, the last after its time window had closed | 12/12; each moved once (1.0 before, 0.7 after): `2805b781c7642007185cfdde1115290b51ad85339b45dd3b53e09649f523c8c7`, `20cb2dc08046718cc8c321573227d5355a935c58145c0509c3cb31358fb4050b`, `18405ff0e4774454005518846210c342cae45c893e723d3647cf04f6514205a5` |
| `check:live-payout` | 11/11 |
| `check:live-recovery` | 8/8. Its first run said 7/8: the clock's minute had turned under its last question, and the check was corrected |
| `check:live-failover` | 29/29 |
| `claim-lost-answer`, in a browser: four phones whose answer is lost | told as paid on all four, by the deployed Worker's own memory of the claim: `105a22dcfacfef7dd09b384b3e5bdb78907bd92ec50508650884ac27ea606fb9`, `99c8d38a2519a05b08e59d6368e27d971460b40fdddd8e950be6b489774b7a85`, `31824c65e34f216c084bd46a7e7c24406b0b1d3d44d0d0e9b092f2c7742be2b5`, `dce8586410f40b0865eea5cda109fdd5a2101295a8cb41e87193c6673c35f144` |
| `base-landing`, in a browser | $0.30 burned in `b597cc0ec8c443235fba53c03711a08c34455fe8dc92cbccaf46018e43c2cdaa`, minted in `0xaaada5531ee13d387bdbf230e3435590d9e10451576201658831c24162dbc935`; with its answer lost, found again as `2b952e1f476ef6e761657dd913e51379e7d8caa15d6cb3f5c477be0e7eb0e7b3` |
| `claim-without-home`, `home`, `preview`, `private-variants`, `request` (both kinds), `send`, `send-once` (both) and `spent-link`, in a browser | 10 of 10. The second of `send-once` was started twice: at 17:02 the testnet Horizon gave no answer for six seconds while it opened an account, and the page offered to try again, with the service's own sentence under it. That case now reads as a busy network (`b820dea`) |
| The first sweep of old demo links (PK-33) | 50 links taken back in one transaction at 16:52:33, `625b34aada7838602b046a7a6afb74b091a7aacfd275ba1926d9cd1c4e583afc`; 475 were left, worth 273.50 practice dollars, at most 50 a run |
| The escrow's books over seven days ([escrow-books.md](escrow-books.md)) | 377 movements, each with its event; no link paid more than it held |
| The GitHub heartbeat, started by hand | passed for both Workers (run 49597720748) |

Not covered, still: a real mailbox, and mainnet. The mainnet Worker runs this code since 19:42:07 UTC that
evening (version `550fe84f`). What was read there is its health and one full run of its watchdog
([deploy-check.md](deploy-check.md)), and none of the runs above was made on it.
