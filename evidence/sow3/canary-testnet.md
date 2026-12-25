# The canary on testnet (SOW 3 D3)

Written by `pnpm -C apps/sponsor canary-report --network testnet --log ... --write` from the canary's own log. One cent by link between two accounts of our own, twice a day, through the public routes.

## testnet, 2026-12-17 to 2026-12-23: 13 of 14 scheduled runs passed

Read 2026-12-24 21:21 UTC from the canary's own log: 19 runs, 18 passed, 1 failed, 0 skipped (a skipped run is one a halted sponsor turned away).

The timer starts one run in each of two windows a day, 03:20 to 05:20 and 15:20 to 17:20 UTC. The log does not say who started a run, so one inside a window is taken for the timer's; one outside them was started by hand, or late after a restart. A window passes when every run in it passed.

- Days on schedule in a row (both windows passed, and no run of the day failed or was skipped): 6 (2026-12-16 to 2026-12-21).
- Days in a row with at least 2 links funded and claimed on the day, by whichever run: 6 (2026-12-16 to 2026-12-21).
- Funding to claim, over the runs that passed: median 12.1 s, longest 15 s.

Until the evening of 2026-12-24 this record knew the first measure alone. The second was added after that evening's run on mainnet had failed.

| Day (UTC) | Scheduled runs passed | Runs at other times | Failed or skipped | Links funded and claimed that day | On schedule |
|---|---|---|---|---|---|
| 2026-12-15 | 0 of 0 | 1 | 0 | 1 | no |
| 2026-12-16 | 2 of 2 | 0 | 0 | 2 | yes |
| 2026-12-17 | 2 of 2 | 0 | 0 | 2 | yes |
| 2026-12-18 | 2 of 2 | 0 | 0 | 2 | yes |
| 2026-12-19 | 2 of 2 | 0 | 0 | 2 | yes |
| 2026-12-20 | 2 of 2 | 0 | 0 | 2 | yes |
| 2026-12-21 | 2 of 2 | 0 | 0 | 2 | yes |
| 2026-12-22 | 1 of 2 | 0 | 1 | 1 | no |
| 2026-12-23 | 2 of 2 | 0 | 0 | 2 | yes |

The run of 2026-12-22 17:03 UTC failed (deposit_refused). It funded no link.

Every run in the log:

| Started (UTC) | In a window | Way | Result | Deposit | Claim | Funding to claim | Ledger to ledger | Sponsor version |
|---|---|---|---|---|---|---|---|---|
| 2026-12-15 19:42:50 | no | A->B | ok | `e04515526ed0078c6a8171692e37f9bf2d2faba1642f1b44a71aa553cd70bbab` | `2454ef75c6a943f97bd72dc222ebcd5fdeba8cc3e90ad4656bc1a94a7ff4a3b0` | 12.3 s | 5 s | 46afaf4 |
| 2026-12-16 04:10:32 | yes | B->A | ok | `bafb6ff45365ef61f4b974bad181ead8538907b75b2e3a4ce32a0ce5c2e3836f` | `9353174a0ba2141a9f415e3018bddf35ce02102b3eb24c1da04e1e86e57dcc21` | 10.7 s | 5 s | 8036bba |
| 2026-12-16 15:59:31 | yes | A->B | ok | `a212c35c44d01cca54e0ffb5c6c5630b86687a9c60cf4a65d696df8adefeeaa6` | `6ca120e28d3943550c40f7c5bcf8384a70c7a00819f174d96a8526294151c63e` | 10.7 s | 5 s | 8036bba |
| 2026-12-17 04:25:31 | yes | B->A | ok | `3855bd34467f11d517d5e881e2cf5f35551b8c08a2f4dd4dd241e16067fc96b5` | `fd952dc4efd4dabbc7199fd2214da45ac708bd0ed28ff867fdb1e7d4d5641dc0` | 12.2 s | 5 s | 8036bba |
| 2026-12-17 17:19:31 | yes | A->B | ok | `44961240c2a0c6250924ee122c67c336c7e9ec6001d5989053af46085faba370` | `86f38b6e612be39f8c9701c63c6277e0f3213821d54de094fb154d495aea20f3` | 12.6 s | 5 s | 8036bba |
| 2026-12-18 04:14:31 | yes | B->A | ok | `f66c3f77161ab7d52bb4daa54b216d6eb583081c20b17ae2b12b06057e616abc` | `864baf2223bae8402b336084d375918f5f9761eae84ba3613d90a3b7877e78e2` | 12 s | 5 s | 8036bba |
| 2026-12-18 16:32:18 | yes | A->B | ok | `4db998395c642275316b2db768eacfb9e11a289ff6b81148dbef14e2397b3cb7` | `7aa2890f88c03b2ac6584e5a1f7a21d9b9c7304db4de72d4688fb63d751dae42` | 15 s | 5 s | 8036bba |
| 2026-12-19 05:09:32 | yes | B->A | ok | `b767b9fd02e03c85dbe039e5e9391a567876f39f9470461bf777fb42f534ccb1` | `2278efe6c98e661f40a3130b98b645bddf84d3a5c5a69c6f64d5b13e45ff610e` | 12 s | 5 s | 0ea5978 |
| 2026-12-19 17:05:32 | yes | A->B | ok | `2c249e85f32473f51f37ce879ecc4f76727011f528677a6f1cc4c66007f9b942` | `a5fe4c3d5d28dbdf6ddb4ad610bd4b1ba86a4d78b422ef871e3419e6e813d75a` | 11.2 s | 5 s | 0ea5978 |
| 2026-12-20 05:07:40 | yes | B->A | ok | `7830e9311b2e97f5b1f11899b9d559d17a09320a71ed152aa6bc7c5ed8e743f7` | `5ff099010c98290bc258f35910dd99eedf9ced47d924503a7d82c028be257bf5` | 9.3 s | 5 s | bad969d |
| 2026-12-20 15:50:32 | yes | A->B | ok | `76aea9606248fc0e0a299fe3fa86f17bdff2de657c2dda3f8cee68f92fa35242` | `700960c948ffa14633ae15ccaa02d2e8189df51875d505adb6fedcb877809d14` | 12.7 s | 5 s | bad969d |
| 2026-12-21 04:16:32 | yes | B->A | ok | `9cd90fe4cd9ba72b595068d6acc9bae126d48cd42c733b8eabd1cd5f347da2d4` | `5a4ec37c19b92350801512df7ae4595f58e5e658449d325751f3c6e3ed74d82a` | 12.6 s | 5 s | bad969d |
| 2026-12-21 16:01:32 | yes | A->B | ok | `8c8cf94b9d704851dab7e73ecba42b3fa84ba229add85954798db98048f5bb88` | `a744c626da50b3e7e14a64cac6c36ee5eb1b6af5ba8155f49101a188934eef0c` | 13.1 s | 5 s | bad969d |
| 2026-12-22 04:07:20 | yes | B->A | ok | `104bcffa486325379f00e3419d07ecb6a232708ced5bde9521a9a35bb9ddf01d` | `8a50273c4c9faca36cb3905ac3cbefe2bc553ac74460fe7d41f92091f9be987c` | 12.7 s | 5 s | bad969d |
| 2026-12-22 17:03:31 | yes | A->B | failed (deposit_refused) | n/a | n/a | n/a | n/a | bad969d |
| 2026-12-23 03:50:57 | yes | A->B | ok | `7a3e15a22ac76a653ea146a72dd6f8b504835a314788addc12acc586d4b5ece3` | `cbb3758abe6b62899fb6306e2676a5abe3b2abf649dd9816a4ce094519fda045` | 14.1 s | 5 s | fb4169e5 |
| 2026-12-23 17:04:32 | yes | B->A | ok | `71e6609379f8b9afb2a615a1aa71f50d7d432d8ae985d369944f9bce95eafd9e` | `d58dd0ad9972f6550abc97ec561866fe9cfd59e1330d3d1a655e4ed79559d018` | 10.9 s | 5 s | fb4169e5 |
| 2026-12-24 04:29:32 | yes | A->B | ok | `7b4f976c5ebe9a3df75daf09b62848c0f8aa3b0a300265539354b69f61ca7067` | `c8f9312d80edc1b0a28ef0f752f4481416f27cc189e77dd107d628e26c6c998d` | 10.6 s | 5 s | fb4169e5 |
| 2026-12-24 16:36:33 | yes | B->A | ok | `b366c6cf4a0e402a520ed23ea4675cf454f4b8f2917b52eb40f57bac793d5ae5` | `251464b49082f26e58d6fe6234bfc0aa07abf957cf6e412ab7e0555c3fdd920c` | 9.2 s | 5 s | fb4169e5 |
