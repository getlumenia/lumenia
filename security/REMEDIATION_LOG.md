# Remediation log of our own reviews

This log lists the findings of Lumenia's own security and readiness reviews, with what was done
about each one. The reviews were AI-assisted self-reviews by the project. They are not audits, and
no third-party audit has been done yet.

The reviews themselves are private working documents. This log copies their findings, not their
context. Threat IDs (`Tamper.4`, `DoS.10`, ...) point to [THREAT_MODEL.md](THREAT_MODEL.md) and
monitor IDs to [MONITORING_PLAN.md](MONITORING_PLAN.md).

## Sources

| Date | Review | Finding IDs in this log |
|---|---|---|
| 2026-10-11 | Production-readiness review, the first full pass over the repository | Merged into the 2026-11-02 numbering |
| 2026-10-20 | Follow-up review of the same code; seven new high findings | Merged into the 2026-11-02 numbering |
| 2026-11-02 | Consolidated review: the two above, deduplicated, plus its own findings | `P0-n`, `P1-n`, `P2-n` |
| 2026-11-08 | Delta review on top of 2026-11-02 | `N1` to `N5`, `S1` to `S7`, `W1` to `W6`, `PITCH-n` |
| 2026-11-10 | Fix commits on `main`: `da04a00`, `fade065`, `2b899a3`, `511a7fb`, `416327d`, `56677cd`, `8a25b66`, with `2cc779e`, `3cc07c4` and `d262726` | (fixes) |
| 2026-12-11 | This package's review, and a re-check of every row below | `PK-n` |
| 2026-12-11 | Review of the failover layer, the same evening | `FO-n` |
| 2026-12-11 | Adversarial review of the Worker's own mint on Base, the same night | `BM-n` |
| 2026-12-13 | A re-read of this package against the committed files | `PK-20` |
| 2026-12-14 | Browser tests of the web app against the live testnet Worker | `PK-21` |

The "Found" column gives the review that first recorded the finding.

## How the statuses were checked

Every row was re-checked on 2026-12-11, between 20:38 and 21:15 UTC:

- the cited lines, read in the working tree on top of commit `02ca480`;
- the deployed Workers' public `/health` (testnet version `e9990d9f`, deployed 2026-12-11 18:43:52
  UTC; mainnet version `dd9408b4`, tag `c961c69`, deployed 2026-10-10);
- the ledger (`stellar contract fetch`, simulations, Horizon);
- GitHub (workflow runs, issues, rulesets, Dependabot, repository security settings), read-only.

Changed on 2026-12-12: rows PK-2, PK-4, PK-6, PK-7, PK-11, PK-12, PK-17 and PK-18 were closed, and
section 7 was added. The testnet Worker was redeployed from the working tree as version `f30c0ad0` on
2026-12-11 at 23:59:42 UTC, after the full offline gate (69 commands) passed; the post-deploy check
(`evidence/sow3/deploy-check.md`) and the live integration test (6/6) passed on it. No other row
was re-read that day.

Changed on 2026-12-13: PK-19, after the first runs of CI's `contract-pin` job on the public
runner; P1-55, after the missing test was added and the mutation run repeated; and PK-20, which is
new. No other row was re-read that day.

Changed on 2026-12-14: PK-3, after the fuzzer and the scanner ran on 0.4.0; PK-8, which the commits of
the day before had closed; PK-15, after the testnet Worker was redeployed from a commit (version
`06a5727e`); and PK-21, which is new: a fault found, fixed and redeployed on testnet that morning. No
other row was re-read that day.

Two caveats apply to the whole log:

- **The working tree was being edited while this log was written.** Fixes marked "uncommitted"
  exist only in the working tree. They become part of the record when the owner commits them,
  before cutting the tag.
  They were committed on 2026-12-13, together with this log (branch `sow3/engineering`, pull
  request #72, the commits after `6735f11`). The rows keep the words they were checked with: read
  "uncommitted" and "in the working tree" as "in those commits". Committing deployed nothing.
  Two rows are about the commits themselves: they carry what PK-8 asks for, and PK-15 still
  needs the redeploy from them.
- **The testnet Worker was deployed from an uncommitted tree** until 2026-12-14 (PK-15). Where a row
  names version `e9990d9f` or `f30c0ad0`, the repository alone cannot prove which edits that version
  carried. Since then it runs a commit of the branch, and `/health` names it.

## Status words

- **fixed**: closed in a commit on `main`, live where it applies.
- **fixed, testnet only**: closed in code and live on the testnet Worker. The mainnet Worker still
  runs the 2026-10-10 build (PK-10), or mainnet still runs LumenDrop 0.2.0.
- **fixed, uncommitted**: closed in the working tree and checked by the tests the row names. Not
  committed when the row was checked (committed on 2026-12-13 with this log, see the caveats
  above). Unless its row or its section says otherwise, it is not deployed either.
- **partly fixed**: part of the finding is closed; the row says what remains.
- **open**: not fixed.
- **owner action**: closing it needs a step only the owner can take (keys, accounts, deploys, store
  or provider settings).
- **not verifiable**: the repository and public reads cannot show the state.

Severity is each review's own grade. P0 means "must be fixed before more real money is exposed",
P1 "should be fixed", P2 "tidy-up". The 2026-11-08 and 2026-12-11 reviews used high, medium and
low.

## Summary

| Section | Rows | fixed | fixed, testnet only | fixed, uncommitted | partly fixed | open | owner action | not verifiable |
|---|---|---|---|---|---|---|---|---|
| P0 (2026-11-02) | 23 | 15 | 7 | 0 | 0 | 0 | 1 | 0 |
| Delta review, 2026-11-08 | 20 | 5 | 6 | 0 | 6 | 0 | 3 | 0 |
| Sponsor, ops, CI, contract (P1, P2) | 40 | 2 | 1 | 0 | 7 | 29 | 0 | 1 |
| Web client and extension (P1, P2) | 29 | 0 | 0 | 0 | 1 | 27 | 1 | 0 |
| Package review, 2026-12-11 | 21 | 3 | 6 | 7 | 1 | 3 | 1 | 0 |
| Failover review, 2026-12-11 | 5 | 0 | 0 | 5 | 0 | 0 | 0 | 0 |
| Base mint review, 2026-12-11 | 21 | 0 | 0 | 15 | 1 | 5 | 0 | 0 |
| **Total** | **159** | **25** | **20** | **27** | **16** | **64** | **6** | **1** |

In short: of 159 rows, 72 are closed in code (25 wherever they apply, 20 on testnet only, 27 in the working tree only when they were checked), 16 are partly fixed, 64 are open, 6 wait on an owner action, and 1 cannot be verified.

## 1. P0 findings (2026-11-02 numbering)

| ID | Found | Severity | Component | Finding | Fix | Status |
|---|---|---|---|---|---|---|
| P0-1 | 2026-10-11 | P0 | web, /send | A tab closed between the funding request and its reply lost the only copy of a funded link. | The link and its record are kept before the request is posted (`2b899a3`). | fixed |
| P0-2 | 2026-10-11 | P0 | web, /send | After an uncertain funding answer only the encrypted link was kept. A link that landed later had no record, so activity, notifications and take-back never saw it. | A record is written before posting, and the escrow is re-checked (`2b899a3`). | fixed |
| P0-3 | 2026-10-20 | P0 | web, /send | The "don't send it again" guard lived in React state, so leaving the page and coming back allowed a second send. | `2b899a3` | fixed |
| P0-4 | 2026-10-20 | P0 | web, /group | P0-1 for group links. | `2b899a3` | fixed |
| P0-5 | 2026-10-20 | P0 | web, /group | P0-2 for group links: a group link that landed later was never listed or offered back. | `2b899a3` | fixed |
| P0-6 | 2026-10-11 | P0 | agent tool (MCP) | `create_payment_link` kept nothing before the request and had no error path, so an uncertain funding answer lost the link. | The link is kept first, and an undecided deposit returns it (`2b899a3`). | fixed |
| P0-7 | 2026-10-11 | P0 | web, claim | A failed save of the claim key was swallowed, and the claim was still relayed into an account nobody held a key for. | A failed key save stops the claim before the relay (`apps/web/lib/claim-key.ts`, `2b899a3`). | fixed |
| P0-8 | 2026-10-20 | P0 | web, claim | A resumed claim reused the stored payout without its key: "Leave this device" and a reopen paid into a keyless account. | A claim resumes only when the keystore holds the payout's key (`2b899a3`). | fixed |
| P0-9 | 2026-10-11 | P0 | web, home | A failed Horizon read showed a $0.00 balance and "No activity yet". | Loading, unreadable and stale states; never $0.00 for a value the ledger did not give (`511a7fb`). | fixed |
| P0-10 | 2026-10-11 | P0 | web, /sent | A link the sender took back read "Received". | `511a7fb` | fixed |
| P0-11 | 2026-10-11 | P0 | web, /send-out | A typed reference tag (memo) for an exchange address could be dropped without a word. | A tag that cannot be sent is refused before signing (`511a7fb`). | fixed |
| P0-12 | 2026-10-20 | P0 | extension | "Forget this account" wiped the link records of accounts switched away from, the only take-back path for their escrowed money. | Scoped to the held account (`416327d`); shipped in extension 0.1.5 (`281d58f`). | fixed |
| P0-13 | 2026-10-11 | P0 | watchdog | The stolen-key tripwire was a denylist of nine operation types. A funded `create_account`, a call into another contract, a `change_trust` or a liquidity-pool deposit by the sponsor never paged or halted. | An allowlist of sponsor-sourced shapes (`fade065`). | fixed, testnet only |
| P0-14 | 2026-10-11 | P0 | watchdog | The governance event names did not match what the OpenZeppelin modules emit, so a hostile ownership transfer started unpaged. | Names read from the vendored OpenZeppelin 0.7.2 source; `upgrade_proposed` pages CRITICAL (`fade065`). A second event inside the cooldown is now mailed too (PK-9, uncommitted). | fixed, testnet only |
| P0-15 | 2026-10-11 | P0 | sponsor, mail | The mail-sending routes had no per-target cap and shared the mail quota with the watchdog's pages, so one client could exhaust it. | Day caps per route, per inbox and in total, the total kept under the provider's free quota (`apps/sponsor/src/lib/mail-budget.ts`, `fade065`). | fixed, testnet only |
| P0-16 | 2026-10-11 | P0 | sponsor, routes | Name lookups (`GET /handle`, `/handle-of`, `/federation`, the OAuth callback) had no limiter and reached the shared store. Exhausting the store fails mainnet's caps and pilot closed, while the halt read fails open. | Metered per IP, with a short cache (`fade065`). | fixed, testnet only |
| P0-17 | 2026-10-11 | P0 | name registry | Lookalikes of reserved names (a trailing underscore, a digit for a letter) could be claimed. | Skeleton matching of official and brand words (`apps/sponsor/src/lib/handles.ts`, `fade065`). | fixed, testnet only |
| P0-18 | 2026-10-20 | P0 | ops script | The mainnet demo script funded real escrow before the link secret was saved anywhere, and told the operator to overwrite the live sponsor secret. | `apps/sponsor/src/mainnet-demo.ts` (`fade065`). | fixed |
| P0-19 | 2026-10-20 | P0 | sponsor signer | The KMS cutover has never run on either network, and its script broke on the macOS shell after its first on-chain step. Both Workers sign with an environment hot key. | Shell fix (`ops/kms/cutover.sh`, `56677cd`). The cutover itself has not been run. | owner action |
| P0-20 | 2026-11-02 | P0 | contract | Two of the three owner keys could install new bytecode within one ledger, with no notice and no event. | LumenDrop 0.3.0: propose, wait seven days, upgrade to the same hash (`da04a00`). 0.4.0 keeps this and adds a 14-day proposal window. | fixed, testnet only (testnet runs 0.3.0; mainnet still runs 0.2.0) |
| P0-21 | 2026-10-20 | P0 | runbook | The documented emergency pause used a single non-owner key, which fails against a 2-of-3 owner, and had never been rehearsed. | Multisig steps in the runbook (`56677cd`). A two-signature pause and unpause were rehearsed on testnet on 2026-12-11 (`evidence/sow3/testnet-owner-rehearsal.md`). `ops/RUNBOOK_MAINNET_DEMO.md:256` still says "not rehearsed". | fixed, testnet only |
| P0-22 | 2026-11-02 | P0 | CI | `cargo audit` failed every run on RUSTSEC-2026-0387 (crypto-bigint, host-only), which blocked every Dependabot pull request. | A dated ignore (`2cc779e`). A second dated ignore, RUSTSEC-2026-0620, is in the working tree only (PK-8). | fixed |
| P0-23 | 2026-11-02 | P0 | web dependencies | next 16.3.8 carried four critical advisories and one high; sharp resolved below its floor. | next 16.4.6 and sharp 0.35.5 (`8a25b66`). | fixed |

## 2. Delta review of 2026-11-08

| ID | Found | Severity | Component | Finding | Fix | Status |
|---|---|---|---|---|---|---|
| N1 | 2026-11-08 | high | escrow state | The mainnet escrow's USDC balance entry was due to expire around 2026-11-29, and nothing watched it. | Extended by hand to ledger 68,409,016 (about 2027-05-03). The watchdog reads the entry (`fade065`), and the keeper extends it (uncommitted). The mainnet Worker reads neither (PK-10). | fixed, testnet only |
| N2 | 2026-11-08 | medium | owner keys | The mainnet owner account's home domain is `lobstr.co`, so its master key was once imported into a wallet app, while the docs describe a cold wallet. One person holds all three signer keys. | None. The home domain still read `lobstr.co` on 2026-12-11. | owner action |
| N3 | 2026-11-08 | medium | monitoring | GitHub fires the heartbeat workflow a few times a day, not every 30 minutes, so a dead watchdog can go unseen for half a day. | A second watcher on another host (`ops/monitor/second-watcher/`, uncommitted, installed nowhere). | partly fixed |
| N4 | 2026-11-08 | medium | repository | Secret scanning, push protection and validity checks were off on the public repository. | Secret scanning and push protection are on. Validity checks and non-provider patterns are still off. | partly fixed |
| N5 | 2026-11-08 | medium | dependencies | Ten new Dependabot alerts since 2026-11-02, including criticals with no fix pull request. | Most closed by `8a25b66`. shell-quote remains, as a development-only dependency of the extension's build tool. | partly fixed |
| S1 | 2026-11-08 | high | sponsor relays | The relays could pay for an attacker's transaction that fails after simulation (an inner transaction without the sender's own authorization), and the day's fee budget then refuses everyone's exits. | `refuseUnauthorizedInner`: every authorization entry must be source-account credentials matching the simulation's (`apps/sponsor/src/lib/soroban-relay.ts`, `fade065`). | fixed, testnet only |
| S2 | 2026-11-08 | medium | store | Only the halt read had a deadline; every other store call could stall. | A 2-second deadline on every store call (`apps/sponsor/src/lib/store-fetch.ts`, `fade065`). | fixed, testnet only |
| S3 | 2026-11-08 | medium | watchdog | During a store outage every check paged on every run and spent the mail quota. | One page per outage after a 45-minute grace; cooldowns also kept in the isolate's memory (`fade065`). | fixed, testnet only |
| S4 | 2026-11-08 | medium | anti-drain | The `/send-link` policy pinned neither which claimant is unconditional nor the sender's predicate, and nothing bounded the number of sponsored sends. | The shape is pinned, and a day budget of sends applies (mainnet 40 a day, 5 per sender), failing closed on mainnet (`apps/sponsor/src/lib/send-budget.ts`, `fade065`). | fixed, testnet only |
| S5 | 2026-11-08 | medium | sponsor routes | Every metered request, refused ones included, writes to the store, so an unauthenticated flood can spend the store's quota. | Needs a rate rule at the edge, in front of the Worker. | owner action |
| S6 | 2026-11-08 | low | data providers | Both Workers used only SDF's public Horizon and RPC, and the value routes retry nothing. | Second providers with automatic failover (`apps/sponsor/src/lib/failover.ts`, `apps/web/lib/failover.ts`, uncommitted), reviewed the same day (section 6) and checked live with reads on 2026-12-11 (`evidence/sow3/failover-live.md`). Not deployed. | partly fixed |
| S7 | 2026-11-08 | low | sponsor routes | Rate-limit and pilot keys embedded unvalidated strings from the request body. | Account IDs are validated before any key is built (`fade065`). | fixed, testnet only |
| W1 | 2026-11-08 | medium | web transaction guard | A muxed (`M`) source equal to the user's own key passed the client's check on sponsor-built transactions. | The guard decodes `M` addresses first (`apps/web/lib/tx-guard.ts`, `2b899a3`). | fixed |
| W2 | 2026-11-08 | medium | web, funding | Any non-OK answer to a funding request said "nothing moved", which invited a second send. | 5xx, 408 and empty answers go to the escrow re-check (`2b899a3`). | fixed |
| W3 | 2026-11-08 | medium | web, claim | In an iOS in-app browser the only key is saved in that app's own storage. | A warning, the backup step first, and an open-in-browser step (`apps/web/lib/webview.ts`, `2b899a3`). Not checked on a real phone. | partly fixed |
| W4 | 2026-11-08 | low | web secrets | Secrets were zeroed only on success paths. | Zeroing in `finally` blocks (`2b899a3`). | fixed |
| W5 | 2026-11-08 | low | web logs | An uncertain funding error was logged with the full claim URL, secret included. | Only the error class and record id are logged, and a test scans every console call (`2b899a3`). | fixed |
| W6 | 2026-11-08 | low | web links | Links were minted against the page's own origin, so a link made on a preview or `www` host pointed there. | Minted against `NEXT_PUBLIC_SITE_URL` (`2b899a3`). The `www` to apex redirect is not set. | partly fixed |
| PITCH-3 | 2026-11-08 | medium | public deck | The deck's "non-custodial" footnote did not mention that Circle can freeze USDC. | The footnote names the freeze power (`56677cd`). | fixed |
| PITCH-5 | 2026-11-08 | medium | public deck | The deck's contact is a personal mail address, shipped in the page bundle. | Needs a role address. | owner action |

The other deck findings were about the accuracy of public copy, not security. They were fixed in
`56677cd`, except that the deck still names extension 0.1.4 while 0.1.5 is the current release.
N6 and N7 were local tooling notes.

## 3. Sponsor, operations, CI and contract (P1 and P2)

| ID | Found | Severity | Component | Finding | Fix | Status |
|---|---|---|---|---|---|---|
| P1-3 | 2026-10-20 | P1 | ops script | `mainnet-claim-test` pays 0.5 USDC and 1.5 XLM of sponsor reserve into a random key whose secret is never saved. | | open |
| P1-4 | 2026-10-11 | P1 | watchdog mail | A refused mail (quota, revoked key, unverified sender) is only logged, while `/health` and the heartbeat check only that the mail settings exist. | | open |
| P1-13 | 2026-10-20 | P1 | pilot and backup routes | The unsigned legacy pilot-request path is open unless `PILOT_REQUIRE_PROOF=1`, and unsigned first backups are accepted unless `RECOVERY_REQUIRE_OWNER` is set. | Whether the live Workers set these secrets cannot be read. | not verifiable |
| P1-14 | 2026-10-20 | P1 | rate limits | The per-account limit is keyed on an unauthenticated body field before any signature check, so anyone who knows a sender's public key can lock that sender out of the value routes (DoS.3). | | open |
| P1-15 | 2026-10-11 | P1 | rate limits | Rate-limit window keys carry no network tag, so testnet traffic spends the mainnet windows if both Workers share one store. | Whether they share a store cannot be read from the repository. | open |
| P1-16 | 2026-10-20 | P1 | rate limits | `/waitlist`, `/demo-link`, `/cctp-relay` and `GET /events/summary` share the default per-IP bucket with the money routes. | | open |
| P1-17 | 2026-10-20 | P1 | mail | Notify-me lists grow without bound, with one owner mail per new address, and `/recovery-otp` answered "ok" when the mail was refused. | The mail budget bounds the sends, and `/recovery-otp` now answers 429 or 503 (`fade065`). The lists still grow without bound. | partly fixed |
| P1-18 | 2026-10-11 | P1 | backup codes | The code-check budget is spent before the record is read, so twelve wrong guesses lock an address's owner out of backup and restore for an hour, again and again (DoS.3). | | open |
| P1-19 | 2026-10-11 | P1 | identity links | The 5-minute OAuth ticket is returned in a URL query string (Info.4). | | open |
| P1-20 | 2026-10-20 | P1 | relays | Claims of one link are not serialised. Concurrent `/v2-claim` calls all pass simulation, the losers fail on chain, and the sponsor pays each fee (DoS.2). | | open |
| P1-47 | 2026-10-11 | P1 | CI | No deploy triggers the live claim regression; it runs nightly only, and its issue is never closed. Issue #69 has been open since 2026-12-09, while the runs since 2026-12-10 pass. | | open |
| P1-48 | 2026-10-11 | P1 | monitoring | The heartbeat workflow fires hours apart, and it reads neither `ok` nor `signer.available`. | A second watcher was written (uncommitted, installed nowhere). Neither heartbeat reads `ok` or `signer.available`. | partly fixed |
| P1-49 | 2026-10-11 | P1 | repository | No required status check on `main` (the ruleset blocks deletion and force-push only), so a push deploys the web app whether CI is red or not. | | open |
| P1-50 | 2026-10-11 | P1 | repository | GitHub secret scanning and push protection were off, and gitleaks runs only after a push. | Both are on (N4). Validity checks are off. | partly fixed |
| P1-51 | 2026-10-11 | P1 | dependencies | The Dependabot backlog. On 2026-12-11: 102 open alerts (2 critical, 41 high, 49 medium, 10 low) and 13 open pull requests; the last merge was on 2026-09-27; `dependabot.yml` has no cargo entry. One of the two criticals is in a component outside this package's scope. | | open |
| P1-52 | 2026-10-11 | P1 | CI | Scout cannot build its detectors (an upstream break since 2026-07-27), and the weekly contract-security workflow cannot fail. | | open |
| P1-53 | 2026-11-02 | P1 | build | The two networks' pins came from different CLI versions for the same source, and no CI job rebuilt and compared a hash. | CI pins stellar-cli 30.0.1 (`3cc07c4`). The release workflow compares the built hash with `release-pins.txt` (uncommitted, never run). The mainnet pin reproduces with `ops/wasm-normalize-cliver.py`. CI still builds with a floating toolchain (PK-19). | partly fixed |
| P1-54 | 2026-11-02 | P1 | contract | The seven-day timelock was justified by seven-day links, but the contract accepted expiry up to 30 days. | `MAX_EXPIRY_HORIZON` is 7 days plus 1 hour (`da04a00`). Mainnet's 0.2.0 still accepts 30 days. | fixed, testnet only |
| P1-55 | 2026-10-11 | P1 | contract tests | The one missed mutant (`\|\|` to `&&` in the `DropEmpty` guard of `claim_share`) is not equivalent: a pool can keep a leftover, and the mutant pays one more share. The comment calls the second arm redundant and the mutant equivalent. | The shipped code is correct. The deterministic test was added on 2026-12-13: `pool_with_a_leftover_refuses_a_claim_past_its_slots` in `src/test.rs` (5 over 3 slots: a fourth claim is refused and the sender takes back the leftover). It fails on the mutant, and the mutation run now catches all 112 viable mutants ([TOOL_OUTPUTS.md](TOOL_OUTPUTS.md), rows 19 and 20). **What remains:** the comment at `src/lib.rs:575-580` still calls the mutant equivalent. `lib.rs` is frozen at the pinned and proposed 0.4.0 build, so the comment is corrected with the next contract version. | partly fixed |
| P1-56 | 2026-10-11 | P1 | contract tests | Archiving then restoring an unclaimed link is asserted harmless and never exercised. | | open |
| P1-57 | 2026-10-11 | P1 | contract README | The crate that holds mainnet USDC said "TESTNET only" and described a timelock that did not exist. | README rewritten (`da04a00`). It has since drifted again (PK-7). | fixed |
| P1-58 | 2026-11-02 | P1 | review package | The earlier handoff package for an external review was stale (an archived contract id, old counts, an upgrade flow the code lacked) and not frozen. | This package replaces it. It closes when the owner commits and tags it. | open |
| P1-61 | 2026-11-02 | P1 | public pages | The public organization profile and security policy described an earlier system (testnet only, no real money, Claimable Balance links). | | open |
| P1-63 | 2026-10-11 | P1 | local docs | The governance documents kept outside the public repository still describe one cold owner key that is also the sponsor key, and other superseded facts. | | open |
| P1-64 | 2026-10-20 | P1 | owner runbook | The owner runbook (outside the public repository) records a signer that is not on chain, and advises importing the sponsor hot secret into a browser wallet on the laptop. | | open |
| P1-65 | 2026-10-20 | P1 | monitor configs | The OpenZeppelin Monitor drafts named the archived testnet escrow and a placeholder sponsor, could not load, and one rule matched every transaction. | Rewritten for v1.7.0 against the current addresses (`ops/monitor/`, uncommitted). Never run. | partly fixed |
| P1-66 | 2026-10-20 | P1 | ops CLIs | Two check CLIs never compare the target Worker's network with the one they build for, and ask no confirmation on mainnet. | | open |
| P1-67 | 2026-11-02 | P1 | governance proof | The governance proof performed a real upgrade of the live testnet escrow to whatever hash the shell held, with no dry run or check. | Rewritten for propose, wait, upgrade (`apps/sponsor/src/lumendrop-governance-proof.ts`, uncommitted). | partly fixed |
| P1-68 | 2026-10-20 | P1 | CCTP evidence | Spike 4 cannot fail (it prints PROVEN unconditionally), its burn was only simulated, and documents cite it as the CCTP fallback. | The cited lines are unchanged. | open |
| P1-70 | 2026-10-20 | P1 | relay tests | The relay's "mainnet" test section runs with testnet caps, so the $5 cap is never asserted, and two suites cannot run. | | open |
| P1-71 | 2026-10-11 | P1 | watchdog tests | The watchdog's fixture fed only `paused` and no value fields, so the suite stayed green while the tripwire was blind. | Fixtures for every allowed and forbidden shape (`fade065`). | fixed |
| P1-74 | 2026-10-20 | P1 | test harnesses | No suite pins an expected count: a suite can print PASS at 0 of 0, and CI reads exit codes only. | | open |
| P2-30 | 2026-10-20 | P2 | sponsor onboarding | A pilot slot is reserved before validation, with a best-effort give-back; a channel account can be named as a recipient; fees have no surge headroom. | | open |
| P2-31 | 2026-10-20 | P2 | sponsor cash-out | The sponsor fee-bumps cash-outs for any wallet that sets the device flag, bounded only by the day budget, whose exhaustion also blocks exits. | | open |
| P2-32 | 2026-10-20 | P2 | anti-drain | A liquidity-pool trustline throws a TypeError (still a refusal); the signer is not strict by default; one branch is unreachable. | | open |
| P2-33 | 2026-10-11 | P2 | pilot | A revocation leaves a seen marker, and the approval token does not include the network (safe while the token differs per Worker). | | open |
| P2-34 | 2026-10-11 | P2 | watchdog | An archived code entry is filtered out of the expiry check; operation reads omit failed transactions; after about 24 hours blind, the cursor skips a range it never reported. | | open |
| P2-35 | 2026-10-11 | P2 | sponsor | Channel lease keys carry no network prefix (harmless while each network has its own keys), and `/events` is unauthenticated, so the funnel counts can be inflated. | | open |
| P2-43 | 2026-10-11 | P2 | contract, policy | Tidy-up items: the short security policy (`.github/SECURITY.md`) names the archived testnet escrow; a 1-stroop single link can shadow a group link's id (DoS.7); `claim` and `claim_share` extend the lifetime of a record they just closed; an unused error variant; dead code. | | open |
| P2-44 | 2026-10-11 | P2 | ops docs, CI | Contradictions in the state-expiry runbook; the live-claim issue never closes on its own; gitleaks is installed without a checksum. | | open |

## 4. Web client and extension (P1 and P2)

| ID | Found | Severity | Component | Finding | Fix | Status |
|---|---|---|---|---|---|---|
| P1-1 | 2026-11-02 | P1 | web, claim resume | The resume check answers "taken" for any positive balance on the latched payout, although a first claimant's payout becomes the home account that other links also pay into. | | open |
| P1-2 | 2026-10-11 | P1 | web, claim resume | The resume decision ignores the latch's state, so a payout that was swept out reads as missed and resumes. | | open |
| P1-5 | 2026-10-11 | P1 | web, device | "Leave this device" clears keys and backups but leaves every sent bearer link recallable from /sent by the next holder of the device. | | open |
| P1-6 | 2026-10-11 | P1 | web, trust copy | Trust pages say the money waits in a Claimable Balance "we have no power to move", while every /send link is held by an owner-upgradeable escrow contract. | | open |
| P1-9 | 2026-10-11 | P1 | web, external wallets | The external-wallet signer signs a copy, and its callers submit the unsigned original. It is behind a flag and not live. | | open |
| P1-11 | 2026-10-11 | P1 | agent tool (MCP) | `list_reclaimable` reads browser storage from Node, so the agent is always told there is nothing to take back. | | open |
| P1-12 | 2026-10-11 | P1 | agent tool (MCP) | The sponsor URL precedence can send a mainnet funding request to the testnet Worker; there is no confirmation step and no budget beyond 100 per call; expiry was allowed up to 720 hours. | Expiry capped at 168 hours (`2b899a3`). The rest is unchanged. | partly fixed |
| P1-21 | 2026-10-11 | P1 | key storage | `navigator.storage.persist()` is never requested, so a key not yet backed up lives in storage the browser may evict (DoS.11). | | open |
| P1-24 | 2026-10-11 | P1 | web, amounts | Sub-cent amounts render as $0.00; the pilot's median payment is $0.002. | | open |
| P1-26 | 2026-10-11 | P1 | web, claim errors | A contract refusal at relay simulation falls to the retryable path, and each retry can open another sponsored account. | A mapping for 0.4.0's expired-link refusal exists, uncommitted. | open |
| P1-27 | 2026-10-11 | P1 | web, claim errors | A Claimable Balance the sender took back is reported as "You already have this money". | | open |
| P1-34 | 2026-10-11 | P1 | web, CCTP inbound | The bring step has no in-flight guard (a second tap starts a second approve and burn), and the burn hash lives only in React state. | | open |
| P1-35 | 2026-10-20 | P1 | web, convert | After an undecided conversion, any rise in the balance is reported as success. | | open |
| P1-37 | 2026-10-11 | P1 | web, requests | A request link is unsigned, yet the pay screen and its title assert "<name> is asking for $X" (Spoof.4). | `apps/web/app/(app)/r/[id]/page.tsx:27` is unchanged. | open |
| P1-39 | 2026-10-11 | P1 | web, backups | Adding a Face ID backup enrols a new passkey before the updated box is stored, so an abandoned re-backup strands both Face ID paths. The external-wallet signer never checks which key signed. | | open |
| P1-42 | 2026-10-11 | P1 | web, accounts | A user record is saved before the account opens, so a failed open leaves a ghost record that can become the home account. | | open |
| P1-44 | 2026-10-11 | P1 | web, trust copy | Guides overstate: "Nobody else, including us" for an owner-upgradeable escrow, and a credential said to be needed to claim. | | open |
| P1-45 | 2026-10-11 | P1 | recovery crypto | The key-derivation label for the passkey alias proof is declared a permanent wire format, but no frozen test vector pins it. | | open |
| P1-46 | 2026-10-11 | P1 | web e2e | The only backup-to-restore browser test is red (a typographic ellipsis against ASCII dots in `apps/web/e2e/recovery.spec.ts:81`) and runs in no workflow. | | open |
| P1-72 | 2026-10-20 | P1 | extension store text | The store text says "never with us" without mentioning the owner-upgradeable escrow. The extension now also calls `/v2-return`, which the store text does not mention. | | open |
| P1-75 | 2026-10-11 | P1 | extension popup | On reopen, the newest confirmed link is shown as ready whatever network the header shows, and the link-password default carries across networks. | | open |
| P2-1 | 2026-10-20 | P2 | web, link records | A failed save of a link is swallowed, yet the migration deletes the plaintext copy; `forgetAllLinks` has no caller. | | open |
| P2-6 | 2026-10-11 | P2 | web, sponsor client | A fee-bump envelope from the sponsor would be misread and filed as a retryable error. | | open |
| P2-11 | 2026-10-11 | P2 | web, restore | Restoring with Face ID downgrades a Phase 2 record and never records which backup it used. | | open |
| P2-13 | 2026-10-11 | P2 | web, cash-out | The cash-out confirmation relies on React state as its in-flight guard, so a fast double tap can send twice. | `confirm()` in `apps/web/app/(app)/send-out/page.tsx` still has no synchronous guard. | open |
| P2-16 | 2026-10-11 | P2 | web, Claimable Balance claim page | A damaged key in the link fragment leaves the claimant undefined, and the claim fails forever on "Try again". | | open |
| P2-21 | 2026-10-11 | P2 | web, development routes | Development routes write into the real keystore (they answer 404 in production). | | open |
| P2-23 | 2026-11-02 | P2 | public pages | A public copy of a submitted document carries the maintainer's personal contact address. | | owner action |
| P2-39 | 2026-10-20 | P2 | extension | Forget's not-backed-up check reads `backupView().needed` alone, and the send counters pass the same id twice. | `apps/extension/src/background/router.ts:291` is unchanged. | open |

## 5. Findings of the 2026-12-11 package review

| ID | Found | Severity | Component | Finding | Fix | Status |
|---|---|---|---|---|---|---|
| PK-1 | 2026-12-11 | medium | web, claim | The web client signed the `claim_message` bytes an RPC simulation returns (`claimV2` in `apps/web/lib/lumendrop.ts`, committed in `5a9053d`) without rebuilding them locally. A dishonest RPC that can also see the signature could obtain a link signature over its own payout (Tamper.4). | The browser builds the message itself (`claimMessageBytes`) and signs only that; `claimV2` no longer calls `claim_message`. The builder equals, byte for byte, what the five deployed escrows return (read 2026-12-11), six of those answers are vectors in `test:group` (126/126) and `test:canary` (102/102), and two testnet claims signed over locally built bytes landed at 22:59 UTC (`ba80caa3...fae2`, `0ec0c157...2da7`). The canary signs the same way and compares its bytes with the escrow's own after each claim (Tamper.4.M.1). Live on the site with the next web deploy. | fixed, uncommitted |
| PK-2 | 2026-12-11 | low | contract dependencies | heapless 0.8.0, with nine unsoundness advisories (RUSTSEC-2026-0574 to 0582), is in the wasm dependency graph through stellar-strkey 0.0.16, and the package did not document it ([TOOL_OUTPUTS.md](TOOL_OUTPUTS.md), rows 7 and 13). | Assessed on 2026-12-12 and documented: no heapless and no stellar-strkey code is in the contract's wasm. soroban-sdk 26.1.1 names stellar-strkey only under `cfg(not(target_family = "wasm"))`, nothing else in the wasm graph depends on it, and a build with full debug information names neither ([TOOL_OUTPUTS.md](TOOL_OUTPUTS.md), row 16, raw output 17). The nine advisories stay unignored on purpose, with a dated note in `.cargo/audit.toml` and `deny.toml`; the reading is repeated on every SDK bump. Uncommitted. | fixed, uncommitted |
| PK-3 | 2026-12-11 | medium | contract tooling | LumenDrop 0.4.0 has not been fuzzed or statically scanned. The weekly fuzz and scanner run last ran on 2026-12-07, on 0.3.0, and Scout cannot run (P1-52). | Both ran on 2026-12-13 on the frozen source, at commit `186a9fc`, on the public Linux runner (run 49177441232): the solvency fuzzer 77,488 times in ten minutes without a crash, its first run on the two returns, and OpenZeppelin's `soroban-scanner` with no error and the same two findings as on 0.3.0, read as not applicable ([TOOL_OUTPUTS.md](TOOL_OUTPUTS.md), rows 14 and 15). **What remains** is Scout, which does not build on any version and keeps its own row (P1-52). | fixed |
| PK-4 | 2026-12-11 | low | contract tests | The doc comment for invariant 16 sits on the wrong test in `src/test.rs`. | The comment sits on `cancel_upgrade_clears_the_proposal`, the test that proves it; `upgrade_lapses_fourteen_days_after_not_before` keeps the invariant 23 comment alone. A comment in `src/test.rs` only: `cargo test` passes 61/61 and the wasm still builds to the proposed 0.4.0 hash `29828751...`. | fixed, uncommitted |
| PK-5 | 2026-12-11 | medium | web, home | The home page merges throwaway accounts into the home account, which closes them. A guard added in the working tree is meant to skip any account a link was sent from, but it never matched: sent records kept the typed display name in `from`, not the funding address. A closed sender strands its links' returns (DoS.8). | A sent record now holds the funding account, written from the signed deposit (`fromAddress`, `apps/web/lib/sent-links.ts`), and the guard matches on it. Records written before the fix are settled once from the ledger (`apps/web/lib/sent-senders.ts`): the escrow's stored sender while the link still holds money, the reclaim claimant of a classic balance, and "nothing can come back" on the primary provider's word only. While any record is unsettled the page closes nothing. Checked by `test:claimhome` (160/160) and `test:failover` (124/124) in `apps/web`. | fixed, uncommitted |
| PK-6 | 2026-12-11 | low | runbook | `ops/RUNBOOK_GOVERNANCE.md` grades the unannounced code-change page CRITICAL; the code sends it at "page" level, with the automatic halt. | The code now does what the runbook says. The four mails that go with a halt ("Sponsor SOURCED a forbidden operation", "Escrow WASM CHANGED - the contract was upgraded", "Sponsor AUTO-HALTED by the watchdog", "Sponsor auto-halt FAILED - halt by hand") are graded critical, so their subject starts with `CRITICAL:` and a mail filter keyed on that word cannot miss a halt. The grade decides a mail's subject and order only; which finding halts is still decided by its title. Checked by `test:watchdog-offline` sections 4, 7 and 23 (579/579). Live on the testnet Worker since version `f30c0ad0` (deployed 2026-12-11 23:59:42 UTC; its first full run, 2026-12-12 00:00:21 UTC, paged nothing). The mainnet Worker gets it with its deploy (PK-10). Uncommitted. | fixed, testnet only |
| PK-7 | 2026-12-11 | low | contract README | `contracts/lumen-drop/README.md` says neither 0.3.0 nor 0.4.0 is installed. The ledger shows testnet on 0.3.0, with 0.4.0 proposed. | The README says what the ledger showed on 2026-12-11: testnet on 0.3.0 with 0.4.0 proposed and installable from 2026-12-18 18:09:11 UTC, mainnet on 0.2.0 with nothing proposed, 0.4.0 installed nowhere. Its procedure section names the steps run on testnet and says the install step has completed on no network. | fixed, uncommitted |
| PK-8 | 2026-12-11 | low | contract dependencies | The RUSTSEC-2026-0620 ignore and the serde_json 1.0.157 bump exist only in the working tree. | Both were committed on 2026-12-13 with the 0.4.0 source (`2a5e0ba`, pull request #72), before any tag. | fixed |
| PK-9 | 2026-12-11 | high | watchdog | The page cooldown was keyed by title alone, so the 0.4.0 proposal at 18:09:11 UTC, the second `upgrade_proposed` within six hours, was never mailed. | Each event is keyed by its id (`Alert.key`), live on the testnet Worker since 18:43:52 UTC (`evidence/sow3/watchdog-pages.md`). Uncommitted. | fixed, testnet only |
| PK-10 | 2026-12-11 | high | mainnet Worker | The mainnet Worker runs the 2026-10-10 build (`dd9408b4`, tag `c961c69`), without the 2026-11-10 fixes (P0-13 to P0-17, S1 to S4, S7, N1's watch) or the later monitoring work. | Deploy the mainnet Worker. | owner action |
| PK-11 | 2026-12-11 | medium | monitoring | Nothing watches the owner accounts' signers, weights or thresholds (Elevation.1.M.7). | A watchdog check (`escrow-owner`, every 15 minutes) reads the escrow's stored owner and that account's master weight, thresholds and signers, writes them as one line and compares it with a line pinned in `apps/sponsor/wrangler.toml` (`LUMENDROP_OWNER_PIN`, both networks; with no pin, the first line it saw, which an alert never moves). Any difference is a CRITICAL mail every six hours until the pin is corrected: the owner moved or renounced, a signer added or removed, a weight or a threshold changed, a contract as owner, the account gone. An owner it cannot read is a page and is never taken for fine. No finding of this check halts the sponsor: its key is not the one in doubt. The owner's account entry rides in a ledger read the run already makes. `owner-pin` prints the line and `owner-pin --check` compares the ledger with the pin (both networks matched on 2026-12-11); `ops/RUNBOOK_GOVERNANCE.md` section 8 is the procedure for a planned change of signers. Checked by `test:owner-watch` (103/103) and `test:watchdog-offline` section 37; seven deliberate breakages of the check were each caught. Limit: it compares state every 15 minutes and does not read the `set_options` operation itself, so a change made and undone inside one interval is not seen. Live on the testnet Worker since version `f30c0ad0` (deployed 2026-12-11 23:59:42 UTC; its first full run, 2026-12-12 00:00:21 UTC, paged nothing). The mainnet Worker gets it with its deploy (PK-10). Uncommitted. | fixed, testnet only |
| PK-12 | 2026-12-11 | medium | monitoring | Nothing watches for an issuer freeze of the escrow's USDC (Elevation.4.M.1). | The watchdog reads the `authorized` and `clawback` flags of the escrow's balance entry on the USDC contract, from the entry its expiry check already reads. `authorized = false` is a CRITICAL mail ("Escrow USDC is FROZEN by the issuer") that says what stops (every claim, take-back, return and new deposit), that only the issuer can undo it, and what to do. `clawback = true` is a page. An entry that is not the expected map is a page and is never taken for fine. None of them halts the sponsor: no key of ours is in doubt, and links that pay a known address never touch this balance. Checked by `test:watchdog-offline` section 35. Limit: it compares state every 15 minutes and does not read the token contract's `set_authorized` event. Live on the testnet Worker since version `f30c0ad0` (deployed 2026-12-11 23:59:42 UTC; its first full run, 2026-12-12 00:00:21 UTC, paged nothing). The mainnet Worker gets it with its deploy (PK-10). Uncommitted. | fixed, testnet only |
| PK-13 | 2026-12-11 | medium | monitoring | No live check compares the escrow's USDC balance with the sum of its open links (Tamper.3.M.1). | | open |
| PK-14 | 2026-12-11 | medium | name registry | Name writes are signature-checked, but reads carry no proof the client can check, and the web client checks none. Whoever can write the store could redirect payments to a name. | | open |
| PK-15 | 2026-12-11 | medium | testnet Worker | The testnet Worker (`e9990d9f`, and `f30c0ad0` after it) was deployed from an uncommitted tree, so no commit reproduces it. | Redeployed on 2026-12-14 at 04:54:35 UTC from commit `bb9c132` as version `06a5727e`: no file under `apps/sponsor` differed from the commit, and `/health` reports the commit as the version's tag. The nine checks of `evidence/sow3/deploy-check.md` passed on it. | fixed |
| PK-16 | 2026-12-11 | low | monitoring | The sponsor's channel accounts are outside the watchdog's operation scan (Elevation.2.M.4). | | open |
| PK-17 | 2026-12-11 | low | monitoring | The GitHub heartbeat workflow prints the halt flag but does not open an issue for it. A halt set through the store pages nothing that runs today; only the planned second watcher reads it (DoS.9.M.1). | The workflow's probe reads `ok`, `signer.available`, `halt.source` and `halt.reason` from `/health`. A halted Worker, or one that cannot sign, fails the run even when every stamp is fresh, and the run opens or updates one issue titled for what failed ("Sponsor is HALTED: every value-moving route answers 503", "Sponsor cannot sign: every value route fails"); the next healthy run closes it. A planned halt is reported like any other. Checked by `test:heartbeat-workflow` (45/45), which takes both scripts out of the workflow file and runs them against a local server and a stand-in GitHub client. It takes effect when the workflow file is on `main`. Limit: GitHub ran this schedule about twice a day in the two weeks to 2026-12-11, so the second watcher stays the timely reader of a halt. | fixed, uncommitted |
| PK-18 | 2026-12-11 | low | return sweep | The return sweep counts parked and overdue links on `/health` and pages nobody (DoS.8.M.1). | A watchdog check (`returns`, every 15 minutes) reads the return index and the sweep's own stamp. A parked link is a page ("Expired links could not be returned and are PARKED"), mailed when the number parked changes and once a week while it does not. A link more than six hours past its time is a page ("Expired links are overdue for their return") that says whether the sweep stopped, ends early or cannot drain its queue. An escrow older than 0.4.0, which has no return entrypoint, is an information line and not a page. None of them halts the sponsor. Checked by `test:watchdog-offline` section 36 and `test:v2-return` (145/145). Live on the testnet Worker since version `f30c0ad0` (deployed 2026-12-11 23:59:42 UTC; its first full run, 2026-12-12 00:00:21 UTC, paged nothing). The mainnet Worker gets it with its deploy (PK-10). Uncommitted. | fixed, testnet only |
| PK-19 | 2026-12-11 | medium | build | CI builds LumenDrop with the floating stable Rust toolchain. On 2026-11-18 its Linux build of the committed 0.3.0 source printed `04cbc72f...` (23,090 bytes), not the 0.3.0 pin `eaa7113b...` that runs on testnet. With a different compiler that difference is expected, so CI's hash is no reproduction check. Only the release workflow pins rustc 1.96.0; it is uncommitted and has never run, so a Linux build matching the macOS-built 0.4.0 pin is unproven. | Pin the toolchain in CI and compare with `release-pins.txt`; or run the release workflow before relying on the pin. A `contract-pin` job was added to `.github/workflows/ci.yml` (uncommitted): it builds on Linux with rustc 1.96.0 and the sha256-pinned stellar-cli, as the release does, and fails unless the wasm hash equals the line for the crate's version in `release-pins.txt`. **First runs, 2026-12-13:** on `6735f11` the job built the 0.3.0 source to `a51afdd3...` (23,108 bytes) on the Linux runner, not the macOS-built pin `eaa7113b...` (the same size): the pin did not reproduce (run 49161640680). The pins now carry the runner's hashes: 0.3.0 `a51afdd3...` (`c7438ef`, reproduced by a second run, 49162532961) and 0.4.0 `f09e9f14...` (run 49162706681; macOS gives `29828751...`), so the release workflow can reach them, and mainnet gets only released files (`ops/mainnet-owner.sh fetch`). What stays open: testnet runs the macOS builds (0.3.0 installed, 0.4.0 proposed), which no public build reproduces and which carry no attestation, and the upgrade rehearsal has not been repeated on the released files. | partly fixed |
| PK-20 | 2026-12-13 | low | review package | README.md and TOOL_OUTPUTS.md gave `src/test.rs` as sha256 `6c376341...`, the file the 2026-12-11 tool outputs were recorded with. PK-4's comment move, made later that evening, changed the file to `91418e89...`, which is what `2a5e0ba` committed, so the committed file never matched the package's hash table, and README.md said the source hashes had been re-read and had not changed. The test line numbers in INVARIANTS.md, and its note on invariant 16, were from before that move as well. | The hash table gives the file at the branch tip and both earlier values, and TOOL_OUTPUTS.md says which run was made with which file. Undoing the one comment move on the committed file reproduces `6c376341...`, so the 2026-12-11 outputs differ from the committed file by that comment alone. The tests, the coverage, the mutation run and a clean build were repeated on 2026-12-13 with the test added for P1-55 (TOOL_OUTPUTS.md, rows 17 to 21), and INVARIANTS.md cites the current lines of all 63 tests. | fixed, uncommitted |
| PK-21 | 2026-12-14 | high | sponsor, every route | The kill switch's store read was shared between requests as a promise. On Cloudflare Workers a promise dies with the request that made it, so a visitor who left during that read made every later request of the same isolate answer 400, `/health` and every claim included, until the isolate was recycled (DoS.12). Found on the testnet Worker, where it lasted at least 19 minutes. In the code since `227db3f` (2026-10-08), so the mainnet Worker carries it. No money was at risk: nothing was signed or sent. | Between requests the Worker keeps answers, never promises (`apps/sponsor/src/lib/shared-read.ts`, `bb9c132`); the seven places that shared a read use it. `test:cancelled-request` (20/20) cancels requests inside Cloudflare's own runtime; the old code fails it with 8 of 13. `test:shared-read` (23/23) also reads the source for any other promise kept between requests. Live on the testnet Worker since version `06a5727e` (2026-12-14 04:54:35 UTC). The mainnet Worker gets it with its deploy (PK-10). [The record](../evidence/sow3/incident-2026-12-14-cancelled-request.md). | fixed, testnet only |

## 6. Findings of the 2026-12-11 failover review

A review of the new failover layer (S6), made after the package review and before any deploy.
Every fix below is in the working tree, uncommitted. The sponsor's copy is live on the testnet
Worker since version `f30c0ad0` (2026-12-11 23:59:42 UTC); the web client's copy goes live with the
push to `main`. The offline suites and the live checks named in `evidence/sow3/failover-live.md`
were re-run on the fixed code.

| ID | Found | Severity | Component | Finding | Fix | Status |
|---|---|---|---|---|---|---|
| FO-1 | 2026-12-11 | high | failover, both copies | A second provider's 404 was taken as the answer. The mainnet Horizon fallback keeps about a month of history and any second provider can lag a few ledgers, so a new account, a fresh payment or an old record could come back "not found" and be believed. Lists of history could be read from the provider with the shorter history, the watchdog's scan of the sponsor's operations among them. | A second provider's 404 or 410 is never an answer: the read goes on to the primary, and with no answer from it the caller gets the primary's failure. Lists of history are read from the primary alone (`isHistoryList`, rules 7 and 8 of `lib/failover.ts`). | fixed, uncommitted |
| FO-2 | 2026-12-11 | medium | web readers | Readers that conclude "nothing happened" accepted that from any provider: a lost payment's outcome ("failed"), the merge of a throwaway account ("landed" on an account that is gone), a deposit the escrow does not show, a conversion whose balance did not grow, a cash-out that "never arrived". | Each asks the primary alone for the negative half (`primaryOnly`, `primaryRpc`, `primaryHorizon`, rule 9) and says "unknown" or "not yet" when the primary cannot answer. A merge counts as landed only once the primary's ledger number has passed the account's creation ledger by the safety margin. The cash-out verdict no longer reads the device's clock. `settleUnconfirmedClaim` was left as it is: its "not landed" leads to a retry that presents the same payout, which the escrow itself decides. | fixed, uncommitted |
| FO-3 | 2026-12-11 | medium | failover, both copies | The caller's abort and the attempt's time bound ended at the response headers. A provider that sent headers and then stalled on the body held the read open with no failover. | A bounded attempt reads the whole answer inside the bound, the caller's abort reaches the body, and a stalled body fails over like a hang. | fixed, uncommitted |
| FO-4 | 2026-12-11 | low | failover, both copies | Any failure skipped an endpoint for 60 seconds, a 429 included, and a read whose second provider then failed never went back to the skipped primary, so one throttled answer could turn the next minute of reads into failures. | A 429 skips an endpoint for 10 seconds. A read with no answer asks a skipped primary once before giving up; an outage of every endpoint still costs one call. | fixed, uncommitted |
| FO-5 | 2026-12-11 | low | failover, web policy | A refusal by the runtime itself (the Workers "Too many subrequests", an invalid URL) skipped an endpoint that was never asked. A fallback endpoint's path went into `connect-src` as written, so a `;` in it would have cut the policy short. One comment described a `Request` object as failing over, which it never did. | Local refusals are rethrown and skip nothing. `connectSources` percent-encodes `;` and `,` and drops a path a source expression cannot hold. The comment says what the code does. | fixed, uncommitted |

## 7. Findings of the 2026-12-11 Base mint review

An adversarial review of the Worker's own mint on Base (`apps/sponsor/src/lib/cctp-base-mint.ts`,
the two `/cctp-burn` routes that drive it, and the sweep), made after the failover review and before
any deploy of that code. The mint pays only to the recipient the attested burn names, so none of
these moves a user's money to the wrong place; they are about the Worker's own gas, a mint that
comes late or not at all, and what the answers say. Every fix is in the working tree, uncommitted.
`test:cctp-base-mint` went from 153 to 271 checks; each of 41 fixes was reverted alone in a copy of
the module and each revert was caught (BM-17, found last, was shown failing before its fix and
passing after). The mint is on only where the secret `CCTP_BASE_MINTER_KEY` is set, and no deployed
Worker has it set: the testnet Worker carries this code since version `f30c0ad0` with the mint off
(its quote answers `workerMints: false`).

| ID | Found | Severity | Component | Finding | Fix | Status |
|---|---|---|---|---|---|---|
| BM-1 | 2026-12-11 | medium | Base mint, sweep | The sweep looked at the same eight oldest listed burns on every run and counted earlier runs' unmined transactions against its two mints a run, so a few stuck entries could hold every burn behind them for one to three days. | Runs take turns from a stored cursor over a window of 100 and wrap. Only a transaction the run itself broadcast counts. A burn that cannot be minted now is paused (BM-8) and costs one store read. | fixed, uncommitted |
| BM-2 | 2026-12-11 | medium | Base mint, status route | A request the client abandoned left the "minting" record for 15 minutes and the sender lock for 90 seconds. | The status route hands the mint to `waitUntil`, so a closed tab no longer cancels it. The record lives 60 seconds. A lock call whose answer is lost takes both locks back once. An attempt that outlives its own record sends nothing and returns its reservation. | fixed, uncommitted |
| BM-3 | 2026-12-11 | medium | Base mint, burn route | A plain burn whose relay ended undecided (the 202 answer) was never listed for the sweep, so only a claim screen that stayed open would have minted it. | `POST /cctp-burn` lists such a burn under the hash the error carries and passes the same error on (`noteUndecidedBurn`, which never throws). | fixed, uncommitted |
| BM-4 | 2026-12-11 | medium | Base mint, day counters | The day's counters were not exact: a settle or a give-back ran once per concurrent reader, and the cap was judged after the signed transaction was already stored. | Every move of a record is one fenced script on the record's exact bytes, so it is applied once and the counters move with the record or not at all. The reservation is taken and judged before the signed bytes are written. | fixed, uncommitted |
| BM-5 | 2026-12-11 | medium | Base mint, quote | The quote said the Worker would mint while the Worker's own gas ceiling refused to. | The quote reads the base fee, the tip and the L1 fee bound in the same single Base request and applies the mint's own price rule and ceiling. | fixed, uncommitted |
| BM-6 | 2026-12-11 | medium | Base mint, send | Any JSON-RPC error on the send was read as "nothing was broadcast", which could put a second transaction out for one burn. | The send's answer is read as accepted, rejected (the pool's own refusal texts), taken ("nonce too low": the receipt decides) or unknown (the record stays sent). Batch answers are matched by id. | fixed, uncommitted |
| BM-7 | 2026-12-11 | low | Base mint, rebroadcast | The rebroadcast ignored whether the burn was already minted and had no limit. | It runs only while the burn is unminted, the nonce slot is free and 60 seconds have passed, at most once a minute per burn. | fixed, uncommitted |
| BM-8 | 2026-12-11 | low | Base mint, polling | A burn that cannot be minted now had no back-off: every poll repeated the Stellar read, the locks and the Base calls. | A pause per burn, answered from the first store read: 30 seconds for gas, a low balance, the caps, a mint that would fail or a refusal; 10 seconds while Base does not answer; 60 seconds for a burn this sponsor did not relay. | fixed, uncommitted |
| BM-9 | 2026-12-11 | low | Base mint, halt | The halt guard failed open for a path that spends: a failed store read was cached as "not halted". | The store's two halt keys ride on a store read each path already makes, and a missing or errored reply counts as halted, in the mint, the quote and the sweep. | fixed, uncommitted |
| BM-10 | 2026-12-11 | low | Base mint, receipts | A failed receipt call was read as "no receipt", so gas already paid could leave the day's count. A pending transaction of ours was given back when somebody else minted the burn. | Nothing is decided unless the receipt call itself answered. With the burn minted by somebody else, the reservation stays until our nonce slot is taken. | fixed, uncommitted |
| BM-11 | 2026-12-11 | low | Base mint, final records | "minted" and "reverted" records are final for the week they are kept: a mint a reorg dropped, or a receipt an endpoint made up, is not noticed. | Left open on purpose. Re-opening a final record on one untrusted read could buy a second, reverting transaction. It needs a design: a confirmation depth, or a second endpoint. | open |
| BM-12 | 2026-12-11 | low | Base mint, provenance | The check that a burn was relayed by this sponsor believed whatever envelope the Stellar RPC returned. | The envelope must hash to the burn hash that was asked for and carry a signature; where the Worker can name its signer, that signature must verify under a key that signs for the sponsor; the operation may name no other source. Run read-only against three real testnet burns on 2026-12-11: two plain burns accepted, and a forwarded burn, a different fee account and a wrong burner declined. | fixed, uncommitted |
| BM-13 | 2026-12-11 | low | Base mint, minter key | A "sent" record did not name its signer, so after a change of the minter key the new key's count was compared with the old key's nonce. Nothing pages for an unmined transaction or a low minter balance; `/health` and the watchdog do not know the minter. | The record carries the signer's address and the count is asked for it. The monitoring half is open. | partly fixed |
| BM-14 | 2026-12-11 | low | Base mint, send | An HTTP 4xx on the send held the burn and the sender lock for 90 seconds as "may be out there". | A 4xx other than 408 on the first send is a refusal, unless the body is a node's "already known" or "nonce too low". A 4xx on a rebroadcast gives nothing back. | fixed, uncommitted |
| BM-15 | 2026-12-11 | low | Base mint, gas | Any gas estimate from 1 to 300,000 was accepted, and the L1 data fee had no ceiling per mint. | A floor of 100,000 on the estimate and a ceiling of 1e13 wei on the L1 fee bound, in the mint and in the quote, so the most one mint can cost is a true maximum. | fixed, uncommitted |
| BM-16 | 2026-12-11 | low | Base mint, inputs and answers | Four small ones. A 64-hex minter key at or above the curve order passed the check, made the quote throw and had digits of it logged. The Stellar client's error text reached a public answer. A rate-limited batch was reported as "the wrong chain". A settle after the day's keys had expired left counters with no expiry. | A range check on the key, and no library error text in any log or answer. A fixed sentence for a failed Stellar read. "Base did not answer" for an unanswered batch. The scripts re-apply the expiry. | fixed, uncommitted |
| BM-17 | 2026-12-11 | low | Base mint, signer outage | Found in the review's last read, in its own BM-12 change, before any deploy. While a KMS signer cannot be built, the status route names an empty string as the signer; that turned "cannot name the signer" into "only the account key signs" and would have declined every burn a KMS key relayed. Low while both Workers sign with an env key, medium from a KMS cutover on. | A name that is not an Ed25519 public key names nobody, so that case rests on the burn's hash, as the sweep does. | fixed, uncommitted |
| BM-18 | 2026-12-11 | low | Base mint, stuck transaction | A mint whose fee ceiling the base fee has risen past is not replaced: it waits, and so does every mint an endpoint queues behind it. |  | open |
| BM-19 | 2026-12-11 | low | Base mint, endpoint disagreement | A batch answered by two nodes (the nonce count from a fresh one, "no receipt" from a lagging one) can declare a mined transaction of ours dead, and its real cost is then missing from the day's wei. No second spend follows: the contract's used-nonce check and the gas estimate stop it. |  | open |
| BM-20 | 2026-12-11 | low | Base mint, provenance under KMS | With a KMS signer the sweep, and the status route during a signer outage, check a burn by its hash, its fee account and the presence of a signature only, because the isolate cannot name the signing key there. A sponsor key replaced between a relay and its mint gets that burn declined; anyone can still submit the mint. | Pass the signer's public key into the sweep job. | open |
| BM-21 | 2026-12-11 | low | Base mint, unverified assumptions | Not verified against live services: the pool's refusal texts and the meaning of an HTTP 4xx on a real Base endpoint; scripts inside the store's pipeline (they passed against a local Redis); `waitUntil` keeping a mint alive after a disconnect; the Stellar RPC provider's retention. The Worker's mint has run once on testnet, through a local Worker, before this review (`evidence/sow3/cctp-outbound-testnet.md`, run 3). | Re-run the status-triggered mint on testnet with the minter key set, close the tab after the first attested poll, and read what the Base endpoint answers under a rate limit. | open |

## What this log leaves out

- **58 rows of the 2026-11-02 review.** They are about product copy, documentation drift, UX,
  metrics and test tooling, not security. They stay in the private review.
- **375 low leads of the 2026-10-11 review.** They were never verified, so they are leads, not
  findings.
- **The deck-copy items, and N6 and N7,** as noted under section 2.
- **One item outside this package's scope.**
