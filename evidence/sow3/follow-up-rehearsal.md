# The follow-up branch against testnet, before its deploy

SOW 3. Recorded on 2026-12-14 between 17:57 and 18:13 UTC.

The branch `sow3/open-findings` closes most of the rows the security review had left open
([REMEDIATION_LOG.md](../../security/REMEDIATION_LOG.md)). Its Worker can be deployed only after the
web it belongs to is live (a mailed sign-in link now carries its ticket after the `#`, which only the
new pages read), so the deployed testnet Worker does not run it yet. This is what it did before that.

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
