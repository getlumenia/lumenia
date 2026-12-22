# Mainnet Worker: what the new code would do on its first run

Read-only, 2026-12-14, the tree of commit `400525c`. Nothing was deployed, signed or written for it. The
mainnet Worker then ran the 2026-10-10 build (`dd9408b4`). It runs the new code since 2026-12-15,
19:42:07 UTC, and the last section says what its first run did.

The new watchdog can halt the sponsor by itself, so the question before the deploy was whether
anything already on the mainnet ledger would make it do so.

| Question | How it was read | Answer |
|---|---|---|
| What does one full watchdog run of this commit raise on mainnet, with the settings `wrangler.toml` commits? | `pnpm -C apps/sponsor watchdog-preflight --network mainnet` | All nine checks complete. It would page nothing and would not halt. |
| Does the sponsor account's history hold an operation the new rule forbids? | Every operation Horizon lists for `GBLBAKFV...YZZ2`, 2026-08-08 to 2026-12-13, judged with the watchdog's own rule (`forbiddenSponsorOp`) | 402 operations, 163 sourced by the sponsor (75 account openings, 82 reserve sponsorships, 5 contract calls, 1 rent extension), **0 forbidden** |
| The same for its channel account (it has 15, see the correction below) | The account's own operations | 1 operation, 0 forbidden |
| Is the owner account the pinned one? | The same run (`escrow-owner`) | Yes: `GBHB3NAY...BUK2`, 2 of 3, as `LUMENDROP_OWNER_PIN` says |
| Does the escrow run the pinned code? | The same run (`escrow-wasm`) | Yes: `38941538...`, LumenDrop 0.2.0 |

What the run cannot see: the Worker's secrets and the store. The mail settings are there, says
`/health` (`alerting.configured`). The fee counter and the parked returns live in the store, the channel
accounts in a secret, and all of them read as empty here; the channel account above was found on the
ledger.

**Correction, 2026-12-15.** This file named one channel account on mainnet, the one it had found. The pool
has 15. An independent review read all of them on the ledger that evening: each exists and holds about
1.1 XLM, and the only operation any of them ever sourced is one claim on the escrow, on 2026-08-30, which
the rule allows.

Repeated on 2026-12-14 at 21:35 UTC with the tree of `2358a45`, the follow-up branch: ten checks now (the
key on Base is new), the same answer. 1.50 USDC in the escrow, 55 days of rent left on its code, nothing to
page, no halt.

And on 2026-12-15 at 17:08 UTC with the merge commit `5972b70`, the code testnet runs since that evening: ten
checks, nothing to page, no halt; 1.50 USDC in the escrow, 54 days of rent left on its code, the owner account
as pinned. Nobody was waiting for a pilot answer. Run it again right before the deploy: the ledger moves, this
file does not.

That was done at 19:41:49 UTC the same day, right before the deploy: ten checks, nothing to page, no halt.

On the day of the deploy there was one thing more to read: who is waiting for an answer. Nobody was, at
19:41:49 UTC either. From this release on an approve or decline link names its network in its signature,
so a link mailed before the deploy opens nothing after it. The people still waiting are listed by

```bash
STELLAR_NETWORK=mainnet pnpm -C apps/sponsor pilot list pending --store .dev.vars
```

and `pilot approve` or `pilot reject`, with the same two settings, answers them. Both Workers read one
store, so the file is the same for either network.

The answer goes out by mail only when the shell also holds `RESEND_API_KEY` and `RESEND_FROM`, and for
an approval `MAX_DROP_USDC=5`, the limit the mail names. Have them there the first time: an approval
whose mail did not go can be sent again with `pilot notify`, but a second decline mails nobody.

## The deploy, and what the first run did (2026-12-15)

Version `550fe84f`, from commit `46afaf4`, was deployed at 19:42:07 UTC. Its code is that of `5972b70`, which
the reading of 17:08 was made with; the commit adds two lines of settings, which take older versions off the
network. The first full watchdog run on it, at 19:45:17 UTC, did what the readings had said: it paged nothing
and did not halt the sponsor. The check after the deploy passed ([deploy-check.md](deploy-check.md)).

A payment is not shown here. The ten-cent link that has to go through this Worker has a row of its own in
the [index](README.md).
