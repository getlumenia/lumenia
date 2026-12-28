# RUNBOOK - Escrow governance: upgrades under the seven-day notice, limits, the emergency pause

> The escrow's owner can do three things and nothing else: install new code (after a public
> seven-day notice, from 0.3.0 on), change the escrow limits (from 0.4.0 on; a raise waits seven
> days, a cut is instant) and pause NEW links. No owner call can move escrowed money, and a pause
> never blocks a claim or a return. Every owner call needs two of the owner account's three keys.
> Written for both networks; the mainnet steps are run by the owner, never by an automated job.

## 1. Where it stands (read from the ledger 2026-12-18; mainnet after the owner's steps of 2026-12-27)

| | Testnet | Mainnet |
|---|---|---|
| Escrow | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` | `CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4` |
| Running code | 0.4.0 `29828751...`, a macOS build (since 2026-12-18 22:42:45 UTC; 0.3.0 `eaa7113b...` from 2026-12-11) | 0.4.0 `f09e9f14...`, the released file, since 2026-12-27 18:26:33 UTC (0.3.0 `a51afdd3...` from 2026-12-19 23:49:15 UTC; 0.2.0 `38941538...` before: one-step upgrades, no notice) |
| Pending | nothing (the 0.4.0 proposal of 2026-12-11 was installed on 2026-12-18: tx `e1de6ba5...`, ledger 6,322,022) | nothing (the 0.4.0 proposal of 2026-12-19 was installed on 2026-12-27: tx `5d6a0a95567d40a1168602fecb8494de7869e6b9dfc46446bcf948e4a84bf93d`, ledger 66,220,903) |
| Limits | none set | 5 USDC for one link, 50 USDC in the whole escrow, since 2026-12-27 18:27:23 UTC (`217b524647d82acae8395f2a92bb37cd3f028d82f8db35cff822a5f633ab9ede`) |
| Owner | `GDASCEED...`, 2-of-3, thresholds 2/2/2 | `GBHB3NAY...BUK2`, 2-of-3, thresholds 2/2/2 (since 2026-09-18) |

The mainnet column is the owner's record (`evidence/sow3/mainnet-owner.md`). The mainnet Worker pins the
released 0.4.0 since its deploy at 2026-12-28 18:22:25 UTC (version `a736c483-2789-45c2-8f87-27405e62fc59`, `evidence/sow3/deploy-check.md`)
and announces no next code; from 2026-12-19 23:55:15 UTC until then it pinned 0.3.0 and announced 0.4.0
(`LUMENDROP_WASM_NEXT`, section 3, step 7). The testnet Worker pins
0.4.0 since 2026-12-18 22:44:29 UTC (version `b48e3ee9`) and announces no next code.

The hashes every release must reproduce are in `contracts/lumen-drop/release-pins.txt`. A version
is built only by `.github/workflows/contract-release.yml` on a `lumen-drop-v<version>` tag: the
pinned stellar-cli builds it, the run fails unless the wasm's sha256 equals the pin, then attests
the build (SEP-55) and publishes `lumen_drop-<version>.wasm` on the release.

The pins are the public runner's hashes (Linux x86_64). The two builds testnet has run (0.3.0, then
0.4.0 since 2026-12-18) are macOS builds of the same source, made before the public build existed: the Linux runner gives other
bytes for the same commit (CI, 2026-12-13), so they are not pins and carry no attestation. They are
the same programs, with their functions in another order (`ops/wasm-program.py`, checked by CI since
2026-12-14). On mainnet, propose and install only a file that `ops/mainnet-owner.sh fetch`
downloaded and checked.

## 2. The tools

- `ops/mainnet-owner.sh` - every mainnet owner step below. Nothing is sent without typing `MAINNET`;
  each transaction is appended to `evidence/sow3/mainnet-owner.md`. With `OWNER_KEYS="<identity>
  <identity>"` it signs with two stellar CLI identities; without it, it writes the unsigned
  envelope to `evidence/sow3/mainnet-owner/` and stops. With one signature of two, Stellar
  Laboratory's page already says "All required signatures are included" and offers "Submit
  transaction": it does not know that this account needs two.
  - `next` (since 2026-12-15) is the one to use on the way to 0.4.0 and its first limits: it reads the
    ledger, says which of the steps in sections 3 and 5 comes next, and takes it, both signatures
    included. It can be run again after anything, and it is what to run again when the notice is over;
    in the last quarter of an hour before that it waits by itself. The first limits are 5 USDC for one
    link and 50 USDC in the whole escrow; `LIMITS="PER_LINK TOTAL"` in front of it takes others.
  - `sign` takes the newest envelope through both signatures: the first key signs
    here, the text goes to the clipboard, the second key signs in Laboratory, and the script reads the
    result from the clipboard itself, checks it and sends it after `MAINNET` is typed.
  - `check FILE` says what an envelope does, whose signatures it carries, and whether it is ready to
    send. It reads only.
  - `send FILE` is for a file signed some other way. It refuses what `check` refuses: an envelope whose
    transaction differs from the one the script built, one whose sequence number is used, one that is
    not signed for mainnet by exactly two of the owner's keys, and an install the mainnet Worker was
    not told about.
- `ops/testnet-owner-rehearsal.sh` - the same steps on testnet with throwaway keys.
- `pnpm -C apps/sponsor governance-proof before|after|status` - the testnet proof: refusals for a
  stranger, the two-key pause, the proposal and its refusals (`before`); the install after the
  notice, a link deposited under the old code and claimed under the new one, a return (`after`).
  Evidence: `evidence/sow3/governance-proof.md`.
- `pnpm -C apps/sponsor owner-pin --network testnet|mainnet [--check]` - who controls the escrow,
  read from the ledger (the owner its instance names; that account's master weight, thresholds and
  signers), as the one line `LUMENDROP_OWNER_PIN` holds in `apps/sponsor/wrangler.toml`. Read-only,
  no key. `--check` exits 1 when the ledger and the pin differ and says what differs (section 8).

## 3. An upgrade (the escrow runs 0.3.0 or later)

1. **Release in public.** Push the `lumen-drop-v<version>` tag; wait for the release workflow to
   publish the wasm with its attestation.
2. **Fetch and check:** `ops/mainnet-owner.sh fetch <version>` - downloads the release's wasm,
   refuses it unless its sha256 is the pin and `gh attestation verify` passes.
3. **Upload:** `PAYER=<a funded identity, not an owner key> ops/mainnet-owner.sh upload <version>`.
4. **Propose:** `ops/mainnet-owner.sh propose <version>` (two keys). The escrow stores
   `{wasm_hash, not_before, proposed_at}` with `not_before = proposed_at + 7 days`, readable by
   anyone (`pending_upgrade`). The watchdog mails a CRITICAL page "Escrow governance event:
   upgrade_proposed" with the install date. Only one proposal can be pending.
5. **Show the refusals:** `ops/mainnet-owner.sh refusals` - by simulation only: an early install
   (#15 `UpgradeTooEarly`), an install of another hash (#16 `UpgradeHashMismatch`) and a second
   proposal (#13 `UpgradePending`) are refused.
6. **The notice week.** Publish the proposal (hash, release, install date). Every link can be
   claimed or returned during it; nothing about the running code changes.
7. **Announce the install to the Worker, BEFORE installing:** set `LUMENDROP_WASM_NEXT =
   "<hash>"` in that network's vars in `apps/sponsor/wrangler.toml` and deploy the Worker.
   Without it the watchdog sees an unexpected code change and halts the sponsor (the wasm
   tripwire, `RUNBOOK_SPONSOR_KEY.md` section 4). On mainnet, commit the line first and deploy that
   commit with its hash as the tag (`npx wrangler deploy --env mainnet --tag <commit>`): the
   script reads the commit from the Worker's `/health` and neither signs nor sends an install it does
   not announce.
8. **Install:** `ops/mainnet-owner.sh install <version>` (two keys), at or after `not_before`. Under
   0.4.0 rules a proposal must be installed within 14 days of `not_before` (#24 `UpgradeLapsed`
   after that; propose again). Under 0.3.0 rules it waits until installed or cancelled. The watchdog
   pages "Escrow governance event: upgraded" and "Escrow runs the announced new code: re-pin the
   Worker", and does not halt.
   If the RPC stays away for more than a few minutes, waiting is safe. The same command also works through a
   second provider (its reads, the simulation and the hash were tried on 2026-12-22, sending was not):
   `STELLAR_RPC_URL=https://soroban-rpc.mainnet.stellar.gateway.fm STELLAR_NETWORK_PASSPHRASE="Public Global Stellar Network ; September 2015" ops/mainnet-owner.sh next`
9. **Re-pin, only after the install:** set `LUMENDROP_WASM_HASH` to the new hash, delete
   `LUMENDROP_WASM_NEXT`, commit. From that commit `pnpm -C apps/sponsor watchdog-preflight --network <net>`
   has to end with `DEPLOY THIS CHECKOUT: yes`; then deploy. The same pin deployed while the escrow still
   runs the old code halts the sponsor at the next quarter hour, claims and take-backs included, and while
   it is halted `ops/mainnet-owner.sh` does not install. The preflight says NO to that, NO to the old pin
   once the new code runs, and NO when it could not read the ledger: then run it again. There is no
   hurry: with the announced hash the watchdog only pages, at most once in six hours, and everything works.
   Afterwards `deploy-check` asks the same of the deployed commit. Note the install transaction next to the
   version in `release-pins.txt`.
10. **Once 0.4.0 runs on mainnet: the links older than the sweep's list.** The Worker lists a link when it
   relays the deposit, on mainnet since 2026-12-15. Three links of 2026-07-26 were older; listed
   this way, they went home on 2026-12-27 (`evidence/sow3/returns-mainnet.md`).
   `next` puts them on the list once the limits are set. By hand: `pnpm -C apps/sponsor return-backfill
   --network mainnet` is a dry run. It found those three until they went home; today it counts them as settled and lists none of
   them. The same with `--store .dev.vars --apply` lists what it finds. All three have to read `listed` or `already-listed`: a run that could not read one from the
   escrow says NOT COMPLETE and exits 1, and is run again half a minute later. The next sweeps (minutes 3, 18, 33 and 48 of every
   hour, two links a run) send them home. Then, for each one, `pnpm -C apps/sponsor return-proof --network
   mainnet --link <id> --deposit <its deposit> --write` writes `evidence/sow3/returns-mainnet.md`. Until
   the second of those sweeps the watchdog may mail once that expired links are overdue: it is right.
11. **The texts.** The public pages, the README and SECURITY.md say it in the words that are true from the
   install on. For 0.4.0 they were prepared on a branch and merged on 2026-12-28 (pull request #110), after
   the first canary run on the new code: a link nobody claims goes back by itself, and every change of the
   code waits seven days. For a later version do the same: write them before the install, with a marker
   for every date that is not known yet (two at signs, a name in capitals, two at signs), and merge when
   `git grep` finds no marker any more.
   Inside the app nothing has to change: those screens ask the escrow.

**The first mainnet install (0.2.0 to 0.3.0) is the exception:** 0.2.0 installs in one step,
with no notice. `ops/mainnet-owner.sh install-030` does it (two keys), after steps 1 to 3 and 7
for 0.3.0. It was the last instant upgrade the escrow accepts, done on 2026-12-19 at 23:49:15 UTC: since then
every change takes steps 1 to 9. The whole way from 0.2.0 to 0.4.0 was rehearsed that evening
with the two released files on that day's mainnet state (`contracts/lumen-drop/rehearsal/README.md`).

**The mainnet Worker must never go back to version `dd9408b4`,** the 2026-10-10 build. It pins the code of
0.2.0 alone and does not know `LUMENDROP_WASM_NEXT`, so its watchdog would halt the sponsor at its next run.
The version to go back to from the Worker that is pinned to 0.4.0 is `7c3e35f8` (the command is in
`RUNBOOK_SPONSOR_KEY.md`, section 5), and from `7c3e35f8` itself it is `fdd817c9`. Both expect 0.3.0 and
have 0.4.0 announced.

## 4. Cancel a proposal

`ops/mainnet-owner.sh cancel` (two keys) withdraws the pending proposal; the watchdog pages
"upgrade_cancelled". Cancel when the proposal was not ours (then treat the owner keys as
compromised: section 7), or when a problem turns up during the notice week. A new proposal waits
its own full seven days.

## 5. Limits (0.4.0 and later)

- `lower_limits(per_link, total)` tightens at once (or sets the first limits); zero refuses every
  new link, like a pause. The watchdog pages "limits_lowered".
- A raise is announced: `propose_limits(per_link, total)`, then `apply_limits(per_link, total)`
  with the same two values, no sooner than seven days and no later than 14 days after
  `not_before` (#25 `LimitsLapsed`). `cancel_limits` withdraws it. The watchdog pages
  "limits_proposed" at CRITICAL: a raise is the one limits change a stolen owner key would want.
- With the script: `next` sets the first ones right after the install (section 2) and writes down what
  the escrow says they are and that it refuses a link one unit over (#17 `OverLinkLimit`), which
  `limits-refusal` does again at any time, by simulation only. `ops/mainnet-owner.sh limits` reads both;
  `limits-lower`, `limits-propose` and `limits-apply` take USDC amounts (`limits-propose 25 500`: 25 per
  link, 500 in escrow); `limits-cancel` withdraws a raise. Each needs two keys, like every owner call.

## 6. The emergency pause

`ops/mainnet-owner.sh pause` (two keys) refuses every NEW link at the contract (`deposit` and
`create_drop` answer OZ error #1000); claims and returns keep working, so nobody's money is held
by a pause. `ops/mainnet-owner.sh unpause` (two keys) lifts it. The watchdog pages both.
Rehearsed on testnet 2026-12-11: one key alone was refused (`txBadAuth`), two keys paused, a
deposit was refused, a claim went through while paused, two other keys unpaused
(`evidence/sow3/governance-proof.md`).

The pause is not the kill switch. The kill switch stops the sponsor's routes in seconds and needs
no signature (`RUNBOOK_SPONSOR_KEY.md` section 4); the pause stops new escrow at the contract and
needs two owner keys. In an incident, halt the sponsor first, then pause if new links must stop
for wallets that call the contract directly.

## 7. What the watchdog says, and what to do

The mainnet Worker has this watchdog since its deploy of 2026-12-15; the build before it knew only some of
these pages.

| Page | Severity | Do |
|---|---|---|
| upgrade_proposed | CRITICAL | Ours: nothing. Not ours: cancel now (section 4), halt the sponsor, move the owner's signers to new keys. |
| limits_proposed | CRITICAL | Same as above. |
| upgrade_cancelled, limits_cancelled, limits_applied, limits_lowered | page | Confirm it was ours. |
| upgraded + "re-pin the Worker" | page | Section 3, step 9. |
| Escrow wasm hash changed (no `LUMENDROP_WASM_NEXT`) | CRITICAL, auto-halt | Not ours: incident (`RUNBOOK_SPONSOR_KEY.md` section 4). Ours but unannounced: re-pin, deploy, then resume. |
| paused, unpaused | page | Confirm it was ours. |
| ownership_transfer, ownership_transfer_completed, ownership_renounced | page | Never planned before an external audit: treat as compromise. |
| Escrow owner's signers or thresholds CHANGED | CRITICAL | Ours (a planned key move): re-pin, section 8. Not ours: somebody holds enough keys to change the account. With two keys you still hold, remove the foreign signer and restore the thresholds, cancel any proposal (section 4), halt the sponsor; then section 8. |
| Escrow OWNER changed | CRITICAL | Never planned before an external audit. The old owner can do nothing any more: halt the sponsor so no new link is made through it, and tell holders of open links to claim or take back inside the seven days any new code must wait. |
| Escrow owner account not found on the ledger | CRITICAL | The account was merged away, or the Worker reads the wrong network. Nobody can pause, propose or cancel until it exists; a re-created account starts on its master key alone, so set the signers and thresholds again before anything else, then section 8. |
| Escrow owner pin does not parse; Escrow owner could not be read | page | The comparison is not running. Print the line (`owner-pin`), fix the pin, deploy. For "could not be read", the page carries the command that asks the contract itself. |
| Escrow USDC is FROZEN by the issuer | CRITICAL | Nothing on our side undoes it, and a halt adds nothing (every claim, take-back and return already fails at the asset contract, before any fee is paid). Confirm with the read-only command in the page, contact the issuer, and say so on the risk page. |
| Escrow USDC balance is open to an issuer clawback | page | Read the issuer's flags on Horizon (the page names the account). A flag set on the balance means the issuer enabled clawback before this balance was first written. |
| Escrow holds LESS USDC than its events account for | CRITICAL | Money left the escrow by a way its contract does not have; two readings of the events agree on it. `pnpm -C apps/sponsor escrow-books --network <net>` names the transaction. If the wasm hash changed too, it is an incident (`RUNBOOK_SPONSOR_KEY.md` section 4). Otherwise pause (section 6), so that no new link goes in, and work out what the open links are owed. It is mailed every six hours until the same amount is paid in to the escrow's address, or until somebody who has explained it deletes `watchdog:books:<escrow>` in the store, which starts the books again from the balance found. |
| Escrow paid a link MORE than it held | CRITICAL | One link was paid twice, or more than was paid into it, and the difference came out of links that are still open. Pause (section 6), read the link's record with the command in the page, and find the fault before anything else: the contract marks a link paid before it pays. Then pay the difference in to the escrow's address, so that every open link can be opened. Mailed once for each such payment. |
| Escrow USDC shortage seen once, not confirmed | page | The second reading of the events did not finish. The next run settles it, as the CRITICAL page above or as nothing; `escrow-books` answers now. |
| Escrow money event could not be read | page | The escrow published an event that moves USDC in a shape the check does not know. After an upgrade of ours: teach `apps/sponsor/src/lib/escrow-books.ts` the new event and deploy. Otherwise read the transaction the page names as a sign of other code in the escrow. |
| Expired links could not be returned and are PARKED; Expired links are overdue for their return | page | The page names the cause it sees and the store key that lists the links. The money is in the escrow for its sender throughout. `POST /v2-return {linkHex, kind}` tries a parked link at once. |
| Base minter balance LOW | page | Send ETH on the chain the page names to the address it names. Until then the Worker offers no mint of its own, and a transfer to Base goes only where Circle forwards it. |
| Transfers to Base are waiting for their mint | page | Money left Stellar over an hour ago and has not arrived on Base. The page says why the Worker does not mint (its balance, gas over the ceiling, the day's limit, a halt, Base not answering) or that the log lines `[base-mint]` do. To finish one by hand: `GET /cctp-burn/status?hash=<burn>` gives the message and the attestation, anybody submits both to `receiveMessage` on the contract the page names, and the money lands where the burn says. Then take the burn off the list with the command in the page if the Worker had given it up. |
| Base minter key is set and unusable | page | Set the secret `CCTP_BASE_MINTER_KEY` again, or delete it to switch the Worker's own mint off. |

One key cannot propose, install, pause or transfer anything: the account needs two signatures.
If two keys were stolen, the seven-day notice is the guarantee that remains: no new code can run
before every holder of a link has had seven days, and a page, to claim it or take it back.

None of the owner, freeze, books, return or Base pages halts the sponsor. Only two findings do, both CRITICAL:
the sponsor account sourcing an operation outside its allowlist, and the escrow running code that
was not announced. "Sponsor AUTO-HALTED by the watchdog" (or "auto-halt FAILED", when the store
refused the write and the sponsor is still running) arrives in the same mail.

## 8. The owner's keys: a planned change of signers, and the pin

Who can act as the owner is decided by the owner ACCOUNT, not by the contract: its signers, their
weights and its thresholds. A contract call needs the MEDIUM threshold; changing the signers needs
the HIGH one. A change there emits no contract event and changes no code, so the only thing that
notices is the watchdog's comparison of the ledger with `LUMENDROP_OWNER_PIN` (one line per
network in `apps/sponsor/wrangler.toml`, written and parsed by `apps/sponsor/src/lib/owner-watch.ts`):

```
v1 owner=G... master=1 thresholds=2/2/2 signers=GA...:1,GB...:1
```

`master` is the owner key's own weight, `thresholds` are low/medium/high, `signers` are the other
keys with their weights, sorted. Any difference is a CRITICAL mail every six hours until the pin
and the ledger agree again. It never halts the sponsor.

A planned change (moving a key to another device REPLACES a signer; adding a co-signer; raising a
threshold), in this order:

1. Change the signers with two of the current keys, as one `SetOptions` on the owner account
   (Stellar Lab or the wallet that holds the keys). Keep every threshold at 2 or above and never
   leave one key with weight 2: the page would say "ONE key alone" and it would be right.
2. Read what the ledger now holds: `pnpm -C apps/sponsor owner-pin --network <net>`. Check the line
   against what you meant to do, key by key.
3. Paste the line into `LUMENDROP_OWNER_PIN` for that network, commit it and deploy that commit
   (`npx wrangler deploy --tag <commit>` for testnet, the same with `--env mainnet` for mainnet).
4. `pnpm -C apps/sponsor owner-pin --network <net> --check` exits 0, and the next watchdog run's
   "Escrow owner" line ends "As expected (pinned)".

Between steps 1 and 3 the watchdog pages CRITICAL once: that page is the proof the check works,
and it carries the new line ready to paste. If such a page arrives and nobody changed anything,
it is not a drill: see the table in section 7.

A Worker with no pin keeps the first line it sees in the store (`watchdog:owner:<escrow>`) and
compares later runs with that. It is the fallback, not the design: whoever can write the store
can move that baseline, and nobody reviewed it in a diff. Both Workers are pinned.
