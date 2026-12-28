# The code the mainnet escrow runs, and its build attestation

SOW 3. Recorded 2026-12-20, 18:04 to 18:14 UTC. Every step was a read: nothing was signed or sent.
The result below and sections 1 to 5 are about 0.3.0, the code mainnet ran that day. It runs 0.4.0 since
2026-12-27: section 8 has the same check for it.

This record answers one question about the mainnet escrow
`CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4`. Is the wasm it executes the public
release build, and does a public, verifiable build attestation cover exactly those bytes?

## Result

- **The code on the ledger is the 0.3.0 release.** Read from mainnet at ledger 66,099,733, the code is
  23,108 bytes with sha256 `a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366`. That is
  the 0.3.0 line of `contracts/lumen-drop/release-pins.txt`, and the digest GitHub reports for the
  release file `lumen_drop-0.3.0.wasm`.
- **GitHub holds one attestation for that digest.** It is #81183472 at
  <https://github.com/getlumenia/lumenia/attestations/81183472>, signed through Sigstore by
  `.github/workflows/contract-release.yml`:
  - at `refs/tags/lumen-drop-v0.3.0`, commit `27215e084aaf92df905f25781173f279bd910a0a`;
  - on a GitHub-hosted runner, with the repository public at signing;
  - logged in Rekor at index 4404934769, 2026-12-14 18:59:39 UTC.
- **`gh attestation verify` passed on the bytes fetched from the ledger.** It passed once with the
  default policy, and once more with the signing workflow, the tag, the commit and a GitHub-hosted
  runner all enforced. The repository's own checker agrees.
- **The wasm does not say where it was built, so the explorers cannot find the attestation.** 0.3.0
  carries no `source_repo` in its meta: LumenDrop writes it from 0.4.0 on. A verifier that starts
  from the wasm, as SEP-55 does, has no repository to ask. Two results follow:
  - Stellar Lab marks the contract "Unverified Build" and "Build Info Not Available".
  - StellarExpert shows the hash with no verification mark.

  The attestation is found once the repository is named from outside, which is what
  `gh attestation verify --repo getlumenia/lumenia` and the repository's checker do.

## 1. The code, read from the ledger

| | |
|---|---|
| contract | `CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4`, mainnet |
| read with | stellar-cli 30.0.1 (`f2a7b74175c34585f3b30a1abf42a2d41cbcc390`), `stellar contract fetch`, RPC `https://mainnet.sorobanrpc.com` |
| when | 2026-12-20 18:04:16 to 18:04:17 UTC |
| size | 23,108 bytes |
| sha256 | `a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366` |
| release pin | `release-pins.txt`: `0.3.0 a51afdd3...981366`, the same hash |
| release file | `lumen_drop-0.3.0.wasm` of [`lumen-drop-v0.3.0`](https://github.com/getlumenia/lumenia/releases/tag/lumen-drop-v0.3.0): GitHub reports digest `sha256:a51afdd3...981366`, 23,108 bytes, published 2026-12-14 18:59:42 UTC |

```
stellar contract fetch --id CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4 \
  --rpc-url https://mainnet.sorobanrpc.com \
  --network-passphrase "Public Global Stellar Network ; September 2015" --out-file live.wasm
shasum -a 256 live.wasm
a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366  live.wasm
```

A second read through the RPC's `getLedgerEntries`, independent of the CLI, ran at ledger 66,099,733
(18:07:27 UTC):

- The instance executes wasm `a51afdd3...981366`. Its entry was last written at ledger 66,086,596,
  which closed 2026-12-19 23:52:30 UTC. That write is the 0.4.0 proposal, which stores the pending
  upgrade in the instance. The entry lives until ledger 67,352,276.
- The code entry is 23,108 bytes and hashes to `a51afdd3...981366`. It was written at ledger
  66,086,508, the upload, which closed 2026-12-19 23:45:10 UTC. It lives until ledger 68,160,107.

The install itself is transaction `26cb72faa28592e071570427a4629624f16d0c97c010098b27fd955a53f705d4`:
ledger 66,086,557, 2026-12-19 23:49:15 UTC, successful, two signatures (Horizon). StellarExpert shows
it as `upgrade(pRr907MRGlWXux/LKqI0O4gNwNqzzs8oYn36KJCYE2Y=, GBHB...BUK2)`, and that base64 argument
decodes to `a51afdd3...981366`. The next row is
`propose_upgrade(8J6fFCWCUHMqrZyCvgwHiS5fv/ZtMly0YaD0IbvwXcw=, ...)` at 23:52:30 UTC. Its argument
decodes to `f09e9f14...`, the 0.4.0 pin.

## 2. What the wasm says about itself

`stellar contract info meta --wasm live.wasm --output json`, verbatim:

```
[{"sc_meta_v0":{"key":"binver","val":"0.3.0"}},{"sc_meta_v0":{"key":"rsver","val":"1.96.0"}},{"sc_meta_v0":{"key":"rssdkver","val":"26.1.1#8ac18efb681a1c0b4b85a38c5a380300344e3f39"}},{"sc_meta_v0":{"key":"rssdk_spec_shaking","val":"2"}},{"sc_meta_v0":{"key":"cliver","val":"30.0.1#f2a7b74175c34585f3b30a1abf42a2d41cbcc390"}}]
```

The custom sections, as `customSections` and `contractMeta` in `apps/sponsor/src/lib/build-attestation.ts` read them:

| section | bytes | content |
|---|---|---|
| `contractmetav0` | 160 | binver 0.3.0, rsver 1.96.0, rssdkver 26.1.1#8ac18efb..., rssdk_spec_shaking 2 |
| `contractenvmetav0` | 12 | the interface version (protocol 26, as Lab shows it) |
| `contractmetav0` | 68 | cliver 30.0.1#f2a7b741... |
| `contractspecv0` | 9,144 | the contract's interface |

**The meta has no `source_repo` entry and no commit of the LumenDrop source.** The two commits it
does carry belong to the Soroban SDK (`8ac18efb...`) and to stellar-cli (`f2a7b741...`). So for
0.3.0 the source commit comes from the attestation, not from the wasm. Two other records name the
same commit:

- The tag: `lumen-drop-v0.3.0` is the annotated tag object `cde8c3524e87377d48737bc6f3e9fb0de7ac6dfa`,
  which points to commit `27215e084aaf92df905f25781173f279bd910a0a` (GitHub API, 2026-12-20).
- `release-pins.txt` records `source 0.3.0 27215e08...`.

## 3. The attestation

**The attestation's page: <https://github.com/getlumenia/lumenia/attestations/81183472>.** Its
Rekor entry: <https://search.sigstore.dev?logIndex=4404934769>.

GitHub's API looks attestations up by digest:
`GET /repos/getlumenia/lumenia/attestations/sha256:a51afdd3...981366` returns one attestation
(repository id 1272590182). The API's bundle URL is a signed link that expires within the hour, so it
is not copied here. Its path names the attestation as 81183472, the same number the release run printed
(below).

`gh attestation verify` (gh 2.96.0) ran at 18:04:55 UTC and exited 0. Its output is below, with two
changes: the scratch path is shortened to `live.wasm`, and the check mark gh prints before
"Verification succeeded!" is left out.

```
gh attestation verify live.wasm --repo getlumenia/lumenia

Loaded digest sha256:a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366 for file://live.wasm
Loaded 1 attestation from GitHub API

The following policy criteria will be enforced:
- Predicate type must match:................ https://slsa.dev/provenance/v1
- Source Repository Owner URI must match:... https://github.com/getlumenia
- Source Repository URI must match:......... https://github.com/getlumenia/lumenia
- Subject Alternative Name must match regex: (?i)^https://github.com/getlumenia/lumenia/
- OIDC Issuer must match:................... https://token.actions.githubusercontent.com

Verification succeeded!

The following 1 attestation matched the policy criteria

- Attestation #1
  - Build repo:..... getlumenia/lumenia
  - Build workflow:. .github/workflows/contract-release.yml@refs/tags/lumen-drop-v0.3.0
  - Signer repo:.... getlumenia/lumenia
  - Signer workflow: .github/workflows/contract-release.yml@refs/tags/lumen-drop-v0.3.0
```

A stricter run at 18:05:06 UTC also exited 0. It pins the signing workflow, the tag, the commit and
a GitHub-hosted runner. The same two changes apply to its output:

```
gh attestation verify live.wasm --repo getlumenia/lumenia \
  --signer-workflow getlumenia/lumenia/.github/workflows/contract-release.yml \
  --source-ref refs/tags/lumen-drop-v0.3.0 \
  --source-digest 27215e084aaf92df905f25781173f279bd910a0a \
  --deny-self-hosted-runners

Loaded digest sha256:a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366 for file://live.wasm
Loaded 1 attestation from GitHub API

The following policy criteria will be enforced:
- Predicate type must match:..................... https://slsa.dev/provenance/v1
- Source Repository Owner URI must match:........ https://github.com/getlumenia
- Source Repository URI must match:.............. https://github.com/getlumenia/lumenia
- Source repo digest digest must match:.......... 27215e084aaf92df905f25781173f279bd910a0a
- Source repo ref must match:.................... refs/tags/lumen-drop-v0.3.0
- Subject Alternative Name must match regex:..... ^https://github.com/getlumenia/lumenia/.github/workflows/contract-release.yml
- OIDC Issuer must match:........................ https://token.actions.githubusercontent.com
- Action workflow Runner Environment must match : github-hosted

Verification succeeded!

The following 1 attestation matched the policy criteria

- Attestation #1
  - Build repo:..... getlumenia/lumenia
  - Build workflow:. .github/workflows/contract-release.yml@refs/tags/lumen-drop-v0.3.0
  - Signer repo:.... getlumenia/lumenia
  - Signer workflow: .github/workflows/contract-release.yml@refs/tags/lumen-drop-v0.3.0
```

The fields that matter, from the same verification with `--format json`:

| field | value |
|---|---|
| statement | in-toto Statement v1, predicate `https://slsa.dev/provenance/v1`, build type `https://actions.github.io/buildtypes/workflow/v1` |
| subject | `lumen_drop-0.3.0.wasm`, sha256 `a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366` |
| signer (certificate identity) | `https://github.com/getlumenia/lumenia/.github/workflows/contract-release.yml@refs/tags/lumen-drop-v0.3.0`, OIDC issuer `https://token.actions.githubusercontent.com`, certificate from `CN=sigstore-intermediate,O=sigstore.dev` |
| workflow | "Contract release", `.github/workflows/contract-release.yml`, run on a `push` of `refs/tags/lumen-drop-v0.3.0` |
| commit | `27215e084aaf92df905f25781173f279bd910a0a`: the workflow SHA, the source digest, the build signer digest, and the resolved dependency `git+https://github.com/getlumenia/lumenia@refs/tags/lumen-drop-v0.3.0` all name it |
| runner | `github-hosted` |
| repository at signing | `public` (repository id 1272590182, owner id 306594667) |
| run | <https://github.com/getlumenia/lumenia/actions/runs/49366643393/attempts/1> |
| transparency log | Rekor `https://rekor.sigstore.dev`, log index 4404934769, entry kind dsse 0.0.1, integrated 2026-12-14 18:59:39 UTC |
| bundle | `application/vnd.dev.sigstore.bundle.v0.3+json` |

### The release run

`gh run view 49366643393 --repo getlumenia/lumenia` reports:

- workflow "Contract release", run by the push of `lumen-drop-v0.3.0` at `27215e08...`;
- conclusion success, 2026-12-14 18:58:06 to 18:59:45 UTC;
- on GitHub's `ubuntu-24.04` image.

Its log, verbatim (UTC, colour codes removed):

```
2026-12-14T18:59:37.3650652Z built lumen_drop-0.3.0.wasm: a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366 (23108 bytes)
2026-12-14T18:59:37.3784250Z reproduced the pin for 0.3.0: a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366
2026-12-14T18:59:40.0136584Z Attestation created for lumen_drop-0.3.0.wasm@sha256:a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366
2026-12-14T18:59:40.0152338Z Attestation signature uploaded to Rekor transparency log
2026-12-14T18:59:40.0152715Z https://search.sigstore.dev?logIndex=4404934769
2026-12-14T18:59:40.0153332Z https://github.com/getlumenia/lumenia/attestations/81183472
```

## 4. The repository's own checker

The command is `pnpm --filter @lumenia/sponsor build-attestation --network mainnet --contract
CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4 --require`. It ran as `tsx
src/cli/build-attestation.ts` with the same arguments from `apps/sponsor`, without a GitHub token, at
18:07:06 UTC, and exited 0. Output, verbatim:

```
mainnet escrow CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4
  running wasm  a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366 (23108 bytes)
  meta          binver 0.3.0, cliver 30.0.1#f2a7b74175c34585f3b30a1abf42a2d41cbcc390, rsver 1.96.0
  source_repo   none in the wasm (looked up by hash in getlumenia/lumenia)
  release pin   LumenDrop 0.3.0 (release-pins.txt)
  attestation   built by .github/workflows/contract-release.yml at refs/tags/lumen-drop-v0.3.0
                commit 27215e084aaf92df905f25781173f279bd910a0a (https://github.com/getlumenia/lumenia/commit/27215e084aaf92df905f25781173f279bd910a0a)
                run https://github.com/getlumenia/lumenia/actions/runs/49366643393/attempts/1
  signature     not checked here: gh attestation verify <the wasm> --repo getlumenia/lumenia
```

The checker works in three steps:

- It reads the instance and the code from mainnet RPC itself and hashes the code again.
- It checks the attestation's claims, SEP-55 steps 5 to 9: the subject, the repository and the commit.
- It leaves the signature to `gh attestation verify`, which passed above.

## 5. The three pages

Each page was captured with a headless Chromium (Playwright), signed in nowhere. A screenshot was
written only once the page showed the hash.

| page | captured (UTC) | tries | file | what it shows |
|---|---|---|---|---|
| GitHub, [attestation #81183472](https://github.com/getlumenia/lumenia/attestations/81183472) | 18:09:01 | 1 | [attestation-mainnet-github.png](attestation-mainnet-github.png), full page | see below |
| [StellarExpert, the contract](https://stellar.expert/explorer/public/contract/CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4) | 18:09:22 | 1 | [attestation-mainnet-stellarexpert.png](attestation-mainnet-stellarexpert.png), the top 945 px of the full page | see below |
| Stellar Lab, Smart contracts, Contract explorer, Mainnet | 18:12:53 | 2 | [attestation-mainnet-lab.png](attestation-mainnet-lab.png), the top 800 px | see below |

The GitHub page, seen signed out, shows:

- the predicate `https://slsa.dev/provenance/v1` and the number #81183472;
- Created Mon, 14 Dec 2026 18:59:39 GMT, and the commit `27215e08...`;
- the run 49366643393 attempt 1, and the workflow file `contract-release.yml@refs/tags/lumen-drop-v0.3.0`;
- the certificate summary: the tag and the commit, `github-hosted`, and `public`;
- under Subjects, `lumen_drop-0.3.0.wasm` with `sha256:a51afdd3...981366`.

The StellarExpert page:

- **Summary:** WASM contract; Hash `a51afdd3...90981366` (the page shortens it); Created 2026-07-26
  11:30:05 UTC; Versions 2; 15 storage entries; a balance of 1.5 USDC.
- **History:** `upgrade` at 2026-12-19 23:49:15 UTC and `propose_upgrade` at 23:52:30 UTC.
- **No source-verification mark:** the page's text has no "verified", "source" or "GitHub".
- The page loaded with HTTP 200, and none of its requests was refused (no 402).

The Lab page, on the Build info tab:

- Network Mainnet; Created Sun, Jul 26, 2026, 11:30:05 UTC; Creator `GDPK...JWWO`.
- Wasm hash `a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366` in full.
- Source code: Unavailable; 15 storage entries.
- The badge "Unverified Build".
- The Build info tab: "Build Info Not Available. This contract has no contract build verification
  configured, therefore its Build Info is not available."

How Lab went:

- **Try 1 (18:10:35 UTC) produced no screenshot.** Lab read the network from the URL. A mainnet RPC
  URL it had not used before waits for a "Review Network Settings" dialog to be accepted, so the RPC
  URL stayed empty and "Load contract" stayed disabled.
- **Try 2 (18:12:36 UTC) loaded the contract.** It accepted that dialog, which showed RPC
  `https://mainnet.sorobanrpc.com`, Horizon `https://horizon.stellar.org` and the public passphrase.
  Lab's own requests were answered 200: mainnet RPC, Horizon `/health`, and
  `api.stellar.expert/explorer/public/contract/CAC5...` twice.
- **The "Contract & Env meta" tab shows only part of the meta.** It lists one `contractmetav0`
  entry, `cliver`: the wasm has two `contractmetav0` sections (section 2), and Lab shows the second. A
  screenshot of it would suggest the other four entries are missing, so it is not kept.
- **The "Source code" tab was not opened.** The script's click landed on the "Source code" label of
  the info panel above it, and both tries were used. The info panel's "Source code: Unavailable" is
  Lab's answer.

## 6. Why the explorers show no verification for 0.3.0

SEP-55 starts from the wasm. A verifier reads `source_repo` from `contractmetav0`, then asks that
repository on GitHub for an attestation of the hash. 0.3.0 names no repository, so a verifier that
follows only the wasm has nobody to ask, and neither explorer shows a verification. The attestation
exists and verifies (section 3). It is found when the repository is named from outside.

0.4.0 carries the name. Its code is already on the mainnet ledger, because it was uploaded for the
proposal. The repository's checker read it there at 18:14:07 UTC (`--wasm-hash f09e9f14...`):

- 34,602 bytes, `source_repo github:getlumenia/lumenia`, release pin LumenDrop 0.4.0;
- the attestation's page: <https://github.com/getlumenia/lumenia/attestations/81184545>;
- attested by `contract-release.yml` at `refs/tags/lumen-drop-v0.4.0`;
- commit `2e3a8e8a6f06a06220c3c3407795908bfba9707d`, run 49367060377.

0.4.0 was installed on 2026-12-27 at 18:26:33 UTC. Read for the mainnet escrow on 2026-12-27:
Stellar Lab says "Verified Build" and StellarExpert says nothing for or against.

**What they show for this file was read on testnet on 2026-12-23, 00:29 UTC.** The escrow of the install
rehearsal, `CCN5IJ4JOQAERO65J7MQ6YDBHGUH7LCHX2FDVSWPTEHKILDU6OWBAAIM`
([install-night-rehearsal.md](install-night-rehearsal.md)), runs the released 0.4.0, byte for byte:

- **Stellar Lab** shows the badge "Verified Build" and says: "This contract's deployed Wasm matches a GitHub
  Actions build attestation from the source repository the contract declares, as described in SEP-55. It
  confirms build provenance, not source code correctness or safety." Its Source code line links to
  getlumenia/lumenia, and its Build info tab names the commit `2e3a8e8a6f06a06220c3c3407795908bfba9707d`,
  run 49367060377 and `.github/workflows/contract-release.yml`
  ([attestation-testnet-lab.png](attestation-testnet-lab.png)). The second badge, "Unverified Source Code",
  is no result: Lab puts it next to every "Verified Build" (`ContractInfo.tsx` in stellar/laboratory, read
  the same day), because it checks where a build came from and not the source code.
- **StellarExpert** shows the hash, both versions and the four calls, and no mark for or against.

Lab asks GitHub from the reader's browser, without a login. GitHub answers sixty such questions an hour for
one address and refuses the next, and then Lab says "Unverified Build" for any contract: a reader who sees
that should try again an hour later.

## 7. What did not work, or differs from the brief

1. **The brief said the wasm carries `source_repo` and the commit in its meta. 0.3.0 does not**
   (section 2). The commit comes from the attestation and the tag.
2. **Neither explorer showed a verification mark for 0.3.0, the code that ran that day** (sections 5 and 6).
   This record rests on gh's Sigstore verification and on GitHub's attestation page, not on the
   explorers.
3. **`gh attestation verify` printed nothing with its output sent to a file** (exit 0): it writes its
   summary only to a terminal. It was run again with `GH_FORCE_TTY` and colour off, which is the
   output quoted above.
4. **Lab took two tries, and two of its views are missing.** Try 1 produced no screenshot, the Source
   code tab was not captured, and the meta tab shows only part of the meta (section 5).
5. **The API's bundle URL is not recorded.** It is a signed link that expires within the hour.

## 8. The same for 0.4.0, once mainnet ran it

Read on 2026-12-27, 18:36:01 to 18:36:09 UTC, from the escrow `CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4`. Every step was a read.

- **The code on the ledger is the released 0.4.0:** 34,602 bytes, sha256
  `f09e9f14258250732aad9c82be0c07892e5fbff66d325cb461a0f421bbf05dcc`, the 0.4.0 line of `contracts/lumen-drop/release-pins.txt`. It was fetched
  with `stellar contract fetch` from `https://mainnet.sorobanrpc.com`.
- **GitHub's attestation for these bytes is [#81184545](https://github.com/getlumenia/lumenia/attestations/81184545),** and
  `gh attestation verify` passed on them at 18:36:02 UTC with the workflow, the tag, the commit and a GitHub-hosted runner
  all enforced. The scratch path is shortened to `live.wasm`, and gh's check mark is left out:

```
gh attestation verify live.wasm --repo getlumenia/lumenia \
  --signer-workflow getlumenia/lumenia/.github/workflows/contract-release.yml \
  --source-ref refs/tags/lumen-drop-v0.4.0 \
  --source-digest 2e3a8e8a6f06a06220c3c3407795908bfba9707d \
  --deny-self-hosted-runners

Loaded digest sha256:f09e9f14258250732aad9c82be0c07892e5fbff66d325cb461a0f421bbf05dcc for file://live.wasm
Loaded 1 attestation from GitHub API

The following policy criteria will be enforced:
- Predicate type must match:..................... https://slsa.dev/provenance/v1
- Source Repository Owner URI must match:........ https://github.com/getlumenia
- Source Repository URI must match:.............. https://github.com/getlumenia/lumenia
- Source repo digest digest must match:.......... 2e3a8e8a6f06a06220c3c3407795908bfba9707d
- Source repo ref must match:.................... refs/tags/lumen-drop-v0.4.0
- Subject Alternative Name must match regex:..... ^https://github.com/getlumenia/lumenia/.github/workflows/contract-release.yml
- OIDC Issuer must match:........................ https://token.actions.githubusercontent.com
- Action workflow Runner Environment must match : github-hosted

Verification succeeded!

The following 1 attestation matched the policy criteria

- Attestation #1
  - Build repo:..... getlumenia/lumenia
  - Build workflow:. .github/workflows/contract-release.yml@refs/tags/lumen-drop-v0.4.0
  - Signer repo:.... getlumenia/lumenia
  - Signer workflow: .github/workflows/contract-release.yml@refs/tags/lumen-drop-v0.4.0
```

The repository's own checker (section 4), run at 18:36:07 UTC with `--require`, exited 0:

```
mainnet escrow CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4
  running wasm  f09e9f14258250732aad9c82be0c07892e5fbff66d325cb461a0f421bbf05dcc (34602 bytes)
  meta          binver 0.4.0, cliver 30.0.1#f2a7b74175c34585f3b30a1abf42a2d41cbcc390, rsver 1.96.0
  source_repo   github:getlumenia/lumenia
  release pin   LumenDrop 0.4.0 (release-pins.txt)
  attestation   built by .github/workflows/contract-release.yml at refs/tags/lumen-drop-v0.4.0
                commit 2e3a8e8a6f06a06220c3c3407795908bfba9707d (https://github.com/getlumenia/lumenia/commit/2e3a8e8a6f06a06220c3c3407795908bfba9707d)
                run https://github.com/getlumenia/lumenia/actions/runs/49367060377/attempts/1
  signature     not checked here: gh attestation verify <the wasm> --repo getlumenia/lumenia
```

**What the explorers show for the mainnet escrow, read in a browser the same evening (18:35 to 18:36 UTC):**

- **Stellar Lab:** the badge "Verified Build", with the sentence quoted in section 6, the hash above and a Source code line that
  links to getlumenia/lumenia ([attestation-mainnet-lab-0.4.0.png](attestation-mainnet-lab-0.4.0.png)). "Unverified Source Code" next to it is
  no result, as section 6 explains.
- **StellarExpert:** the hash, three versions, and no mark for or against.

## Repeat it

```
stellar contract fetch --id CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4 \
  --rpc-url https://mainnet.sorobanrpc.com \
  --network-passphrase "Public Global Stellar Network ; September 2015" --out-file live.wasm
shasum -a 256 live.wasm
stellar contract info meta --wasm live.wasm
gh attestation verify live.wasm --repo getlumenia/lumenia \
  --signer-workflow getlumenia/lumenia/.github/workflows/contract-release.yml \
  --source-ref refs/tags/lumen-drop-v0.4.0 \
  --source-digest 2e3a8e8a6f06a06220c3c3407795908bfba9707d --deny-self-hosted-runners
pnpm --filter @lumenia/sponsor build-attestation --network mainnet --require
```
