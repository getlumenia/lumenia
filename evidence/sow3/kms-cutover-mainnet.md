# The mainnet sponsor signs with AWS KMS (SOW 3 D1)

The mainnet Worker's fee-paying key moved from an environment secret to an AWS KMS Ed25519 key on
2026-12-22, two days after testnet ([kms-cutover-testnet.md](kms-cutover-testnet.md)) and after 48 hours of
recorded signing there ([kms-latency.md](kms-latency.md)). The AWS half ran in AWS CloudShell with
`ops/kms/cloudshell-setup.sh mainnet`, the laptop half with `ops/kms/cutover.sh mainnet`, run by the owner:
the one transaction on the sponsor account is signed with the owner's key, and every secret went through
hidden prompts. None of them is in this file or in the repository. Times are UTC; ledger times are read
from Horizon.

| UTC, 2026-12-22 | Step | Proof |
|---|---|---|
| about 20:52 | The key and its user made in CloudShell (eu-central-1): key spec `ECC_NIST_EDWARDS25519`, alias `alias/lumenia-sponsor-mainnet`, key id `3bb80d6d-d74b-4ed5-a74b-696d91b45e9e`; an IAM user of its own, `lumenia-sponsor-worker-mainnet`, that may only call `kms:Sign`, `kms:GetPublicKey` and `kms:DescribeKey` on that key. Testnet's user and key cannot sign for mainnet | `cloudshell-setup.sh` (sha256 `913cf4f7...`, the repository's file) |
| 20:53 | The key's public half read from AWS (`get-public-key`) and turned into its account address by a second, independent path: `GCZTVP3XMIR5JCHUSIPOXDKBNJTLABNEENYLGPIZTQNGLGPN47O4XIDZ` | the address `kms-check` derived a minute later is the same |
| 20:54:34 | `kms-check`: one live KMS signature, verified on the laptop before the key touched any account | `apps/sponsor/.cutover/mainnet-cutover.log` (local) |
| 20:54:35 | The SetOptions built and NOT sent (a dry run), hash `f0bcb69d3595839bac7db059e24e257669d748d76c603651e460797a6ec77283`. Before the owner approved it, the unsigned envelope was decoded and checked, 16 checks: a plain transaction on the public network with that hash, sourced by the sponsor account `GBLBAKFVTS2GSEOUK3AKOZAO3I6T34YHNJPG4DMF5JODVWJDJIPDYZZ2`, no signature yet, ONE operation, a SetOptions that adds the KMS address as a signer of weight 1 and sets the thresholds to 1/1/1, the master weight untouched, no flags, no home domain, no memo, the account's next sequence number, inside its time bound, fee 100 stroops | the envelope as written by `add-signer` |
| 20:56:22 | **The SetOptions on the ledger**: [`f0bcb69d...`](https://stellar.expert/explorer/public/tx/f0bcb69d3595839bac7db059e24e257669d748d76c603651e460797a6ec77283), ledger 66,136,316, one signature (the owner's) | Horizon |
| 21:00:16 | The watchdog's next run saw the account it pays from change its signers and halted the sponsor ("Sponsor SOURCED a forbidden operation"): the key-compromise tripwire, expected, and paged | `/health` `halt.halted = true`, reason and time as quoted |
| 21:02:29 | The halt cleared by the owner, as the runbook says: mainnet's value routes were stopped for 2 minutes 13 seconds | `/health` `halt.halted = false` |
| 21:02:52 | The three secrets set on the mainnet Worker; `/health` from outside: `signer.kind = kms`, `publicKey = GCZTVP3X...4XIDZ`, account `GBLBAKFV...YZZ2` from `SPONSOR_ACCOUNT_ID`, `available = true` | `/health` |
| 21:03:44 | The Worker deployed from `main` (`4ed98ec`) with its commit tag, version `509617d4`. That file also closes the Base route opened for the $1.00 proof: `/cctp-burn/quote` answers `cctp-off` again. Its check was cut short by the next step and is recorded as failed, with the reason | `/health`, the quote, [deploy-check.md](deploy-check.md) |
| 21:10:16 | **The access key replaced** (below): both values in one deploy, version `19f5c38b` | `/health` `kms`, available |
| 21:11:48 | The first access key switched off in AWS; `/health` asked every eight seconds for 93 seconds after it: `kms`, available, twelve times of twelve | the laptop's readings |
| 21:14:01 | The Worker deployed again from `main` (`4ed98ec`) with its tag, version `148f75e9`: fresh isolates, so its signer probe ran on the new access key alone. Its check passed at 21:18: signer `kms` and available, a full watchdog run at 21:15:16 and a return run at 21:18:16 after the deploy, not halted | [deploy-check.md](deploy-check.md) |
| 21:14:54 | The first access key deleted. The IAM user has one access key | `aws iam list-access-keys`: 1, Active |

Read on the ledger after the cutover: the sponsor account has two signers, its master key and
`GCZTVP3X...4XIDZ`, each of weight 1, with thresholds 1/1/1 (they were 0/0/0 with one signer).

## The access key was replaced the same hour

The cutover asks the owner to copy three values from CloudShell into hidden prompts on the laptop. After
the run, a screenshot taken while tidying the CloudShell tab showed the terminal as CloudShell had restored
it, with the access key's secret still on it. A value that has been in a screenshot is treated as exposed,
whoever took it. So, before anything else:

1. a second access key was made for the same IAM user (its values again only in a mode 0600 file);
2. the Worker got both new values in one `wrangler secret bulk`, so it never ran with a mismatched pair;
3. the first key was switched off, the Worker's signer stayed available on fresh probes, and the first key
   was deleted 4 minutes 38 seconds after the new one went in.

The exposed pair could only ever call `kms:Sign` on the mainnet key, which is the reason to replace it at
once: for those minutes it could have signed for the sponsor account. Nothing shows that it was used by
anyone else: its last recorded use is the Worker's own, at 21:03, and the sponsor account's next
transactions are the ones in this file. What changes in the procedure: CloudShell brings the old screen back
when the page is loaded again, so the tab is cleared with its scrollback (`clear; printf '\033[3J'`) by the
person who pasted, before anybody else looks at it (`ops/RUNBOOK_SPONSOR_KEY.md`, section 2).

## The first real signature, and the old key leaves the Worker (2026-12-22)

| UTC | Step | Proof |
|---|---|---|
| 19:09:51 | For comparison, the last transfer before the cutover: the canary's claim `2b2feef877404e33fea166278050fc73c426d459bc969b2157cbcca94c1e2bd6`, its fee bump signed by the old key | Horizon; the SDK check below |
| 21:24:12 | **The first fee bump the KMS key signed on mainnet**: the canary's deposit [`9c8ea5db...`](https://stellar.expert/explorer/public/tx/9c8ea5dbad0a618de92f11963d4636f8b9e6c8ecc3b1e56c614fc3de24f94708), ledger 66,136,650. The owner started this run by hand (one cent between the canary's two accounts, B to A) | `second-watcher` log: outcome ok, 19.6 s from funding to claim, sponsor version `4ed98ec` |
| 21:24:22 | Its claim [`55ae789b...`](https://stellar.expert/explorer/public/tx/55ae789ba879864c86ae21a6d25f41356c145f1502360cf1340f493babc99298), ledger 66,136,652 | the same |
| 21:25:24 | `ops/kms/cutover.sh mainnet --finish`: `SPONSOR_SECRET` deleted from the mainnet Worker | `wrangler secret list` names 11 secrets and no `SPONSOR_SECRET`; `/health` after it: ok, `kms`, available, not halted |
| 21:25:55 | The Worker deployed from `main` (`a93f6f7`) with its tag, version `fdd817c9` | [deploy-check.md](deploy-check.md) |

Both envelopes were read back from Horizon and checked with the SDK: each is a fee bump paid by the sponsor
account `GBLBAKFV...YZZ2`, each carries ONE outer signature, and that signature verifies with the KMS key
`GCZTVP3XMIR5JCHUSIPOXDKBNJTLABNEENYLGPIZTQNGLGPN47O4XIDZ` and not with the account's old key. For the
19:09 claim it is the other way round.

**The first transfer on the Worker without the old key: 2026-12-23, 06:17:28 UTC.** The canary's scheduled run
passed on version `fdd817c9`: deposit `06cc8eec39a2c03ae6d434d243093fb34c33ef9f6fef21e33fdf9a92f2b96150` (ledger
66,143,048) and claim `07f118c0c4df2762c234dcecdcfc4c80e89035a583a884627cbe9f9036610066` (06:17:33, ledger
66,143,049), 15.4 s from funding to claim. Read back in the same way: each has one outer signature, and it
verifies with the KMS key.

The mainnet Worker now holds no key that can sign for the sponsor account: every signature is a call to AWS
KMS. The old key is still a signer of the account at weight 1 (thresholds 1/1/1), as the way back for one
week, to 2026-12-29 (`ops/RUNBOOK_SPONSOR_KEY.md`, section 2, step 8). The owner keeps it; it is not in the
repository, and the laptop's local settings file for mainnet holds a stand-in key of another account
(read on 2026-12-22 by deriving the address). Where else the owner keeps it cannot be shown from here.
Lowering its weight after the week is a separate decision and is not part of the cutover.

## Not done yet

- **A KMS outage on mainnet has not been drilled.** The fail-closed behaviour was shown live on testnet
  ([kms-cutover-testnet.md](kms-cutover-testnet.md)) and is the same code; disabling the mainnet key for a
  drill would stop real transfers and was not done.
- **CloudTrail's `Sign` entries** for these two signatures were not read or exported for this record (they
  name the AWS account, so they could not be published as they are). The setup script's own note says the
  account's event history keeps them for 90 days; the lookup it prints is the owner's to run.
