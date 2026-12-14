# Which commit an earlier hash became

On 2026-12-14 at 14:19 UTC the 26 commits of pull request #72 were cut into 224 smaller ones with one
subject each. **No file changed:** for every earlier commit there is a new one with exactly the same
tree, the last one in its row below.

Things written down before that moment cannot be rewritten and name the earlier commits: the CI runs on
GitHub, the tag a Worker version carries on `/health`, and the raw outputs in `security/tool-outputs/`.
The documents name the new ones everywhere else.

The earlier commits stay readable under a ref of their own, and the claim can be checked:

```bash
git fetch origin refs/archive/sow3-engineering-2026-12-14
git rev-parse a1e0a6d^{tree} 9476cda^{tree}   # prints the same tree twice
```

| Earlier | Its subject, shortened | Now, first to last | Commits |
|---|---|---|---|
| `6735f11` | the tagged contract release workflow, the wasm pins, CI's rebuild of the pin | `eea47e9` to `a6ba5d8` | 2 |
| `c7438ef` | 0.3.0 pinned to the public runner's hash | `27215e0` | 1 |
| `2a5e0ba` | LumenDrop 0.4.0: returns, limits, a 14-day window | `0cfb22c` to `0dee5f1` | 6 |
| `e225f17` | the return sweep, governance tooling, Base, the keeper, failover, `/safety`, the review package | `005a84e` to `1a21716` | 104 |
| `fa31f24` | `/safety/data.json` | `dbd8585` to `8706919` | 2 |
| `e8c7197` | the test for the last surviving mutant, the runs repeated | `b91c904` to `c51ca80` | 5 |
| `186a9fc` | the changelog of SOW 3 | `b4adb17` to `5043819` | 2 |
| `bb9c132` | a visitor who leaves no longer stops the Worker | `58850ad` to `6b4cd48` | 7 |
| `56b028f` | the extension's test harness waits by the clock | `13f6c52` | 1 |
| `ff33f07` | the incident on record, the fuzzer's and the scanner's first runs on 0.4.0 | `b247fea` to `ac667a8` | 3 |
| `939c1b5` | ten open rows of the remediation log | `ef39550` to `4049e3c` | 13 |
| `5625a8a` | a backup code opens once, a return is paid for once | `0855ba1` to `e472cc7` | 6 |
| `7356845` | `watchdog-preflight`, mainnet's settings announce 0.3.0 | `c51ce38` to `400525c` | 2 |
| `f9d758e` | the documents after the redeploy of 14 December | `33d70fe` to `8cb53fa` | 4 |
| `45b86d1` | a return that lands late keeps its transaction | `f480fee` to `151c09b` | 5 |
| `ce17f59` | what the screens say about an unclaimed link on 0.4.0 | `8430d7d` to `612cc29` | 11 |
| `41afb50` | the Base mint's sweep names its live signer | `a87fd15` to `7d3c1ec` | 4 |
| `50af441` | a test that raced the clock | `95801c2` | 1 |
| `1bf2ac8` | further endpoints behind Base's own | `9f898df` to `a00143a` | 5 |
| `3d35cac` | the operator tools take their store from `--store` | `47c39a7` | 1 |
| `3d0d4bb` | a batch Base half refuses goes to the next endpoint | `ad559cd` to `be31f84` | 2 |
| `a1e0a6d` | what a request started is finished after its visitor leaves | `4167f2d` to `9476cda` | 3 |
| `6b1e275` | claimed money is always shown, and the money screens | `40e8583` to `cd70ba7` | 16 |
| `9a7f566` | the watchdog reads every ledger, refusals say what was wrong | `ab58e3d` to `2ba0154` | 7 |
| `b6ddf52` | the nightly browser run and the weekly contract run | `1b95cad` to `8870ef8` | 5 |
| `3d2a305` | the rehearsal, the live Base mint, the log after the week's pass | `fe91e39` to `1c45d95` | 6 |

## The last commits got new dates

At 14:52 UTC the 25 commits after `1c45d95` were written again, because GitHub lists a pull request by date
and showed some of them before the first ones. Their files are the same, except where a document names one
of them. Two of the earlier names stand next to a Worker version or a CI run:

| Earlier | Now | Where it stands |
|---|---|---|
| `de0264e` | `14c3016` | the tag of testnet version `f088cd20` |
| `a043667` | `48cbb3c` | CI run 49310424834 |

They stay readable under `refs/archive/sow3-engineering-2026-12-14-evening`.
