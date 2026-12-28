# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project aims to follow [Semantic Versioning](https://semver.org/).

> **Where it runs.** Most of the product runs on the Stellar **test network**, where
> balances are free test USDC. Since 2026-07-26 a hand-approved, capped **mainnet pilot**
> has moved real Circle USDC ($5 a link, up to $25 a day from one sender and $50 a day
> across the pilot); see [SECURITY.md](SECURITY.md). The tagged releases below (0.1.0 to
> 0.2.1) were testnet only. Amounts and metrics reflect testing and a small pilot, not
> economic volume.

## [Unreleased]

Everything since 0.2.1. The product has no tag since; the escrow contract has its own, and on 2026-12-14
`lumen-drop-v0.3.0` and `lumen-drop-v0.4.0` were tagged and released. The Instawards follow-on (SOW 2,
2026-09-17 to 2026-10-16) is grouped by deliverable and dated, newest first. Its evidence,
metric by metric, is in [EVIDENCE.md](EVIDENCE.md). SOW 3 (sprint 2026-12-01 to 2026-12-30) is
grouped the same way; what is proven and what is still owed, row by row, is in
[evidence/sow3/README.md](evidence/sow3/README.md).

### SOW 3: the mainnet steps (2026-12-19 to 2026-12-27)

What the older entries below call the owner's and still owed. Each line has its record in
[evidence/sow3/README.md](evidence/sow3/README.md).

- **2026-12-19, the mainnet escrow runs LumenDrop 0.3.0** (23:49:15 UTC, two of the owner's three keys, the
  released and attested file). From here every change of its code waits seven days in public. 0.4.0 was
  proposed at 23:52:30 UTC and can be installed from 2026-12-26 23:52:30 UTC; until then a link nobody
  claims on mainnet still waits for its sender, and the contract holds no limits there.
- **2026-12-20, the testnet sponsor signs with AWS KMS** (00:49:22 UTC). With the key disabled for 86 seconds
  every signing request was refused with a 503 and nothing was sent. The second watcher can page, the
  mainnet canary runs twice a day, and the mainnet halt was timed.
- **2026-12-21, $1.00 of our own money landed on Base,** sent by one command and not from a link (burned on
  Stellar at 17:34:25 UTC, minted on Base 8 seconds later, 0.947405 USDC received after Circle's fee). The route was open for the project's payer
  account alone and is closed again.
- **2026-12-22, the mainnet sponsor signs with AWS KMS** (`/health` from 21:02:52 UTC; the first fee bumps
  the KMS key signed landed at 21:24). Both Workers then gave up the old key: testnet at 20:47:23 UTC,
  mainnet at 21:25:24. Each sponsor account still lists its old key as the way back, for
  one week at least. During
  the mainnet cutover an AWS access key was seen in a screenshot; it was replaced and deleted the same
  hour, and the runbook's step was changed.
- **2026-12-22, the install of 0.4.0 was rehearsed on the live state,** with the released file and the
  proposal that waited there: refused one second early, installed at its notice, nothing a sender is owed
  changed, the first limits in force, and the three links open since 2026-07-26 sent home
  ([contracts/lumen-drop/rehearsal/README.md](contracts/lumen-drop/rehearsal/README.md)). That evening the
  owner's one command ran from start to end on testnet, with real transactions
  ([evidence/sow3/install-night-rehearsal.md](evidence/sow3/install-night-rehearsal.md)).
- **2026-12-27, the mainnet escrow runs LumenDrop 0.4.0** (18:26:33 UTC, two of the owner's
  three keys, the released and attested file, seven days after its proposal). From here a link nobody claims
  goes back to its sender with nobody signing: our service asks every 15 minutes, and anybody else may ask.
  The contract holds limits of its own there since 2026-12-27 18:27:23 UTC, 5 USDC for one
  link and 50 USDC in the whole escrow, and refuses a link above them. The website, the README and the
  security policy say so since the merge of pull request #110.
- **2026-12-27, the first real links came home by themselves,** three of 0.50 USDC that nobody had claimed
  ([evidence/sow3/returns-mainnet.md](evidence/sow3/returns-mainnet.md)).
- **The mainnet canary's first seven days, 2026-12-20 to 2026-12-26:** 13 of 14 scheduled runs passed. What
  became of the one that failed on 2026-12-24 is in
  [evidence/sow3/canary-mainnet.md](evidence/sow3/canary-mainnet.md).

#### Changed

- **`ops/mainnet-owner.sh next` goes on after the install:** it sets the escrow's first limits (5 USDC for
  one link, 50 USDC in the whole escrow), writes down what the escrow says they are and that it refuses a
  link one unit over, and puts the links that are older than the sponsor's list on it. Started in the last quarter of an hour before a notice ends, it waits.
- **`ops/mainnet-owner.sh next` holds on a bad night:** the wait counts down and keeps the computer awake, keys
  pressed too early answer nothing, a lost or late answer of the network is asked for again, a transaction that
  landed without the script hearing of it gets its line in the record, and a kept pair of signatures is sent as it
  is. What a run saw land it does not ask about again, so a node that is a ledger behind cannot have the same thing
  signed a second time. The steps for the browser say where to look and what the page must show.
- **That command waits by the clock** and keeps the Mac awake. It used to sleep for the whole time that was
  left, and a Mac that sleeps stops that count. Its record now names the ledger of each refusal, and it says
  at the end which mails to expect.
- **`watchdog-preflight` ends with yes or NO.** It used to say that a deploy would not halt the sponsor when
  it had not been able to read the ledger, and when the checkout still held the old pin.
- **`deploy-check` looks at the pin of the deployed commit** and asks again when one answer is lost.
- **`/safety` reads the most one link may hold, and the most one sender may put into links in a day,** from
  the service's `/health`, which reports both now, testnet's since 2026-12-23 and mainnet's since 2026-12-25.
  Before that the page said mainnet's two as text.
- **`/safety` no longer denies a number it shows.** The exact values under "Today's caps and usage" ended with
  a fixed line that `/health` does not report the per-link cap, also where the page had just read it from there.
  Under the day's total it now says that our own one-cent test links count too.
- **`/safety` names the key service, two more limits and one more incident:** AWS KMS holds the fee
  service's key; the service pays at most 2 XLM for one new link or one claim; a second machine can alert since
  2026-12-20; and the access key above is on the list of incidents.
- **The upgrade rehearsal starts from what the network has today,** the waiting proposal included, takes
  the file that was proposed (`WASM=`), and goes on through the first limits and a new link within them.

#### Added

- **What the ledger says about every transaction the evidence names,** saved next to it with
  `ops/save-transactions.py`, and both Workers' `/health` of 2026-12-22 as JSON
  ([evidence/sow3/README.md](evidence/sow3/README.md)).

#### Fixed

- **Links carried by an earlier sponsor account are found.** `return-backfill`, `return-proof` and the
  escrow snapshot read only the history of today's account. Mainnet's first one was replaced on
  2026-08-08, and three links it carried were still open then (they went home on 2026-12-27);
  the sweep would never have heard of them
  (`security/REMEDIATION_LOG.md`, PK-85).
- **`return-proof` recognises a signature made with a key that was added to an account,** as AWS KMS signs
  for both sponsors. It had called such returns failed (PK-86). Two testnet links that waited the full
  seven days and came home on 2026-12-21 are recorded with it
  ([evidence/sow3/returns-testnet.md](evidence/sow3/returns-testnet.md)).
- **A link opened seconds after it was made is no longer refused.** One of the public network's servers can be
  a ledger behind, and to it such a link does not exist yet. The claim screen and the service now look again
  for up to six seconds, and if the link still does not show, the answer is that the network is busy and that
  one can try again. The mainnet canary's first failed run, on 2026-12-24, showed it. The website and the
  mainnet service have the fix since 2026-12-25, the testnet service since the evening before
  (`security/REMEDIATION_LOG.md`, PK-89).

### An account built to look like one you know (2026-12-20)

Pull request #97. Measured on mainnet on 2026-12-20: ten seconds after each of our own transfers, a
stranger sent 0.0001 XLM from an address with the same first four and last four characters as the
other side of the transfer. Such a copy waits in an account's history for someone to copy it, and a
request link can name one.

#### Fixed

- **A pay screen no longer names an account by its last four characters,** which a copy shares. It
  says whether this browser has paid that very account before.
- **Paying a request, paying someone again and sending out to an exchange refuse an account that only
  looks like one this browser knows:** one of its own accounts (made on this phone, not a claim link's),
  an account it paid (and did not take back), or the address it last sent money out to, compared by the
  account inside a muxed address. The check runs before the pay button and again before anything is
  signed (`apps/web/lib/lookalike.ts`, `test:lookalike`).
- **Which of two such accounts is the copy, the ledger says:** the one opened later. The account asked
  about is dated by the ledger in its current sequence number alone, which its maker cannot move back:
  a key opened once long ago, closed, and opened again to be named in a request is still the newer one.
  The account on record is dated by the earliest opening this browser saw in its sequence number, read
  right before it is paid or sent to, or, for one it never saw open, by that account's own opening in
  the history the public provider keeps for about a year (`apps/web/lib/lookalike-memory.ts`). Not by
  the order this phone paid them, which a forged request can set, and not by the oldest record that
  names an account, which anyone can place before the account exists.
- **A copy found this way is refused from then on** in this browser, wherever it is asked for: even when
  the older account is never paid, when the payment to the copy comes back, or when the saved cash-out
  address it was is forgotten.
- **When the ledger cannot order them** (both opened in the same ledger, or nothing dates the one on
  record), both are refused: the one asked for at once, and the one on record from then on, because the
  pair is kept on this browser. Neither is "the same account this phone paid before" again, neither keeps
  "Pay again", and a saved cash-out address in such a pair is not offered again. The words do not promise
  that trying again will help. On the cash-out screen, which has no money link to fall back on, the
  refusal says to forget the saved address if the new one was just copied from the exchange's own page;
  the forgotten one is then refused alone.
- **A request that names an account that is not open is not paid to it:** the pay screen turns into a
  money link that answers no request, with one line saying why, so this browser's own payment never
  dates an address before it exists. A read that fails refuses for now, with "Check again".
- **A saved cash-out address found to be a copy is known nowhere:** the address it copies counts in its
  place, so the copy is refused on the cash-out screen, the pay screen and the request page. Each address
  sent out to is read before every cash-out and its opening kept, so a copy closed since can still be told
  from the real address entered after it.
- **The way forward from a refusal is a money link that answers no request,** with a line to send it
  in a chat the person already uses: a refused request is most often a forged one.
- Left: a copy of an account this browser does not know is not caught. A lookalike opened before the real
  account (its address was shown in a link before it was opened, or the lookalike was kept open in
  advance) is taken for the original, and the real one, once paid here, for its copy. A real account that
  was closed and opened again, or whose sequence number was moved forward, looks newer than it is and is
  refused against a lookalike dated earlier; a money link still pays that person. A restored account or
  another browser has no record of who it paid or of what it found.

#### Changed

- The README's honest limits and the risk page's known limits say that a request link names the
  account to pay, that anyone can write one, and what the check cannot see. The cash-out guide names a
  third mistake (an address copied from a list of past transfers) and says when the saved address is
  no longer offered and what to do when the app cannot tell a new address from it, and the FAQ says that
  a request opens on our real address too and that a backup does not bring back the list of people paid
  or what the app learned about their accounts. The privacy page says that the app also asks the public
  ledger when the accounts you pay, are asked to pay or sent money out to were opened.

### SOW 3: where it runs (2026-12-18)

The engineering was committed on 2026-12-13 and merged on 2026-12-14 (pull requests #72 and #73) and
2026-12-15 (#76). The website runs all of it since 2026-12-15 16:46 UTC, and both Workers since that
evening: mainnet as version `550fe84f` (commit `46afaf4`) since 19:42:07 UTC, testnet as version
`6b82a096` (commit `8036bba`, with #81 and #82) since 22:29:14, after two earlier ones that day, and as
`b48e3ee9` (commit `0ea5978`, pinned to LumenDrop 0.4.0) since 2026-12-18 22:44:29 UTC. The testnet escrow runs
LumenDrop 0.4.0 since 2026-12-18 22:42:45 UTC, installed by two of its owner's three keys after the seven-day
notice; nothing is proposed on it. **The mainnet
escrow has none of it yet:** it still runs LumenDrop 0.2.0 and nothing is proposed on it, so an upgrade
there needs no notice, the contract holds no limits, and a link nobody claims waits until its sender
takes it back. Every mainnet step that is left (the 0.3.0 install, the 0.4.0 proposal, KMS, the $1.00
transfer to Base) is the owner's and is listed in the evidence index. On real money the new screens
stay quiet until then: the Base choice sits behind `NEXT_PUBLIC_BASE_LANDING`, and a screen says a link
comes back by itself only when the escrow answers that it can.

### SOW 3: LumenDrop 0.4.0 runs on testnet (2026-12-18)

#### Changed

- **The testnet escrow runs LumenDrop 0.4.0** since 2026-12-18 22:42:45 UTC, seven days after its
  proposal: two of its owner's three keys installed it (`e1de6ba5...`, ledger 6,322,022). The second
  half of the governance proof passed, 12 of 12: a link made under 0.3.0 was claimed under 0.4.0, an
  expired link was sent home by a stranger and a second return of it was refused
  ([evidence/sow3/governance-proof.md](evidence/sow3/governance-proof.md)).
- **The testnet Worker is pinned to it** (version `b48e3ee9`, commit `0ea5978`, 22:44:29 UTC) and
  announces no next code; its deploy check passed. Mainnet is unchanged: 0.2.0, nothing proposed.
- **Links come back by themselves on testnet.** `return-backfill` listed the 21 open links that no list
  named, and the sweep's first run, at 22:48:29 UTC, sent two expired links home with nobody signing
  ([evidence/sow3/returns-testnet.md](evidence/sow3/returns-testnet.md)). One link made on
  getlumenia.com lives the full seven days, so its return can be read on 2026-12-25.

#### Added

- `RETURN_HOME_WEEK=1` in `apps/web/e2e/return-home.spec.ts`: one link with the app's own week, nothing
  set back, for the deployed sweep to send home a week later.

### SOW 3: the mainnet Worker, the brand page, the owner's script (2026-12-15, evening)

Pull requests #79 and #80 were merged at 19:16 UTC, and the website runs them since 19:17:16. The two
Workers followed from commit `46afaf4`.

#### Added

- **A new brand page**, `/brand`: thirteen chapters on the logo, the messenger, colours, type, icons,
  pictures, the product's screens, motion, words and ready-made posts. Its 91 files can be taken one by
  one or as one ZIP, and colours and thin icons are copied at a press.
- **`ops/mainnet-owner.sh next`** reads the ledger, says which of the owner's steps comes next and takes
  it: the two uploads, 0.3.0, the proposal of 0.4.0, and 0.4.0 once its notice has run. `sign` takes one
  envelope through both signatures, and `check FILE` says what an envelope does, whose signatures it
  carries and whether it is ready to send. The script has a suite of its own now (`test:mainnet-owner`,
  75 offline checks against a stand-in ledger).
- **The upgrade rehearsal on the two released files.** Downloaded from the releases and checked against
  their pins and attestations, they were walked through on the mainnet escrow's state of 19:19:53 UTC:
  0.3.0 in one step, 0.4.0 proposed, refused one second early and installed at its notice, and the three
  open links returned ([contracts/lumen-drop/rehearsal/README.md](contracts/lumen-drop/rehearsal/README.md)).
- **The second watcher runs on a separate host** since 19:41:04 UTC. It reads both Workers every 15
  minutes and sends a testnet link from one account to another twice a day; the first one took 12.3 s
  from funding to claim. It has no pager token yet, so it logs what it finds and cannot page. The
  OpenZeppelin Monitor rules run there every five minutes on the ledgers they can match; its own loop would
  have downloaded about 180 GB a day, and the released version cannot read today's RPC answers without the
  small relay it is given (`security/REMEDIATION_LOG.md`, PK-81).

#### Changed

- **The mainnet Worker runs what the testnet Worker runs,** after nine weeks on the 2026-10-10 deploy.
  With it every sponsor fix made until then reaches real money. Among them are the two about visitors who
  leave, the allowlist behind the automatic halt, the watch over the escrow's owner, the issuer's freeze
  and the escrow's books, and a second provider behind the first. The pilot's approvals and its dollar
  caps are as they were, and transfers to Base stay off. The first full watchdog run on it, at 19:45:17
  UTC, paged nothing and halted nothing ([evidence/sow3/deploy-check.md](evidence/sow3/deploy-check.md)).
- The links at the bottom of every page and the word "Received" in the app are darker by day, so that
  they are easy to read.

#### Fixed

- **A replaced version of a Worker went on answering.** Every version ever uploaded had kept an address
  of its own and ran there with its old secrets and today's store, so a deploy that repaired something
  left the code without the repair within reach, on both networks. An independent review found it right
  before the mainnet deploy. `workers_dev = true` and `preview_urls = false` in
  `apps/sponsor/wrangler.toml` leave each Worker its own address only, and the seven old ones that were
  tried answer 404 since the two deploys. `deploy-check` asks for such an address after every deploy now
  (`security/REMEDIATION_LOG.md`, PK-79).
- **The owner's script called an empty file an envelope to sign** when the build or the simulation had
  been refused. `send` also noticed neither a single signature, nor the same key twice, nor a key that is
  not the owner's, nor an install the mainnet Worker had not been told about, which would have halted
  the sponsor. It refuses all of them now, and a signature made for another network too. Nothing had been
  signed with it on mainnet (`security/REMEDIATION_LOG.md`, PK-80).
- **The second watcher could pass a ledger over** when the node that answered was a few ledgers behind,
  when an endpoint served the other network, or when an install that emits nothing was followed by another
  change, and after more than a week away its rules would not have started again. It had missed nothing. A
  change of the escrow's code that none of the rules matches is paged now as well
  (`security/REMEDIATION_LOG.md`, PK-83).
- **The address people are given receives mail.** The one on the brand page and in the code of conduct had
  never been set up, and a letter to it came back (pull request #82). Our own mails were sent from that
  address too, the one that opens real money for somebody among them, and it says "Reply to this email
  anytime": every reply came back. Replies reach a person from each Worker's next deploy on: on testnet
  since 22:29 UTC that evening.
- **The risk page says where links cannot come back by themselves yet.** The mainnet service reports its
  list of links to return since that evening, and the page would have read as if the contract there could
  return them.
- **A claim page that gets no answer from the network says that the network is busy.** It printed the
  service's own sentence, with an account in it.

### SOW 3: what the reviews had left open (2026-12-14)

The rows of [security/REMEDIATION_LOG.md](security/REMEDIATION_LOG.md) that were still open when the
engineering was committed: 25 then, 3 now (pull request #76). The web went live before the testnet
Worker, because a sign-in now comes back with its ticket after the `#`, which only the new pages read;
mainnet's Worker followed in the same order on 2026-12-15 at 19:42 UTC. What was run before and after the
testnet deploy is in
[evidence/sow3/follow-up-rehearsal.md](evidence/sow3/follow-up-rehearsal.md).

#### Added

- **A way out stays paid for.** New links stop when four fifths of the day's fee budget is spent; claims,
  take-backs and cash-outs run to the end of it. One account's claims, cash-outs and sweeps are paid up to
  50 times a day, and that count never closes a way out when it cannot be read.
- **An agent has a daily limit that a restart does not reset:** 50 dollars in 24 hours unless its operator
  says otherwise. Agent hosts are told which tools spend money, and before a payment the sponsor has to
  answer and name the network that is signed for.
- **Practice money has a limit and a way back** (testnet): ten dollars a day for one account, 120 for one
  connection, and demo links nobody opened return to the practice account.
- **A suite that makes fewer checks than it did turns CI red.** Every suite starts through
  `ops/counted.mjs`, which holds it to its number in `ops/test-counts.json`. The whole gate can also be
  started by hand on a branch.
- **Dependabot covers the Rust crates,** with security updates only for the deployed contracts, whose
  builds are pinned.

#### Fixed

- **The sponsor does nothing for an account that did not sign.** An address is public, so anybody could
  post somebody else's with an unsigned transaction and hold its pilot place, its share of the day and a
  bid from the fee budget. It also never opens an account for one of its own channel accounts, which would
  have locked a reserve of ours.
- **Real money stays in sight.** A phone moved to real money only when the claim page itself had seen the
  claim succeed. With the answer lost, or the page closed too early, the app showed $0.00 of practice money
  over real dollars and refused to switch. It follows the money now, a phone that has been on real money can
  always go back to it, and "Remove this account" looks on both networks, and again at the last press, before
  it wipes a key. An account brought back in another browser opens on the money it holds. A page that was
  drawn for practice money sends none of the other after a second tab has switched.
- **A payment that went through is never called one that did not.** When its connection drops, a browser can
  post a payment again by itself, two minutes later, and the page sees only the second answer, which was a
  refusal. The sponsor answers a repeat with the transaction to look up, and the app looks at the ledger
  before it says that nothing moved. Should such a send land after all, the app takes back what it said and
  stops the next one. An undecided payment to a person survives a reload, only the ledger gives an undecided
  send up and never the phone's clock, and what became of an earlier send is not shown as the answer to
  another request. A cash-out goes back to one that is undecided, also from a second tab.
- **A claim that paid is told as paid.** The escrow refuses a claim it has paid, so the same repeat read "we
  couldn't finish", and over a group link's last share "someone took the last share". The sponsor remembers
  for a day which transactions a claim went out in and answers with the one that paid, and the page looks at
  the new account first. That account has to hold what the link pays: a speck of dust proves nothing.
- **A request that works once is given its answer again.** A name that was taken, a backup that was stored and
  a transfer that was minted were refused when the browser asked twice: "that code is wrong or has expired". A
  copy that comes while the first is still being worked on waits for its answer.
- **A copy of somebody's transaction costs them nothing.** A transaction on the ledger is public, and the
  network answers a copy of it with the first one's success, so each copy took another of its sender's
  places. The day's ways out are now counted by transaction, and every signed transaction is remembered for
  two days, one the ledger failed included.
- **A limit never keeps what was not used.** Answers lost between the sponsor and its store could use up all
  five real-money sends of an account that had sent nothing. A place is now taken with a receipt, in one
  step, and given back by it exactly once.
- **A transfer to Base whose answer was lost** is found on the ledger and followed, also on a page opened
  again. It read "your money stays here" over dollars that had left.
- **Sign-in and backups.** A sign-in ticket is spent once and stays out of addresses and logs. Two first
  backups of one email never overwrite each other, a connected passkey is always bound to its own proof, a
  name is saved only when the store says so, and an approval link opens nothing on the other network.
- **Face ID.** A second backup no longer replaces the passkey the phone already holds, coming back with
  Face ID keeps the password that was there, and a wrong code says that it is wrong.
- **An outside wallet's own copy is what gets sent.** Such a wallet signs a copy and hands it back, and five
  callers submitted the original. A signature from another of its accounts is refused with the account to
  switch to.
- **A refusal says what happened and what helps.** One connection's share of the day's new accounts is not
  everybody's, a spent day limit no longer says to try again, an opening whose answer was lost is no longer
  called a failure, and no screen prints the service's raw reply. A halt no longer says that links keep
  working, a group link says when an invited account has used its real-money sends, a wrong clock is called a
  wrong clock, and an answer of some machine in between is not taken for the sponsor's.
- **The link checker knows the links we make today.** It called every link from Send, Group and the
  extension invalid. It now asks the escrow, names a look-alike address, and never reads the key. A message
  with two different links, or with any address that is not ours to the last letter, gets no "still waiting".
- **A conversion is settled by its own transaction,** not by any rise in the balance.
- **The extension.** Forget asks when the backup was never confirmed, a ready link shows under its own money
  only, real money asks for a link password on its own, a take-back needs the transaction it names, and a
  server that never answers reads as offline after 20 seconds.
- **The texts.** The landing, the guides, the terms, How it works and the store text say who can still
  change the escrow's code. The questions and `/safety` say what happens to a key if the site goes away. The
  privacy page lists three records it had left out.
- **Smaller ones in the sponsor.** A cash-out without the memo its account asks for is refused in words, a
  problem report is never lost with the store, a counter a browser sends twice is counted once, a refused
  sign-up leaves no address behind, one bad channel key no longer stops every route, opening an account bids
  the headroom the other routes have, two practice payments that collide are both made, a mint on Base is
  written off only when every endpoint says so, and another wallet's page can read our federation server.

#### Changed

- A browser keeps the CORS answer for two hours, which saves nearly every POST of the web app a round trip.
- The notify-me lists stop at 5,000 addresses each, with at most 100 new ones a day from one connection,
  and the owner gets a mail when one is full.

#### Removed

- The `shadcn` command-line package, a production dependency of the app for one unused stylesheet.

### SOW 3, D3: a claim that lands on Base, monitoring that runs itself, the risk page (testnet, 2026-12-11 to 2026-12-13)

#### Added

- **A claim can land on Base** through Circle's CCTP. The sponsor pays the fee for a burn towards
  Base under a policy of its own (`/cctp-burn`, `/cctp-burn/status`, `/cctp-burn/quote`), and the
  claim screen offers the choice with Circle's fee and the amount shown before confirming, then
  follows burned, attested, minted. Seventeen timed testnet burns took 5 to 14 s from burn to mint
  ([evidence/sow3/cctp-outbound-testnet.md](evidence/sow3/cctp-outbound-testnet.md)). The Worker's
  own mint on Base stays off unless a minter key is set; the testnet Worker has one since 2026-12-14
  and finishes the trip also when the recipient has closed the page. The $1.00 mainnet transfer is the
  owner's run; the tool that writes its proof is ready (`cctp-proof`).
- **A state-expiry keeper** in the Worker. It watches the escrow's instance, its running code, a
  pending upgrade's code and the escrow's USDC balance entry, and extends what falls under 28 days
  to 120, inside a monthly budget and a per-run cap; above them it pages instead of paying. The
  testnet Worker extended four entries by itself on 2026-12-11
  ([evidence/sow3/expiry-keeper.md](evidence/sow3/expiry-keeper.md)).
- **Second RPC and Horizon providers with failover**, in the Worker and in the web client. A second
  provider may say what is there, never what is not: an account it does not know is never "not
  found" on its word ([evidence/sow3/failover-live.md](evidence/sow3/failover-live.md)).
- **New watchdog checks:** the escrow's owner account against a pinned line
  (`LUMENDROP_OWNER_PIN`), the issuer's freeze and clawback flags on the escrow's USDC, links that
  do not return, a tripwire for a protocol version the code was not verified on, and one page per
  event. The GitHub heartbeat now fails, and opens an issue, for a halted Worker or one that
  cannot sign.
- **The escrow's books (2026-12-14).** On every run the watchdog checks that the USDC in the escrow
  moved by exactly what the escrow's own events say, and that no link was paid more than was paid into
  it. Either pages CRITICAL; neither halts anything. `escrow-books` checks the same from a terminal,
  movement by movement, against the USDC contract's own events.
- **The Worker's key on Base is watched (2026-12-14):** a balance too low for three mints, a key that
  cannot sign, and a transfer that left Stellar more than an hour ago and has not been minted.
- **A second-watcher kit** for a separate host (`ops/monitor/second-watcher/`), OpenZeppelin
  Monitor rules (`ops/monitor/`) and the logic of a mainnet canary. The watcher runs on a host since
  2026-12-15 (above); the mainnet canary's accounts are the owner's step.
- **The risk page**, `/safety`: what can go wrong with the money, each sentence with the value
  read from the ledger or the Worker under it. `/safety/feed.xml` is an Atom feed with one entry
  per pending proposal and per recent governance event, and `/safety/data.json` hands out the
  page's own reads as JSON (a failed read keeps its reason; endpoints appear as hosts only).
- **A security review package** in [`security/`](security/): a STRIDE threat model, the invariant
  specification with the code and the tests behind each of the 23 invariants, every tool run with
  its raw output, and a remediation log of our own reviews (176 rows, 4 of them open). It is a
  self-review, written with AI assistance. No third-party audit has been done.

#### Fixed

- **Base's public endpoint turned the Worker away.** Its limit is per address and a Worker's addresses
  are shared, so from Cloudflare's network the mainnet one served 2 requests in 30. Every read of Base
  and the send of a mint now go on to a second and a third endpoint, also when a batch comes back with
  only half its calls served. For real money an operator names their own (`CCTP_BASE_RPC_URL`).
- **The 15-minute mint run knows its own signing key,** so a burn's fee bump is checked against it there
  as it is on the status route.
- **The watchdog reads on from where it stopped.** One read of the escrow's events looks through 10,000
  ledgers, so after more than fourteen hours without a run an upgrade proposal or a pause in between was
  skipped and nothing said so. It now catches up over a few runs, says that it is behind, and names any
  ledgers the RPC no longer keeps. It also pages when the escrow's code entry is gone from the ledger,
  which it used to leave out of its report.
- **The weekly deep check of the contract can fail.** A mutant that survives the tests, or a scanner finding
  nobody has read yet, now fails the run and opens an issue; both were ignored before.
- **A refusal says what was wrong** where the relay used to answer with the text of a crash: a trustline on
  a liquidity pool, and a fee bump sent in place of the transaction.

### SOW 3, D2: LumenDrop 0.4.0 (proposed on testnet on 2026-12-11, installed there on 2026-12-18)

#### Added

- **An expired link goes back to its sender with nobody signing.** Anyone may call `return_drop`
  and `return_pool`, and they pay only the stored sender. The sponsor's sweep calls them every 15
  minutes: one allowed call, no authorization entries, a fee bounded by simulation, a daily budget.
  `/v2-return` does the same for one named link on request.
- **Limits kept in the contract:** one per link and one on the escrow's whole balance. Lowering is
  instant; raising needs a proposal that waited seven days. A limit never blocks an exit.
- **A 14-day window on every proposal.** An upgrade or a limits change can be applied only up to
  14 days after its notice ends, so whatever runs was announced between 7 and 21 days earlier.
- **The sender's screens say when the money comes back**, on the web and in the extension
  (0.1.6, on addons.mozilla.org since 2026-12-21;
  the Chrome Web Store still serves 0.1.5). Once it has, Home, Activity and Notifications say
  "Came back", with the transaction, instead of showing it as money received; the app asks about
  its links when it opens and when the sender comes back to an open tab.
- **Plain words for the contract's own refusals** (more than one link can hold, more than all open
  links can hold, new links paused), in the app, the extension and the agent tools. Nothing is
  signed before they appear.
- **`return-proof`**, a read-only tool: it reads one link's life from the ledger and checks that its
  return made one call, paid the stored sender the whole amount and carries no signature of theirs.
- **An upgrade rehearsal on a snapshot of the live escrow's state** (0.2.0 to 0.3.0, the seven-day
  notice, 0.4.0, then every open link returned). On the mainnet snapshot all three open links
  (1.50 USDC) went home (`contracts/lumen-drop/rehearsal/README.md`).
- **A rehearsal of the whole product on 0.4.0** (2026-12-14): the proposed wasm on two private
  testnet escrows, with this branch's sponsor and web app around one of them. Three browser
  scenarios, 26 direct checks of the contract, the kill switch, a stranger's return and the backfill
  all passed; what it found around the contract is fixed here
  ([evidence/sow3/returns-rehearsal.md](evidence/sow3/returns-rehearsal.md), with a recording).

#### Changed

- **A single link can no longer be claimed after its expiry**, as group links always worked. From
  the expiry on, the money can only go back to its sender, so a return and a late claim cannot
  race.
- **62 unit and property tests** over the 23 invariants. Mutation testing catches all 112 viable
  mutants; until 2026-12-13 it missed one, which the source called equivalent and which is not
  (`security/REMEDIATION_LOG.md`, P1-55). The comment in the source is corrected with the next
  contract version.

#### Fixed

- **A return that landed late kept no trace.** When the sponsor had sent a return but not seen it
  land in time, the link was later recorded as "nothing to return" and its sender never got the
  transaction. The sponsor now keeps the hash it sent and looks it up.
- **A return's time is the ledger's.** The RPC sends a transaction's close time as text where the
  code expected a number, so the receipt carried the sponsor's own clock. The tool that writes the
  $1.00 Base proof had the same mistake. Both were found by the rehearsal on 2026-12-14.
- **Sentences that 0.4.0 makes untrue:** that an expired link "can still be claimed", and that the
  rest of a closed group link is the sender's to take back.

### SOW 3, D1: keys and governance (testnet on 2026-12-11; the mainnet steps are the owner's)

#### Added

- **LumenDrop 0.3.0 ran on testnet** from 2026-12-11 until 0.4.0 replaced it on 2026-12-18, installed by its owner, which is a 2-of-3
  account since the same day. The rehearsal there: a proposal, an early upgrade refused, a wrong
  hash refused, a second proposal refused, a cancel, and a pause and unpause with two of three
  keys ([evidence/sow3/governance-proof.md](evidence/sow3/governance-proof.md)).
- **A tagged release workflow for the contract** (`.github/workflows/contract-release.yml`). A
  `lumen-drop-v<version>` tag builds the wasm with a pinned compiler and CLI, refuses a build
  whose sha256 differs from `contracts/lumen-drop/release-pins.txt`, attests it (SEP-55) and
  publishes it. CI's `contract-pin` job rebuilds the pinned hash on every push. It ran for 0.3.0 and
  0.4.0 on 2026-12-14: both files are on the releases page, with their attestations.
- **Owner tooling.** `ops/mainnet-owner.sh` downloads a released wasm and refuses it unless its
  hash is the pin and its attestation verifies; the governance proof was rewritten for propose,
  wait, upgrade.
- **Timed drills and checks.** On testnet the kill switch reached a 503 on every value route in
  3.61 s and resumed in 4.94 s (`halt-drill`); `deploy-check` reads `/health` and one full
  watchdog run after a deploy; every sponsor signature is timed (`sign-latency`).
- **A signer outage fails closed:** value routes answer 503 and `/health` reports the signer
  unavailable. AWS KMS itself is not provisioned; both Workers still sign with an environment key.
- **Runbooks rewritten from the drills:** the sponsor key, governance, state expiry (`ops/`).

#### Fixed

- **A visitor who left mid-request could stop a copy of the Worker for everybody after them.** On
  Cloudflare Workers a promise dies with the request that made it, and the kill switch shared its
  store read between requests as one. Found on testnet on 2026-12-14, where one location was refused
  for at least 19 minutes, and fixed and redeployed there the same morning. No money was at risk.
  **The mainnet Worker had the fault until its deploy of 2026-12-15, 19:42:07 UTC**
  ([evidence/sow3/incident-2026-12-14-cancelled-request.md](evidence/sow3/incident-2026-12-14-cancelled-request.md)).
- **What a visitor had asked for is finished after they leave.** The platform stops the work of a
  request whose connection drops. A sender who closed the app two seconds into making a link had a
  funded link on no return list, and a claim screen closed at once left a burn unminted on Base until
  the next 15-minute run. The Worker now carries every request's work to its end, and writes a link or a
  burn on its list when the transaction is sent. Shown on the live testnet Worker before and after.
- **The operator tools' store file has its own flag, `--store`.** `--env-file` is an option of Node
  itself: the runbooks' command stopped from the repository root, and from `apps/sponsor` it loaded the
  whole file, the signing key included. Only the store's four names are read from `--store`.

#### Changed

- **The release pins are the public runner's hashes.** The same source, compiler and CLI build
  other bytes of the same size on the Linux runner than on macOS (0.3.0 `a51afdd3...` against
  `eaa7113b...`, 0.4.0 `f09e9f14...` against `29828751...`), so a pin written from a Mac build
  could never be reached by the release workflow. Mainnet is to get only released files.
- **What testnet runs is the program a release publishes.** Both builds of a version have the same
  functions in another order; `ops/wasm-program.py` shows it, and CI checks it for 0.3.0 and 0.4.0 on
  every push (`security/REMEDIATION_LOG.md`, PK-19).

### SOW 3: the money screens, after our own reviews (2026-12-14)

The web client's open rows of `security/REMEDIATION_LOG.md`, and one fault the browser tests found.
On getlumenia.com since 2026-12-14.

#### Fixed

- **Claimed money is never shown as missing.** When a claim landed while no account could be opened for
  the phone (the practice network opens 120 a day for one connection), the claim said the money was in
  the person's account and Home then said "No money here yet". Home now shows it, and moves it into an
  account as soon as one can be opened (PK-28).
- **A link that cannot pay says why, and offers no button that can only fail:** cut off on its way,
  already used, or taken back by its sender. A refused share of a group link settles the screen too, and
  a phone that already holds an account is no longer told "You already took your share" because of other
  money in it.
- **One tap, one transfer** on the cash-out, the transfer from Base and the request to join. A transfer
  from Base that was sent is kept on the device, so a reload goes on with it instead of sending another.
- **Leaving a device takes the sent links' keys with it.** The list stays, because the account needs it
  to take money back. A link the browser could not keep says that it shows only there.
- **A new account is written down when it is opened, not before,** and the browser is asked to keep the
  site's storage.
- **An amount under a cent shows its digits** (`$0.002`, not `$0.00`).
- **The theme switch can be seen in the dark theme.** Several colours kept their light value there, and it
  was drawn near-black on near-black.
- **A money request says that anyone can put a name on one,** and its title no longer states what a
  person wants.
- **The agent tool lists the links it can take back.** It looked for them in a browser's storage, and
  always answered that there were none.

#### Changed

- **The live claim run starts after every production deploy of the site, not only at night.** It also
  backs an account up and restores it on a second device, claims with no account to put the money in, and
  opens links with nothing to pay; the first passing run closes the issue a failed one opened.
- The secret scanner runs only if its archive matches a pinned hash.

#### Removed

- `mainnet-claim-test`, a script that paid real money into a key it never saved.

### 2026-10-11 to 2026-11-20: between the two sprints (on `main`)

- **2026-11-18:** `@stellar/stellar-sdk` 16.4.1 in the web, the sponsor, the extension and the
  shared package, for protocol 30. Extension 0.1.5 (that SDK and a Forget that removes only the
  held account's links): public on addons.mozilla.org since 2026-11-18 and on the Chrome Web
  Store since 2026-11-20.
- **2026-11-11 and 2026-11-12:** a NEAR rail next to the Stellar one: an escrow contract on NEAR,
  a relayer inside the sponsor service and the product screens for it ([NEAR.md](NEAR.md)).
- **2026-11-10:** fixes after our own readiness reviews of 2026-10-11 to 2026-11-08.
  - Contract: LumenDrop 0.3.0 in source, with a seven-day two-step upgrade timelock (propose,
    cancel, upgrade with the same hash) and a link expiry bounded to that delay plus a clock grace
    (30 days before).
  - Sponsor: the stolen-key tripwire is an allowlist, the relays refuse an inner transaction
    without the sender's own authorization, every store call has a deadline, mail and sponsored
    sends are budgeted.
  - Web: a link's ciphertext and record are kept before its deposit is posted, a second send and
    a keyless claim are refused, the home balance says loading or unreadable instead of $0.00,
    and a link that was taken back no longer reads Received.
  - CI and dependencies: stellar-cli 30.0.1 pinned and the wasm built in CI; Next 16.4.6 and
    sharp 0.35.5.
- **2026-11-02:** `/pitch`, an eight-slide partner deck.

### 2026-10-10: one account model, the watchdog on a busy source, extension 0.1.3 on both stores (live on the web and both Workers)

Committed and deployed on 2026-10-10. The testnet Worker runs version `b7876a09` (tag `e4f57db`)
since 09:37 UTC; an earlier deploy that day, `afb6aa3c` (tag `7e699f0`), carried the watchdog fix
alone. The mainnet Worker runs version `dd9408b4` (tag `c961c69`) since 13:16 UTC, deployed by the
owner, with `PILOT_MODE=1` kept and the caps unchanged ($5 a link, $25 a day per sender, $50 a day
in total, a 15 XLM fee budget). The website runs `main` at `c961c69` (the Vercel production
deployment succeeded). Correction (2026-12-15): all three run later releases by now; the mainnet Worker ran
`dd9408b4` until 2026-12-15, 19:42:07 UTC. Read at 13:26 UTC, both Workers' `/health` showed those versions and an `env`
signer: the KMS cutover, and metrics 1 and 2 of SOW 2, are still pending.

Checked after the deploys: the full offline gate on `c961c69`, 54 commands, all green (sponsor
pilot 190, recovery-store 149, identity 73, identity-routes 49, watchdog-offline 240, antidrain 82;
web recovery 125, receive 23, extseam 175, pilotaccess 217, claimhome 44, horizon 71, claimerr 75;
extension 3,314: url 359, links 225, send 279, session 54, restore 105, security 28, router 112,
account 126, popup 2,026); on production after the website deploy, the claim (testnet
`6d3d493d...2cc1e1`), the private-link preview (the preview bots saw no amount and no name; the page
showed $0.20 read from the ledger) and the send loop, 3 of 3; and the extension's create run with
0.1.4 against the new testnet Worker: an account made in the extension (`GDT56AWE...`), 1.00
practice dollar, a link claimed on the web with no extension (claim `45d05850...ae59b7`), read as
Claimed, backed up by email, and restored in a fresh browser profile to the same address.

#### Fixed (sponsor): the watchdog on a busy source (`7e699f0`)

- The mainnet watchdog paged five times on 2026-10-10 (11:45, 12:45, 13:30, 15:00 and 15:30
  Istanbul, 08:45 to 12:30 UTC) because the public Soroban RPC answered HTTP 429 "error code:
  1015" to three quick attempts. A busy or unreachable source (a throttle, a 5xx, a gateway page, no
  connection) now pages only once every scheduled run for 45 minutes found it so, with retries paced
  1 s then 3 s and `Retry-After` honoured up to 4 s. A refusal (a JSON-RPC error object, a 4xx other
  than 429), an operator's run, or a store that cannot keep the start time still pages at once.
  Both auto-halt tripwires still halt in the first run that can see them, the cursors re-scan what
  an outage hid, and the dead-man heartbeat still opens an issue after 3 hours without a full run. A
  review of the first version found five defects, fixed before it shipped. Held by
  `test:watchdog-offline` (240).

#### Changed (sponsor, web, extension): one account model

The founder reported on 9 and 10 October that the website and the extension held two different
keys, that the extension's "Ask to join" filed the website's key, and that a backup from one surface
could replace another account's email backup. A review in six lenses gave 84 findings; a second,
skeptical pass checked 31 of them (30 real, 1 refuted); the real ones were all fixed in `df31e02`
(sponsor), `2d37df8` (web), `e4f57db` (extension 0.1.4) and `c961c69` (practice dollars).

- **One email backs up one account.** The server never overwrites a backup row bound to another
  key: such a write answers 409 with the stored box and, for a row tied to no account, a single-use
  ticket. That an email already backs up another account is said only after the inbox code, and the
  person can open that account instead. New routes `/recovery-check` (does this email back up my
  account?) and `/recovery-release` (untie it). `test:recovery-store` 149, web `test:recovery` 125.
- **A request to join real money is signed by the key in use** and carries that key's backup
  email, confirmed by that backup or by an emailed code; `/pilot-status` has its own rate-limit
  buckets and no longer answers a store failure as "not approved"; the owner's approve and decline
  links confirm before acting, and the mails name the account. `test:pilot` 190.
- **The same pilot states on both surfaces**: none, pending, approved, declined, revoked, no sends
  left, unknown (`test:pilotaccess` 217 on the web, `test:router` and `test:popup` in the
  extension).
- **Every surface names the account in use** (its short address and its backup email); a second
  account can be brought in without wiping the first; Leave this device sizes its warning by every
  account it deletes.
- **Practice dollars count as added only once the ledger shows them** (`c961c69`). A 202 from the
  faucet (sent, not yet seen landing) is looked up by its hash for up to 30 s and is otherwise a
  plain "try again"; it used to show "You have $0.00". Found by the extension's live create run
  that day (`test:receive` 23).
- **/privacy updated 2026-10-10**: one email, one account; which older backups carry no account
  hash; when the app asks the real-money server where an account stands; the signed request to
  join with its backup email; the backup email the extension keeps on the device.
- **Two server switches, off for the transition**: `PILOT_REQUIRE_PROOF=1` on the mainnet Worker
  refuses an unsigned request to join, and `RECOVERY_REQUIRE_OWNER=1` on the testnet Worker refuses a
  first backup no account signed. The owner turns them on once the new website and extension are
  live.

#### Extension

- **0.1.3 is public on the Chrome Web Store** since 2026-10-10, 13:32 Istanbul (10:32 UTC), per the
  store's "published" mail to the owner; the listing reads Version 0.1.3, Updated October 10, 2026,
  3 users. The package it serves (downloaded 2026-10-10: sha256
  `94e119a4bf64f81125b36d8d04dce30da801aac6fae4eefb2699b76645a951bd`, 569,213 bytes) matches
  `lumenia-chrome-0.1.3.zip` file for file, apart from what the store adds
  (`_metadata/verified_contents.json` and an `update_url` line in `manifest.json`); `background.js`
  is identical. Both stores now serve a version that makes private links: the Chrome Web Store 0.1.3,
  addons.mozilla.org 0.1.3 since 2026-10-09 (08:36 UTC) and 0.1.4 since 2026-10-10 (13:26 UTC). What
  can still make a pre-D2 link: an install that has not updated yet, and the self-hosted
  getlumenia.com/extension/lumenia-firefox.xpi (0.1.1).
- **0.1.4** (`e4f57db`, built from `c961c69`): "Ask to join" files the extension's own key, signed,
  with its backup email; the real-money switch shows each pilot state; an approved account that
  never received real money opens on real money from the extension; a backup never takes over
  another account's email; the account in use is shown with its email; Settings has "Use another
  account" and "Change backup email"; and it bundles the practice-dollar fix. Packages:
  `lumenia-chrome-0.1.4.zip` sha256
  `0af592130bb768430cd6abef2f4a3217a0636be7cb4f5412b4c67bf6f2fb39d6`, `lumenia-firefox-0.1.4.zip`
  sha256 `dea18be9442c016b8a1ed5aea1bab15153b7312eed25845f6269a5a123d49d8f`,
  `lumenia-extension-sources-0.1.4.zip` sha256
  `338361e1d273d2b7153dd8290eea00ba7a3f5e09a8f7614a00cbac2e84bfec7b`; a clean-room rebuild from the
  sources archive gave `dist/chrome` and `dist/firefox` byte-identical. Submitted to
  addons.mozilla.org on 2026-10-10 (listed channel, validation passed, sources uploaded, AMO version
  6561729), in review. The Chrome Web Store upload is the owner's step, not done yet.

### 2026-10-09: sponsor and web fixes (live on the web and both Workers)

Merged on 2026-10-09 and held by the offline gate on the merged tree (40 suites / 4,388
assertions, all green). The web is live since 2026-10-09 (commit `00aa0a5`, CI run 37904651201 green; the live
claim, private-preview and send checks passed against getlumenia.com). Both sponsor Workers were
deployed on 2026-10-09: the testnet Worker as version `213a2832` (08:49 UTC) and the mainnet Worker as version `baaeaae0` (08:52 UTC, `PILOT_MODE=1` kept), both tagged `215cfb2`; `/health` on each shows the version and `accountSource: SPONSOR_ACCOUNT_ID`, and a
refusal-only run against the live mainnet Worker afterwards refused all it sent and spent nothing.
The testnet Worker then ran the retirement-switch rehearsal (08:57 to 09:03 UTC, every step passed;
see the D3 entry below) and ends on version `32067caf`, the same release in its normal configuration.

#### Changed (sponsor)

- **The mainnet error log is redacted.** A refused Soroban simulation on `/v2-deposit`,
  `/v2-claim`, `/v2-reclaim` and `/cctp-relay` carries only the HostError's first line, at most
  200 characters; `/payout` and `/sweep` refusals name the rule, never the amount; every full G, C
  or M address in a mainnet error line is cut to four characters; Horizon refusals drop
  `envelope_xdr` and `result_xdr`. Held by `test:soroban-relay` (163) and `test:antidrain` (82).
- **A subrequest budget of 45 per request** (the Workers Free plan allows 50). Measured worst cases
  with KMS signing: `/v2-deposit` 42 (54 before), `/v2-claim` 43, `/v2-reclaim` 44, `/cctp-relay` 43,
  `/create-account` 24. A poll skipped for the budget answers 202, as an unanswered poll did.
- **`/health` names the deployed version** (`version {id, tag, timestamp}`, from the
  `CF_VERSION_METADATA` binding).
- **The watchdog writes the halt the moment a tripwire is raised**, before the rest of its run
  (`test:watchdog-offline` 201).
- **The approval mail carries the real-money warning and the caps sentence.**
- **`wrangler.toml` names `SPONSOR_ACCOUNT_ID`** (each network's existing sponsor account) and
  `KMS_REGION` eu-central-1 in both environments. No behaviour change with the env signer; after the
  deploy `/health` reads `"accountSource": "SPONSOR_ACCOUNT_ID"`.
- **The heartbeat workflow has a manual drill**, `test_alert`, which opens an issue titled TEST
  through the real issue path; the next green run closes it. The labels `watchdog-heartbeat`,
  `live-claim` and `contract-security` were created in the repository on 2026-10-09. Drilled on
  2026-10-09: run 37905050169 opened issue #46 and run 37905107528 closed it.

#### Changed (web)

- **No sender name unless one is typed**: /send and /group start the name empty, and an empty name
  writes no `s=`.
- **/group sets `seeded=1` only for team-funded links.**
- **v1 practice-claim beacons go to the testnet Worker**, even on a device set to Real money
  (`test:extseam` 175).
- **The rich preview card is drawn only for a live drop or pool**; a made-up id gets a 307 to
  `/og.png` (`test:claimmeta` 65).
- **/privacy updated 2026-10-09**: what the sponsor keeps for 48 hours (D3), the lookups a link id
  allows, log lines as one line with addresses cut to four characters and no amounts, the list of
  sent links living in the browser, and request links not private by design.
- **The real-money warning** ("Real money on Lumenia is an early pilot. It has not been reviewed by
  an outside security firm yet. You can lose money, so keep amounts small.") in the web dialog and
  both /pilot states; take-back copy everywhere now says a take-back is never automatic.
- **/extension** reads `NEXT_PUBLIC_EXTENSION_CHROME_URL` and `NEXT_PUBLIC_EXTENSION_FIREFOX_URL`
  (set in Vercel production on 2026-10-09 to the Chrome Web Store and addons.mozilla.org listings;
  live since 2026-10-09). `NEXT_PUBLIC_REAL_MONEY_OPEN` (default off) retires the waitlist
  calls to action at the opening flip.
- **A lost Horizon reply no longer leaves a claim waiting.** The browser sends the sponsored
  onboarding to Horizon itself (the v1 claim, the v2 claim's new account, `prepareAccount`), and
  on 2026-10-09 a reply was lost while the transaction landed (testnet `f6530217...ef1070`, in a
  ledger three seconds after it was sent): the claim screen waited on it. `lib/submit.ts`
  `submitOrConfirm` now races the submission against a read of the transaction's own outcome:
  Horizon's answer decides when it comes, a transaction the ledger shows succeeded is done, a
  4xx is thrown as before, and nothing is ever sent twice. Held by `test:horizon` (71). The
  extension bundles the same code, so 0.1.3 carries it.

#### Added (owner tooling, `ops/`)

- `ops/kms/cloudshell-setup.sh` (AWS CloudShell: one KMS key `ECC_NIST_EDWARDS25519`, one sign-only
  IAM user and one access key per network) and `ops/kms/cutover.sh` (steps 2 to 9 of the ops note's
  section 2.2 in one guided run, then `--finish` for step 12).
- `ops/rehearsal/run-testnet-rehearsal.sh` (the ops note's section 1.3, steps 1 to 11, in one run
  that ends with a normal deploy).

### SOW 2, D3: open-mainnet readiness (deployed to both Workers on 2026-10-08)

#### Added

- **A per-day sponsor fee budget** on every route the sponsor signs (`MAX_DAY_FEE_XLM`,
  15 XLM on mainnet). A bid counts before the signature; a transaction that never reached a
  ledger gives it back, an included one counts the fee the ledger charged.
- **A per-sender day cap** (`MAX_DAY_USDC_PER_SENDER`, 25 USDC of the mainnet day's 50),
  reserved and released with the day counter.
- **Server-side simulation and fee bounds on the Soroban relays.** A deposit is simulated
  before the caps, the fee budget and the signature, and refused above what the simulation
  needs plus a fixed margin; a take-back carries the same bound.
- **The watchdog's heartbeat and automatic halt.** Each run stamps `/health`; a GitHub
  workflow (`watchdog-heartbeat.yml`) is scheduled to read both Workers every 30 minutes (GitHub
  has started this repository's schedules hours late; the first scheduled run is 37850573340)
  and opens an issue on a stale stamp; the sponsor halts itself on the watchdog's two theft tripwires (a
  sponsor-sourced forbidden operation, a changed escrow wasm).
- **The allowlist's retirement behind one variable** (`PILOT_MODE`): unset, `/pilot-status`
  answers "open" and every cap stays. Dry-run on a local Worker against the testnet ledger on
  2026-10-08 (`pnpm --filter @lumenia/sponsor rehearse`), then rehearsed on the deployed testnet
  Worker on 2026-10-09 with `ops/rehearsal/run-testnet-rehearsal.sh`: six phases, 22 logged steps,
  all passed, and every deposit that landed taken back (ops note section 1.4).
- **A scripted adversarial runner** (`pnpm --filter @lumenia/sponsor adversarial`): full mode
  on testnet or a local Worker, refusal-only against a live mainnet Worker, with a stand-in
  store for the store-dependent probes (`fake-kv`).
- **The sponsor account configured apart from its signer** (`SPONSOR_ACCOUNT_ID`), so the KMS
  cutover adds the KMS key to the existing account with one SetOptions (`kms-check`,
  `add-signer`). The cutover itself has not happened yet.
- **CI step "Hardening suite (D3 a-k)"**, naming the suites that hold each item.

#### Changed

- **The onboarding budget**: mainnet 60 sponsored accounts a day and 8 per connection (it was
  40 a day with a per-source share floored at 20, so two addresses could spend a day), and an
  honest retry for the same recipient is free.
- **Single-shot cap accounting**: a failed deposit gives its reservation back once, never
  twice; the pilot slot is kept for an unconfirmed submit; no approval path refills spent
  slots.
- **Unconfirmed submissions**: `/v2-claim`, `/v2-reclaim` and `/cctp-relay` answer 202
  `{hash, confirmed: false}` like `/v2-deposit`, and a busy network answers 503, so no screen
  offers a retry that could spend twice.
- **The channel lease** takes the first free channel of a pass in one store round trip
  (`6b6b98c`), so a full pool falls back instead of failing.

### SOW 2, D2: private links and the commitment spike (live on 2026-10-07)

#### Changed

- **Links are private by default**: no amount anywhere in the link (the claim page reads it
  from the escrow on the ledger, so an edited `?a=` changes nothing on the page), one plain chat
  preview, and
  the sender's name only after the `#`. From the release after `24d0f4e`, a new link carries no
  name at all unless the sender types one.
- **A password is on by default** for real-money links.
- **Claim beacons go to the Worker of the link's network** (`494739b`, 2026-09-19; v1 practice
  links from the release after `24d0f4e`).
- **A practice link's key never becomes the device's home account.**

#### Added

- **The leak audit** ([`evidence/LEAK_AUDIT.md`](evidence/LEAK_AUDIT.md)), the CI suites
  `test:linkprivacy`, `test:claimmeta`, `test:claimledger` and `test:claimhome`, and a nightly
  live check of what chat-preview bots see (`e2e/preview.spec.ts`).
- **A testnet commitment escrow spike** (`contracts/lumen-drop-commit`) with its report
  ([`evidence/ZK_SPIKE_REPORT.md`](evidence/ZK_SPIKE_REPORT.md)). Testnet only, and it does not
  hide the amount.

### SOW 2, D1: the sender-side browser extension, 0.1.0 to 0.1.4 (from 2026-10-03)

- **0.1.0** (2026-10-03): the extension for Chrome and Firefox MV3 (`apps/extension`), reusing
  the website's sender code. Make a payment link from your own account, paste it into a text
  box you pick, see whether it was claimed, take it back after expiry; make or restore an
  account; practice money by default.
- **0.1.1** (2026-10-04): the mascot icons. addons.mozilla.org signed 0.1.0 and 0.1.1 as
  unlisted packages.
- **0.1.2** (2026-10-04): the listing for a public addons.mozilla.org page, the same code as
  0.1.1. Public on the Chrome Web Store by 2026-10-06 and on addons.mozilla.org since
  2026-10-07. Its links still carry the amount and the sender's name in the query.
- **0.1.3** (built 2026-10-09 from commit `00aa0a5`; **public on addons.mozilla.org since 2026-10-09**,
  its listing's privacy-policy field filled the same day, **and on the Chrome Web Store since
  2026-10-10**, 10:32 UTC): links of the shape `/v2/c/<id>?[n=public&]src=ext#<key>[&s=<typed name>][&p=1]`, with
  no amount anywhere and no name unless one is typed; the From field starts empty, and the name
  0.1.2 saved is deleted at startup; the one-time real-money note "Real money on Lumenia is an
  early pilot. It has not been reviewed by an outside security firm yet. You can lose money, so
  keep amounts small."; the caps as "$5 a link and up to $25 a day from you ($50 a day across the
  whole pilot)"; a take-back answered 202 stays open until the escrow confirms it; and the Links
  screen says "Nobody claimed it. Take it back now: until you do, whoever has the link can still
  claim it." (the old "within three weeks" was wrong: since protocol 23 a later take-back
  restores an archived entry automatically). Packages: `lumenia-chrome-0.1.3.zip` sha256
  `b2916797fa5166ba431c08dc26081998b6655a44cfdd51949b34173acc4e4e73`,
  `lumenia-firefox-0.1.3.zip` sha256
  `7ddb559764c7c81aa151bcc06a65fb33cc879077de825ecca6246acf2547260d`,
  `lumenia-extension-sources-0.1.3.zip` sha256
  `a4bbcb530ea164c6e8a374fb06626d51e98296d59a5f282a69f58c6cbea627b5`; a clean-room rebuild from
  the sources archive is byte-identical to `dist/chrome` and `dist/firefox` (the zips differ only
  in file times). Both stores serve it since 2026-10-10. On 2026-10-09 the Firefox
  package ran end to end in Firefox 155 on practice money: an account made, a $0.25 link claimed
  on getlumenia.com in another browser, the Links screen reading Claimed (readiness report D1.3).
- **0.1.4** (built 2026-10-10 from `c961c69`; public on addons.mozilla.org since 2026-10-10, 13:26 UTC;
  its Chrome Web Store upload is the owner's step, not done yet): the account model of 2026-10-10 (see
  that entry above). Links keep the 0.1.3 shape.

### Removed (2026-10-03)

- **The sandbox SEP-6 lira rail** (`/send-out/bank`, `/add-money/bank` and the anchor client):
  the product carries no fiat rail and no mock integration (`40dd808`).

### Earlier (August 2026)

- Community-health and presentation layer: contributing guide, code of conduct,
  security policy, issue/PR templates, and this changelog.

#### Fixed

- **The web recovery self-test was repaired.** Its Argon2id speed-check parameters sat
  below the minimum the wrap path enforces, so the suite had been crashing since
  2026-08-08; the parameters were raised to the enforced floor, and a wrap-time guard
  now rejects Argon2id parameters below that floor instead of failing later.
- **The pilot approval email now states the enforced per-transfer cap** (derived from
  `MAX_DROP_USDC`) instead of a stale hard-coded "$1".

#### Changed

- **CI now runs every offline test suite**, not just the anti-drain validator: the web
  self-tests (recovery, claim-password, receive, horizon) plus the sponsor
  kms / caps / channels / pilot / recovery-store suites. The dead Vercel bundle step
  was removed along with the deleted Vercel fallback.
- **Test-count claims across the docs were reconciled to the executed suites**, as they
  stood on 2026-08-13: anti-drain 60, caps 31, recovery-store 17, web recovery self-test 18.
  Today's counts are in the README's quickstart.

## [0.2.1] - 2026-07-25

A pre-mainnet hardening pass on the v2 `LumenDrop` Soroban escrow, plus dependency and
CI work. Still entirely on the Stellar **test network**. **No professional audit has
happened** - a static-analysis, property-test, fuzz and mutation-testing pass is
complete, and a professional audit is pending. The user-facing flows are unchanged.

### Added

- **Contract governance** via OpenZeppelin's Stellar contracts (0.7.2): `Ownable`
  (two-step transfer + renounce), `Pausable` and `Upgradeable` behind the owner. **Pause
  gates only new escrow** (`deposit` / `create_drop`) - claims and reclaims are never
  pausable, so escrowed funds can always exit - and **the owner has no path that moves
  escrowed funds**. The intended end state is a final upgrade that removes the upgrade
  entrypoint, after an audit.
- **Versioned storage envelopes** (`DropEntry::V1` / `PoolEntry::V1`) so a future upgrade
  can extend records safely.
- **An on-chain governance proof (10/10)**: a non-owner can neither pause nor upgrade;
  pausing blocks new deposits while a claim of an already-escrowed drop still succeeds;
  an owner upgrade leaves a pre-upgrade drop claimable.
- **AWS KMS Ed25519 signer** for the sponsor, code-complete behind the existing signer
  interface with 13/13 offline tests (including byte-parity with the SDK's own signing).
  The live AWS key is **not** provisioned; the deployed service still uses an environment
  key.
- **A kill-switch** that can halt every value-moving sponsor endpoint.
- **Canary caps** - a hard per-drop and rolling-UTC-day ceiling on the escrow the sponsor
  will facilitate, enforced on **both** escrow-creating paths (`/send-link` for v1 and
  `/v2-deposit` for v2). The per-drop cap is checked locally with no network call, so an
  outage cannot disable it; the per-day total is an atomic `INCRBY` reserve-then-check in
  the same store as the rate limiter, so concurrent requests cannot slip through a
  read-then-write gap. A rejected request does not consume the day's budget and a failed
  transaction releases its reservation. Amounts are read from the transaction XDR - what
  the ledger will actually execute - not from a client-supplied field. Configured with
  `MAX_DROP_USDC` / `MAX_DAY_USDC` / `CAPS_FAIL_CLOSED`; testnet runs 100 / 1000 USDC.
  **28/28 offline tests** (`pnpm --filter @lumenia/sponsor test:caps`).
- **A legacy-contract fallback** so a contract repoint cannot break claim links already
  sent. A drop can only ever be released by the contract holding it, so the sponsor
  (`LUMENDROP_LEGACY_CONTRACTS`, one `exitContract()` allowlist behind `/v2-claim` and
  `/v2-reclaim`) and the web app (`resolveDropContract()`, used by claim, reclaim and
  read) now **read and exit** superseded contracts while **new escrow only ever enters the
  current one**. **Proven 9/9 on testnet** with real transactions
  (`pnpm --filter @lumenia/sponsor test:legacy`).
- **A watchdog** on a **Cloudflare Cron Trigger every 15 minutes**, on the Worker that is
  already running. It checks sponsor float, any `payment` / `path_payment_*` /
  `account_merge` / offer **sourced by the sponsor** (the sponsor only creates accounts and
  pays fees, so one of those is the signature of a stolen key), and escrow governance -
  pause/unpause/ownership events plus the deployed wasm hash pinned in
  `LUMENDROP_WASM_HASH`, because an `upgrade` emits **no event** and event-watching alone
  would miss it. Alerts go to `wrangler tail`, plus email when `RESEND_API_KEY` and
  `ALERT_NOTIFY_TO` are set. Smoke test **3/3**
  (`pnpm --filter @lumenia/sponsor test:watchdog`); both tripwires were additionally fired
  against real testnet transactions.
- **A weekly deep-security workflow** - Scout, OpenZeppelin's `soroban-scanner`, fuzzing
  and mutation testing - alongside a per-push contract job (strict clippy, contract tests,
  `cargo-audit`, `cargo-deny`, a 90% line-coverage gate).

### Changed

- **soroban-sdk 22 -> 26.1**; contract events migrated to typed `#[contractevent]` structs
  (same topic layout). `contractmeta binver = "0.2.0"`; the constructor is now
  `__constructor(token, owner)`.
- **Contract tests grew 11 -> 29** (unit + property-based), covering a written
  **14-invariant specification** documented in `contracts/lumen-drop/README.md`.
- **Redeployed to testnet** as `CDVZN53VEPNE4IFGOUBHOFDYF4N5XJXI5L7LWSN72HPB6ITJCHY4ST6S`
  (wasm sha256 `38941538b964af2110a6fd2fae4c1c3de2ff6585ef0da5d1a59de2ce29edec6a`),
  superseding `CDYEDHBPMDOOZSJGB2Z6JVK7GS3S5CWNXNGTEPMJFS25TAWSYHTXA2RF` and the interim
  hardened build `CAKEJAGCATVMJB6CMB6LM736DHUJ37YOTOER23SWRNDHPLTU2ZJUDIAB`. The escrow (7/7)
  and relayer (5/5) on-chain proofs were re-run against it.
- **Production now runs the hardened contract.** The sponsor Worker and the web app point at
  `CDVZN53V...ST6S` for all new escrow, and read/exit the superseded ids through the legacy
  fallback above, so links already sent keep working. A superseded id can be removed from the
  list once its drops have expired and been reclaimed - a drop lives at most 7 days.
- **Next.js bumped to 16.2.11**, closing 4 high and 6 moderate advisories (including a
  middleware bypass and SSRF in Server Actions); the dependency audit was clean at this
  release.

### Fixed

- The three static-analysis findings in the contract: checked arithmetic in two places and
  no `unwrap` on the pinned token. New errors `Overflow`, `NotInitialized`, `BadExpiry`.
- **`expiry` is now bounded** to `now < expiry <= now + 30 days`.

### Security

- Tooling status after the pass: Scout **0 findings** (was 2 Critical + 1 Medium), strict
  clippy 0, `cargo-deny` ok, `cargo-audit` clean apart from one unmaintained-crate advisory
  (`paste`, transitive), `cargo-geiger` 0 `unsafe` in the contract crate, a `cargo-vet`
  baseline. Mutation testing: 58 mutants, **51 caught**, 1 missed (a deliberately redundant
  defense-in-depth guard, documented in the source), 6 unviable. Line coverage 99.16%
  overall (95.2% on the contract library). A `cargo-fuzz` solvency target runs in CI on
  Linux (it cannot link on macOS); the same invariant also runs as a property test
  everywhere. **This is self-assessment with free tooling, not an audit.**
- Operational controls now live on the testnet deployment: the kill-switch, the canary caps
  and the 15-minute cron watchdog described above. On a store outage the caps **fail open by
  default** (the per-drop cap and the rate limits still bound the damage); `CAPS_FAIL_CLOSED=1`
  flips that, and is the recommended mainnet setting - as are lower opening values (20 / 500).
- Two real bugs were found and fixed while proving the watchdog: contract event topics are
  base64-XDR `ScVal`s, so a plain string match never matched; and `upgrade` emits no event at
  all, which is why the deployed wasm hash is checked directly.
- OpenZeppelin Monitor configurations remain in `ops/monitor/` as a documented, **not-deployed**
  richer alternative; a key-custody runbook exists at `ops/RUNBOOK_SPONSOR_KEY.md`.

## [0.2.0] - 2026-07-22

Everything below remains on the Stellar **test network**. This release moves the
sponsor to a single always-on host, makes the default shareable link a Soroban
smart-contract escrow, and adds account recovery, concurrency, and take-it-back -
none of which touches the frozen classic claim path.

### Added

- **v2 Soroban `LumenDrop` escrow** - a smart-contract drop with a **late-bound
  payout**: the link key does not hold the money, it authorizes a payout to an
  address chosen at claim time (verified inside the contract). This is now the
  **default shareable link-send**; the relayer submits and pays the Soroban fee, so
  the flow stays walletless and the recipient still pays no gas. Deployed to testnet
  (single-drop + group-pool variants). The classic v1 Claimable Balance claim
  (`/c/[id]`) remains live and unchanged alongside it.
- **Account recovery** - password + email-OTP recovery of the on-device seed, plus a
  WebAuthn-PRF "Face ID" fast-unlock upgrade. One 32-byte seed is wrapped twice
  (Argon2id -> AES-GCM as the floor; PRF -> HKDF -> AES-GCM as the upgrade) and stored
  as a ciphertext-only, zero-knowledge box the server cannot open. OTP-gated, on its
  own rate-limit bucket. (Owner-gated while the email domain is being verified.)
- **Channel-account concurrency** - a pool of sponsor-controlled channel accounts,
  each lending a transaction sequence under an exclusive Upstash Redis lease, removes
  the single-sequence bottleneck so concurrent claims no longer collide.
- **Recover / reclaim ("Take it back")** - a sender can reclaim an
  abandoned drop without paying gas (the sponsor fee-bumps) for both the classic (v1) and Soroban (v2) paths, surfaced as
  reclaimable notices in the app.

### Changed

- **Sponsor now runs as a single Cloudflare Worker**
  (`https://lumenia-sponsor.avakit.workers.dev`, deployed with `wrangler`), replacing
  the earlier multi-function serverless deployment. Same anti-drain gate, same
  env-hot-key signer, durable Upstash rate-limiting.
- **Anti-drain hardened to 44/44 unit tests** (from 25/25) - added a strict
  recovery-consolidation **sweep** policy, an exact op-**sequence** matcher, and a
  **golden-policy snapshot** test that fails if any allowlist ever widens. The claim
  allowlist was never widened. Integration suite stays 6/6.
- **Live product domain** - the web app now serves from **getlumenia.com**.

## [0.1.0] - 2026-07-18

The first end-to-end testnet pilot: send and request money by link, where the
recipient claims it walletless, seedless, and pays no gas.

### Added

- **Walletless claim flow.** A sender-funded Claimable Balance (dual predicate:
  recipient claims, or the sender reclaims after 7 days) is claimed by a recipient
  who holds **0 XLM** - the sponsor covers the account reserve and the transaction
  fee via a sponsored create + fee-bump. Proven end-to-end in a real browser on
  testnet.
- **Sponsor service** (`apps/sponsor`) with endpoints for account creation, claim
  fee-bumping, onward-send, a test-USDC faucet, demo links, an anonymous event
  beacon, a waitlist, and a feedback channel.
- **Anti-drain validator** - an allowlist that checks every operation's source and
  sensitive parameters before the sponsor signs, so a client transaction can never
  spend the sponsor's reserve or funds. Separate, tighter policies for the claim and
  send paths. Covered by 25/25 unit tests and 6/6 integration tests.
- **Durable rate limiting** (per-IP and per-account) across serverless instances,
  plus a per-bump fee cap.
- **Request money** - create a link that asks someone to pay you; the payer opens it
  and pushes the payment (no pull/debit), with honest handling for the with- and
  without-account cases.
- **Onward send** and an off-chain **split** helper.
- **Product web app** (`apps/web`) in the "Periwinkle" design system: landing,
  how-it-works, a live `/demo` that mints a real testnet claim link, a tools hub
  (transaction verify, link check, USD->TRY, cost), guides (`/learn`), `/stats` (real
  counts read from the public ledger), an honest `/cash-out` guide, and about /
  roadmap / privacy / terms / brand / developers pages.
- **On-device key handling** - a classic Ed25519 key generated on-device, stored in
  an IndexedDB keystore and optionally locked with an Argon2id-derived key.
- **Hermetic CI** - typecheck, the anti-drain validator, and production builds on
  every push and PR, with a single `ci-passed` gate and grouped Dependabot updates.

### Security

- The URL fragment carrying a bearer key is read only on the client and stripped from
  the address bar after use; it is never sent to a server.
- Money surfaces never expose wallet, crypto, or ledger-level error codes to users.

[Unreleased]: https://github.com/getlumenia/lumenia/compare/v0.2.1...HEAD
[0.2.1]: https://github.com/getlumenia/lumenia/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/getlumenia/lumenia/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/getlumenia/lumenia/releases/tag/v0.1.0
