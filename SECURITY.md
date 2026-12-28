# Security Policy

Lumenia moves money by link. We take security reports seriously and will work with you in
good faith.

**Read this first: real user funds ARE at risk.** A capped, allowlisted **mainnet pilot** has been
moving real Circle USDC since 2026-07-26. Most of the product still runs on testnet, but "it's all
testnet" is no longer true, and a finding that reaches the mainnet deployment is a real-money
finding.

## Where the code runs

| Deployment | Money | Who can use it |
|---|---|---|
| **Testnet**: `lumenia-sponsor.avakit.workers.dev` + the escrow at `CAMCI5VP...3HP3` (repointed to Circle testnet USDC on 2026-09-06; `CDVZN53V...ST6S` is exit-only) | Free-minted test USDC, no value | Anyone. This is where you should reproduce things. |
| **Mainnet pilot**: `lumenia-sponsor-mainnet.avakit.workers.dev` + the escrow at `CAC5JYQ2...WGR4` | **Real Circle USDC** | An **owner-approved allowlist only**. Every wallet is admitted by hand; $5 per transfer, up to $25 a day from one sender and $50 a day across the whole pilot, a per-wallet budget of 5 value operations, escrow caps that fail **closed**, and since 2026-12-27 limits in the escrow contract itself ($5 a link, $50 in all). As of 2026-08-28: 74 approved wallets, 69 accounts opened, 53 of them funded, 109 real-money transfers. Re-counted from Horizon on 2026-09-06: 76 accounts opened by the sponsor (72 still open, 51 holding real USDC today), 92 USDC-moving operations attributable to the sponsor between 2026-08-24 and 2026-08-30, about **$4.4 moved in total**, of which $2.76 was 69 person-to-person payments with a **median of $0.002** and a maximum of $1.00; 65 of those 69 landed on 2026-08-24 in a scripted coverage run. The counts are real and small: this is a mechanism proven with real money, not volume. |
| **Open public mainnet** | - | **Not open.** Dropping the allowlist waits only for a written legal opinion; since 2026-10-08 it is one configuration change (`PILOT_MODE`), rehearsed on the deployed testnet Worker on 2026-10-09. Raising the caps materially, and renouncing the escrow's upgrade key, wait for a professional security review; the timelock they also waited for runs on the mainnet escrow since 2026-12-19 ([`evidence/sow3/mainnet-owner.md`](evidence/sow3/mainnet-owner.md); see *Current security posture*). |

## Reporting a vulnerability

**Preferred: GitHub's private reporting** (enabled on this repository): the **Security** tab ->
**Report a vulnerability**.

If you cannot use that channel, email **mericcintosunn@gmail.com** with `SECURITY` in the subject.
Please include:

- what you found, and where (file / contract id / endpoint);
- a proof of concept or the exact steps to reproduce;
- the impact you believe it has.

Please do **not** open a public issue for a vulnerability.

**Testing guidance.** Reproduce against **testnet**, which exists for exactly this and where the
same code paths run. Do **not** test against the mainnet deployment, and never touch funds or
accounts that are not yours. If a finding only manifests on mainnet, describe it and we will
reproduce it ourselves rather than asking you to move real money.

**Response targets:** acknowledgement within 3 business days; an initial assessment (severity
+ whether we can reproduce) within 10 business days; a fix or a documented mitigation plan, and for
anything touching the mainnet pilot we will pause it (see the kill-switch below) while we work.
We will credit you in the fix notes unless you ask us not to.

There is no paid bounty program today. We intend to join an ecosystem bug-bounty program after
the contract audit lands.

## Scope

| In scope | Notes |
|---|---|
| **`contracts/lumen-drop` (the LumenDrop Soroban escrow)**: mainnet `CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4`, testnet `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` | **Explicitly in scope, and the highest-value target: it custodies escrowed USDC, including real USDC on mainnet.** The superseded testnet ids `CDVZN53V...ST6S`, `CDYEDHBP...A2RF` and `CAKEJAGC...DIAB` are also in scope: they still hold exit-only drops. |
| `apps/sponsor` (the relayer / fee sponsor), **both** the testnet and the mainnet Worker | Cloudflare Worker; anti-drain validator, canary caps, fee budget, pilot allowlist, rate-limit, channel pool, signer seam. |
| `apps/web` claim + send + request + recovery flows | Especially anything that could leak a link secret (it lives only in the URL `#fragment`) or the encrypted recovery box. |
| `apps/extension` (the sender-side browser extension) | Anything that could leak the account key or a link secret, or make the extension move money the person did not ask it to. |

Out of scope: findings that require a compromised user device; social engineering; volumetric
DoS against third-party infrastructure (Horizon, RPC providers, Cloudflare); missing best
practices with no demonstrated impact; and anything about the testnet USDC issuer, which is a
test asset with no value.

## Severity scale

We use a standard four-level scale, judged by impact on user funds first. On the mainnet pilot
these levels describe **real dollars**, bounded by the caps above.

- **Critical**: direct theft or permanent loss of escrowed funds; forging a claim to an
  attacker-chosen payout; any path that lets a non-sender move another user's escrow.
- **High**: funds temporarily unrecoverable (stranded escrow); bypass of the sender-reclaim or
  expiry gating; bypass of the pilot allowlist or the canary caps; sponsor key exposure or
  unbounded sponsor spend.
- **Medium**: bounded fee-griefing; rate-limit or anti-drain bypass without fund loss; link
  secret exposure requiring an unusual precondition.
- **Low**: informational, defense-in-depth, and hardening findings.

## Current security posture (stated honestly)

- **No professional audit has been performed yet.** What we run ourselves, and what that is
  worth, stated exactly: strict clippy, `cargo-audit`, `cargo-deny`, an OpenZeppelin
  soroban-scanner pass, 65 unit and property tests over 23 written invariants including fund
  conservation, mutation testing and a weekly fuzz run. All of it is self-assessment, not an audit.
  Our own review package, with a threat model, the raw output of every tool and a log of every
  finding including the open ones, is in [`security/`](security/README.md).
- **One more tool does not run, and we would rather say so than let this page imply otherwise.**
  Scout's detector build has failed upstream since 2026-07-27. It is a breakage we cannot fix, so the
  weekly job records plainly when it could not run. A tool that fails to start reports no findings,
  which is not the same as finding none.
- A professional audit is planned via the Stellar/Soroban security audit support program, which
  requires an SCF award first. The mainnet pilot runs **ahead** of that audit, which is why it is
  allowlisted and capped.
- The escrow contract is currently **upgradeable behind an owner** (upgrade, pause new
  escrow and, since 0.4.0, set the limits for new links; no owner path in today's code can move escrowed
  funds) and is intended to become **immutable after the
  audit** by shipping a final wasm with the upgrade entrypoint removed. The honest residual: an
  owner who shipped a malicious wasm would be the one way around that, so the mainnet owner has
  been a **2-of-3 multisig** since 2026-09-18, separate from the always-online sponsor key since
  2026-08-08. What that does not mean, stated plainly: one person holds all three keys today. An owner
  upgrade on mainnet is not instant: since 2026-12-19 new code has to be proposed on the ledger and
  wait seven days in public, and the proposal can be withdrawn ([`evidence/sow3/mainnet-owner.md`](evidence/sow3/mainnet-owner.md)).
- Both sponsor Workers sign with a key held in **AWS KMS**: testnet since 2026-12-20, mainnet since
  2026-12-22. Until then each Worker held its key as an environment secret. The signer is an AWS KMS
  Ed25519 key behind the same interface, and the sponsor account is configured apart from its signer, so each cutover added the KMS
  key to the existing account with one SetOptions (`ops/kms/cloudshell-setup.sh`, `ops/kms/cutover.sh`;
  the owner ran mainnet's). `/health` on both Workers reports `"kind": "kms"`. On mainnet the first fee
  bumps the KMS key signed were read back from the ledger: one signature each, which verifies with the
  KMS key and not with the old one. On testnet, with the key disabled for 86 seconds, every signing
  request was refused with a 503 and nothing was sent; that outage was not drilled on mainnet
  ([`evidence/sow3/kms-cutover-mainnet.md`](evidence/sow3/kms-cutover-mainnet.md),
  [`evidence/sow3/kms-cutover-testnet.md`](evidence/sow3/kms-cutover-testnet.md)). What that does not
  mean, stated plainly: a Worker can still ask KMS to sign, so whoever takes over the Worker can sign as
  the sponsor until its AWS credentials are switched off; and each sponsor account still lists its old
  key as a signer, kept by the owner as the way back until the owner lowers its weight, not before
  2026-12-29 (`ops/RUNBOOK_SPONSOR_KEY.md` section 2). The record also says what went wrong during the mainnet
  cutover: an AWS access key was seen in a screenshot and was replaced and deleted the same hour.
- Pausing can only stop NEW escrow. Claims, returns and reclaims are never pausable, so escrowed funds
  can always exit.
- The link secret that authorizes a claim lives only in the URL fragment and is never sent to
  any server.

### New since December 2026

Row by row, with the evidence, in [`evidence/sow3/README.md`](evidence/sow3/README.md). Which version
runs where right now is read live on the risk page, <https://getlumenia.com/safety>. The website and both
sponsor Workers run their part of it since 2026-12-15. The first two points live in the contract itself. The
notice is on testnet since 2026-12-11 and on mainnet since 2026-12-19. Returns run
on testnet since 2026-12-18 and on mainnet since 2026-12-27 (LumenDrop 0.4.0, proposed there on
2026-12-19 and installed after its seven days in public). The contract's own limits are in force on
mainnet since 2026-12-27; on testnet the code can hold them and none is set
([`evidence/sow3/mainnet-owner.md`](evidence/sow3/mainnet-owner.md),
[`evidence/sow3/watchdog-pages.md`](evidence/sow3/watchdog-pages.md)).

- **A seven-day notice in front of every change of the escrow's code** (LumenDrop 0.3.0). An upgrade is
  proposed on the ledger with the hash of the new code, waits seven days and can be withdrawn. From 0.4.0
  on, one that nobody installs within 14 days after its notice ends lapses. Mainnet
  has the notice since its first install of 0.3.0, on 2026-12-19 at 23:49:15 UTC, the last instant upgrade that
  0.2.0 allowed; the first proposal under it, of 0.4.0, was mailed to the owner as a critical page with
  its install date ([`evidence/sow3/watchdog-pages.md`](evidence/sow3/watchdog-pages.md)).
- **An expired link goes home with nobody signing, and limits are kept in the contract** (0.4.0,
  on testnet since 2026-12-18 and on mainnet since 2026-12-27). On mainnet the contract refuses a
  link above $5 and any link that would lift what it holds above $50; on testnet no limit is set. Raising
  a limit needs the same seven days; lowering one is instant.
- **More that the watchdog reads:** the escrow's owner account and its signers against a pinned line,
  the issuer's freeze and clawback flags, the escrow's balance against its own events and every link's
  payments against what was paid into it, expired links that did not go home, and the accounts that
  submit the claims. On testnet a keeper extends the escrow's storage before it runs out; on mainnet it has
  no budget yet, so it would page with the cost and pay nothing.
- **A second source for every read** of Horizon and of the Soroban RPC, in the Worker and the browser.
  A second source may say what is there, never what is not.
- **A second watcher on a separate host** reads both Workers' health every 15 minutes and runs the
  OpenZeppelin Monitor rules on the ledgers they can match. Since 2026-12-20 its pager has a token and
  opens an issue in this repository for what it finds; until then it could only log it
  ([`evidence/sow3/second-watcher.md`](evidence/sow3/second-watcher.md), section 8).
- **A replaced version of a Worker is off the network.** It used to keep an address of its own.

### Operational controls that are live today

The controls marked "since 2026-10-08" came with the open-mainnet hardening of SOW 2 (D3), deployed
to both Workers that day; each one, with the test that holds it, is in
[`evidence/SOW2_READINESS_REPORT.md`](evidence/SOW2_READINESS_REPORT.md) section D3.

- **Canary caps.** A hard per-drop and rolling-UTC-day ceiling on the escrow the sponsor will
  facilitate, enforced on both escrow-creating paths. The per-drop cap needs no network call, so
  an outage cannot disable it; the per-day total uses an atomic reserve-then-check so concurrent
  requests cannot slip past it. Amounts come from the transaction XDR, what the ledger will
  actually execute, not from a client-supplied field. On a store outage the caps fail open by
  default; **the mainnet Worker runs `CAPS_FAIL_CLOSED=1`**, so there it creates no escrow at all
  rather than falling back to the per-drop cap alone. Live values: testnet 100 / 1000 USDC,
  mainnet **5 / 50**. On mainnet the contract has limits of its own since 2026-12-27, 5 USDC for one
  link, and no new link that would take what the escrow holds above 50 USDC, so a link above them is refused
  even when it does not come through the sponsor.
- **Per-sender day cap** (since 2026-10-08). One sender may use at most 25 USDC of the mainnet
  day's 50 (`MAX_DAY_USDC_PER_SENDER`), reserved and released with the day counter, so one wallet
  or a looping client cannot close the day for everyone.
- **Pilot allowlist.** On mainnet only owner-approved wallets may move value, each with a hard
  budget of ledger-confirmed value operations. It is fail-closed: an allowlist that cannot be
  read admits nobody.
- **Onboarding budget.** A per-UTC-day ceiling on how many accounts the sponsor will create, so
  the one value route with no per-account limit cannot drain the sponsor's reserve: on mainnet 60
  a day and 8 per connection (since 2026-10-08), so two addresses cannot spend a day, and an honest
  retry for the same recipient is free. If the counter store cannot be read, it falls back to a
  per-isolate counter instead of refusing, so an outage never strands a recipient; across isolates
  that is a soft bound.
- **Per-day sponsor fee budget** (since 2026-10-08). Every route the sponsor signs counts the fee it
  bids before signing, and past `MAX_DAY_FEE_XLM` (15 XLM on mainnet) refuses until the next UTC day;
  a transaction that never reached a ledger gives its bid back, an included one counts the fee the
  ledger charged, and an undecided one keeps its whole bid. It degrades to a per-isolate counter on a
  store error, like the onboarding budget.
- **Server-side simulation and fee bounds on the Soroban relays** (since 2026-10-08). A deposit or a
  take-back is simulated before the sponsor signs, and refused when the simulation fails or when its
  declared fee is more than the simulation needs plus a fixed margin; a deposit is simulated before
  the caps and the fee budget, and must move the sender's own USDC. Nothing is spent on a refusal,
  and a fee-bump bids at most twice the inner transaction's fee.
- **Kill-switch.** Every value-moving sponsor endpoint can be halted at once, by environment
  (`SPONSOR_HALT=1`, needs no store) or by a store key. A store that cannot be read counts as not
  halted, so a store outage never strands recipients.
- **Watchdog.** A cron job runs every 15 minutes on both sponsor Workers and alerts on: spendable
  sponsor capacity below a floor, any operation *sourced by* the sponsor that it should never
  source (it should only ever create accounts and pay fees), and escrow governance activity:
  pause/unpause/ownership events, the timelock's upgrade events, plus the deployed wasm hash, checked
  directly because an `upgrade` under LumenDrop 0.2.0 emits no event. A check that fails to run pages
  rather than passing quietly.
- **Automatic halt on the watchdog's two tripwires** (since 2026-10-08). A sponsor-sourced
  forbidden operation (the signature of a stolen key), or a change of the escrow's wasm to any hash
  but the one announced in `LUMENDROP_WASM_NEXT`, halts the sponsor by itself, for that network, with
  no person in the loop; the announced install pages once for a re-pin and does not halt. Everything
  else (a low float, a capacity floor, a state-expiry warning, a governance event, a failed check)
  pages a person instead, because a halt also stops the exit routes.
- **Heartbeat stamp and a dead-man workflow** (since 2026-10-08). Every watchdog run writes a stamp,
  and a second one only when every check completed; `/health` reports both. A GitHub workflow
  (`.github/workflows/watchdog-heartbeat.yml`) is scheduled to read both Workers' `/health` every 30
  minutes from outside Cloudflare and opens one issue when a stamp is older than 45 minutes, the
  full-run stamp is older than 3 hours, or the mainnet Worker cannot send alerts. GitHub has started
  this repository's schedules hours late (the first scheduled run is 37850573340), so detection can
  take hours, not 45 minutes. A manual drill (`test_alert`, merged on 2026-10-09) opens a TEST issue
  on purpose; it ran on 2026-10-09, opened issue #46, and the next healthy run closed it, so the alert
  path (an issue opened, then closed) is proven.
- **Migration safety net.** A drop can only be released by the contract holding it, so the
  sponsor and the web app read and exit superseded escrow contracts while new escrow only ever
  enters the current one. A contract repoint therefore cannot strand a link that was already sent.

Merged on 2026-10-09 and **live on both Workers since 2026-10-09** (the release tagged `215cfb2`:
the mainnet Worker as version `baaeaae0`; the testnet Worker deployed as `213a2832` and, after the
retirement-switch rehearsal's last deploy, `32067caf`): a redacted mainnet error log (one line, every
full address cut to four characters, a refused simulation kept to its first line, payout and sweep
refusals without amounts, Horizon refusals without the transaction envelope), a budget of 45
subrequests per request under the Workers Free plan's 50, `/health` naming the deployed version, and
the watchdog writing its halt the moment a tripwire is raised.
