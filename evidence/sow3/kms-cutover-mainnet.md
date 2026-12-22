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

## Not done yet

- **The first fee bump the KMS key signs on mainnet.** No real transfer has gone through since the cutover.
  The canary's next run (twice a day, [second-watcher.md](second-watcher.md)) is the first: its fee bump's
  signature is then checked against `GCZTVP3X...4XIDZ` and recorded here.
- **The hot key is still a secret of the Worker.** `ops/kms/cutover.sh mainnet --finish` removes
  `SPONSOR_SECRET` after that first signature, followed by a tagged deploy. The Worker does not sign with it:
  in KMS mode it is not read.
- **The master key stays a signer of the account**, kept offline by the owner, as the way back for one week
  after the finish step. Lowering its weight is a separate decision.
