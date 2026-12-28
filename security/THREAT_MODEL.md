# STRIDE threat model: LumenDrop 0.4.0 and the sponsor policy surface

This file follows the Stellar docs'
[STRIDE Threat Model Template](https://developers.stellar.org/docs/build/security-docs/threat-modeling/STRIDE-template).
It has four parts:

1. What we are working on, with the data-flow diagram.
2. The threat table.
3. What we are going to do about each threat.
4. Did we do a good job?

Threat IDs (`Spoof.1`, `Tamper.4`, ...) are stable. [INVARIANTS.md](INVARIANTS.md),
MONITORING_PLAN.md and [REMEDIATION_LOG.md](REMEDIATION_LOG.md) cite them.
Finding IDs (`P0-13`, `S1`, `PK-5`, ...) are rows of the remediation log.

This model covers two things:

- **The code this package is frozen at.** That is LumenDrop 0.4.0; [README.md](README.md) gives
  its hashes and tag.
- **The deployments as they stood on 2026-12-11, read between 20:38 and 21:00 UTC.** Four
  residuals were brought up to date on 2026-12-12 (the owner watch, the issuer's flags, the return
  backlog, the halt in the heartbeat workflow); each says so. The mainnet Worker was deployed on
  2026-12-15 at 19:42:07 UTC, and every entry that named its old build was brought up to date that
  evening. Testnet installed LumenDrop 0.4.0 on 2026-12-18, and the entries that named its 0.3.0 or
  the pending proposal were brought up to date then. Mainnet installed 0.3.0 on 2026-12-19 and 0.4.0
  was proposed there; on 2026-12-20 the testnet sponsor began to sign with AWS KMS, the second
  watcher could page and the mainnet halt drill was run. The entries that named mainnet's 0.2.0, an
  environment key on testnet, a watcher that cannot page or a mainnet halt drill not yet run were
  brought up to date on 2026-12-20. Those that named the mainnet Worker of 2026-12-19, or said that
  its route to Base is off, were brought up to date after its deploy of 2026-12-20 19:18:27 UTC. On
  2026-12-22 the mainnet sponsor began to sign with AWS KMS, both Workers gave up the old key, and the
  mainnet route to Base was closed again; the entries that named an environment key on mainnet, the old
  key among a Worker's secrets or that open route were brought up to date that evening. On 2026-12-27
  mainnet installed 0.4.0, and the entries that named its 0.3.0, its missing limits or its missing returns
  were brought up to date with its Worker's deploy of 2026-12-28, which pins 0.4.0.

It is our own work, written with AI assistance. It is not a third-party audit, and no
third-party audit has been done yet.

Each mitigation carries one of these status words:

- **contract**: enforced by the LumenDrop 0.4.0 bytecode. Mainnet runs it since
  2026-12-27 (0.3.0 from 2026-12-19, 0.2.0 before).
- **both Workers**: live on the testnet and the mainnet sponsor. "Mainnet since" with a date says when
  the mainnet sponsor got it.
- **testnet Worker**: live on the testnet sponsor only: switched off on mainnet (the Worker's own mint on
  Base: the mainnet Worker has no minter key; its burn route was open there from 2026-12-20 19:18:27 UTC
  to 2026-12-22 21:03:44 UTC for the project's payer account alone, at most 1 USDC a transfer) or needed
  on one network alone (the protocol tripwire). From 2026-12-20 to 2026-12-22 the word also stood for the
  KMS signer, which the mainnet sponsor got with its own cutover on 2026-12-22 (Elevation.2.R.3). Until
  2026-12-15, 19:42:07 UTC the word also
  stood for what the mainnet sponsor did not have yet, because it ran the 2026-10-10 build (version
  `dd9408b4`, commit `c961c69`). The mainnet sponsor ran `46afaf4` from then (version `550fe84f`) and
  `329e6cb` from 2026-12-19 (version `6d486ae6`), pinned to 0.3.0 with 0.4.0 announced, and ran
  `e38d22c` from 2026-12-20 19:18:27 UTC (version `b3972e2c`): the same Worker code and pins, with
  that route to Base. From 2026-12-22 21:25:55 UTC it ran `a93f6f7` (version `fdd817c9`): `main`'s code,
  the same pins, that route closed again, and the KMS signer. From 2026-12-25 15:36:12 UTC it ran
  `2405f61a` (version `7c3e35f8`): the same pins, with the fix of PK-89. Since 2026-12-28 18:22:25 UTC it runs `753e4a46`
  (version `a736c483-2789-45c2-8f87-27405e62fc59`), pinned to 0.4.0. The testnet sponsor ran `4ed98ec` from
  2026-12-22 20:47:53 UTC (version `7bf1381c`) and `fb4169e5` from 2026-12-23 02:11:15 UTC (version
  `60c05426`), and runs `fc79274b` since 2026-12-24 21:22:45 UTC (version `b4e34198`), with its own 0.4.0 pin.
- **web**: in the web app on `main`, which the web host deploys.
- **code only**: on `main`, and not deployed or installed anywhere yet.
- **pull request #72**: in the web app since that request was merged; getlumenia.com runs it since
  2026-12-14 19:02 UTC.
- **open**: not done.

## 1. What are we working on?

### 1.1 The system

Lumenia sends USDC by link.

**Sending a link.**

1. The sender's browser (the web app, or the browser extension) makes a fresh Ed25519 "link key".
2. It signs a `deposit` (one recipient) or `create_drop` (a group link with N equal shares). This
   moves the sender's own USDC into the LumenDrop escrow contract under that link key's public
   key.
3. The link key's secret travels only in the URL fragment, after `#`. The sender shares the URL
   through any messaging app.

**Claiming a link.**

1. The recipient opens the link in a browser.
2. If the recipient has no Stellar account, a sponsor creates one with 0 XLM of its own.
3. The browser signs a claim with the link key, for a payout address chosen at claim time.
4. The sponsor fee-bumps the transaction, so the recipient pays no gas.

**Expiry.** A link expires within 7 days plus one hour. From 0.4.0, anyone may send an expired
link's money back, and it can go only to the stored sender.

**The sponsor** is a Cloudflare Worker. There are two deployments from one codebase: a testnet one
and a mainnet one, which runs a capped, hand-approved pilot.

- It never holds user funds and is never a signer on a user account.
- It checks every transaction it pays for (the anti-drain validator and the relay policies).
- It caps volumes, can be halted with a kill switch, and runs a watchdog every 15 minutes.

**The escrow's owner** is a 2-of-3 Stellar account.

- In 0.4.0 the owner can pause new links, lower the escrow's limits at once, raise them only after
  seven days, and install new code only after a seven-day public notice.
- A proposal lapses 14 days after its notice ends.
- Pausing never blocks an exit, and the limits never gate one.

**Two other paths**, plus one option:

- A send to a known address uses a protocol-native claimable balance (v1). It has the recipient
  as one claimant and a sender reclaim after at most 7 days as the other.
- A recipient may land the money on Base through Circle CCTP. The recipient signs the burn and the
  sponsor fee-bumps it. For real money it is off in the web app and in the mainnet Worker, which
  relayed it from 2026-12-20 19:18:27 to 2026-12-22 21:03:44 UTC for one account alone, the project's
  payer, at most 1 USDC a transfer (the owner's $1.00 proof).

### 1.2 Deployment state (2026-12-11; testnet rows read again on 2026-12-18; the changes from 2026-12-19 to 2026-12-28 from `evidence/sow3/mainnet-owner.md`, `watchdog-pages.md`, `deploy-check.md`, `kms-cutover-testnet.md` and `kms-cutover-mainnet.md`)

Each value below was read from the network or from the Workers' public `/health`, or, for those
changes, taken from the records named above:

- the running code: `stellar contract fetch`, then sha256 and the contract's own `binver` metadata;
- `get_owner`, `pending_upgrade` and `paused`: read-only simulation;
- the owner's thresholds and signers: Horizon.

| | Testnet | Mainnet |
|---|---|---|
| Escrow | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` | `CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4` |
| Running code | LumenDrop 0.4.0, sha256 `29828751...9b06`, installed 2026-12-18 22:42:45 UTC (0.3.0, `eaa7113b...89e1`, from 2026-12-11) | LumenDrop 0.4.0, the released file, sha256 `f09e9f14...5dcc`, installed 2026-12-27 18:26:33 UTC by two of three keys after its seven days of notice; limits of 5 USDC for one link and 50 USDC in the whole escrow since 2026-12-27 (0.3.0, `a51afdd3...1366`, from 2026-12-19; 0.2.0, `38941538...ec6a`, before) |
| Pending upgrade | none (the 0.4.0 proposal of 2026-12-11 was installed on 2026-12-18) | none (the 0.4.0 proposal of 2026-12-19 was installed on 2026-12-27) |
| Owner | `GDASCEED...SSKI`: thresholds 2/2/2, three signers of weight 1 | `GBHB3NAY...BUK2`: thresholds 2/2/2, three signers of weight 1 |
| Paused | no | no |
| Sponsor Worker (2026-12-28) | version `b4e34198` (tag `fc79274b`), deployed 2026-12-24 21:22:45 UTC; before it `60c05426` (tag `fb4169e5`) from 2026-12-23 02:11:15 UTC; before that `7bf1381c` (tag `4ed98ec`) from 2026-12-22 20:47:53 UTC, right after the old key left the Worker; before that `a1cc253a` (tag `bad969d`) from 2026-12-20 00:52:16 UTC; before it, from 00:49:21, the versions the three `wrangler secret put` calls of the KMS cutover made (the last `bd43003e`: the code of `0ea5978` with the KMS secrets, which signed the first KMS fee bump), `b48e3ee9` (tag `0ea5978`) from 2026-12-18 22:44:29 UTC, `6b82a096` (tag `8036bba`) from 2026-12-15 22:29:14 UTC, and that day `a34fc434` (tag `46afaf4`) from 19:39:46 UTC | version `a736c483-2789-45c2-8f87-27405e62fc59` (tag `753e4a46`: `main`'s code, pinned to 0.4.0, nothing announced, no route to Base), deployed 2026-12-28 18:22:25 UTC; before it `7c3e35f8` (tag `2405f61a`, pinned to 0.3.0 with 0.4.0 announced, with the fix of PK-89) from 2026-12-25 15:36:12 UTC; before that `fdd817c9` (tag `a93f6f7`, the same pins) from 2026-12-22 21:25:55 UTC, right after the old key left the Worker; that evening before it `148f75e9` and `509617d4` (both tag `4ed98ec`, from 21:14:01 and 21:03:44) and the versions the secret changes of the KMS cutover deployed by themselves; before them `b3972e2c` (tag `e38d22c`: the code and pins of `329e6cb`, with transfers to Base open for the project's payer account alone, at most 1 USDC each) from 2026-12-20 19:18:27 UTC; before it `6d486ae6` (tag `329e6cb`) from 2026-12-19 23:55:15 UTC, `550fe84f` (tag `46afaf4`) from 2026-12-15 19:42:07 UTC, and `dd9408b4` (commit `c961c69`) from 2026-10-10 13:16:32 UTC |
| Sponsor signing key | AWS KMS key `GB5I7PPV...JVOXI` since 2026-12-20 00:49:22 UTC, a signer of the sponsor account `GDQFGINJ...XDLL`. The account's own key left the Worker on 2026-12-22 at 20:47:23 UTC and stays a signer of the account as the way back until the owner lowers its weight (not before 2026-12-29), with the owner (still in the laptop's local settings file) | AWS KMS key `GCZTVP3X...4XIDZ` since 2026-12-22 21:02:52 UTC, a signer of the sponsor account `GBLBAKFV...YZZ2`. The account's own key, the environment hot key until then, left the Worker at 21:25:24 UTC and stays a signer of the account as the way back until the owner lowers its weight (not before 2026-12-29), with the owner |
| Pilot mode | off | on: hand-approved wallets only, $5 per link, $50 per day, $25 per sender per day, caps fail closed |

What this means: every sponsor fix made between 2026-10-10 and the deploy of 2026-12-15 is live on
mainnet too, and the smaller mail budget of P0-15 since the deploy of 2026-12-19. Of the escrow's
features after 0.2.0, mainnet has those of 0.3.0 since 2026-12-19: an upgrade there needs a notice of
seven days, and a link lasts at most seven days and an hour. Since 2026-12-27 it has those of 0.4.0 too:
the contract holds limits, 5 USDC for one link and 50 USDC in the whole escrow, and once a link has expired
anyone may send its money back to the sender, which the sponsor's sweep does for the links made through it. REMEDIATION_LOG.md
marks each affected row.

One address for each Worker: every version of a Worker ever uploaded had kept an address of its own
and answered there with the secrets it was uploaded with and today's store, so a deploy that repaired something left
the code without the repair within reach, on both networks (PK-79). Since the two deploys of that
evening each Worker answers on its own address alone (`preview_urls = false` in
`apps/sponsor/wrangler.toml`): the seven old addresses that were tried answer 404, and the check after
each deploy asks for such an address now (`apps/sponsor/src/lib/deploy-check.ts`).

### 1.3 Data-flow diagram

```mermaid
flowchart LR
  subgraph TB1["TB1 user devices"]
    SND["Sender: web app or extension"]
    RCP["Recipient: web app claim page"]
    BST[("Browser storage: keystore, sealed links, sent records")]
  end
  subgraph TB6["TB6 owner keys, offline"]
    OWK["Owner account, 2 of 3 signers"]
  end
  subgraph TB2["TB2 Cloudflare, project-operated"]
    WRK["Sponsor Worker: relays, anti-drain, caps, pilot list, kill switch, signer"]
    CRN["Worker crons: watchdog, return sweep, expiry keeper"]
  end
  subgraph TB3["TB3 managed store"]
    KV[("Upstash: rate windows, caps, pilot list, halt flag, return index, ciphertext boxes, names")]
  end
  subgraph TB7["TB7 watchers outside Cloudflare"]
    GHA["GitHub Actions: heartbeat, live claim test"]
    SWH["Second watcher host: heartbeat, canaries on both networks, OZ Monitor rules"]
  end
  subgraph TB4["TB4 Stellar network"]
    ESC["LumenDrop escrow"]
    SAC["USDC token contract, Circle issuer"]
    TMM["CCTP TokenMessengerMinter"]
  end
  subgraph TB5["TB5 third parties"]
    PRV["Horizon and RPC: primary and second provider"]
    MAIL["Resend mail"]
    CIR["Circle attestation and Forwarding Service"]
    BASE["Base"]
    HOST["Web host and extension stores"]
  end
  SND -->|"F3 link URL, secret after the fragment mark, out of band"| RCP
  SND -->|"F1 sender-signed deposit"| WRK
  RCP -->|"F4 reads, claim_message simulation"| PRV
  RCP -->|"F5 account setup, link signature and payout"| WRK
  RCP -->|"F7 burn to Base, signed by the payout account"| WRK
  RCP -->|"F12 backup boxes, names, one-time codes"| WRK
  WRK -->|"F2 fee-bumped transactions"| PRV
  CRN -->|"F6 returns of expired links"| PRV
  CRN -->|"F10 reads"| PRV
  PRV -->|"submit and read"| ESC
  ESC -->|"pays the payout or the stored sender"| SAC
  PRV -->|"F7 burn"| TMM
  TMM -.->|"F7 attest and forward"| CIR
  CIR -.->|"F7 mint"| BASE
  OWK -->|"F8 pause, upgrade, limits, ownership"| PRV
  WRK -->|"F9 read and write"| KV
  CRN -->|"F10 auto-halt flag, cursors"| KV
  CRN -->|"F10 pages"| MAIL
  WRK -->|"F12 one-time codes"| MAIL
  GHA -->|"F11 GET /health"| WRK
  SWH -->|"F11 heartbeat, canaries"| WRK
  SWH -->|"F11 ledgers for the OZ Monitor rules"| PRV
  HOST -->|"F13 app code"| SND
  HOST -->|"F13 app code"| RCP
  SND -->|"local"| BST
  RCP -->|"local"| BST
```

| Flow | From, to | What crosses |
|---|---|---|
| F1 | Sender client to Worker | `/v2-deposit`: a link funded by a sender-signed `deposit` or `create_drop`. `/send-link`: a v1 claimable balance to a known address. `/create-account` and `/feebump`. All are value routes behind the kill switch, the caps and, on mainnet, the pilot list. |
| F2 | Worker to RPC or Horizon to the network | Fee-bumped transactions. The fee source is the sponsor, or a channel account that the sponsor fee-bumps. |
| F3 | Sender to recipient | The link URL. After `#` sits the link secret, or a seed when the link has a password. This flow is outside every system the project runs. |
| F4 | Recipient browser to RPC or Horizon | Link status, balances and history. Until 2026-12-14 the site also read the `claim_message` bytes it signs here; since pull request #72 the browser builds them (Tamper.4). |
| F5 | Recipient browser to Worker | `/create-account`: a sponsored 0-XLM account and a USDC trustline. `/v2-claim`: the link public key, the signature and the payout. |
| F6 | Worker cron, or anyone, to the network | `return_drop` / `return_pool` after expiry (0.4.0), directly or through `/v2-return`. The sender's own `reclaim` goes through `/v2-reclaim`. |
| F7 | Recipient (payout account) to Worker to network to Circle to Base | `/cctp-burn`: `approve` and `deposit_for_burn(_with_hook)` signed by the payout account. Circle attests the burn, and its Forwarding Service mints on Base. A plain burn (no hook, fee 0) is minted by whoever submits Circle's attested message; where the Worker holds a Base key (`CCTP_BASE_MINTER_KEY`, set on the testnet Worker since 2026-12-14 and on no mainnet one) it submits that mint itself for the burns it relayed. |
| F8 | Owner keys to the network | `pause`, `unpause`, `propose_upgrade`, `cancel_upgrade`, `upgrade`, the limits calls and the ownership calls. Two of three keys sign them, and they never pass through the Worker. |
| F9 | Worker to Upstash | Rate windows, caps and budgets, the pilot list, the halt flag, the return index, backup boxes (ciphertext only), the name registry, analytics events and watchdog state. |
| F10 | Worker crons to providers, mail and store | Watchdog reads: sponsor operations, escrow events, the running code hash, time-to-live of contract state, balances. Pages go out by mail. The crons also write the auto-halt flag, run the return sweep and run the expiry keeper. |
| F11 | Outside watchers to Worker and providers | `GET /health`, and canary links through `/v2-deposit` and `/v2-claim`. The second watcher reads both Workers since 2026-12-15; its canary runs on testnet, and on mainnet since 2026-12-20. Its OpenZeppelin Monitor rules read both networks' RPC every five minutes. |
| F12 | Browser to Worker to mail | Backup box writes and reads, gated by an email one-time code. Name registry writes, authorized by an account signature. Pilot requests. |
| F13 | Web host and extension stores to devices | The code of the web app and the extension. |

Trust boundaries:

| Boundary | What it is |
|---|---|
| TB1 | The user's device and browser. |
| TB2 | The Cloudflare account that runs both Workers. |
| TB3 | The managed store. |
| TB4 | The public network: anyone can read it, submit to it or front-run on it. |
| TB5 | Third-party services. |
| TB6 | The owner's signing keys. |
| TB7 | The watchers that run outside Cloudflare. |

### 1.4 Assets

| ID | Asset |
|---|---|
| A1 | USDC held by the escrow. The mainnet snapshots of 2026-12-11 (ledger 65,943,801) and 2026-12-15 (ledger 66,014,218) hold 1.50 USDC in 3 open links, which went back to their sender on 2026-12-27; the mainnet pilot caps a link at $5, and since 2026-12-27 the contract does too. |
| A2 | Link secrets and claim passwords. |
| A3 | Users' account keys, in the browser keystore and in backup boxes, and the money in those accounts. |
| A4 | The sponsor key, the channel-account keys and the sponsor's XLM float. |
| A5 | The owner keys: code, pause, limits and ownership. |
| A6 | Worker secrets: the store token, the mail key, the sponsor secret, the approval-link key and the AWS credentials and key id of the KMS signer (testnet since 2026-12-20, mainnet since 2026-12-22). Until 2026-12-22 also the sponsor account's own secret key, which neither Worker holds any more. Where it is set, the Base minter key and the ETH it holds for gas; it never holds a user's USDC. |
| A7 | Personal data: email addresses (one-time codes, pilot requests, waitlist), the contact somebody may leave with a problem report, and names linked to addresses. |
| A8 | The availability of claims and returns, and the integrity of monitoring. |

### 1.5 Assumptions and scope

**Assumptions:**

- The network and its smart-contract host behave as specified: signature checks, authorization
  and state expiry.
- Circle runs USDC, CCTP and its attestation service honestly. Circle can freeze balances
  (Elevation.4).
- The platforms (Cloudflare, the web host, Upstash, Resend, GitHub, the extension stores) are not
  malicious. Securing the project's accounts on them is the project's job (Elevation.3).
- RPC and Horizon providers answer honestly. Tamper.4 and Tamper.8 cover the case where they do
  not.
- The user's device is not compromised. Malware on the device defeats every client-side control.

**Out of scope:**

- A testnet-only experimental payment rail that shares the Worker. Its two routes answer 503 on
  mainnet, and it has one testnet cron slot.
- The dead v1 bearer-link code (`createSendLink`).
- The contract spike in `contracts/lumen-drop-commit`.
- Legal and regulatory questions.
- Marketing copy, except where it describes custody (P1-6, P1-44, P1-61, P1-72).

## 2. Threat table

Severity uses the scale of the Stellar monitoring template:

- **Critical**: large-scale loss of funds or control.
- **High**: serious impact on funds, users or availability.
- **Medium**: limited or containable impact.
- **Low**: minor.

### Spoofing

| ID | Issue | Flows | Severity |
|---|---|---|---|
| Spoof.1 | **Link theft.** Whoever holds a link URL can claim it, and the contract cannot tell them from the intended recipient. The URL can leak through a forwarded message, a shared or lost device, browser history, a hostile extension or an in-app browser. | F3, F5 | High |
| Spoof.2 | **Payout substitution.** A relayer, the sponsor or anyone in the path changes the payout of a claim the recipient signed. | F5 | Critical |
| Spoof.3 | **Forged sender authority.** Someone funds, takes back or returns a link without the sender's signature, or makes the sponsor pay for transactions the named sender never authorized. | F1, F6 | High |
| Spoof.4 | **Impersonating Lumenia or a person.** A lookalike claim page or domain, a lookalike payment name (`@name`), or a link minted on a preview host. | F3, F12 | Medium |
| Spoof.5 | **Impersonating a user to the backup, name or pilot routes.** Asking for someone's backup box, writing a name for an account one does not control, or approving pilot access. | F12 | Medium |

### Tampering

| ID | Issue | Flows | Severity |
|---|---|---|---|
| Tamper.1 | A malicious or compromised sponsor answers with a transaction that does more than the user expects (account setup, trustline), and the browser signs it. | F5 | High |
| Tamper.2 | A crafted inner transaction makes the sponsor sign or pay for a value-moving operation, or for a call into a contract other than the escrow. | F1, F5, F6, F7 | High |
| Tamper.3 | A flaw in the escrow's logic pays twice, pays the wrong party, overruns a group link's slots, or lets one link draw on another's escrow. | contract | Critical |
| Tamper.4 | A web client that signs the `claim_message` bytes an RPC returns, without building them itself, lets a dishonest RPC obtain a link signature that names its own payout. The website did this until 2026-12-14 (pull request #72). | F4, F5 | High |
| Tamper.5 | Someone with write access to the store edits the halt flag, caps and budgets, the pilot list, the return index or the name registry. | F9 | High |
| Tamper.6 | **Supply chain:** a dependency, the toolchain, CI or the installed wasm differs from the reviewed source. | build, F8 | Critical |
| Tamper.7 | The web app's code is tampered with (an injected script or a malicious deploy) and reads keys or link secrets in the browser. | F13 | Critical |
| Tamper.8 | A data provider returns false reads (balances, claim state, events) that mislead the UI or blind the watchdog. | F4, F10 | Medium |

### Repudiation

| ID | Issue | Flows | Severity |
|---|---|---|---|
| Repudiate.1 | A sender or recipient disputes what happened to a link: claimed, taken back or returned, and to which address. | contract | Low |
| Repudiate.2 | A governance action (pause, upgrade proposal, limits change, ownership transfer) is denied afterwards, or goes unnoticed. | F8 | Medium |
| Repudiate.3 | Sponsor-side actions cannot be reconstructed afterwards: which request led to which fee bump, or whether a page was delivered. | F2, F10 | Low |

### Information disclosure

| ID | Issue | Flows | Severity |
|---|---|---|---|
| Info.1 | The link secret leaks through referrer headers, server or analytics logs, link previews, error logs or the preview-image route. | F3, F5 | High |
| Info.2 | A locked link leaks, and its claim password is guessed offline. | F3 | Medium |
| Info.3 | A backup box (ciphertext) reaches an attacker through the store or a hijacked mailbox, which allows offline password guessing. | F9, F12 | Medium |
| Info.4 | Personal data the project holds leaks: emails, names linked to addresses, or an OAuth ticket in a URL. | F9, F12 | Medium |
| Info.5 | The public ledger shows amounts, senders, payouts and timing, and a published name ties an address's whole history to a person. | network | Low |
| Info.6 | This package maps what is and is not monitored. | docs | Low |

### Denial of service

| ID | Issue | Flows | Severity |
|---|---|---|---|
| DoS.1 | The sponsor's XLM float is drained by mass onboarding or sponsored sends. | F1, F5 | High |
| DoS.2 | **Fee griefing.** Transactions that pass simulation and then fail, or concurrent duplicate claims, bill the sponsor. Once the day's fee budget is spent, it refuses every relayed exit. | F5, F6 | Medium |
| DoS.3 | **Targeted lockout** through limits keyed on unauthenticated input: a known sender's key, an email's one-time-code budget, or shared IP buckets. | F1, F12 | Medium |
| DoS.4 | **Store or mail failure.** A store outage or exhausted quota fails mainnet's caps and pilot closed, and an exhausted mail quota silences pages. | F9, F10 | High |
| DoS.5 | An RPC or Horizon outage, or a protocol upgrade the SDK cannot read, blocks claims and blinds the watchdog. | F2, F4, F10 | Medium |
| DoS.6 | **The escrow becomes unusable:** a pause (new links only), archival of its instance, code or USDC balance entry, or a hostile upgrade. | contract, F8 | High |
| DoS.7 | **Link-id griefing:** someone funds first under a link key seen in flight, or makes a 1-stroop single link that shadows a group link's id. | F1 | Low |
| DoS.8 | **An exit cannot complete** because the stored sender can no longer receive USDC. USDC sent to the contract outside its two funding entrypoints can never leave. | F6 | Medium |
| DoS.9 | **Kill switch misuse or failure:** someone with store access halts every value route, or a store error lets the halt read fail open. | F9 | High |
| DoS.10 | **Silent monitoring failure:** the watchdog stops, or its pages are not delivered, so every other threat goes unseen. | F10, F11 | High |
| DoS.11 | A user loses the only copy of a key on a device: eviction, in-app browser storage, a failed save, a removed account. | F5, F13 | High |
| DoS.12 | **One visitor who leaves stops the Worker for those after them.** On Cloudflare Workers a promise dies with the request that made it; a read shared between requests that way refuses every later request of the same isolate. The platform also stops that visitor's own work, however far it had got. | F1, F5, F9 | High |

### Elevation of privilege

| ID | Issue | Flows | Severity |
|---|---|---|---|
| Elevation.1 | **Owner quorum compromise or a malicious upgrade.** Two of the three owner keys replace the escrow's rules. | F8 | Critical |
| Elevation.2 | **Sponsor key compromise.** A key that signs for the sponsor account lets an attacker spend the float, sponsor reserves and sign fee bumps as Lumenia. Until 2026-12-22 that was an environment hot key on the mainnet Worker; since then it is the Worker's AWS credentials, which can ask KMS to sign, and the account's old key, which the owner keeps. | F1, F2, F5 | High |
| Elevation.3 | **Platform account takeover.** Cloudflare, the web host, GitHub, Upstash, Resend or the extension stores give an attacker code, secrets or release control. | F2, F9, F13 | Critical |
| Elevation.4 | **USDC issuer freeze.** Circle's issuer can freeze balances, including the escrow's: `auth_revocable` is set and clawback is disabled (Horizon, 2026-12-11). | network | High |
| Elevation.5 | **Cross-chain trust.** The CCTP path depends on Circle's contracts, attestation and Forwarding Service, and a wrong Base address is unrecoverable. Where the Worker mints a plain burn itself, a hot Base key spends ETH on gas. | F7 | Medium |

## 3. What are we going to do about it?

Each threat lists its remediations (`<ThreatID>.R.<n>`), their status, and the risk that
remains.

### Spoofing

**Spoof.1, link theft (High)**

- **Spoof.1.R.1** (web): the secret lives only in the URL fragment.
  - Browsers do not send the fragment to servers (`apps/web/lib/link-fragment.ts`).
  - The claim routes answer with `Referrer-Policy: no-referrer` and
    `X-Robots-Tag: noindex, nofollow` (`apps/web/next.config.ts`).
- **Spoof.1.R.2** (web, extension): an optional claim password.
  - With a password, the fragment carries only a seed, and the link key is derived from seed and
    password with Argon2id (`apps/web/lib/claim-password.ts`).
  - Argon2id runs with 48 MiB, t=2, p=1 (`apps/web/lib/argon.ts`).
  - The web and extension send screens turn the password on by default for real money
    (`draft.lock ?? real`).
- **Spoof.1.R.3** (contract): a short life.
  - Expiry is at most 7 days plus one hour (`check_expiry` and `MAX_EXPIRY_HORIZON` in
    `contracts/lumen-drop/src/lib.rs`).
  - From 0.4.0, a single link cannot be claimed at or after its expiry, and anyone can send it
    back to the sender (`return_drop`).
  - Mainnet has this since 2026-12-27. Its 0.3.0, from 2026-12-19, held expiry to the same bound, but
    an expired link stayed claimable until the sender reclaimed it. The 0.2.0 before it accepted 30 days.
- **Spoof.1.R.4** (both Workers, mainnet values): bounded value on mainnet.
  - Hand-approved wallets only.
  - $5 per link, $50 per day, $25 per sender per day.
  - Caps fail closed.
  - Sources: `apps/sponsor/wrangler.toml` `[env.mainnet.vars]`, `apps/sponsor/src/lib/caps.ts`,
    `apps/sponsor/src/lib/pilot.ts`.
- **Residual: accepted.** A link is cash in transit, and whoever opens it first wins.
  - A group link lets one holder take every share by claiming once per slot with a different
    payout each time. This is by design: invariant 6 stops only a repeat by the same payout.
  - A password helps only against someone who has the link but not the password (Info.2).

**Spoof.2, payout substitution (Critical)**

- **Spoof.2.R.1** (contract): the signature binds the payout.
  - The link key signs `tag || network id || contract address || link public key || payout`.
  - `claim` and `claim_share` verify that signature with `ed25519_verify` before any write.
  - The transfer goes to that same payout (`message`, `claim` and `claim_share` in `lib.rs`;
    invariants 3, 4 and 12).
- **Spoof.2.R.2** (both Workers): the relay builds the call itself.
  - It uses the four request fields and allows only `claim` or `claim_share`, only on the
    current escrow or a listed legacy one.
  - It simulates before paying and caps the fee (`relayClaimHandler` in
    `apps/sponsor/src/lib/soroban-relay.ts`).
- **Residual:** none found on chain. The off-chain gap was Tamper.4, closed on the website since
  2026-12-14.

**Spoof.3, forged sender authority (High)**

- **Spoof.3.R.1** (contract; returns from 0.4.0): the contract checks who may move a link's money.
  - `deposit` and `create_drop` require the sender's authorization.
  - `reclaim` and `reclaim_pool` require the stored sender's authorization, after expiry
    (invariant 5).
  - `return_drop` and `return_pool` need no authorization, and they can pay only the stored sender
    (invariant 18).
- **Spoof.3.R.2** (both Workers, mainnet since 2026-12-15): `/v2-deposit` and `/v2-reclaim` refuse an
  inner transaction whose authorization does not come from the named sender, before any fee is paid
  (`refuseUnauthorizedInner` in `apps/sponsor/src/lib/soroban-relay.ts`, finding S1).
- **Spoof.3.R.3**: classic transactions the sponsor co-signs pass the anti-drain validator
  (Tamper.2.R.1).
- **Residual:** a link's own sender can still make the sponsor pay failed fees through
  `/v2-reclaim`, for its own links only.
  - This is bounded by the day fee budget, 15 XLM on mainnet.
  - Once that budget is spent, it refuses every relayed exit for the rest of the day (DoS.2).
  - Until 2026-12-15, 19:42:07 UTC any funded account could do this to the mainnet sponsor (S1).

**Spoof.4, impersonating Lumenia or a person (Medium)**

- **Spoof.4.R.1** (both Workers, mainnet since 2026-12-15): lookalike names are refused.
  - A name is refused when its confusable skeleton collides with an existing or reserved name.
  - Official words are matched as prefixes, and brand words anywhere in the name
    (`apps/sponsor/src/lib/handles.ts`, P0-17).
- **Spoof.4.R.2** (web): links are minted against the configured site origin, not the page's
  origin (`linkOrigin` in `apps/web/lib/lumendrop.ts`, W6).
- **Spoof.4.R.3** (web): the app cannot be framed (`frame-ancestors 'none'`,
  `X-Frame-Options: DENY`).
- **Spoof.4.R.4** (web, since 2026-12-14): a money request says what it is. A request link is a name, an
  amount and, for someone who already has an account, the account to pay. Nobody signs it, so the screen
  says that anyone can put a name on one and to check with that person first, and the title a chat shows
  names the request, not a person (P1-37).
- **Spoof.4.R.5** (web, since 2026-12-21, PK-84): the account in a request link is checked against what the
  phone knows. An account that only starts and ends like one it knows (its own, one it paid, the address it
  sent money out to) is refused before and at the moment of paying; the one opened later on the ledger is the
  copy. An account it has not paid is said to be new, with six characters at each end.
- **Residual:**
  - A copy of the claim page on another domain needs nothing but the link.
  - A request link in somebody else's name can still be made, and it looks like any other. When it names an
    account the phone has never paid, the check cannot tell an honest new account from a scammer's: the screen
    only says that it is new. Accounts that paid the phone are not known to it either.
  - The records live in that browser: a restored account or another browser does not know whom it paid.
  - No lookalike-domain watch is configured in the repository, and no www-to-apex redirect (W6).

**Spoof.5, impersonating a user to the backup, name or pilot routes (Medium)**

- **Spoof.5.R.1** (both Workers): name writes are signatures.
  - The account's own key signs a message that names the action.
  - Proofs have a 5-minute clock window, and a used proof is remembered so it cannot be replayed
    (`apps/sponsor/src/lib/handles.ts`).
- **Spoof.5.R.2** (both Workers): backup boxes are protected.
  - A box is released only after an email one-time code (`apps/sponsor/src/lib/recovery-otp.ts`).
  - The store holds ciphertext only (`apps/sponsor/src/lib/recovery-store.ts`; Info.3).
- **Spoof.5.R.3** (both Workers): approval links and owner mails.
  - Pilot approval links carry an HMAC over the action, the key and an expiry
    (`apps/sponsor/src/lib/pilot.ts`), and over the network since 2026-12-15, so a link mailed by one
    Worker opens nothing on the other (P2-33).
  - Owner mails count against a budget (`apps/sponsor/src/lib/mail-budget.ts`; mainnet since
    2026-12-15).
- **Residual (open):**
  - The unsigned legacy `/pilot-request` stays open unless `PILOT_REQUIRE_PROOF=1`, and unsigned
    first backups are accepted unless `RECOVERY_REQUIRE_OWNER=1` (P1-13). Neither flag is set in
    `wrangler.toml`, and the live secret values were not checked.

### Tampering

**Tamper.1, a sponsor-built transaction does more than expected (High)**

- **Tamper.1.R.1** (web): before the browser signs a transaction the sponsor built,
  `apps/web/lib/tx-guard.ts` checks it (W1):
  - its source, with muxed forms reduced to the account;
  - its operation types, assets and parameters;
  - a trust limit equal to the SDK's maximum;
  - and, before all of these, that it is a plain transaction: an envelope around one is refused
    (P2-6, since 2026-12-14).
- **Tamper.1.R.2**: the sponsor is never a signer on a user account. Every value operation is
  sourced by the user's own account.
- **Residual:**
  - Contract calls are built in the browser, not by the sponsor.

**Tamper.2, a crafted inner transaction makes the sponsor pay for value moves (High)**

- **Tamper.2.R.1** (both Workers): the anti-drain validator (`apps/sponsor/src/lib/anti-drain.ts`;
  tests in `apps/sponsor/src/test-antidrain.ts`). It is strict by default: a missing constraint
  rejects.
  - The sponsor may source only begin-sponsoring and `createAccount` with a starting balance of 0.
  - `changeTrust` must match the asset and be sourced by the recipient.
  - Payments may go only to allowlisted destinations.
  - The claimable balance id and the sponsored id are pinned.
  - Muxed addresses are refused.
  - A policy that does not name the sponsor's signer refuses (P2-32, both Workers since 2026-12-15).
  - `/send-link` has its own tighter policy: an exact claimant count, one unconditional recipient,
    and a sender reclaim no later than 7 days.
  - On mainnet since 2026-12-15: the `/send-link` claimant-shape pin and the send budget (S4).
- **Tamper.2.R.2** (relay policies):
  - **Contract relays** (claims and links: both Workers). Method allowlists (`claim` /
    `claim_share`; `deposit` / `create_drop`), a contract allowlist (the current escrow plus listed
    legacy ones), a simulation before payment, and a fee ceiling taken from the simulation
    (`apps/sponsor/src/lib/soroban-relay.ts`).
  - **CCTP burns** (testnet Worker; on mainnet only from 2026-12-20 19:18:27 to 2026-12-22 21:03:44 UTC, for the
    project's payer account alone, at most 1 USDC a transfer, and closed since). Every check runs before any fee
    (`apps/sponsor/src/lib/cctp-outbound.ts`):
    - one operation;
    - the pinned USDC token contract and TokenMessengerMinter;
    - source-account authorization for exactly that call;
    - destination domain 6 only;
    - mint-recipient checks;
    - caps and a day budget.
  - **The inbound CCTP relay** is testnet-only, with a pinned forwarder and method
    (`apps/sponsor/src/lib/cctp-relay.ts`).
- **Tamper.2.R.3** (both Workers, mainnet since 2026-12-15): every operation the sponsor sources is
  checked against an allowlist every 15 minutes. A forbidden operation less than 24 hours old halts
  every value route (`SPONSOR_ALLOWED_OPS` in `apps/sponsor/src/lib/watchdog.ts`, P0-13). Until that
  day mainnet ran a denylist of nine types, which missed:
  - a funded `create_account`;
  - a token transfer through `invoke_host_function`;
  - `change_trust`;
  - a liquidity-pool deposit.
- **Tamper.2.R.4** (both Workers; drilled on testnet on 2026-12-11 and on mainnet on 2026-12-20): a
  kill switch on every value route (`apps/sponsor/src/lib/kill-switch.ts`, `VALUE_ROUTES` in
  `apps/sponsor/src/worker.ts`). The timed testnet drill reached a 503 on every value route in
  3.61 s and resumed in 4.94 s. The mainnet drill of 2026-12-20 18:08 UTC (version `6d486ae6`) did so
  in 3.77 s and 4.92 s, and `/health` showed the halt after 3.95 s (`evidence/sow3/halt-drill.md`; a
  run three minutes earlier halted and resumed every route but failed its own `/health` read, fixed in
  `9da82a8`).
- **Residual:**
  - Every value route depends on the one validator module, so a logic slip there is the main
    sponsor-side risk. Its tests are the only second check.

**Tamper.3, a flaw in the escrow's logic (Critical)**

- **Tamper.3.R.1**: tests and tools.
  - 23 invariants, each tied to the code and the tests that hold it
    ([INVARIANTS.md](INVARIANTS.md)).
  - 65 tests, and 95.13% of the lines of `lib.rs` on the public runner (95.26% on a Mac).
  - All 112 viable mutants caught (2026-12-13; one was missed until a test was added for it that day).
  - Strict clippy, and checked arithmetic in the release profile
    ([TOOL_OUTPUTS.md](TOOL_OUTPUTS.md)).
- **Tamper.3.R.2**: the upgrade path was rehearsed on recorded mainnet and testnet state: 0.2.0 to
  0.3.0, the 7-day notice, 0.4.0, then every open link returned (`contracts/lumen-drop/rehearsal/`).
  On 2026-12-15 it ran again on that day's mainnet state, with the two released files themselves.
- **Tamper.3.R.3**: a solvency fuzz target (`contracts/lumen-drop/fuzz/fuzz_targets/escrow_solvency.rs`)
  runs in the weekly CI. On 0.4.0 it has run twice for ten minutes: 77,488 runs on 2026-12-13 and
  95,781 on 2026-12-14, no crash.
- **Tamper.3.R.4** (testnet since 2026-12-14, mainnet since 2026-12-15): the watchdog keeps the
  escrow's books on every run (`apps/sponsor/src/lib/escrow-books.ts`).
  - The USDC in the escrow has to move by exactly what the escrow's own events say, and no link may be
    paid more than was paid into it. Less money, or a second payment of one link, is paged CRITICAL.
  - It finds such a loss within a run or two of fifteen minutes and undoes nothing.
- **Residual (open):**
  - No third-party audit.
  - The comment above the `DropEmpty` guard of `claim_share` still calls one mutant equivalent. It
    is not, and since 2026-12-13 a test catches it; the comment stays until the next contract
    version (P1-55).
  - Scout cannot run on any version (P1-52), so one scanner, OpenZeppelin's, has read 0.4.0.
  - The books start on the balance they find, so a shortage from before the first run stays unseen, and
    a payment to the wrong person looks like any other. On mainnet they started on 2026-12-15, with the
    first watchdog run after that Worker's deploy.

**Tamper.4, the web client signs RPC-returned claim bytes (High)**

- **Tamper.4.R.1** (pull request #72): the browser builds
  the message itself and signs only those bytes (PK-1).
  - **The inputs**, all held by the browser before it asks any server: the tag, the network id
    (the SHA-256 of the passphrase), the escrow address from local configuration, the link public
    key, and the payout.
  - **The code:** `claimMessageBytes` in `apps/web/lib/lumendrop.ts`; `claimV2` no longer calls
    `claim_message`. With one escrow configured, as on mainnet, the claim asks the RPC nothing
    before it posts to the sponsor.
  - **Held to the contract:** the builder gives, byte for byte, what the five deployed escrows
    return from `claim_message` (four on testnet, one on mainnet; single link, group share, account
    and contract payouts; read on 2026-12-11). Six of those answers are test vectors in
    `test:group` (`apps/web`) and `test:canary` (`apps/sponsor`). The contract pins the same layout
    in its own test `claim_message_layout_binds_full_context`.
  - **Proven on the ledger:** two testnet claims signed over locally built bytes landed on
    2026-12-11 at 22:59 UTC (`ba80caa3...fae2`, `0ec0c157...2da7`,
    `evidence/sow3/second-watcher.md`).
- **Tamper.4.R.2**: the canary compares (Tamper.4.M.1). After each of its claims it reads the
  escrow's own `claim_message` and compares it with the bytes it signed. A difference pages as
  `claim_message_mismatch`: either the escrow's message changed, and browsers' claims would be
  refused, or the RPC answered with bytes the escrow never produced.
- **Tamper.4.R.3**: what limited it before the fix, and still holds.
  - The escrow address comes from local configuration, not from the RPC.
  - `connect-src` limits the browser to the configured providers.
  - Transport is HTTPS.
  - The sponsor's own simulation refuses a signature that does not match the payout it was sent.
- **Residual:**
  - Until the web deploy of 2026-12-14, 19:02 UTC, the live site signed the bytes an RPC returned. A
    dishonest or compromised RPC provider that also saw the resulting signature could have claimed
    that link to its own payout. It could have seen the signature, for example, when the sponsor
    simulated through the same provider.
  - Since then an RPC can still lie about which escrow holds a link or whether it is a group link.
    Either lie makes the claim fail; neither moves money.
  - The extension has no claim path.

**Tamper.5, store tampering (High)**

- **Tamper.5.R.1**: what the store cannot change.
  - The store's credentials are Worker secrets. Both Workers use one store, and every key in it names
    its network.
  - The store holds no signing key and no plaintext user key: backup boxes are ciphertext.
  - The contract enforces every money rule, whatever the store says.
  - Caps fail closed on mainnet.
- **Residual (open):** whoever can write the store can do the following, on both networks, because one store
  serves both and either Worker's token opens it:
  - halt every value route or clear a halt (DoS.9);
  - reset caps counters and budgets, which lifts the off-chain caps (on mainnet the contract still
    holds 5 USDC for one link and 50 USDC in the whole escrow; on testnet no such limit is set);
  - edit the pilot list;
  - rewrite the name registry. The registry checks a signature on every write, but a read returns
    the stored address with no proof the client can check. So a direct store write, or altered
    Worker code, can point a name at another address and redirect payments made by name (PK-14).

**Tamper.6, supply chain (Critical)**

- **Tamper.6.R.1**: exact version pins and lockfiles. CI installs with a frozen lockfile and
  builds the contract with `--locked` (`.github/workflows/ci.yml`).
- **Tamper.6.R.2** (it ran for both versions on 2026-12-14): the release workflow
  (`.github/workflows/contract-release.yml`).
  - It builds a `lumen-drop-v<version>` tag with the sha256-checked stellar-cli 30.0.1 release
    binary and rustc 1.96.0.
  - It refuses a wasm whose hash differs from `contracts/lumen-drop/release-pins.txt`.
  - It then attests the build (SEP-55, `actions/attest-build-provenance`) and publishes it.
  - 0.4.0 names its source in its metadata (`source_repo=github:getlumenia/lumenia`).
  - CI's `contract-pin` job runs the same build on every push and compares it with the pin. Its
    first runs (2026-12-13) showed that the pins, first written from macOS builds, did not
    reproduce on the Linux runner; they now carry the runner's hashes (PK-19). Since 2026-12-14
    the job also checks that the public builds of 0.3.0 and 0.4.0 are the programs testnet has,
    with their functions in another order (`ops/wasm-program.py`).
- **Tamper.6.R.3**: the watchdog pins the escrow's running code hash and halts on a change
  (Elevation.1.R.4).
- **Tamper.6.R.4**: secret scanning and push protection are on (GitHub settings, read
  2026-12-11), and a gitleaks workflow runs on pushes.
- **Residual (open):**
  - 100 open Dependabot alerts on 2026-12-15, 3 of them critical: two in development tools, one of those
    for Windows only, and one in a crate outside this package.
  - No Dependabot pull request has been merged since 2026-09-27; 14 are open (P1-51).
  - No required status check on `main`, so a push deploys the web app whatever CI says (P1-49).
  - In the weekly contract-security workflow Scout still cannot build, and the fuzzer's nightly
    toolchain is unpinned. Since 2026-12-14 its mutation and scanner jobs fail when they find
    something (P1-52).
  - `heapless 0.8.0`, with nine unsound advisories, is in the wasm dependency graph. Assessed on
    2026-12-12: none of its code is in the contract's wasm (TOOL_OUTPUTS.md, row 16), and both
    advisory configs carry a dated note. What stays open is the reading itself, which has to be
    repeated on every SDK bump (PK-2).
  - Testnet runs the macOS build of 0.4.0 since 2026-12-18 (that of 0.3.0 before it); neither carries an
    attestation.
    They are the same programs as the public builds and have other bytes (PK-19); mainnet has had only
    released files since 2026-12-19.

**Tamper.7, web app code tampering (Critical)**

- **Tamper.7.R.1** (web): the Content-Security-Policy (`apps/web/next.config.ts`).
  - `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'`, so no remote script.
  - `connect-src` limited to the configured sponsor, Horizon and RPC origins.
  - `frame-ancestors 'none'`, `base-uri 'none'`, `object-src 'none'`.
- **Tamper.7.R.2** (web): keys at rest (`apps/web/lib/keystore.ts`).
  - Phase 1: a non-extractable WebCrypto AES-GCM key in IndexedDB.
  - Phase 2: an Argon2id-derived key-encryption key.
  - Secrets are wiped in `finally` blocks (W4).
- **Residual:**
  - `'unsafe-inline'` lets an injected inline script run. The config says so itself, and names a
    nonce-based policy as the next step.
  - Phase 1 protects keys on disk, not from script running in the page.
  - A malicious deploy, through `main` or the hosting account, ships code that can read keys and
    send them to any allowed origin (Elevation.3).

**Tamper.8, false provider reads (Medium)**

- **Tamper.8.R.1** (web): display reads are three-valued, so a failed read shows "unknown", never
  $0.00 (`apps/web/lib/balance-headline.ts`, P0-9).
- **Tamper.8.R.2** (both Workers): the watchdog confirms a code-hash change with a second read,
  about 2 s later, before it halts.
- **Tamper.8.R.3** (both Workers, mainnet since 2026-12-15; the browser's half in pull request #72): a
  second provider says what is there, never what is
  not (`lib/failover.ts` rules 7 to 9, the same in `apps/sponsor` and `apps/web`; FO-1, FO-2).
  - The second providers are public services that can lag a few ledgers, and the mainnet Horizon
    one keeps about a month of history. A record they hold is taken as a fact. A 404 or 410 from
    one is not an answer: the read goes on to the primary, and if the primary cannot answer, the
    caller gets the primary's failure, never "not found".
  - A list of history (an account's operations, effects, payments, transactions or trades, and
    the network-wide lists) is read from the primary alone. The watchdog's scan of the sponsor's
    operations is such a list, so a provider with a shorter history can never hide an operation
    from it; with the primary down the scan reports a busy source instead of a clean run.
  - The readers that conclude "nothing happened" ask the primary alone for that half: the outcome
    of a payment whose answer was lost (`loadSubmitOutcome`), a deposit the escrow does not show
    (`v2DepositLanded`), a balance that did not grow, and a cash-out's "never arrived". With the
    primary down they say "unknown" or "not yet", never "failed".
- **Residual:**
  - There is still no cross-provider comparison. A provider that fabricates a record that is not
    on the ledger (a balance, a landed payment, an event) is believed, and the primary is believed
    about everything, so a lying primary can still hide events from the watchdog or show a claim
    as settled.
  - The case that was exploitable is Tamper.4, closed in pull request #72: the browser signs only
    bytes it built.

### Repudiation

**Repudiate.1, disputes over a link (Low)**

- **Repudiate.1.R.1**: the ledger records every exit.
  - Every exit emits an event that names the link and the receiving address (`claim`, `share`,
    `reclaim`, `repool`, `returned`, `pool_returned` in `lib.rs`).
  - Every transaction stays in the public ledger history.
- **Repudiate.1.R.2**: receipts and honest wording.
  - The return route gives a receipt for each link (`apps/sponsor/src/lib/v2-return.ts`).
  - The web says "Taken back" only from its own record of a take-back, and "Settled" otherwise
    (`apps/web/lib/taken-back.ts`, P0-10).
- **Residual:**
  - The `claimed` flag alone does not say how a link settled; the event does.
  - RPC providers serve events only for a retention window: 120,960 ledgers, about seven days,
    on the second testnet provider.
  - The project keeps no event archive of its own.

**Repudiate.2, governance actions denied or unnoticed (Medium)**

- **Repudiate.2.R.1**: the owner is a 2-of-3 account (thresholds 2/2/2, three signers of weight
  1; Horizon, 2026-12-11). Each governance transaction therefore carries the signatures that
  authorized it.
- **Repudiate.2.R.2**: every governance action emits an event, and the watchdog pages each one
  (MONITORING_PLAN.md).

  | Version | Events |
  |---|---|
  | all | `paused`, `unpaused`, the three ownership events |
  | from 0.3.0 | `upgrade_proposed`, `upgrade_cancelled`, `upgraded` |
  | from 0.4.0 | the four limits events |

  The owner scripts write evidence files (`ops/mainnet-owner.sh`, `ops/testnet-owner-rehearsal.sh`).
- **Residual:**
  - All three signer keys are controlled by one person today, so a signature shows which key
    acted, not which person.
  - Mainnet's 0.2.0, which ran there until 2026-12-19, emitted no event for an upgrade. Its last one,
    the install of 0.3.0 at 23:49:15 UTC that day, had been announced to the Worker beforehand
    (`LUMENDROP_WASM_NEXT`), and the second watcher's rule for `upgrade()` calls matched it; that page
    went out on 2026-12-20, once the watcher had a pager token (`evidence/sow3/watchdog-pages.md`,
    `evidence/sow3/second-watcher.md` section 8). Since 0.3.0 an upgrade on mainnet emits the events
    above.

**Repudiate.3, sponsor actions cannot be reconstructed (Low)**

- **Repudiate.3.R.1**: what is recorded.
  - Every sponsor-paid transaction is public, because the sponsor is its fee source.
  - The watchdog keeps its cursors and alert state in the store.
  - A signing-latency recorder writes daily hashes (`apps/sponsor/src/lib/sign-latency.ts`, both
    Workers, mainnet since 2026-12-15).
- **Residual (open):**
  - Request logs exist only in the Worker's log stream: `wrangler.toml` configures no log export
    or retention.
  - Only the last mail to the owner is on record: `/health` shows whether the provider took it
    (P1-4). Whether an earlier page was delivered cannot be shown afterwards.

### Information disclosure

**Info.1, link-secret leakage (High)**

- **Info.1.R.1** (web): the secret stays out of every request and log.
  - It lives only in the fragment, and the claim routes send `no-referrer` (Spoof.1.R.1).
  - The claim page's analytics beacon and metadata never carry the secret.
  - Previews and the image route read the ledger, never a query parameter
    (`apps/web/lib/link-privacy.selftest.ts` and the claim-metadata self-tests).
  - Errors are logged as their class and a record id, never the URL (W5).
- **Info.1.R.2** (web, extension): sent links are stored encrypted on the sender's device
  (`apps/web/lib/sent-links.ts`), and the extension keeps sealed copies. In the web client they leave
  the device together with the account (P1-5, since 2026-12-14): until then the next person to use that
  browser could open every one of them.
- **Residual:**
  - A user can paste a full link anywhere that logs it.
  - Browser history and in-app browsers keep it (W3).

**Info.2, offline password guessing (Medium)**

- **Info.2.R.1**: Argon2id with 48 MiB, t=2, p=1, salted with a value bound to the link's seed
  (`apps/web/lib/claim-password.ts`).
- **Residual:**
  - The parameters are tuned for phones, so a weak password falls to an offline GPU attacker.
  - No rate limit can apply offline.

**Info.3, backup box exposure (Medium)**

- **Info.3.R.1**: the server holds ciphertext only.
  - A backup is two ciphertext copies: one under an Argon2id password key, one under a
    WebAuthn-PRF key (`apps/web/lib/recovery.ts`).
  - The server stores only ciphertext, behind a write gate (`apps/sponsor/src/lib/recovery-store.ts`).
  - A first backup is written only where there is none, on both Workers since 2026-12-15. Until then two
    first backups of one email sent at the same moment could overwrite each other (PK-30).
  - A download needs an email one-time code.
- **Residual:**
  - Access to the store or the user's mailbox gives up the ciphertext, which allows offline guessing
    of the password copy.
  - The one-time-code budget can lock the owner out (DoS.3).

**Info.4, personal data (Medium)**

- **Info.4.R.1**: data kept to a minimum.
  - Analytics keep only allowlisted fields and drop others, such as amounts
    (`apps/sponsor/src/lib/events.ts`).
  - Names are opt-in and releasable, and the product says what publishing one costs
    (`apps/sponsor/src/lib/handles.ts`).
- **Residual (open):**
  - The store holds email addresses: one-time codes, pilot requests, and the notify-me lists. Those end
    at 5,000 each (P1-17) and take at most 100 new addresses a day from one connection (PK-40), on both
    Workers since 2026-12-15.
  - It also holds names linked to addresses.
  - A problem report keeps the contact its writer typed, if any. The newest 2,000 reports are kept,
    with no end date, and one the store cannot take is written into the Worker's log instead.
  - The 5-minute OAuth ticket for `/identity-fetch` comes back after the `#` of the address, on both
    Workers since 2026-12-15; until then it came in a URL query string (P1-19). Neither network offers a
    provider sign-in today.
  - A pending pilot status has no expiry (P1-13).

**Info.5, ledger transparency (Low)**

- **Accepted by design.** "Private links" keep the amount and names out of the URL and the
  preview, not off the ledger.
- A published name makes an address's history attributable, and the product says so when a name
  is claimed.

**Info.6, this package maps the gaps (Low)**

- **Info.6.R.1**: only facts that are already public in the source and on chain are recorded.
- **Info.6.R.2**: the filled-in MONITORING_PLAN.md is not in the public repository or the tag. It goes
  to the chapter lead and to reviewers on request, as the Stellar template advises.
- **Info.6.R.3** (done on 2026-12-15, later than planned): deploy the mainnet Worker before
  publishing, because several rows described gaps that were live on mainnet. The package went into the
  public repository on 2026-12-13, two days before that deploy. Of the gaps that came from the
  escrow's 0.2.0, the instant upgrade and the 30-day links closed with 0.3.0 on 2026-12-19, and the missing
  limits and returns with 0.4.0 on 2026-12-27 (Elevation.1).

### Denial of service

**DoS.1, sponsor float exhaustion (High)**

- **DoS.1.R.1**: limits on onboarding and sending (mainnet values).
  - Onboarding is open only to hand-approved wallets (`PILOT_MODE=1`, `apps/sponsor/src/lib/pilot.ts`).
  - Day caps: 60 new accounts (8 per source), 6 group slots, and a 15 XLM fee budget.
  - A send budget: 40 a day, 5 per sender (`apps/sponsor/src/lib/send-budget.ts`, S4).
  - The watchdog pages when the float drops below 3 XLM or 25 onboardings.
  - Status: both Workers; the send budget on mainnet since 2026-12-15.
- **Residual:**
  - The float is finite and topped up by hand.
  - Because the caps fail closed, exhaustion ends in refusals, not in losses.

**DoS.2, fee griefing (Medium)**

- **DoS.2.R.1**: a simulation before payment, fee ceilings, the day fee budget, and the
  sender-authorization guard (S1; on mainnet since 2026-12-15).
- **DoS.2.R.2** (both Workers, mainnet since 2026-12-15): calls that would race each other take turns,
  so the sponsor pays for one transaction and not for each loser.
  - Claims: one per link, and per payout for a group link, taken only by a call the link key signed
    (`apps/sponsor/src/lib/claim-lock.ts`, P1-20).
  - Returns: one per link (`/v2-return`, PK-22). Mainnet has them to make since 2026-12-27.
- **Residual:**
  - The turns live in the store. Without it, calls that race are sent and each is paid for, up to the
    day fee budget.

**DoS.3, targeted lockout (Medium)**

- **DoS.3.R.1** (both Workers, mainnet since 2026-12-15): strkeys are validated before they key a rate
  window (S7).
- **DoS.3.R.2** (testnet since 2026-12-14, mainnet since 2026-12-15): nobody spends somebody else's
  window.
  - The account window on `/send-link`, `/v2-deposit` and `/v2-reclaim` counts the pair of caller
    address and account (P1-14).
  - Whoever asked for a backup code guesses on an allowance of their own (P1-18).
  - The routes that move no money have buckets of their own (P1-16), and every key carries its
    network (P1-15).
- **Residual (open):**
  - Somebody who knows an email address can use up its ten backup codes an hour, so its owner waits
    for a new one.
  - People behind one shared address (an office, a carrier's NAT) share its windows.

**DoS.4, store or mail failure (High)**

- **DoS.4.R.1**: store behaviour under failure.
  - Every store call has a 2-second deadline (`apps/sponsor/src/lib/store-fetch.ts`, S2), on both
    Workers since 2026-12-15. Until then mainnet had one on the halt read alone, and testnet had none
    for names, identity links, backups, feedback, the waitlist and the stock of demo links.
  - Caps fail closed on mainnet, by design: refuse rather than over-spend.
  - The halt read fails open (DoS.9).
- **DoS.4.R.2** (both Workers, mainnet since 2026-12-15; its cap of 40 since 2026-12-19, P0-15): mail budgets.
  - Budgets per route, per inbox and per day (`apps/sponsor/src/lib/mail-budget.ts`). Each Worker counts
    its own, 80 a day by default, and both send with one key whose free tier is a hundred, so together
    they could use up what the watchdog's pages need. `wrangler.toml` gives each 40 since
    2026-12-15 (`MAIL_DAY_CAP_TOTAL`), in force on testnet since that day and on mainnet since the
    deploy of 2026-12-19 (version `6d486ae6`), so together they stay under the hundred.
  - One page per store outage (S3).
- **Residual (open):**
  - Metered routes write to the store even when they answer 429. An unauthenticated flood can
    therefore spend the store's command quota and fail mainnet's pilot and caps closed. This needs
    a rate rule at the edge (S5, owner action).

**DoS.5, provider outage or protocol change (Medium)**

- **DoS.5.R.1** (both Workers, mainnet since 2026-12-15; the browser's half in pull request #72):
  failover.
  - A second keyless provider per network, with automatic failover in the Worker and in the browser
    (`lib/failover.ts` in `apps/sponsor` and in `apps/web`).
  - The providers were chosen on 2026-12-11 from the Stellar docs' provider lists.
  - A read moves on when an endpoint fails: no answer, a 5xx, a 429, a second provider asking for
    a key, or a body that stalls. A failed endpoint is skipped for 60 seconds, 10 after a 429, and
    a read with no answer asks a skipped primary once before giving up.
  - A send moves on only after a refusal that came before anything was done (a 429, or a second
    provider's 401 or 403). A send that may have reached the network is never sent again; it is
    looked up on the ledger instead.
  - In the Worker a further attempt is made only while more than five subrequests of the
    invocation's budget remain, and a refusal by the runtime itself skips no endpoint.
  - Proven by tests that take the primary away, on local servers
    (`apps/web/lib/failover.selftest.ts`, `apps/sponsor/src/test-failover.ts`) and live against
    both networks with reads only (`evidence/sow3/failover-live.md`).
  - Base is asked the same way, through two further endpoints behind its public one, which turns a
    Worker away on and off because its limit is per address and a Worker's addresses are shared (BM-22,
    testnet since version `259f5190`).
- **DoS.5.R.2**: pages for blind checks and protocol changes.
  - **Blind check** (both Workers): the watchdog pages when a check has been unable to read for 45
    minutes.
  - **After an outage** (both Workers, mainnet since 2026-12-15): the scan of the escrow's governance
    events goes on from the ledger it stopped in, up to 30,000 ledgers a run. It pages while it is
    behind, and it names any ledgers the RPC no longer keeps (seven days). Until 2026-12-14 on testnet
    and 2026-12-15 on mainnet, events more than about fourteen hours old were skipped without a word
    (P2-34).
  - **Protocol tripwire** (testnet Worker): it pages when testnet
    runs a newer protocol than mainnet, or when a network runs a protocol this build was not
    verified against (`apps/sponsor/src/lib/protocol-tripwire.ts`, `VERIFIED_PROTOCOL = 30`).
- **Residual:**
  - With a primary down, what only the primary may say is not available: lists of history (the
    watchdog's operations scan, the activity list, the public numbers) are not read, and the
    "nothing happened" verdicts stay "unknown" (Tamper.8.R.3). The scan's blindness pages after 45
    minutes (DoS.5.R.2).
  - The mainnet Horizon fallback keeps only about a month of history, which is why no list of
    history is read from it.
  - Failover adds one more provider to trust for what it shows (Tamper.8).

**DoS.6, the escrow becomes unusable (High)**

- **DoS.6.R.1** (contract): a pause gates only new links, and the limits never gate an exit
  (invariant 14).
- **DoS.6.R.2**: state expiry (`apps/sponsor/src/lib/watchdog.ts`, `apps/sponsor/src/lib/expiry-keeper.ts`,
  `ops/RUNBOOK_STATE_EXPIRY.md`).
  - **Watched entries:** the time-to-live of the escrow's instance, its running code, a pending
    upgrade's code and the escrow's USDC balance entry. The watchdog pages under 21 days, and when
    the ledger holds no live entry for the running code or the balance, with the restore command.
  - **The keeper** extends any of them that has under 28 days to 120 days, within a monthly
    budget: 250 XLM on testnet, and 0 on mainnet, where it only pages.
  - **Mainnet was extended by hand:** the instance to ledger 67,352,276, the code of 0.2.0 to
    66,952,291, and the USDC balance entry to 68,409,016 (about 2027-05-03). The keeper's mainnet dry
    run on 2026-12-11 read 81.4, 58.3 and 142.6 days left. The 0.3.0 code, and the
    0.4.0 code that runs there since 2026-12-27, were uploaded on 2026-12-19 at 23:45 UTC
    (`evidence/sow3/mainnet-owner.md`).
  - **Status:** both Workers, mainnet since 2026-12-15. The mainnet build before it read only the
    instance and the code, and had no keeper.
- **Residual:**
  - A hostile upgrade is Elevation.1.

**DoS.7, link-id griefing (Low)**

- **Accepted.**
  - A deposit under a link key that someone saw in flight fails with `AlreadyExists`, nothing
    moves, and the client makes a new link.
  - A 1-stroop single link under a group link's id blocks that id (P2-43).

**DoS.8, an exit cannot complete (Medium)**

- **DoS.8.R.1**: the limit is known and documented.
  - It is in [INVARIANTS.md](INVARIANTS.md), "Known limits".
  - The rehearsal counts blocked returns: one testnet link of 1.00 test USDC, whose sender closed
    its account on 2026-09-19.
- **DoS.8.R.2** (pull request #72): the home page never
  closes an account a link was sent from (PK-5).
  - **The merge:** the home page merges throwaway accounts into the home account, which closes
    them.
  - **What was wrong:** the guard that skips an account a link was sent from never matched. Sent
    records kept the typed display name in `from`, not the funding address.
  - **The fix:** a record now holds the funding account, written from the signed deposit
    (`fromAddress` in `apps/web/lib/sent-links.ts`), and the guard matches on it.
  - **Older records:** each is settled once by asking the ledger who funded it
    (`apps/web/lib/sent-senders.ts`): the escrow's stored sender while the link still holds money,
    or the reclaim claimant of a classic balance. "Nothing of this send can come back" is taken
    from the primary provider only (Tamper.8.R.3). While any record is unsettled, the page closes
    nothing on that visit.
  - **Checked by:** `test:claimhome` and `test:failover` in `apps/web`.
- **Residual:**
  - A sender that closes its account, or removes its USDC trustline, before expiry strands its own
    links.
  - The issuer can revoke authorization (Elevation.4).
  - Until 2026-12-12 the return sweep counted parked and overdue links on `/health` and paged
    nobody. The watchdog now pages a parked link and a link more than six hours overdue
    (DoS.8.M.1, PK-18; testnet since version `f30c0ad0`, mainnet since version `550fe84f`). The page
    tells a person; it does not make a refused return succeed.
  - Both escrows run 0.4.0 (testnet since 2026-12-18, mainnet since 2026-12-27): the sweep returns
    expired links, and a parked or overdue one pages (PK-18). It returns only the links made through the
    Worker, and it stops while the Worker is halted or down. Then somebody else has to make the call: anyone
    with a Stellar account can, and the money can only go to the sender.

**DoS.9, kill switch misuse or failure (High)**

- **DoS.9.R.1**: three switches, read with a 5-second cache (`apps/sponsor/src/lib/kill-switch.ts`):
  - `SPONSOR_HALT=1` in the Worker environment, the hard stop;
  - a store key per network;
  - a legacy global store key.

  The watchdog writes the auto-halt (Tamper.2.R.3, Elevation.1.R.4). The per-network store key was
  drilled and timed on both networks, on testnet on 2026-12-11 and on mainnet on 2026-12-20
  (Tamper.2.R.4).
- **Residual:**
  - Whoever can write the store can halt, or clear a halt (Tamper.5). The Worker sends no mail for a
    halt set that way. The heartbeat workflow opens an issue for it since 2026-12-14 (PK-17), about
    twice a day as GitHub runs it. The second watcher reads the flag every 15 minutes since
    2026-12-15, and can page it since 2026-12-20, when its pager token was put on its host.
  - A store error makes the halt read fail open. That is the decided posture: a store outage alone
    must not stop claims and returns.

**DoS.10, silent monitoring failure (High)**

- **DoS.10.R.1** (both Workers; GitHub workflow live): self-reporting and an outside heartbeat.
  - The watchdog reports its own missing mail settings ("Watchdog cannot deliver alerts").
  - `/health` exposes `lastRun`, `lastFullRun`, the halt, `alerting.configured` and whether the mail
    provider took the last mail to the owner.
  - A GitHub workflow reads them every 30 minutes, nominally (`.github/workflows/watchdog-heartbeat.yml`).
    GitHub actually ran it about twice a day in the two weeks to 2026-12-11. It opens one issue on
    an unreachable `/health`, a stale stamp, or unconfigured mail on mainnet. Since
    2026-12-14 it also fails the run, and opens the issue, for a halted Worker, one that cannot sign
    (PK-17) and a refused mail to the owner (P1-4), all checked by `test:heartbeat-workflow`. Its first
    run from `main` passed for both Workers (49374434541).
  - A one-shot check runs a full watchdog cycle after a deploy (`apps/sponsor/src/lib/deploy-check.ts`).
- **DoS.10.R.2** (installed on 2026-12-15; it pages since 2026-12-20): a second watcher on a host outside
  Cloudflare and GitHub, under an unprivileged user of its own.
  - A 15-minute heartbeat runs the same checks, plus clock skew. Its first run, at 19:41:04 UTC, found
    both networks ok.
  - A canary moves one cent through `/v2-deposit` and `/v2-claim` twice a day, on testnet since
    2026-12-15 and on mainnet since 2026-12-20. Its first testnet run from that host, at 19:42:50 UTC,
    took 12.3 s from funding to claim; its first mainnet run, at 02:50:47 UTC on 2026-12-20, 11 s. From
    2026-12-20 to 2026-12-26, 13 of its 14 scheduled mainnet runs passed; the one of 2026-12-24 at 18:51 UTC
    failed, because the sponsor refused to relay the claim of a link made seconds before (PK-89,
    `evidence/sow3/canary-mainnet.md`).
  - It had no pager token until 2026-12-20 at 02:41 UTC, and logged what it found without telling
    anybody. Since then it opens GitHub issues: the three governance pages that had waited went out that
    morning, and its liveness check opened an issue and closed it itself
    (`evidence/sow3/second-watcher.md`, section 8).
  - The OpenZeppelin Monitor rules for both networks run there every five minutes, on the ledgers they
    can match. The released monitor (v1.7.0) cannot read today's RPC answers by itself, so it is given an
    address on its own machine that puts one missing field back (`apps/sponsor/src/lib/oz-relay.ts`).
  - Sources: `apps/sponsor/src/lib/heartbeat.ts`, `apps/sponsor/src/lib/canary.ts`,
    `apps/sponsor/src/cli/`, and `ops/monitor/` (installer and systemd units in
    `ops/monitor/second-watcher/`, written on 2026-12-11).
- **Residual (open):**
  - GitHub fired the scheduled heartbeat about twice a day, against 48 scheduled runs (30 runs from
    2026-11-28 to 2026-12-11), so a dead watchdog could go unnoticed for half a day (N3) until the
    second watcher could page, on 2026-12-20. If that watcher's own host stops, the GitHub heartbeat is
    again the only outside check.
  - A halt set through the store pages nothing by itself; the heartbeat workflow reports it, as rarely as
    GitHub runs it (PK-17), and since 2026-12-20 the second watcher pages it at its next 15-minute run.
  - A mail the provider accepts and then does not deliver (a spam folder, a full inbox) is seen by
    nothing here.

**DoS.11, user key loss (High)**

- **DoS.11.R.1** (web): keys are saved before money moves.
  - A claim's key is saved before the claim is relayed, and a blocked save stops the claim
    (`apps/web/lib/claim-key.ts`, P0-7).
  - A resumed claim requires the key (P0-8).
  - A link and its record are saved before the funding request (P0-1, P0-4).
  - An in-app browser gets a warning and a backup nudge (`apps/web/lib/webview.ts`, W3).
  - Backups are kept as boxes (Info.3).
- **DoS.11.R.2** (web, since 2026-12-14): what a device holds is kept and shown.
  - Every save of an account asks the browser to keep the site's storage (P1-21).
  - A new account's record is written when its opening is sent, and dropped when the account never
    opened (P1-42).
  - Claimed money for which no account could be opened yet is shown on `/home` and gathered later
    (PK-28).
  - **Checked by:** `test:claimhome`, `e2e/claim-without-home.spec.ts` and `e2e/recovery.spec.ts`, which
    backs an account up and restores it on a second device.
- **Residual (open):**
  - A browser may refuse to keep the storage, and a person can clear it. Only a backup protects the key
    then.
  - An opening whose outcome is unknown can leave a sponsored reserve on an account nobody uses.
  - The in-app browser path has not been checked on a real phone (W3).

**DoS.12, one cancelled request stops an isolate (High)**

This one happened: on 2026-12-14 the testnet Worker refused every request of one location for at least
19 minutes ([the record](../evidence/sow3/incident-2026-12-14-cancelled-request.md), PK-21). It moves
and risks no money. The mainnet Worker carried the same fault, and the one under R.2, until its deploy
of 2026-12-15, 19:42:07 UTC (PK-10).

- **DoS.12.R.1** (testnet since version `06a5727e`, mainnet since version `550fe84f`): between requests
  the Worker keeps answers, never promises (`apps/sponsor/src/lib/shared-read.ts`).
  - A read in flight may be joined and is never needed: when its request is gone, the first request to
    notice reads again and the others join that one.
  - The kill switch, the KMS bootstrap, the signer probe, the Base mint's availability and the caches
    behind `/health`, `/near/health` and the name lookups all use it.
  - **Checked by:** `test:cancelled-request`, which cancels requests inside Cloudflare's own runtime (the
    old code fails it), and `test:shared-read`, whose last section reads the source for any other promise
    kept between requests.
- **DoS.12.R.2** (testnet since version `bf59be91`, mainnet since version `550fe84f`): what the visitor
  had asked for is finished after they leave (PK-27).
  - Every request's whole work is handed to `ctx.waitUntil`, which carries it on for up to 30 seconds.
  - What has to hold even past that is written down when a transaction is sent: a new link on the return
    list, a plain burn on the mint list. Before this, a sender who closed the app two seconds into making
    a link had a funded link that nothing would have sent home.
  - **Checked by:** `test:cancelled-request`, `test:soroban-relay`, and on the live testnet Worker by
    `spike14` and `spike15`.
- **Residual:**
  - The platform may still stop work 30 seconds after a visitor has gone. What is on a list by then is
    finished by the 15-minute runs.
  - The outside checks ask from one place. A fault of one isolate shows only to the visitors Cloudflare
    routes to it, so a green heartbeat does not prove that every visitor is served.

### Elevation of privilege

**Elevation.1, owner quorum compromise or a malicious upgrade (Critical)**

- **Elevation.1.R.1**: the owner is a 2-of-3 account on both networks (Horizon, 2026-12-11).
- **Elevation.1.R.2** (contract; testnet runs 0.4.0 since 2026-12-18 22:42:45 UTC and mainnet since
  2026-12-27 18:26:33 UTC, each installed after its seven-day notice, with nothing pending): two-step upgrades with a 7-day notice, from 0.3.0 (invariants 11, 15
  to 17 and 23).
  - `propose_upgrade` records the hash and `not_before`. Only one proposal can be pending at a
    time.
  - `upgrade` installs only that exact hash, and only after the notice. `cancel_upgrade` clears
    the proposal.
  - 0.4.0 lets a proposal lapse 14 days after `not_before`. It also raises limits only after the
    same delay, and lowers them at once.
  - A link lives at most the delay plus one hour. A link alive when a proposal is made can
    therefore be returned before the new code can run.
- **Elevation.1.R.3** (contract): in this bytecode the owner can never move escrowed funds, and
  pause and limits never block an exit (invariants 13 and 14).
- **Elevation.1.R.4**: watching (MONITORING_PLAN.md).
  - `upgrade_proposed` and `limits_proposed` page CRITICAL.
  - Any change of the running code hash halts the sponsor, unless it was announced in
    `LUMENDROP_WASM_NEXT` (testnet: none since its 0.4.0 re-pin of 2026-12-18; mainnet: none since its 0.4.0 re-pin of 2026-12-28 18:22:25 UTC; the released 0.4.0 from 2026-12-19 until then, and the released 0.3.0 from 2026-12-15 to 2026-12-19).
    An announced change is paged.
  - Pause and ownership events page.
  - Status: both Workers, mainnet since 2026-12-15. The mainnet build before it had the code-hash halt,
    the pause pages, and the completed or renounced ownership pages.
- **Elevation.1.R.5**: public evidence during the notice.
  - Release pins and the SEP-55 attestation let anyone match a proposed hash to public source
    (Tamper.6.R.2). The 0.4.0 hash proposed on testnet on 2026-12-11 is a macOS build without
    one; CI shows that it is the same program as the public build (PK-19).
  - A public risk page shows the owner, its signers and thresholds, pending proposals, and an Atom
    feed of governance events (`apps/web/app/(site)/safety/`, `apps/web/lib/safety/`). The reads it
    is drawn from are also served as JSON (`/safety/data.json`), so a script can watch the same
    values. It is live on getlumenia.com since 2026-12-14.
- **Elevation.1.R.6** (planned):
  - Renounce to immutable code after a third-party audit (the posture in
    `contracts/lumen-drop/README.md`).
  - Signer keys held by separate people or devices.
- **Residual:**
  - **Mainnet ran 0.2.0 until 2026-12-19.** Two of three keys could install new code at once, with no
    notice and no event; the last such install was that of 0.3.0 itself, at 23:49:15 UTC that day. Since
    then a change of code there waits seven days in public, as on testnet: 0.4.0 was proposed at
    23:52:30 UTC and installed on 2026-12-27 at 18:26:33 UTC (`evidence/sow3/mainnet-owner.md`,
    `evidence/sow3/watchdog-pages.md`).
  - **One person controls all three signer keys.**
  - **The mainnet owner's key history is not documented.** The owner account's `home_domain` names
    a third-party wallet (N2).
  - **Ownership transfer has no delay.** `transfer_ownership` is two-step. The mainnet watchdog missed
    the first step until 2026-12-15 (P0-14) and pages both since.
  - **The owner account is watched by state, not by operation.** Since 2026-12-12 the watchdog
    compares the escrow's owner and that account's master weight, thresholds and signers with a
    pinned line every 15 minutes and mails CRITICAL on any difference (Elevation.1.M.7, PK-11;
    testnet since version `f30c0ad0`, mainnet since version `550fe84f`). It does not halt, it does not
    see a change undone inside one interval, and a page after the fact does not stop two stolen
    keys.

**Elevation.2, sponsor key compromise (High)**

- **Elevation.2.R.1**: narrow powers.
  - The sponsor is never a signer on a user account.
  - It is not the contract owner; the two keys were separated on 2026-08-08.
  - It cannot move escrowed funds.
  - It holds only its XLM float and the reserves it sponsors.
- **Elevation.2.R.2**: the allowlist tripwire with auto-halt (Tamper.2.R.3), float and capacity
  floors that page, and the day fee budget.
- **Elevation.2.R.3** (both Workers: testnet since 2026-12-20, mainnet since 2026-12-22): the KMS signer.
  - AWS KMS Ed25519 raw signing sits behind `apps/sponsor/src/lib/signer.ts`
    (`apps/sponsor/src/lib/kms-signer.ts`).
  - A KMS failure answers 503, and `/health` reports the signer unavailable
    (`apps/sponsor/src/lib/signer-health.ts`).
  - A cutover runbook and script exist (`ops/RUNBOOK_SPONSOR_KEY.md` section 2, `ops/kms/cutover.sh`).
  - The testnet Worker signs with an AWS KMS key since 2026-12-20 00:49:22 UTC: SetOptions `da8f68fd...`
    added it to the sponsor account, the first fee bump it signed is `c2cd66a8...`, and with the key
    disabled for a live drill the signing route answered 503 and `/health` reported the signer
    unavailable, both back within seconds of the key's return (`evidence/sow3/kms-cutover-testnet.md`).
    After 48 hours of recorded signatures (`evidence/sow3/kms-latency.md`) the cutover's finish step took
    the old key out of that Worker on 2026-12-22 at 20:47:23 UTC.
  - The mainnet Worker signs with an AWS KMS key since 2026-12-22 21:02:52 UTC: the owner's SetOptions
    `f0bcb69d...` added it to the sponsor account (its unsigned envelope was decoded and checked first),
    the first fee bumps it signed are the canary's `9c8ea5db...` and `55ae789b...` (each with one outer
    signature, which verifies with the KMS key and not with the old one), and the finish step took the
    old key out of the Worker at 21:25:24 UTC (`evidence/sow3/kms-cutover-mainnet.md`). A KMS outage was
    not drilled on mainnet: that would stop real transfers.
- **Residual:**
  - The Worker's secrets no longer hold a key. They hold AWS credentials that may ask KMS to sign with
    that one key and nothing else. Whoever steals them, through the Cloudflare account or a malicious
    deploy, can sign as the sponsor for as long as they are valid: the float, sponsored account creation
    and the fee budget. What changed is that the key cannot be copied out and kept, and that the
    credentials can be switched off in AWS without touching the account's signers. That was done once:
    during the mainnet cutover the first access key was seen in a screenshot and was replaced and deleted
    the same hour.
  - The old key is still a signer of each sponsor account at weight 1, as the way back. It is kept to
    2026-12-29, and nothing removes it by itself on that day: lowering its weight is a separate step of the
    owner's. The owner keeps it, and on testnet it is still in a local settings file on the laptop.
    Until its weight is lowered, its theft is the old threat unchanged
    (`ops/RUNBOOK_SPONSOR_KEY.md` sections 2 and 3).
  - AWS keeps its own record of the signing calls (CloudTrail). It was not read for this package, nobody
    watches it, and no alarm is set on it.

**Elevation.3, platform account takeover (Critical)**

- **Elevation.3.R.1**: a sponsor key of its own for each Worker, release attestations that bind the contract
  wasm to a workflow run at a commit, secret scanning and push protection.
- **Residual (open):**
  - The account security of these platforms (second factors, who has access) is not recorded in
    the repository and was not checked for this package.
  - No required status check on `main` (P1-49).
  - A compromised Worker can sign anything the sponsor's key can sign, by asking KMS (Elevation.2), and
    can answer browsers maliciously; Tamper.1.R.1 limits that.
  - A compromised web deploy is Tamper.7.

**Elevation.4, USDC issuer freeze (High)**

- **The fact:** Circle's mainnet USDC issuer has `auth_revocable` set and `auth_clawback_enabled`
  unset (Horizon, 2026-12-11). It can freeze the escrow's balance, or any account's.
- **Elevation.4.R.1**: it is disclosed. The pitch deck's custody note names it (PITCH-3), and the
  risk page reads the issuer's flags.
- **Residual: accepted.** The risk comes with using USDC.
  - A freeze is seen, not prevented: since 2026-12-12 the watchdog reads the `authorized` and
    `clawback` flags of the escrow's balance entry every 15 minutes and mails CRITICAL on a freeze
    (Elevation.4.M.1, PK-12; testnet since version `f30c0ad0`, mainnet since version `550fe84f`). Nobody
    at Lumenia can undo a freeze.

**Elevation.5, cross-chain trust (Medium)**

- **Elevation.5.R.1**: the user stays in control of the burn.
  - The user signs the burn, and the sponsor only fee-bumps it after its policy (Tamper.2.R.2).
  - The claim screen shows Circle's fee and the amount before confirming.
  - It refuses Circle's own Base contracts as recipients (`apps/web/lib/base-landing.ts`,
    `apps/web/components/claim/BaseLanding.tsx`).
- **Elevation.5.R.2**: off for real money unless switched on, in the Worker (`CCTP_BURN_ENABLED`)
  and in the web (`NEXT_PUBLIC_BASE_LANDING`). The mainnet Worker had it on from 2026-12-20
  19:18:27 to 2026-12-22 21:03:44 UTC for one account alone, the project's payer, at most 1 USDC a transfer
  (`CCTP_BURN_ONLY_FOR`, `CCTP_BURN_MAX_USDC`), and has it off again; the web has it off for real money.
- **Elevation.5.R.3** (on testnet since 2026-12-14, with a key made for it; no mainnet Worker has
  one): the Worker's own mint of a plain burn (`apps/sponsor/src/lib/cctp-base-mint.ts`), reviewed on
  2026-12-11 (REMEDIATION_LOG.md, section 7).
  - It can pay only the recipient the attested burn names: the mint is Circle's `receiveMessage`
    with Circle's message and attestation, and the Base key holds ETH for gas, never a user's
    USDC. A stolen minter key costs its ETH balance.
  - It mints only burns this sponsor relayed: the envelope the Stellar RPC returns must hash to
    the burn hash asked for and carry a signature of a key that signs for the sponsor (BM-12).
  - It reads the halt fresh from the store before it spends; a store that cannot answer stops
    it (BM-9).
  - Its spend is bounded: a gas price ceiling, a ceiling per mint, mints and wei per day, and one
    fenced record per burn, so two requests cannot both send (BM-4, BM-15).
  - It is watched (BM-13): every 15 minutes the watchdog pages a balance under what three mints can
    cost, and a transfer that left Stellar an hour ago and has not been minted, whatever the reason,
    a mint of its own that stays out of a block included.
  - **Checked by:** `test:cctp-base-mint` and section [40] of `test:watchdog-offline` in
    `apps/sponsor`, one real mint through a local Worker
    before the review, and five by the deployed testnet Worker after it, with the recipient gone
    (`evidence/sow3/cctp-outbound-testnet.md`, runs 3 and 6).
- **Residual:**
  - Trust in Circle's contracts, attestation and Forwarding Service, which takes about 0.05 USDC
    per forwarded burn (quoted 2026-12-11).
  - Forwarding from Stellar mainnet has been seen once, in the owner's $1.00 proof of 2026-12-21
    (`evidence/sow3/cctp-mainnet-proof.md`).
  - A mistyped Base address cannot be recovered.
  - The Worker's mint: a final record is never re-opened (BM-11), and a stuck transaction is not
    replaced (BM-18). When it does not mint, the watchdog says so after an hour, and anyone can submit
    the mint with the message and attestation the status answer carries.
  - A burn that Circle's Forwarding Service took is not on the watchdog's list: if Circle did not mint
    it, only the recipient's own screen would show it waiting.
  - Base's public endpoints are rate limited per address and promise nothing. For real money the owner
    sets an endpoint of their own (BM-22).
  - The browser's half is on the website since 2026-12-14, for practice money only. The mainnet Worker
    has the code since 2026-12-15. The Worker's own mint on Base is off on mainnet (no minter key);
    its burn route was open there from 2026-12-20 19:18:27 UTC to 2026-12-22 21:03:44 UTC for the
    project's payer account alone, at most 1 USDC a transfer, and one real transfer of $1.00 went that
    way on 2026-12-21 (`evidence/sow3/cctp-mainnet-proof.md`). It is closed again.

## 4. Did we do a good job?

**Has the data flow diagram been referenced since it was created?**

It was drawn for this package on 2026-12-11.

- Every threat names the flows it crosses.
- The monitoring plan's inventory uses the same components.
- Earlier reviews worked from the code without a diagram.

**Did the STRIDE model uncover new design issues?**

Yes. These are logged in REMEDIATION_LOG.md:

- the RPC-returned claim bytes (Tamper.4, PK-1);
- the name registry's unverifiable reads (Tamper.5, PK-14);
- the unmonitored owner account (PK-11) and issuer freeze (PK-12), both watched on testnet since
  2026-12-12 and on mainnet since 2026-12-15;
- the missing live solvency check (PK-13), in place on testnet since 2026-12-14 and on mainnet since
  2026-12-15;
- the ineffective merge guard (DoS.8, PK-5);
- the channel accounts outside the operation scan (Elevation.2, PK-16), scanned on testnet since
  2026-12-14 and on mainnet since 2026-12-15.

**Did the treatments address the issues?**

For the contract and the sponsor's value paths, largely yes, in code. The deployment lag is closed: the
mainnet Worker's half ended on 2026-12-15 (PK-10), and the escrow's on 2026-12-27, when it got 0.4.0
with its limits and its returns. Not yet for:

- **Key custody:** one person holds the three owner keys. KMS signs for both sponsors (testnet since
  2026-12-20, mainnet since 2026-12-22), and each sponsor account still lists its old key until the
  owner lowers its weight (not before 2026-12-29).
- **Open findings:** the quota flood (S5). A payment straight to an account that was confirmed by four
  characters (Spoof.4, PK-84) is checked since 2026-12-21; Spoof.4 says what that check cannot see. How
  seldom GitHub runs the outside heartbeat (N3) is covered since 2026-12-20, when the second watcher
  could page.

**Have additional issues been found after the threat model?**

Yes. Writing the monitoring plan and the package index turned up three more, all logged:

- a halt set through the store paged nothing (DoS.9, PK-17; the heartbeat workflow on `main` reports it
  since 2026-12-14);
- the return sweep paged nobody about links it cannot return (DoS.8, PK-18; the watchdog pages
  them, on testnet since 2026-12-12; mainnet has the check since 2026-12-15, and returns to watch
  since 2026-12-27);
- the wasm pins came from macOS builds, whose bytes the public Linux runner does not reproduce. CI
  now rebuilds with the release's compiler on every push, the pins carry the runner's hashes, and
  the builds testnet has are checked to be the same programs (Tamper.6, PK-19).

Two reviews made after this model was written logged more: the failover layer (FO-1 to FO-5) and
the Worker's own mint on Base (BM-1 to BM-22, Elevation.5.R.3).

On 2026-12-14 the model was found to miss a whole class: what a cancelled request does to the requests
after it (DoS.12, PK-21), and, found hours later with the mint on Base, what it leaves undone itself
(PK-27). No suite could show either, because every suite ran in Node; one now runs in the Workers
runtime, and two scripts close the connection on the live testnet Worker.

On 2026-12-15 an independent review, made right before the mainnet deploy, found that a version that
had been replaced stayed reachable (PK-79, section 1.2). The model had taken a deploy for the end of
the code before it.

On 2026-12-20 address-poisoning dust on mainnet showed that a payment straight to an account was
confirmed by four characters only (Spoof.4, PK-84; fixed on 2026-12-21).

On 2026-12-22, during the mainnet KMS cutover, an AWS access key was seen in a screenshot of a terminal
that the browser had restored. The model had no entry for a secret leaking through the operator's own
screen; Elevation.2's residual names it now, and the runbook's step was changed.

New findings go to REMEDIATION_LOG.md, with the threat they belong to.

**Thoughts on the process**

- The model is only as current as the deployments, so section 1.2 should be re-read at every
  deploy and every escrow upgrade.
- The threat IDs must stay stable, because three other files cite them.
