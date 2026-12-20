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

## Not done yet

- **The hot key still works.** `ops/kms/cutover.sh testnet --finish` removes `SPONSOR_SECRET` from the Worker once
  KMS has signed for long enough. The master key stays a signer of the account, kept offline by the owner.
- **The 48-hour signing latency table** (`kms-latency.md`, written by `sign-latency --kind kms`) is due from
  2026-12-22 00:50 UTC.
- **The live outage drill** (the key disabled for a minute: value routes answer 503 and `/health` says the
  signer is unavailable; then the key enabled again) follows below when it has run.
- **Mainnet** follows the same steps after the 48 hours. Every `secret put` on mainnet must be followed by a
  deploy from a commit with `--tag`: `ops/mainnet-owner.sh` refuses the 0.4.0 install on an untagged version.
