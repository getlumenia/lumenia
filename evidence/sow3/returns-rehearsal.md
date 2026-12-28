# Unclaimed links coming back by themselves: the rehearsal on LumenDrop 0.4.0

SOW 3 D2. Recorded on testnet on 2026-12-14, before 0.4.0 could be installed on the shared testnet
escrow (it was, on 2026-12-18 at 22:42:45 UTC, after its seven-day notice).

## What was run, and what it is not

The wasm is the one proposed on the shared testnet escrow on 2026-12-11 and installed there on 2026-12-18 (`29828751e4a31fd8f6cd7c3d88ea48e4e26fc3e065e9179e47a4476552c89b06`),
installed on two private testnet escrows whose owner is a throwaway key:

| | Contract | Deployed in |
|---|---|---|
| Escrow A, behind a sponsor and a web app | `CCCQBAPJV5ZPPEEP6GUHKRYHG6XCIOTYDWBMQOV3HK5LR57BGJSJTVFJ` | `e1c06d88b4e18c52e3035730da6a52ad41ae95c4f2f680361a0eaadb66450ae0` |
| Escrow B, called directly | `CAWRX5XI3LINDKJJB7HEW4DLPVR4O3XUW6SP2YQIKP2VZHMXW37AUUAG` | `4f85c45f01afbabb59b58cb86b0ce4fc6bb4bfd23d7b89e3ec1fff0a6f353c17` |

Escrow A was served by this branch's sponsor Worker, run locally (`wrangler dev`) with a sponsor
account, three channel accounts and a store of its own, and by a production build of this branch's
web app, also local. The ledger, the USDC (Circle's testnet issuer) and every transaction below are
the public testnet's.

Three things differ from what a person will meet:

- the links lived about two and a half minutes instead of seven days. The escrow takes any expiry up
  to a week ahead and the app always asks for the full week, so the browser's clock was set back for
  the one moment the expiry is computed;
- the escrows are private ones with a single-key owner, not the shared testnet escrow or mainnet's;
- the sponsor's sweep was started by hand, with the scheduled minute it answers to.

Nothing here says that mainnet returns links. It does since 0.4.0 was installed there on 2026-12-27
([returns-mainnet.md](returns-mainnet.md)).

## 1. Three scenarios in a browser

`apps/web/e2e/return-home.spec.ts`, 3 of 3 passed (11.2 minutes). Nothing is stubbed. The sender is a
person who claimed a practice link a moment before. The first scenario was then run once more and
recorded, from sending to "Came back": [returns-rehearsal.mp4](returns-rehearsal.mp4), 69 seconds,
with the wait cut and said so (link `c4952d9db4e283c22d078a23e25507010bf5e3abe5f08fc86e9eb692471ccc46`,
returned 45 s after its expiry in `4b0aca818482d2e1f8adca92ec793ff3dba5e18eb1cc9af8893248eb5ed6c6b4`).

| | One person, phone off, the sweep sends it | One person, no sweep, the sender's app asks when it opens | A group link of 3 shares, one taken |
|---|---|---|---|
| Link | `4e3f781c26366fd35010bd51e9dffb3726d26541df8f61effdbf2a7d57291152` | `21c9746c516c794e6b64b97c938087519c7aff94c71dcec1139b8a690f09fe3c` | `d6d688e971d41015e99ab05d5880c12ecebb06ee5775cdceed33a249af9d1e9f` |
| Made | 07:44:37 UTC, `db24b419db8182ce79d59f2ae6158ee79b6e44eb90e7b470deeb3398e0722354` | 07:48:22 UTC, `23807bc342a30632dac42b6e73aeb9e649d29918f199616c434d0c540ca10628` | 07:52:07 UTC, `622fb9840871ea71b7d7f57598249f26807d5d64f08a46c1194baa61f08be6e3` |
| Claimed in time | nobody | nobody | one share of $0.10, 07:52:17 UTC, `5412e4a6a04dd44ee7cee2871ee1c404899c5e30888ef8b343336955be2c717c` |
| Expired | 07:47:04 UTC | 07:50:49 UTC | 07:54:34 UTC |
| Returned | 07:47:52 UTC, 48 s later | 07:51:37 UTC, 48 s later | 07:55:22 UTC, 48 s later |
| The return | `ae90412608dc6314bbb6e984c01704a7e19de2d68b95bba85b8f590f24be6738` | `8a0e860e0f41f5635a9858c95987ca473065d7b7d06f060fc3c1f95b9db1703c` | `fa17fdce366dfbbdd8d1017874fa126058bf9dfb9f55a78334b2a87995302a1d` |
| Paid back to the sender | $0.30 of $0.30 | $0.30 of $0.30 | $0.20 of $0.30 |
| Fee | 8,708 stroops, the sponsor's | 8,708 stroops, the sponsor's | 8,764 stroops, the sponsor's |
| Signatures | 2: the sponsor's and its channel account's | the same | the same |

The 48 seconds are the rehearsal's, not the product's: the sponsor leaves a link alone for 30 seconds
after its expiry and the spec waits a few more. A deployed Worker sweeps every fifteen minutes (four
times a day that slot goes to the state-expiry keeper) and sends at most two links home per run. A link
normally comes back within a quarter of an hour of its expiry, half an hour next to a keeper run;
later when many expire together, sooner when its sender opens the app.

What the screens said, checked by the spec and looked at one by one:

- before the expiry, on the ready card and on the link's page: "If nobody claims it by Mon, Dec 14,
  10:47 AM, it comes back to you by itself, and nobody has to sign anything.";
- to somebody who opens the link too late: "This link has expired. This one can't be claimed any more.
  The money is going back to the sender by itself.", with no claim button;
- on the sender's home screen afterwards: the balance whole again and a row "Came back +$0.30" that
  leads to the link's page: "Nobody claimed it in time, so it came back to you on Mon, Dec 14,
  10:47 AM. Nothing more to do.", with the transaction;
- the same in Activity and in Notifications, and never as "Received". In the second scenario the home
  screen that was already open changed by itself.

**Each return read back from the ledger.** `pnpm -C apps/sponsor return-proof` reads one link's life
(the escrow's record, its events, the transaction on Horizon) and checks nine things: the transaction
succeeded; it makes one call, the return function of this escrow for this link; it closed after the
stored expiry; one payment, from the escrow to the stored sender; the whole amount, or for a group
link the pot less the shares claimed; every signature is the fee payer's or the source account's; none
is the sender's; no authorization is attached; the escrow's own event says the same. All nine hold for
the three returns above. Anybody can run it again (the RPC forgets events after about a week; from then
on add the two transactions from the table, `--deposit` and `--tx`):

```
pnpm -C apps/sponsor return-proof --network testnet --contract CCCQBAPJV5ZPPEEP6GUHKRYHG6XCIOTYDWBMQOV3HK5LR57BGJSJTVFJ --link 4e3f781c26366fd35010bd51e9dffb3726d26541df8f61effdbf2a7d57291152
```

## 2. The contract alone

Escrow B, called directly by three throwaway accounts: no sponsor and no app in between. 26 of 26
checks passed (07:50 to 07:55 UTC). A refusal is the network's answer to a simulation of the call, so
it has an error number and no transaction.

| What was tried | Answer |
|---|---|
| Send a link back before its expiry | refused, NotExpired (#4) |
| Claim it after its expiry, with the right key | refused, Expired (#9) |
| A stranger, with no USDC trustline and no part in the link, sends it back | `cf16a037c68a8dfb589f47283eb6da413d2caec891c5ce211bbd68f436c5f09e`; the sender holds what they held before |
| Send it back a second time; take it back as the sender | both refused, AlreadyClaimed (#3) |
| A group link of three $0.10 shares, one taken, sent back before its expiry | refused, NotExpired (#4) |
| Take a share after the expiry | refused, Expired (#9) |
| A stranger sends the rest back | `a167756433284356242e9915984f873b0fc1f65750625d71cb8e691c47519c55`; the sender is short exactly the share that was taken |
| Send the rest back a second time | refused, DropEmpty (#7) |
| A new link while the owner has paused the escrow (`865b0b3012e42a6f3d96734a8730bab41d7e98d8e89781d6fc4e3bdc5883ef97`) | refused, EnforcedPause (#1000) |
| An expired link sent back while it is paused | `37a13a0c7cc16bccd577d2c5c044125e8aa7703ba6808ef0916531feff12a594`: the pause stops new links, never an exit |
| The owner sets limits of $0.20 a link and $0.30 in all (`5260a76df7c00ddb946e973e4877a17b4484884a7c628825a52f57591dff2cf6`), then anybody reads them with `limits()` | the same two values |
| A link one unit over the limit for one link | refused, OverLinkLimit (#17) |
| A link that takes the escrow one unit over its total | refused, OverEscrowLimit (#18) |
| Raise a limit at once | refused, LimitRaiseNeedsDelay (#19) |
| An expired link sent back with the limits in force | `9c969f00d52903d36915f5a55d865f45902dc6b35044229e76ffeaeb45628bf2` |

## 3. The sponsor halted, a stranger, and links from before the index

Escrow A again, 11 of 11 checks (07:59 to 08:05 UTC).

- **The kill switch.** With the sponsor halted an expired link stayed where it was: the sweep sent
  nothing and the app's ask was turned away. After the halt was lifted the next sweep sent it home
  (`aa810c0117a74a7b4d1851b388e2585e44772e10ccee8a9d13a8f1fd2bc8363c`).
- **Nobody needs the sponsor for it.** While the sponsor was still halted a stranger sent another
  expired link back with their own fee (`237c213e52d8d5c0010252a5c8720373b9defcc16084053c824ef9fd45e1d36c`).
  Asked about that link later, the sponsor claims nothing: it has no transaction of its own for it.
- **Links made before the sponsor kept a list.** One link was taken off the list, as if it had been
  made before there was one. `return-backfill` found it in the sponsor's history (a dry run wrote
  nothing), `--apply` listed it at the expiry the escrow stores, a second `--apply` changed nothing,
  and the sweep sent it home (`63092b722e948bcc96905899514aed90701791b27b96d9d3b0cede858cb85933`).
- **The watchdog** was run once against this escrow: it recognised the wasm, the owner and the
  returns, and paged for nothing that was not so (the rent of the two-hour-old escrow, which really is
  short, and that no mail is set up on a local Worker).

## 4. What the app says when the escrow refuses a link

The app, pointed at escrow B with the limits above, in a browser. In every case the refusal comes
before anything is signed or sent, and the sponsor was never asked to carry it.

| Tried | The app says |
|---|---|
| $0.30 where one link may hold $0.20 (Send), and 3 shares of $0.10 (Group) | "That's more than one link can hold right now. Your money hasn't moved. Try a smaller amount." |
| $0.15 with $0.20 of the escrow's $0.30 taken | "All open links together can hold only so much, and this one would go over it. Your money hasn't moved. Try a smaller amount, or try again later." |
| $0.10 while the escrow is paused | "New links are paused right now. Your money hasn't moved, and links already out keep working. Please try again later." |

## 5. What the rehearsal found

The contract did what it should in every run. The product around it did not yet, and no offline test
had said so. Every row below but the last is fixed on this branch and held by a test: an offline
suite, the browser spec, or both.

| Found | Now |
|---|---|
| A return that was sent but not seen to land in time was later recorded as "nothing to return", so the sender never got its transaction | The sponsor keeps the hash it sent and, when the escrow reads settled, looks that transaction up (`v2-return.ts`, `return-index.ts`) |
| The time of a return was read as a number; the RPC sends text. The receipt carried the sponsor's own clock, a few seconds off, and the app could no longer tell the return from a payment. The same mistake would have left the burn's time empty in the $1.00 Base proof | One reader for both forms (`tx-time.ts`), and test doubles that answer as the RPC does |
| After a return the sweep made, the sender's app said "Received $0.30", and nothing said the link had come back | The app asks about its links that ended while it was closed and shows them as "Came back", with the transaction, on Home, Activity and Notifications. Where a row could be read two ways it keeps saying "Received" |
| The home screen kept the old balance while the money was on its way back | It reads again as soon as the app learns of a return |
| The app asked only when it was opened, not when the sender came back to a tab left open | It asks then too, still at most every ten minutes |
| Notifications told a sender that an expired link "can still be claimed" | On an escrow that sends links home they say it is on its way back |
| Somebody opening a closed group link was told the rest was the sender's to take back; with a nameless sender, that the money was "going back to Someone" | "What nobody took goes back to the sender by itself" |
| A settled link was explained as "claimed, or you took it back" | "or it came back to you" |
| The escrow's limits had no words: Send said "try again", and Group could print the raw error | The words in section 4, in the app, the extension and the agent tools |
| The extension's card for a new link did not say when the money comes back | It does, and its list of links says the same |
| The public pages say that an unclaimed link does not come back by itself | Changed on 2026-12-28, after the mainnet install (pull request #110) |

## 6. After this rehearsal

- **The shared testnet escrow.** Done on 2026-12-18: the install with two of three keys (22:42:45
  UTC), `governance-proof after`, and the sweep's first returns (`returns-testnet.md`). Done on
  2026-12-19: this spec on getlumenia.com against the deployed Worker on its own schedule, with a
  recording ([returns-testnet.mp4](returns-testnet.mp4)). Two links that waited the full seven days came
  home on 2026-12-21; a third, made on getlumenia.com (`8eb9d28f...`), expired 2026-12-25
  22:52:23 UTC and came home 11 min 11 s after it.
- **Mainnet.** Done: the install of 0.4.0 on 2026-12-27, seven days after its proposal
  ([mainnet-owner.md](mainnet-owner.md)), and three links that nobody opened, home on 2026-12-27
  ([returns-mainnet.md](returns-mainnet.md)).
