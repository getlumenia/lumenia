# SOW 3 evidence index

Every item the SOW's success criteria name, where its evidence is, and what still has to happen.
Sprint 2026-12-01 to 2026-12-30. "Owner" marks a step that needs the owner's keys, money or
accounts (mainnet signatures, AWS, a $1.00 transfer); nothing in the repository can close those.
Last brought up to date on 2026-12-14 at 05:05 UTC. The testnet Worker runs commit `bb9c132` of this
branch as version `06a5727e` (deployed 2026-12-14 04:54:35 UTC; until then `f30c0ad0`, deployed from the
working tree on 2026-12-11); the mainnet Worker and the mainnet escrow are untouched.
The whole offline gate (69 commands) was run again on 2026-12-13 at 20:02, at 21:03 (the tree of
`e225f17`), at 21:33 (with the JSON copy of the risk page) and at 22:03 UTC (with the contract
test added that evening), with no failure.
The tree was committed that evening on the branch `sow3/engineering` (pull request #72): the
release workflow, the pins and CI's `contract-pin` job (`6735f11`), the corrected 0.3.0 pin
(`c7438ef`), the 0.4.0 contract (`2a5e0ba`), the rest (`e225f17`, on which CI passed: run
49163629932), the JSON copy of the risk page (`fa31f24`, CI run 49167091252), then one contract
test with the review package's repeated runs and corrections. A row that says "working tree" or
"uncommitted" means those commits; committing deployed nothing.
On 2026-12-14 a fault was found on the live testnet Worker, fixed, tested in Cloudflare's own runtime
and redeployed the same morning ([incident-2026-12-14-cancelled-request.md](incident-2026-12-14-cancelled-request.md)).
**The mainnet Worker has it too, until its next deploy.**

## D1: mainnet keys and governance

| Evidence | Where | Status |
|---|---|---|
| 0.3.0 install on testnet (2-of-3), pending_upgrade empty, owner unchanged | `testnet-owner-rehearsal.md` | done 2026-12-11 |
| Testnet owner as a 2-of-3 account | `testnet-owner-rehearsal.md` | done 2026-12-11 |
| Testnet rehearsal: proposal, early upgrade refused (#15), wrong hash refused (#16), second proposal refused (#13), cancel | `testnet-owner-rehearsal.md`, `governance-proof.md` | done 2026-12-11 |
| The watchdog's critical page for a proposal (one 15-minute run) | `watchdog-pages.md` (17:50:16 proposal, mailed CRITICAL by the 18:00 run; the lost second page and its fix), `watchdog-critical-page.png` (the mail as it arrived) | done 2026-12-11 |
| Pause and unpause the testnet escrow with two of three keys (one key refused) | `governance-proof.md` | done 2026-12-11 |
| Governance proof rewritten for propose, wait, upgrade | `apps/sponsor/src/lumendrop-governance-proof.ts`, `governance-proof.md` | `before` done (24/24); `after` from 2026-12-18 18:09 UTC |
| 0.3.0 wasm built in public CI at a tagged commit | `.github/workflows/contract-release.yml`, `contracts/lumen-drop/release-pins.txt` | workflow ready; the tag pushes are the owner's. CI's `contract-pin` job ran the release's build on the public Linux runner on 2026-12-13, and the macOS-built pins did not reproduce: 0.3.0 builds to `a51afdd3...` there (runs 49161640680 and 49162532961), not `eaa7113b...`, and 0.4.0 to `f09e9f14...` (run 49162706681), not `29828751...`; the same sizes, other bytes. `release-pins.txt` now pins the runner's hashes, the only ones the release workflow can attest. Order matters: `c7438ef` (the 0.3.0 source, the workflow, the corrected pin) gets the tag `lumen-drop-v0.3.0`, and the tip of the branch gets `lumen-drop-v0.4.0`; a merge must keep the commits (a merge commit, not a squash). Testnet runs the macOS builds, which carry no attestation (PK-19) |
| 0.3.0 install on mainnet (2-of-3), pending_upgrade empty, owner unchanged, sponsor re-pinned | `mainnet-owner.md` (written by `ops/mainnet-owner.sh`) | owner |
| Mainnet Worker on the hardened build: version before and after, one full watchdog cycle | `deploy-check.md` (written by `pnpm -C apps/sponsor deploy-check`) | testnet done twice, all nine checks pass both times: 2026-12-12 (version `f30c0ad0`, first full watchdog run 00:00:21 UTC, no page mailed) and 2026-12-14 (version `06a5727e` from commit `bb9c132`, first full run 05:00:21 UTC); mainnet: owner (deploy), then the check |
| One $0.10 mainnet link claimed end to end | `deploy-check.md` | owner |
| KMS on both Workers: the SetOptions adding the key, `/health` with `signer.kind = kms`, the first fee bump it signed | `ops/kms/`, `ops/RUNBOOK_SPONSOR_KEY.md` section 2 | owner (AWS) |
| A KMS outage fails closed: 503 on value routes, `/health` reports the signer unavailable | `apps/sponsor/src/test-kms-signer.ts` [8b], `test-signer-health.ts` | done offline; the live drill follows the cutover |
| The 48-hour signing latency table | `kms-latency.md` (written by `pnpm -C apps/sponsor sign-latency --write`) | hot-key baseline in `kms-latency.md`, read 2026-12-13 20:05 UTC from the live testnet Worker (`f30c0ad0`): 36 signatures over two UTC days (31 and 5), none failed, all in the lowest bucket (a hot-key signature does no I/O, so the Worker's clock reads 0 ms); the KMS days, which are the 48 hours the SOW asks for, follow the cutover (owner, AWS) |
| Halt drill, timed: decision to a 503 on every value route, then resume | `halt-drill.md` | testnet done 2026-12-11 (3.61 s, resume 4.94 s); mainnet is the owner's (`--yes-halt-mainnet`) |
| Runbooks rewritten from the drills | `ops/RUNBOOK_SPONSOR_KEY.md`, `ops/RUNBOOK_GOVERNANCE.md`, `ops/RUNBOOK_STATE_EXPIRY.md` | done |

## D2: LumenDrop 0.4.0 through the seven-day delay

| Evidence | Where | Status |
|---|---|---|
| Returns, single-link expiry, limits, a 14-day window on proposals | `contracts/lumen-drop/src/lib.rs`, its tests | done |
| Invariants, unit, property and mutation tests, coverage gate | `security/` (tool outputs), `contracts/lumen-drop/README.md` | done 2026-12-13: the solvency fuzzer ran 77,488 times on 0.4.0 without a crash and OpenZeppelin's scanner reported nothing new (CI run 49177441232 on `186a9fc`); 62 tests, `lib.rs` line coverage 95.26%, all 112 viable mutants caught (127 mutants, 15 unviable). The run of 2026-12-11 missed one, in the `DropEmpty` guard of `claim_share`; it was not equivalent, and a test for it was added (`security/REMEDIATION_LOG.md`, P1-55) |
| Snapshot rehearsal on the real escrow state (mainnet and testnet) | `contracts/lumen-drop/rehearsal/README.md`, Results | done 2026-12-11 (mainnet ledger 65,943,801: 3 links, 1.50 USDC, all returned) |
| 0.4.0 proposed on testnet (2-of-3) | `governance-proof.md`, `release-pins.txt` | done 2026-12-11 18:09:11 UTC (the macOS build `29828751...`; the release pin for 0.4.0 is `f09e9f14...`, see D1) |
| 0.4.0 installed on testnet after seven days; a link returned with nobody signing | `governance-proof.md` (`after`) | from 2026-12-18 18:09 UTC |
| 0.4.0 proposed on mainnet, installed at least seven days later | `mainnet-owner.md` | owner (propose by about 2026-12-23 to install inside the sprint) |
| The mainnet link nobody opened and its return, signed by someone other than the sender | `mainnet-owner.md`, the sweep's log | after the mainnet install |
| Limits read from chain and an over-limit link refused | `mainnet-owner.sh limits`, the relay's refusal | after the mainnet install |
| The sweep: one allowed call, no auth entries, a fee bounded by simulation, a daily budget | `apps/sponsor/src/lib/return-sweep.ts`, `test-v2-return.ts` (145/145) | done; live on testnet with 0.4.0 |
| The screens say when the money comes back | `apps/web` (`test:linkreturn`, `test:claimledger`), the extension's links | done; the screen recording follows the testnet install |

## D3: Base landing, monitoring that runs itself, the risk page

| Evidence | Where | Status |
|---|---|---|
| Testnet burn, Circle attestation (complete), Base Sepolia mint, balances, seconds | `cctp-outbound-testnet.md` (runs 1 to 5: forwarded by Circle and minted by the Worker, from scripts and through the claim screen; thirteen timed burns, 5 to 14 s burn to mint) | done on testnet: runs 1 to 4 on 2026-12-11 with a local Worker, run 5 on 2026-12-12 through the deployed testnet Worker (`f30c0ad0`): $0.30 burned, forwarded by Circle, 0.247706 USDC on Base Sepolia 9 s later. The deployed Worker's own mint waits for its minter key (owner) |
| The claim screen's choice: Base address, Circle's fee and the amount shown before confirming, then burned / attested / minted with both links | `apps/web/components/claim/BaseLanding.tsx`, `apps/web/lib/base-landing*.ts`; `test:base-landing` 75/75 (the browser's calls checked by the sponsor's own parser); `apps/web/e2e/base-landing.spec.ts` in a real browser, both ways to mint (`cctp-outbound-testnet.md`, run 4) and against the deployed testnet Worker (run 5); three screen recordings, `media/demo/sow3-base-landing-forwarded-2026-12-11.webm`, `media/demo/sow3-base-landing-worker-mint-2026-12-11.webm` and `media/demo/sow3-base-landing-deployed-worker-2026-12-12.webm` (gitignored) | built and proven in a browser: on 2026-12-11 against a local production build and a local Worker, on 2026-12-12 with the same local build against the deployed testnet Worker; on getlumenia.com after the web push; behind `NEXT_PUBLIC_BASE_LANDING` (on for practice money, off for real money) |
| The $1.00 mainnet transfer to Base, inside the caps, burn-to-mint timed | `cctp-mainnet-proof.md`, written by `pnpm -C apps/sponsor cctp-proof --network mainnet --key FILE --to 0x... --write` (`test:cctp-proof` 23/23) | tool ready; the run is the owner's (own key, own money) |
| The fee-bump policy's test output | `apps/sponsor/src/test-cctp-outbound.ts` | 194/194 (2026-12-11) |
| Mainnet canary: seven consecutive days of hashes and durations | `canary-mainnet.md` (to be written from `~/state/canary-mainnet.jsonl` on the watcher host); the same canary ran twice on testnet, `second-watcher.md` | owner: the two accounts and their cent (`run.sh canary-setup --network mainnet`), pilot approval and a pilot budget the canary cannot run out of (`ops/monitor/second-watcher/README.md`, step 6), then the timer |
| State-expiry keeper: the unattended testnet extension (hash) and the mainnet dry run | `expiry-keeper.md` | done 2026-12-11: the testnet Worker extended four entries by itself at 21:48:36 UTC (`0983b0d8...a4ec`, 139.34 XLM, mail received 3 s later); mainnet dry run done, a mainnet run waits for the Worker deploy and a budget |
| Second watcher on a separate host, its run history next to the heartbeat's, one OpenZeppelin Monitor alert | kit `ops/monitor/second-watcher/` (units, `install.sh`, pager), rules `ops/monitor/` (OpenZeppelin Monitor v1.7.0); `second-watcher.md` (heartbeat both networks OK, testnet canary 9 s both ways, rules checked against real testnet events) | kit done 2026-12-11; the host install, the pager token, `--check` and the first replayed alert are the owner's |
| Second RPC and Horizon provider with failover, the test that takes the primary away | `failover-live.md` (primaries taken away, both networks read through the second providers, read-only: web 26/26, Worker 22/22, with two reads per network that are meant to fail: an account a second provider does not know is never "not found" on its word, and an account's history is never read from it); offline `apps/web/lib/failover.selftest.ts` 124/124 (14 modules wired, the Base landing and the risk page's reader among them), `apps/sponsor/src/test-failover.ts` 93/93 | done 2026-12-11, reviewed and tightened the same day (a second provider says what is there, never what is not; a list of history and a caller's "nothing happened" are the primary's alone); the Worker's copy is live on testnet since `f30c0ad0`; the web's goes live with the push, mainnet's with that Worker's deploy |
| Protocol tripwire | `apps/sponsor/src/lib/protocol-tripwire.ts` (17/17) | done; live on the testnet Worker since `f30c0ad0` (the tripwire runs there only) |
| The risk page at getlumenia.com/safety and the JSON behind each value | `apps/web/app/(site)/safety/`: the page, the Atom feed (`/safety/feed.xml`) and `/safety/data.json`, which hands out the page's own reads as JSON (a failed read keeps its reason, a network that could not be read is listed with no values, endpoints appear as hosts only); `apps/web/lib/safety/`; `test:safety` 171/171; linked from the footer and the sitemap | built, rendered locally against both live networks on 2026-12-11. On 2026-12-13 the page and the feed (7 entries) rendered on the hosting preview build of `e225f17` with live values from both networks, and the JSON read both networks from a local production build (17 reads each, none failed). Goes live with the web deploy; the evidence then is the two URLs |
| Build attestation (SEP-55) and the page that shows it | `apps/sponsor/src/lib/build-attestation.ts` (42/42), the release workflow | ready; the tag push is the owner's. The page asks GitHub for a record only for code that names its source (0.4.0 on), so the first record it can show is for a released 0.4.0 file: the mainnet proposal, or a released build proposed on testnet |
| Watchdog checks added by the security review: the escrow's owner account against a pinned line (PK-11), the issuer's freeze and clawback flags on the escrow's USDC (PK-12), links that do not return (PK-18), the halting mails graded CRITICAL (PK-6) | `apps/sponsor/src/lib/owner-watch.ts`, `watchdog.ts`, `LUMENDROP_OWNER_PIN` in `wrangler.toml`, `ops/RUNBOOK_GOVERNANCE.md` section 8; `test:owner-watch` 103/103, `test:watchdog-offline` 579/579 | live on the testnet Worker since `f30c0ad0` (its first full run paged nothing); mainnet with that Worker's deploy |
| The heartbeat workflow fails, and opens an issue, for a halted Worker or one that cannot sign (PK-17) | `.github/workflows/watchdog-heartbeat.yml`; `test:heartbeat-workflow` 45/45 | done; takes effect with the push that carries the workflow file |
| The Worker's own Base mint, reviewed line by line after run 4 | `security/REMEDIATION_LOG.md` section 7 (BM-1 to BM-21: 15 fixed, 1 partly, 5 open); `test:cctp-base-mint` 271/271 | fixes in the working tree and on the testnet Worker (`f30c0ad0`), where the mint itself stays off without a minter key; the seven live re-checks are BM-21 |
| The security review package at the tag | `security/` (README with the versions and the known limits, THREAT_MODEL, MONITORING_PLAN, INVARIANTS, TOOL_OUTPUTS, REMEDIATION_LOG: 159 rows, of which 25 fixed, 20 fixed on testnet only, 27 fixed and uncommitted when the log was checked (committed with it on 2026-12-13), 16 partly fixed, 64 open, 6 owner action, 1 not verifiable) | written, and current as of 2026-12-12 (testnet Worker `f30c0ad0`); on 2026-12-13 three rows changed (PK-19, P1-55, PK-20) and the contract's tests, coverage and mutation run were repeated, and on 2026-12-14 four more (PK-3, PK-8, PK-15, PK-21); the full offline gate (69 commands) passed on 2026-12-11 at 23:58 UTC and again on 2026-12-13 at 20:02 UTC; it is frozen when the owner pushes the tag |
| Testnet reset of 2026-12-16 | SDF cancelled it (no further reset in 2026), so there is no rebuilt testnet; the testnet records above stand as they are | not needed |
