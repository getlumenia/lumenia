# The testnet sponsor signs with AWS KMS (SOW 3 D1)

The testnet Worker's fee-paying key moved from an environment secret to an AWS KMS Ed25519 key on
2026-12-20, with `ops/kms/cloudshell-setup.sh testnet` in AWS CloudShell and `ops/kms/cutover.sh testnet`
on the operator's laptop. Every secret went through hidden prompts. None of them is in this file or in
the repository. Times are UTC; ledger close times are read from Horizon testnet.

| UTC, 2026-12-20 | Step | Proof |
|---|---|---|
| about 00:23 | The key and its user made in CloudShell (eu-central-1). The key spec is `ECC_NIST_EDWARDS25519`, alias `alias/lumenia-sponsor-testnet`, key id `40bac666-6997-4566-9ed3-65d2dc7f73db`. The IAM user is `lumenia-sponsor-worker-testnet`: it may call only `kms:Sign`, `kms:GetPublicKey` and `kms:DescribeKey` on this key, and it has no console access. The script's first run stopped at the user's tag, with nothing created (`7aae4b1`, pull request #90) | `cloudshell-setup.sh` output, read with the secret masked |
| 00:28:33 | `kms-check`: one live KMS signature, verified on the laptop before the key touched any account. The hint and the signature match the derived address `GB5I7PPVKV5AXFNPJCOH4P2WWG3UGJJBEEHMLCCH2KOPTQX7NXDJVOXI`. CloudTrail shows one `GetPublicKey` and one `Sign` | `apps/sponsor/.cutover/testnet-cutover.log` (gitignored) |
| 00:30:26 | SetOptions on the sponsor account `GDQFGINJ...XDLL`: the KMS address added as a signer of weight 1, thresholds 1/1/1, the master weight unchanged. The unsigned envelope was decoded and checked before it was signed | [`da8f68fd387c388218e3f726fb7581a8f2262e1a61457c9715bde28b7884698c`](https://stellar.expert/explorer/testnet/tx/da8f68fd387c388218e3f726fb7581a8f2262e1a61457c9715bde28b7884698c), ledger 6,340,594 |
| 00:45:21 | The watchdog saw the account it pays from change its signers and halted the sponsor ("Sponsor SOURCED a forbidden operation"). This is the key-compromise tripwire, and the cutover waits for it | the halt, read on `/health` by the cutover |
| 00:48:49 | The halt cleared by the operator, as the runbook says | `/health` `halt.halted = false` |
| 00:49:21 | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `KMS_KEY_ID` set as the testnet Worker's secrets; each `secret put` deployed the Worker (last version `bd43003e`) | `wrangler secret put` |
| 00:49:22 | `/health` from outside: `signer.kind = kms`, `publicKey = GB5I7PPV...JVOXI`, `available = true` | `/health` |
| 00:51:06 | **The first fee bump the KMS key signed**: the live claim regression (`e2e/claim.spec.ts`, a fresh link claimed in a real browser) passed in 30.1 s. The fee bump's only signature verifies under the KMS address; the inner transaction is the claimer's | [`c2cd66a8f7a31ddc3dab85a4207ee4558059ba7b86e70352cbe585fd0b0db433`](https://stellar.expert/explorer/testnet/tx/c2cd66a8f7a31ddc3dab85a4207ee4558059ba7b86e70352cbe585fd0b0db433), ledger 6,340,842 |
| 00:52:16 | The Worker deployed again from `main` (`bad969d`) with its commit tag, version `a1cc253a`; the secrets stay, and `/health` still reads `signer.kind = kms` | `deploy-check.md` (with `--signer kms`) |

Read on the ledger after the cutover: the sponsor account has two signers, the master key and
`GB5I7PPV...JVOXI`, each of weight 1, with thresholds 1/1/1.

## Done since

- **The hot key has left the Worker** (2026-12-22, the finish step at the end of this file). The master key
  stays a signer of the account as the way back for one week. It is not offline: it is still in the
  owner's local settings file on the laptop (`apps/sponsor/.dev.vars`, never committed), where the local
  test runs read it.
- **The 48-hour signing latency table** is in [kms-latency.md](kms-latency.md) (read 2026-12-22 01:07 UTC).
- **Mainnet** followed on 2026-12-22: [kms-cutover-mainnet.md](kms-cutover-mainnet.md).

## The live outage drill (2026-12-20)

The KMS key was disabled in CloudShell (`aws kms disable-key`) and enabled again 86 seconds later. Meanwhile
the operator's laptop asked `/health` and one route that signs every five to eight seconds. The route was
`POST /create-account` with a fresh key each time: it returns a transaction the sponsor has signed and sends
nothing. The lines below are what the laptop saw (UTC).

| Time | Event | `/health` signer | `POST /create-account` |
|---|---|---|---|
| 02:12:57 | before | available | 200 |
| 02:13:36 | **key disabled** (`KEY-DISABLED`) | | |
| 02:13:44 | 8 s later | available (the probe answer is kept 30 s) | **503** `signer-unavailable`: "The sponsor cannot sign right now. Nothing was sent; try again in a few minutes." |
| 02:14:49 | 73 s later | **unavailable** | 503 |
| 02:14:57 | | available, from another isolate whose probe answer was older | 503 |
| 02:15:02 | **key enabled** (`describe-key`: `Enabled ECC_NIST_EDWARDS25519`) | | |
| 02:15:04 | 2 s later | unavailable, a kept answer | **200** |
| 02:15:12 | 10 s later | **available** | 200 |

What it shows:

- **A KMS outage fails closed.** Every signing request was refused within seconds, with the 503 and the code the
  runbook names. Nothing was sent, and no other key was tried. Once the key was back, signing worked again
  2 seconds later.
- **`/health` follows within about a minute.** It said "unavailable" 73 s into the outage and "available" 10 s
  after it ended. The probe answer is kept 30 s in each Worker isolate, so for about that long two isolates
  can answer differently (seen at 02:14:57 and 02:15:04). The value routes never did.
- **Nothing else was disturbed.** The watchdog's next full run (02:15:21) and the return sweep's (02:18:29)
  came after the key was back. Neither halted nor paged: the last mail to the owner is still the one of
  00:45, the cutover's expected halt.

## The finish step: the old key leaves the Worker (2026-12-22)

After 48 hours on KMS (351 requests to sign, [kms-latency.md](kms-latency.md)), `bash ops/kms/cutover.sh testnet --finish`
removed the environment key from the testnet Worker (UTC):

| Time | Step | Result |
|---|---|---|
| 20:47:18 | `/health` before | `signer.kind: kms`, so the script went on |
| 20:47:23 | `wrangler secret delete SPONSOR_SECRET` | done; `wrangler secret list` names 12 secrets and no `SPONSOR_SECRET` |
| 20:47:29 | `/health` after (the untagged version the delete deployed, `fdb2194b`) | ok, `kms`, available, account `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL` from `SPONSOR_ACCOUNT_ID`, not halted |
| 20:47:53 | tagged deploy from `main` (`4ed98ec`), version `7bf1381c` | `/health` ok, `kms`; its check is in [deploy-check.md](deploy-check.md) |
| 20:49:22 | one real claim in a browser on getlumenia.com (`e2e/claim.spec.ts`) | transaction `000add5217c9c38a38b397c79103035ccc5b4c6f59a749dcc78202659a528afa`, ledger 6,389,781, success; its fee bump is paid by the sponsor account and carries one signature, which verifies with the KMS key `GB5I7PPVKV5AXFNPJCOH4P2WWG3UGJJBEEHMLCCH2KOPTQX7NXDJVOXI` |

The Worker now holds no key that can sign for the sponsor account: every signature is a call to AWS KMS.
The old key is still a signer of the account at weight 1 (thresholds 1/1/1), as the way back for one
week, to 2026-12-29 (`ops/RUNBOOK_SPONSOR_KEY.md`, section 2, step 8). It left the Worker, not the laptop:
the owner's local settings file (`apps/sponsor/.dev.vars`, never committed) still holds it, read on
2026-12-22 by deriving the address of the value in that file, which is the sponsor account's. Lowering its
weight after the week is a separate decision and is not part of the cutover.

