# CCTP outbound on testnet: Stellar testnet to Base Sepolia

SOW 3, "a second place to land". Recorded 2026-12-11; run 5, the first on the deployed testnet
Worker, on 2026-12-12; run 6, the deployed Worker minting on Base itself, on 2026-12-14.

## What was run

`pnpm --filter @lumenia/sponsor spike8:cctp-outbound` (`apps/sponsor/src/spike8-cctp-outbound.ts`). It drives the sponsor's outbound fee-bump policy, `apps/sponsor/src/lib/cctp-outbound.ts`, exactly as the Worker's `POST /cctp-burn` calls it. That means `relayCctpBurnHandler` with every policy rule, our own simulation, the day budget and `payAndSubmit`. It reads progress through `readCctpBurnStatus`, which serves `GET /cctp-burn/status`, and reads Circle's fee through `cctpBurnQuote`, which serves `GET /cctp-burn/quote`.

- **The Stellar account.** A new account holding **0 XLM**. Its reserves are sponsored, the same way a Lumenia claim account's are. It holds 1 testnet USDC from the testnet sponsor's `POST /faucet`. Every transaction it sent was signed by its own key only, and every fee was paid by a fee bump.
- **The fee payer.** A throwaway account, funded by friendbot, stands in for the sponsor key. No Worker was deployed, and the sponsor's own key signed nothing.
- **The Base Sepolia recipient.** `0x18762F1CB5871147ab83598956f695fa5Dc4d03D`, the address spike 7 uses. Its key submitted the plain-burn mints.
- **Leg A.** `approve`, then `deposit_for_burn_with_hook` for 0.5 USDC with:
  - destination domain 6, the recipient left-padded to 32 bytes, and destination caller zero;
  - finality 2000 (Standard);
  - Circle's Forwarding Service hook, with `max_fee` set to Circle's quoted `med`.
- **Leg B.** `approve`, then a plain `deposit_for_burn` for 0.3 USDC with `max_fee` 0. The spike EVM key minted it by calling `receiveMessage` on MessageTransmitterV2. This is the path a mint takes when the Forwarding Service does not submit it.

The run was done twice. Run 1 found that Iris reports the Forwarding Service's state as `CONFIRMED`. The status reader is now written for that value, and run 2 is the code as it stands. Both runs passed.

## Results

Explorer links:
- Stellar: `https://stellar.expert/explorer/testnet/tx/<hash>`
- Base Sepolia: `https://sepolia.basescan.org/tx/<hash>`

### Run 2 (the final code)

Stellar account `GACX7AUNCEUQXEMOF6SAUTAO6O4CU3JVEM5D7ZGIRX6NPQTBCCDDMATB`:
- created in `c027c59fb7ad1a4dd5ec03ed752ee9ecbf0ffa573cf170139565f5eb62081a8e`
- faucet transfer `a646834a40fa6f11978436a4f2b7d638dfd008d53f3c208bf86284c3c40b7a3e`

| | Leg A: forwarded, 0.5 USDC | Leg B: plain, 0.3 USDC |
|---|---|---|
| approve (Stellar) | `e3eac9d33d9de6d355b6ccf9c53e2537f6ec800d4d851f34345597b408f3c04c` | `42d71ac6e2a0dc2acf169d2c06ff9b4ca84d10f7fc1c09b57a869c98c7706f08` |
| burn (Stellar) | `44bd873060e4392c07e672e2aa4f69bddc677feea6d4b57ffb1afb0edb89bb05` | `42f154d1ef4230c1fc5a5f2dfbf345987632715949f8096811b5ccc9c46462c6` |
| mint (Base Sepolia) | `0x4e50d0171365d2b141a96a2b3f47452d1647718bb6979d0069e79c64591adab3` | `0x69e0aae94de82c9f4142844742b1225e8f0859d538cb6f52f2dd2cbfaabad670` |
| mint sent by | `0xde49f728ebda1d9ed3cb3720526ad726833e8caf` (not ours) | `0x18762f1c...d03d` (the spike key) |
| Iris | forwardState `CONFIRMED`, forwardTxHash = destinationMintTxHash = the mint | destinationMintTxHash = the mint |
| Circle's fee | max fee 52268 = fee executed 52268 (0.052268 USDC) | 0 |
| landed on Base | 0.447732 USDC | 0.3 USDC |
| burn to mint, on chain | **7 s** (Stellar ledger close 19:37:51Z to the Base block) | **10 s** |
| burn to mint, wall clock | 10.7 s (relay confirmed to the mint seen in Iris) | 9.2 s |

Base Sepolia USDC at the recipient went from 14.747733 to 15.495465 (+0.747732). The Stellar account kept 0.2 USDC and 0 XLM.

Horizon, for leg A's burn:
- fee account: the throwaway fee payer
- source: the 0-XLM account
- inner signatures: 1
- fee charged: 14,750 stroops, against a bid of 4,019,909

Leg A's approve was charged 6,134 stroops.

### Run 1

Stellar account `GALXOAV3HQVCPJDTARYZWPND6MDIFYDUYUYXWICJP6WOZIMVYQ74ZHZG`:
- created in `98f313899bcfeaf8e19829b1df69cb8ef1052c2b8072f53412aef731c15f9871`
- faucet transfer `8d86ef1e074f8ff898f338fd36a8fe1babb9737ef6a70b5357be3b790aeb7477`

| | Leg A: forwarded, 0.5 USDC | Leg B: plain, 0.3 USDC |
|---|---|---|
| approve | `37e893c5cdcd4324dc70d498b3de8ae43d64d6c78c619f17e565f0b03bbb11f7` | `a2d8ff7f65a0212f84a8be14e4dede42123950a3790070a1f4170bb6df238819` |
| burn | `cba3c955b9610e2e0e64c1fedfa65c85c2a2d1a185a0e0fe5c0f02aba8a24375` | `f9e807cab754660ea019cf157645ff3be763e0702aca895328d740a095fe78cc` |
| mint | `0x9c0330b8378fa4e7d216cda15bc6072448670fd2f5ff6eeebf6009a31de9acfd` | `0xcac18dd00eef3e8ffbaa53e5de8e4f662a56b5deb9f91cfea469be42d4242bf0` |
| mint sent by | `0xea144655e1ba19c4d428569266e21a25bfad7835` (not ours) | the spike key |
| Circle's fee | 52267 executed (0.052267 USDC) | 0 |
| landed on Base | 0.447733 USDC | 0.3 USDC |
| burn to mint, on chain | 8 s | 10 s |
| burn to mint, wall clock | 10.6 s | 9.7 s |

The suite (`test:cctp-outbound`) uses run 1's two attested messages as its golden status fixtures.

### Run 3: the Worker mints a plain burn itself

Recorded 2026-12-11 at 20:59 UTC. `pnpm --filter @lumenia/sponsor spike8:cctp-base-mint` (`apps/sponsor/src/spike8-cctp-base-mint.ts`) ran against a local `wrangler dev` of the sponsor Worker: workerd, the same `src/worker.ts`, `nodejs_compat`. A scratch config set three things:
- `SPONSOR_SECRET` = run 2's throwaway fee payer, and no `SPONSOR_ACCOUNT_ID`, so that account is the Worker's sponsor;
- `CCTP_BASE_MINTER_KEY` = spike 7's Base Sepolia key (`0x18762F1C...d03D`, about 0.02 ETH), the Worker's own minter (`apps/sponsor/src/lib/cctp-base-mint.ts`);
- `KV_REST_API_URL` = the repo's fake Upstash (`src/cli/fake-kv.ts`) on localhost. The locks and the day caps were real store writes, and no shared store was touched.

The script talks to the Worker over HTTP only, as the claim screen will: the quote, two `POST /cctp-burn`, then `GET /cctp-burn/status` until it says minted. It submits nothing on Base itself. The Stellar account is run 2's `GACX7AUN...MATB` (0 XLM), burning 0.1 of its 0.2 USDC. The Base Sepolia recipient is a new address, `0xE1d3D55E144838BcFBb91fd97eDed781fE4bEe45`, that had never held ETH.

| | Plain, 0.1 USDC, minted by the Worker |
|---|---|
| quote before | `workerMints: true` (also `forwardAllowed: true` with a `med` fee of 0.052264 USDC; the script took the plain path on purpose) |
| approve (Stellar) | `016d8fb3d3752653d55c22eef0444461a95fb7645bf72bd1756f6ac034d7f7da` (ledger 6199818, fee 6,136 stroops, fee account: the fee payer) |
| burn (Stellar) | `c6a8df43ccd42e130e19e1c2a7eff431639820853d1282e4ed3146e95bb8a793` (ledger 6199819, 20:59:06Z, `max_fee` 0, no hook, fee 14,364 stroops, fee account: the fee payer) |
| mint (Base Sepolia) | `0xfe691e3a0f7b748d40363a5f9a9719f6bc0a45bf9ef9063dea2b7cfd472a28ea` (block 70,504,425, 20:59:13Z) |
| mint sent by | `0x18762f1c...d03d`, the Worker's `CCTP_BASE_MINTER_KEY`, to MessageTransmitterV2 `0xe737...e275`; its input is `receiveMessage` of this burn's message |
| Worker log | `sent ... (evm nonce 11, gas 209043 at most 11000000 wei)`, then `MINTED ..., cost 1030032000317 wei` |
| gas the Worker paid | 171,672 gas x 0.006 gwei + a 317 wei L1 fee = 1,030,032,000,317 wei (about 0.000001 ETH) |
| status answer | `state: "minted"`, `mintedBy: "worker"`, steps burned, attested and minted all true, `links.stellar` and `links.base` both set |
| landed on Base | 0.1 USDC (0 to 0.1). The recipient still holds 0 ETH. |
| burn to mint, on chain | **7 s** (ledger close 20:59:06Z to the Base block at 20:59:13Z) |
| burn to mint, wall clock | 7.7 s (relay confirmed to the status saying minted). The poll that started about 5 s in found the burn attested, and that same request submitted the mint and read its receipt. The request took 2.5 s. |
| quote after | `workerMints: true` |

Afterwards the store held three things: the mint record (`{"s":"minted"}` with the transaction and its cost), one mint and 1,030,032,000,317 wei on the day's counters, and the burn on the sweep's pending list. A scheduled run of the return-sweep trigger was then invoked on the same `wrangler dev` (`POST /cdn-cgi/local/explorer/api/local/scheduled`, with the testnet sweep cron). It read that burn, found it minted and took it off the list: `[base-mint-sweep] looked at 1 ... 1 forgotten`. That run also counted the burn as a mint. This was a log miscount, and the code was fixed right after so that a burn already minted is not counted.

The mint used 171,672 gas, more than run 2's 154,584 to spike 7's address. This was the first USDC the new address ever held, so its balance slot was written from zero. The module's ceiling on the gas estimate (300,000) leaves room for that.

### Run 4: the claim screen in a real browser, both ways to mint

Recorded 2026-12-11 between 21:48 and 21:52 UTC. `apps/web/e2e/base-landing.spec.ts` drove the
claim screen in headless Chrome for Testing 153 at a phone's size (430 x 900). Nothing was stubbed:
Stellar testnet, Circle's sandbox and Base Sepolia were all real.

- **The web app.** A local production build of the working tree (`next build`, `next start`), with
  the shipped Content-Security-Policy in force. Not the deployed site.
- **The sponsor.** A local `wrangler dev` of `src/worker.ts`, signing with the testnet sponsor key
  (so Horizon names `GDQFGINJ...XDLL` as the fee account), with the repo's fake store on localhost
  and `CCTP_BASE_MINTER_KEY` set to spike 7's Base Sepolia key. The spec re-issues the browser's
  sponsor calls against it (a URL rewrite, `e2e/sponsorRewrite.ts`). Not the deployed Worker: on
  2026-12-11 the deployed testnet Worker (`e9990d9f`) still answered 404 on `/cctp-burn/quote`.
- **The flow.** Claim a practice link into a new account. Send $0.30 of it onward as a link. Open
  that link and claim it into a new account with 0 XLM. Choose "Send it to an address on Base
  Sepolia instead". Type something that is not an address (refused, button off), then the address.
  Read the figures, confirm, and wait for the three steps. Then the spec reads the mint from Base
  Sepolia itself and compares the recipient's USDC before and after.

One run per way to mint, each with a screen recording (`BASE_LANDING_RECORD=1`). For the second
run the Worker was started with `CCTP_FORWARD_MAX_FEE_USDC=0.001`, which prices Circle's forwarding
out, so the plan falls to the Worker's own mint.

| | Forwarded by Circle | Minted by the Worker |
|---|---|---|
| what the screen showed before confirming | Leaves this account $0.30. Circle's fee, at most $0.06. Arrives on Base Sepolia, at least $0.24. | Leaves this account $0.30. Fee: None. Arrives on Base Sepolia $0.30. |
| approve (Stellar) | `96a9f4baede83560efc8b4895c28c9645d0cd04a509e83a8188bd0b339e8b521` (ledger 6,200,420, fee 6,136 stroops) | `3c9c90d8279235b6d1c591148078cab7b8c582810fb39ad98e7d4b790ec6d8eb` (ledger 6,200,441, fee 6,136 stroops) |
| burn (Stellar) | `a2a02c6b9f20a83bcf4c1c23c070881ed6f54a060b5f35ee78ba37d53e05a976` (ledger 6,200,421, 21:49:16Z, fee 14,750 stroops) | `af92872ddea9825007807b3efe0fd8d222b633b5a629d81a62f6fab49bf20b5a` (ledger 6,200,442, 21:51:01Z, fee 14,364 stroops) |
| who paid the Stellar fees | the sponsor, through a fee bump; the claiming account holds 0 XLM | the same |
| mint (Base Sepolia) | `0x5bdde753117b97937bc7f9df8bd4dfa71a7dc11da1032c99d309a788c84f3df1` (block 70,519,475, 21:49:23Z) | `0x42261794857c95fe5175e4fad0a5e295bc6d60d4b8aaf1fca940ed87e41ed88c` (block 70,520,026, 21:51:14Z) |
| mint sent by | `0xd5161d041f1b86967523075cefe7355fe90dbb66` (not ours) | `0x18762f1c...d03d`, the Worker's minter key (154,572 gas, 927,432,000,310 wei) |
| status answer | `mintedBy: "forwarding-service"`, forwardState `CONFIRMED` | `mintedBy: "worker"`, `workerMint.state: "minted"` |
| minted on Base | 0.247725 USDC (Circle kept 0.052275) | 0.300000 USDC |
| recipient's USDC on Base Sepolia | 17.086371 before, 17.334096 after | 17.334096 before, 17.634096 after |
| the screen's last line | "Arrived on Base Sepolia: $0.24." with both links | "Arrived on Base Sepolia: $0.30." with both links |
| burn to mint, on chain | **7 s** | **13 s** |
| recording (gitignored) | `media/demo/sow3-base-landing-forwarded-2026-12-11.webm` (76 s, sha256 `f4f44366...86c7`) | `media/demo/sow3-base-landing-worker-mint-2026-12-11.webm` (79 s, sha256 `4d75a440...0e77`) |

The recipient was `0x18762F1CB5871147ab83598956f695fa5Dc4d03D` in both runs. That is also the
minter key's own address in the second run; run 3 above minted to an address that never held ETH.

The screen rounds what arrived down to the cent, so it never shows more than was minted. The spec
checks exactly that: the cents on screen equal the minted amount cut to two decimals.

**The same spec ran five more times that evening** while the screen and the spec were being
finished, on the same stack (the first three against the development server). Every one of them
landed on Base:

| burn closed (UTC) | burn (Stellar) | mint (Base Sepolia) | minted by | burn to mint |
|---|---|---|---|---|
| 21:30:06 | `94608ee0c4b763d3aa654341eb108f518fd7e8aa2926821b868f0f22b327195d` | `0x10f8c8e98e26b22d763c6c70a9992657d0228daacaaeefd99b0ae024631ccefd` | Circle | 6 s |
| 21:38:11 | `bba54242d95818975212698ed60cc22d084d045db580b5b53741d2b1d5fd456c` | `0x6902ff370ca6c36e1d28434a837aa48383f6ac79e00a3b928f365d6cb33a95ab` | Circle | 8 s |
| 21:39:36 | `b1cf5107a073e1f2acf2a01a1637561ad442c1a286d37b329db60e06410cbd4f` | `0x1ba345c408a0b1f469e6d02eb7d722a033ad99e9ea6c0fc517336ac5fcbeef12` | the Worker | 13 s |
| 21:45:11 | `4dc2a51957413b151cdd5b4a24b87deda37cbc225230888a844729c1c01ce5ef` | `0x0efc9129e72cf11787b74d7312d782abdc58eba2e91126f47b78568d75784279` | the Worker | 14 s |
| 21:46:46 | `3ff1770c17e613b6ef41742d96ec1794b93e0e9cfd2cc9d7b72d4489a4cf5c1c` | `0x7a72b5b74cff5c1a2245974954776565a4f87abd028dd7758914d4ee95a128df` | Circle | 5 s |

**What the first of those found.** At 21:30 the money arrived but the test failed, and the screen
was wrong. Circle's forwarder minted 6 s after the burn. One second later the status route already
answered `minted`, because it also asks Base whether the burn's nonce was used, while Circle's API
still reported the forward as `PENDING` and named no transaction. The screen showed "Arrived",
stopped reading, and never showed the link to the Base transaction. It now keeps reading after
"Arrived" until the link is known, for at most five minutes (`keepReading` in
`apps/web/lib/base-landing.ts`). Six checks in `test:base-landing` are built on that recorded
answer.

**Why the Worker's mint takes longer here than in run 3.** The Worker mints inside a status read:
the first read that finds the burn attested submits the mint. The claim screen reads every 5 s;
run 3's script read every 2 s. The three browser samples were 13, 14 and 13 s.

### Run 5: the claim screen against the deployed testnet Worker

Recorded 2026-12-12 between 00:06 and 00:08 UTC, seven minutes after the testnet Worker was
redeployed. The same spec as run 4 (`apps/web/e2e/base-landing.spec.ts`), in headless Chrome for
Testing at a phone's size (430 x 900). Nothing was stubbed.

- **The sponsor.** The deployed testnet Worker, `https://lumenia-sponsor.avakit.workers.dev`,
  version `f30c0ad0` (deployed 2026-12-11 23:59:42 UTC, checked in `deploy-check.md`). It served
  `/demo-link`, both claims, the onward link, `/cctp-burn/quote`, `/cctp-burn` and
  `/cctp-burn/status`, and its own key paid every Stellar fee: Horizon names `GDQFGINJ...XDLL`, the
  signer its `/health` reports, as the fee account of the approve and the burn.
- **The web app.** A local production build of the working tree (`next start` on localhost),
  because the web is not pushed yet. The Worker answers a page only on the deployed web origin, so
  the spec made the page's sponsor calls from the test process (`SPONSOR_REISSUE=1`,
  `e2e/sponsorRewrite.ts`): the same requests, with every answer from the deployed Worker. Not the
  deployed site.
- **The Worker's own mint is off there.** No minter key is set on the deployed Worker (its quote
  says `workerMints: false`), so this run could only take the forwarded way.

```bash
WEB_URL=http://localhost:3005 SPONSOR_REISSUE=1 BASE_LANDING_RECORD=1 \
  pnpm --filter @lumenia/web exec playwright test e2e/base-landing.spec.ts
```

| | Forwarded by Circle, relayed by the deployed Worker |
|---|---|
| what the screen showed before confirming | Leaves this account $0.30. Circle's fee, at most $0.06. Arrives on Base Sepolia, at least $0.24. |
| the claiming account opened (Stellar) | `46570caccbfc9e0713e0d7f93e94be3eee2c49cfda958c0028f11cb10bbcba08` (ledger 6,202,071, 00:06:46Z): sponsored, starting balance 0 XLM, USDC trustline |
| the link claimed into it (Stellar) | `4d1e9d2d98bcde0664d445e1127fd74574023978f928b1f9d5f1be012fa39f0c` (ledger 6,202,072, 00:06:51Z) |
| approve (Stellar) | `f06085e5bb568251f6d407bebb4f04f4bb29e1fdabc3c7ebf93160eb7f447ada` (ledger 6,202,075, 00:07:06Z, fee 6,136 stroops) |
| burn (Stellar) | `0e9754484bea2e37fa642b141310b70c8c5c9f49ec1f3c5bb2cb6c8de2ad79c8` (ledger 6,202,076, 00:07:11Z, fee 14,750 stroops) |
| who paid the Stellar fees | the deployed sponsor `GDQFGINJ...XDLL`, through a fee bump; the claiming account `GDCP6UGZ...TJHA` held 0 XLM when read after the run |
| mint (Base Sepolia) | `0x55a369f26d1274a131ac04b3217db03ff05bbf9cd1f7a68c42828c52a9e2a09b` (block 70,560,858, 00:07:20Z, status 1, 169,789 gas) |
| mint sent by | `0xde49f728ebda1d9ed3cb3720526ad726833e8caf` (not ours) |
| status answer, from the deployed Worker | `state: "minted"`, `mintedBy: "forwarding-service"`, forwardState `CONFIRMED`, `feeExecuted: "0.052294"`, `received: "0.247706"` |
| minted on Base | 0.247706 USDC to the recipient (Circle kept 0.052294, minted to `0xc17d06b6...63a2` in the same transaction) |
| recipient's USDC on Base Sepolia | 17.634096 before, 17.881802 after |
| the screen's last line | "Arrived on Base Sepolia: $0.24." with both links |
| burn to mint, on chain | **9 s** |
| recording (gitignored) | `media/demo/sow3-base-landing-deployed-worker-2026-12-12.webm` (80 s, sha256 `ac259bac...ad3c`) |

Every figure in the table was read back from Horizon, from Base Sepolia's public RPC and from the
Worker's status route after the run, not copied from the test's own output.

**Circle's own record of this burn**, read back from the sandbox Iris API on 2026-12-19 at 00:08 UTC
(`GET https://iris-api-sandbox.circle.com/v2/messages/27?transactionHash=0e9754484bea2e37fa642b141310b70c8c5c9f49ec1f3c5bb2cb6c8de2ad79c8`,
the whole answer in [iris-run5.json](iris-run5.json)):

| Field | Value |
|---|---|
| `status` | `complete` |
| `cctpVersion` | 2 |
| source and destination domain | 27 (Stellar) to 6 (Base) |
| `minFinalityThreshold`, `finalityThresholdExecuted` | 2000, 2000 (standard finality) |
| amount, `maxFee`, `feeExecuted` | 300000, 52294, 52294 (USDC with six decimals: $0.30, of which $0.052294 was Circle's fee) |
| `mintRecipient` | `0x18762f1cb5871147ab83598956f695fa5dc4d03d`, the address the screen showed |
| `forwardState` | `COMPLETE` (the Worker's status read `CONFIRMED` during the run) |
| `forwardTxHash` = `destinationMintTxHash` | `0x55a369f26d1274a131ac04b3217db03ff05bbf9cd1f7a68c42828c52a9e2a09b`, the mint in the table above |
| `eventNonce` | `0xe422f09d69665eed1a0302131377f54629d3517fec2d1a06d7c223e79c66cf81` |
| attestation | 130 bytes, signed by Circle's sandbox attesters |

The recording of this run, from the claim to "Arrived on Base Sepolia", is
[base-landing-testnet.mp4](base-landing-testnet.mp4) (80 s, 430 by 900, made from the webm named in the
table above with ffmpeg, H.264, without sound).

### Run 6: the deployed Worker mints on Base itself, and the recipient leaves

Recorded 2026-12-14 between 08:40 and 10:03 UTC. The review of the Worker's own mint
(`security/REMEDIATION_LOG.md`, section 7) had left its assumptions about live services open as
BM-21, because no deployed Worker had a minter key. At 08:46 UTC the testnet Worker got one: a key
made for this and nothing else, `0x1657551Ec68c7F30636b01e257C698133e314389`, with 0.005 Base
Sepolia ETH (`0x3df1260a72076a3b2dd7c39559816a0f33c1e3ef20b0ed3ddd82f0576271804f`). No mainnet Worker
has one.

**1. What a Base endpoint says when it refuses.** `spike13` (`apps/sponsor/src/spike13-base-endpoint.ts`)
sent one transaction per refusal to `sepolia.base.org` through the module's own send, and twice all
14 answers were read the way a mint needs them:

| Sent | The endpoint | The module reads |
|---|---|---|
| a used nonce; a mined transaction's bytes again | `nonce too low: next nonce 15, tx nonce 14` | taken: the receipt decides |
| a key with no ETH; more value than the key holds | `insufficient funds for gas * price + value: ...` | rejected |
| too little gas; more than a block's | `intrinsic gas too low`; `exceeds block gas limit` | rejected |
| another chain's id; 130 KB of data | `invalid chain ID`; `oversized data: transaction size 131316, limit 131072` | rejected |
| a price under the base fee; a second transaction for a waiting nonce at the same price | `transaction underpriced`; `replacement transaction underpriced` | rejected |
| the same bytes again | `already known` | accepted |
| a request over the limit | HTTP 429 `{"code":-32007,"message":"25/second request limit reached"}` | turned away: nothing was sent |

A body that is not JSON gets HTTP 400 and an unknown method HTTP 401. The refusals are pinned in
`test:cctp-base-mint`.

**2. The store.** `store-scripts` ran every store script of `apps/sponsor/src/lib` on the testnet's
real store, ten at once: 28 checks passed. Until then they had run against local stand-ins only.

**3. How far back the Stellar RPC remembers.** 120,960 ledgers, 7.0 days, on both networks' primary
providers. The sweep gives a listed burn up after three days at most, so the transaction it checks a
burn against is always still there.

**4. Base's own public endpoint turned the Worker away.** It allows 25 requests a second per address,
and the addresses a Worker's requests leave from are shared with other people's Workers. A laptop
never sees this, which is why runs 3 and 4 looked clean. Asked from Cloudflare's network:

| Endpoint | The mint's batch of eight reads, served |
|---|---|
| `sepolia.base.org` | 58 of 69 |
| `base-sepolia-rpc.publicnode.com` | 29 of 29 |
| `base-sepolia-public.nodies.app` | 23 of 23 |
| `mainnet.base.org` | **2 of 30** |
| `base-mainnet.g.alchemy.com/public` | 23 of 23 |
| `base-public.nodies.app` | 23 of 23 |

So the quote offered the Worker's own mint on and off: with the key just set, 1 of 29 quotes said it
would mint. Two fixes followed. A refused request now goes to the next endpoint (`e8ca35e`). And the
endpoint counts calls, not requests, so it can serve half a batch and refuse the rest inside an HTTP
200: of 120 batches of five, 74 came back whole, 31 as HTTP 429 and 15 half refused. That counts as a
refusal too (`be31f84`). Measured on the deployed Worker after the first fix, 14 of 16 quotes said
`workerMints: true`; after the second, 30 of 30.

**5. The recipient closes the claim screen.** `spike14` (`apps/sponsor/src/spike14-closed-tab-mint.ts`)
burns 0.1 USDC for a new Base address, drops the connection in the middle of the Worker's first look
at the attested burn (or never asks the Worker at all), and from then on looks at Base and Circle only.

| | Closed 0.9 s into the poll | Closed 0.25 s in | Closed 0.25 s in | Closed 0.1 s in | Closed before the attestation |
|---|---|---|---|---|---|
| Worker | `48a45609` | `48a45609` | `bf59be91` | `bf59be91` | `bf59be91` |
| burn (Stellar) | `48fc7d416be9639be5c48ed650a1515adac73a1d89e248a9a44b50505dc4ff9e` (09:36:42Z) | `2e7ed84f27cb3635b6d8e9d8be3a3533bd94fa972743caf66b3828692c90862e` (09:37:22Z) | `6a40a6bc42f925fd9bc1f10f50872cae0edbd505df67342718ff8aeffe22a413` (09:52:58Z) | `1f51161b766418ce1d814a4e2c987733193193cefa5bfef5cd8f951d4ab36586` (09:53:18Z) | `d6c1ee0651234194f20649ba9b52f095e28dde1425a34484d3392f9b474ac7d5` (09:58:23Z) |
| the Worker's request | cancelled | cancelled | cancelled | cancelled | none was made |
| mint (Base Sepolia) | `0x0aeac5118e2f1dbf780c4d486221ccfe7a84ac721c216bea35514314005b5428` (09:36:49Z) | `0xef2822488cf9b84b71db3fefb38aa889ec8c94be676030936ea8ce1d3db6b51f` (10:03:29Z) | `0x3fded059e3071b044d5bbd1b33b5110de3d4be4fe18fd3733ef79e1a2700c9e2` (09:53:04Z) | `0x2f7c85d8cb4f8e9c1309728c9e810818f25c012f43bd6f81ef55246868e5683e` (09:53:25Z) | `0x5c9d64c6f4fa433e3f3edd35e01e635b36e81b675a3cf39508abf3dfbc2e57c7` (10:03:31Z) |
| minted by | the cancelled request | **not by it**; the 15-minute run, 26 minutes later | the cancelled request | the cancelled request | the 15-minute run |
| burn to mint | 7 s | 26 min | 6 s | 7 s | 308 s |

Each recipient is a new address that had never held anything; each ended with 0.1 USDC and no ETH,
read from Base Sepolia. Every mint was sent by the Worker's minter key and cost about 0.000001 ETH.

The second column is a fault this run found. The Worker handed a mint to `waitUntil` once it had begun
one, but the reads before it died with the connection, so a screen closed in the first instant left
the money to the 15-minute run. Since `9476cda` the whole of every request is handed over, and the two
columns after it are the same test on the fixed version. The same fault, on the sender's side, is in
[incident-2026-12-14-cancelled-request.md](incident-2026-12-14-cancelled-request.md).

The claim screen was then run once more in a browser against that version
(`apps/web/e2e/base-landing.spec.ts`, `SPONSOR_REISSUE=1`): it passed, and it still chose Circle's
forwarding, which costs the recipient about $0.05 and the sponsor nothing. $0.30 was burned in
`8dee949c9a437469af5e0be05a636710cbbecec44dbaf7137cb3e4e9a9a6c40f` (10:14:33Z) and minted by Circle's
relayer 6 s later in `0xb0e6b6b20a0e6e4620c57f2c9ed6875f89b9ebe2b0212502eac29e1de51abe7e`: fee
0.052298, received 0.247702 USDC.

### Run 7: a burn relayed under the KMS signer

Recorded 2026-12-20 at 11:08 UTC, the morning after the testnet Worker began to sign with AWS KMS
(`kms-cutover-testnet.md`). Rows of the Base mint review concern how the Worker names its own signer
when that signer is a KMS key (`security/REMEDIATION_LOG.md`, section 7). The checks of BM-12 (the
status route) and BM-20 (the 15-minute run) could only be shown live once a KMS key signed; BM-17 is
about a KMS signer that cannot be built, which no live run here reaches.

`pnpm -C apps/sponsor cctp-proof --network testnet --amount 0.5`, from a practice account
(`GBKHBB22LFYL4ZICZB6WN6AYTKBLT3SKX6UYQVPTOPUME244QGE7HBMB`, 146.1193380 USDC before) to a Base
Sepolia address made for this run and used for nothing else
(`0x8b407037B89B9109dE8856B2c451B73202D97899`), through the deployed testnet Worker (`a1cc253a`,
tag `bad969d`, `/health` signer `kind: kms`). The tool chose Circle's forwarding, with a max fee of
0.052439 USDC. Its own polling then stopped on a dropped connection ("fetch failed") after the burn
was on the ledger, so it wrote nothing; the record below is read afterwards from the same sources the
tool reads.

| Step | Where | Result |
|---|---|---|
| approve | Stellar testnet `48ff1468f79678c6bcb3cbdc92dca43632f1a716acba78a9c60acc232cc18b3a`, ledger 6,348,253, 11:08:41 | success; a fee bump paid by the sponsor account |
| burn | Stellar testnet `9c7fdd619ef74030f355ef7c7e0c84c660c247b08aec0044ccb9baed0e7ffa18`, ledger 6,348,254, 11:08:46 | success; 0.5000000 USDC transferred and burned; fee 14,721 stroops paid by the sponsor account |
| Circle's record | Iris sandbox, [iris-testnet-9c7fdd61.json](iris-testnet-9c7fdd61.json) | `status: complete`, domain 27 to 6, amount 500000, `maxFee` 52439, `feeExecuted` 52439, `forwardState: COMPLETE` |
| mint | Base Sepolia `0x1772a2d77ccc02349e13f853de9239ab93d1b60efaa6c380ca4092620710d693`, block 74,215,311, 11:08:51 | status 1; 0.447561 USDC to the recipient, 0.052439 to Circle's fee recipient; submitted by Circle's relayer |
| the Worker's status route | `GET /cctp-burn/status?hash=9c7fdd61...` on the deployed testnet Worker | `state: minted`, steps burned, attested and minted all true, `forwarded: true`, `received: 0.447561` |

Burn to mint: 5 s (ledger close 11:08:46, Base block 11:08:51). Balances: the practice account
146.1193380 USDC before, 145.6193380 after; the Base Sepolia address 0 before (made for this run),
0.447561 after.

**Who signed.** Both fee bumps were checked against the ledger's envelopes with the SDK: the fee
source is the testnet sponsor account `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL`, and
the one outer signature of each verifies with the KMS key
`GB5I7PPVKV5AXFNPJCOH4P2WWG3UGJJBEEHMLCCH2KOPTQX7NXDJVOXI` (hint `ff6dc69a`). The inner burn is
signed by the practice account alone. The sponsor account still lists its old key beside the KMS key
(weight 1 each, thresholds 1/1/1). The cutover's finish step (`ops/kms/cutover.sh testnet --finish`)
takes only that key's secret, `SPONSOR_SECRET`, out of the Worker; the key itself stays a signer of the
account at weight 1, offline, kept as the way back for one week (`ops/RUNBOOK_SPONSOR_KEY.md`,
section 2, steps 7 and 8).

**What it shows.** The outbound relay signs its fee bumps with the KMS key, and the status route
reports a burn relayed that way through to Circle's mint. It does not test BM-12 or BM-20: the
Worker's own mint, where those two rows check whose signature a burn's fee bump carries, returns at
once for a burn that Circle forwards (`withWorkerMint` in `apps/sponsor/src/lib/cctp-base-mint.ts`,
`status.forwarded !== false`). Run 8 tests them with plain burns.

### Run 8: plain burns that the Worker minted under the KMS signer

Recorded 2026-12-20 between 17:48 and 18:04 UTC with `spike14` (`apps/sponsor/src/spike14-closed-tab-mint.ts`)
against the deployed testnet Worker (`a1cc253a`, tag `bad969d`, KMS signer; its quote said
`workerMints: true`). Each run burns 0.1 practice USDC from spike 8's account
(`GACX7AUNCEUQXEMOF6SAUTAO6O4CU3JVEM5D7ZGIRX6NPQTBCCDDMATB`) as a plain burn, so Circle does not forward
it and the Worker has to mint it on Base itself, with the key it was given for that
(`0x1657551Ec68c7F30636b01e257C698133e314389`). Before it mints, the Worker checks that the burn's fee bump
carries the signature of the key the Worker signs with: from the status route (BM-12) and from its
15-minute run (BM-20).

| | mid: the screen closes 905 ms into its poll | before: nobody asks the Worker |
|---|---|---|
| approve | `446bc6536282b310c90b7c3edf2e6ea364b4cc40155e6edaa94d52e7d166130f` (ledger 6,353,052, 17:48:36) | `ffd174bff5d47d8241e08a6cd66831895aae7b49fc3b4ff57535dcbb4d942bfb` (ledger 6,353,056, 17:48:56) |
| burn | `09ac4d505e1b8c262f32cbb34e7b90f8535ed39e87436336eb53433e84aec820` (ledger 6,353,053, 17:48:41) | `72e111b64bef2c1846052d0ad908bbd85342623613a05f00ff722719efde2f03` (ledger 6,353,057, 17:49:01) |
| attested | 17:48:45.971 | 17:49:06.852 |
| what minted it | the request the closed screen had started (the status route) | the Worker's 15-minute run (the sweep) |
| mint on Base Sepolia | `0x8740ae5a36bc163395ec70b899188bd2ddfb4a1cdb6a15b335ef4997c81d9950` (block 74,335,294, 17:48:47) | `0x242ca78c1706f78eb46d61b2f9908c7d8f0e110371190a491281140bba1552b8` (block 74,339,713, 18:03:31) |
| sent by | the Worker's minter key | the Worker's minter key |
| recipient | `0xa4FBA9791ace240C49367f913A98169BF826C40c`, new: 0.1 USDC after, no ETH | `0x2a817B1CB0865c3186B4D6aF0FB25EAc9C50FD5b`, new: 0.1 USDC after, no ETH |
| burn to mint | 6 s | 870 s |

All four fee bumps were checked against the ledger's envelopes with the SDK: each carries one outer
signature, it verifies with the KMS key `GB5I7PPVKV5AXFNPJCOH4P2WWG3UGJJBEEHMLCCH2KOPTQX7NXDJVOXI`, and the
fee source is the sponsor account `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL`.

**What it shows.** Under a live KMS signer the Worker still recognises the burns it relayed and mints
them, from the status route and from its own 15-minute run. A mint is the Worker's only after the
signature check passes (`a87fd15`; a burn relayed by anyone else is declined, offline in
`test:cctp-base-mint`), so a mint sent by the Worker's key means the check passed. Before BM-20's fix the
sweep checked only that some signature was there, not whose. BM-17's case, a status read while the KMS
signer cannot be built, did not arise here (the signer was available); it is held offline
(`test:cctp-base-mint`, section 13). Mainnet has no minter key, so these rows stay testnet only.

## What this shows

- **The Forwarding Service accepts a Stellar-source burn to Base on testnet.** The docs list Base as a forwarding destination but say nothing about Stellar as a forwarding source. In both runs Circle's own relayer submitted the mint, from an address that is not ours. Iris named that transaction both as `forwardTxHash` and as `destinationMintTxHash`.
- **Circle took the whole quoted max fee.** The fee API's `med` (`GET /v2/burn/USDC/fees/27/6?forward=true` on the sandbox) became `max_fee`, and `feeExecuted` equalled it. The claim screen must show that number before the recipient confirms.
- **The plain path also works.** With the minter's own `receiveMessage`, the full amount lands, minus Base gas paid by whoever submits the mint.
- **Iris and the hash.** Iris indexes a Stellar burn by its transaction hash as 64 lowercase hex characters without `0x`. With `0x` it answers 404.
- **Attestation timing.** In both runs and on both legs, Iris first showed the attestation 7.4 to 7.5 s after the relay confirmed the burn. The spike pauses 3 s between polls, so it may have been ready up to about 3 s sooner. On the forwarded leg, that same poll already reported the mint.
- **The simulation tolerance is needed.** The browser assembles from a recording-mode simulation (no auth yet), and the policy re-simulates the signed transaction in enforcing mode. Enforcing came out about 1.3% higher on instructions (253,899 vs 257,234 for the approve) and 1 to 3 stroops higher on the resource fee. A strict "declared >= simulated" check would have refused every honest transaction here. The policy instead allows a declared figure up to 10% under its own simulation. Byte counts and the footprint get no tolerance.

## Not proven here

- **Mainnet: one transfer.** The SOW's $1.00 of the builder's own money moved on 2026-12-21, forwarded by Circle, 8 s from the burn's ledger to the Base block ([cctp-mainnet-proof.md](cctp-mainnet-proof.md)). One sample is not a distribution. The route was open for the project's payer alone, from 2026-12-20 19:18:27 to 2026-12-22 21:03:44 UTC.
- **The Worker's own mint for real money.** On testnet the deployed Worker mints by itself (run 6). On mainnet it is **UNVERIFIED** and off: it needs the owner's own minter key (`CCTP_BASE_MINTER_KEY`) with a little ETH on Base, and an endpoint of the owner's own in `CCTP_BASE_RPC_URL`. Base calls its public endpoints rate limited and "not suitable for production apps", and from Cloudflare's network `mainnet.base.org` refused 28 of 30 batches; the two public endpoints behind it served every one, but nobody owes us that tomorrow.
- **Known limits of that mint**, in `security/REMEDIATION_LOG.md`: a final record is never re-opened (BM-11), and a transaction stuck under a risen base fee is not replaced (BM-18, where the row says why that is left). In the Worker of these runs two nodes that disagree could also leave a mined mint out of the day's count; that is closed, and the testnet Worker has it since 2026-12-15 (BM-19).
- **The claim screen on the deployed site, in the runs above.** Run 4 used a local production build and a local Worker; run 5 the same local build against the deployed Worker. getlumenia.com carries the screen since 2026-12-14 19:02 UTC, and the same spec passed there on 2026-12-15 with nothing local but the browser: $0.30 burned in `b597cc0e...` and minted in `0xaaada553...` ([follow-up-rehearsal.md](follow-up-rehearsal.md)). It runs with no overrides: `pnpm --filter @lumenia/web exec playwright test e2e/base-landing.spec.ts`.
- **A real phone.** The recordings are headless Chrome at a phone's size. No handset and no in-app webview was used.
- **Timing is twenty-two samples** on testnet. Forwarded by Circle: 7 and 8 s from the scripts, then 6, 8, 5 and 7 s through the browser, 9 and 6 s through the deployed Worker, and 5 s under the KMS signer (run 7). Minted by the spike key: 10 and 10 s. Minted by the Worker: 7 s from the script, then 13, 14 and 13 s through the browser, and 6, 7 and 7 s after a closed tab, and 6 s under the KMS signer; left to the 15-minute run, 5 minutes, 26 minutes and, under the KMS signer, 14.5 minutes (run 8). It is not a distribution.
