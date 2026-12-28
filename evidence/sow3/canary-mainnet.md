# The canary on mainnet (SOW 3 D3)

Written by `pnpm -C apps/sponsor canary-report --network mainnet --log ... --write` from the canary's own log. One cent by link between two accounts of our own, twice a day, through the public routes.

## mainnet, 2026-12-20 to 2026-12-26: 13 of 14 scheduled runs passed

Read 2026-12-27 18:59 UTC from the canary's own log: 18 runs, 17 passed, 1 failed, 0 skipped (a skipped run is one a halted sponsor turned away).

The timer starts one run in each of two windows a day, 05:40 to 07:40 and 17:40 to 19:40 UTC. The log does not say who started a run, so one inside a window is taken for the timer's; one outside them was started by hand, or late after a restart. A window passes when every run in it passed.

- Days on schedule in a row (both windows passed, and no run of the day failed or was skipped): 4 (2026-12-20 to 2026-12-23).
- Days in a row with at least 2 links funded and claimed on the day, by whichever run: 4 (2026-12-20 to 2026-12-23).
- Funding to claim, over the runs that passed: median 15.4 s, longest 25.4 s.

Until the evening of 2026-12-24 this record knew the first measure alone. The second was added after that evening's run on mainnet had failed.

| Day (UTC) | Scheduled runs passed | Runs at other times | Failed or skipped | Links funded and claimed that day | On schedule |
|---|---|---|---|---|---|
| 2026-12-20 | 2 of 2 | 1 | 0 | 3 | yes |
| 2026-12-21 | 2 of 2 | 0 | 0 | 2 | yes |
| 2026-12-22 | 2 of 2 | 1 | 0 | 3 | yes |
| 2026-12-23 | 2 of 2 | 0 | 0 | 2 | yes |
| 2026-12-24 | 1 of 2 | 0 | 1 | 1 | no |
| 2026-12-25 | 2 of 2 | 0 | 0 | 2 | yes |
| 2026-12-26 | 2 of 2 | 0 | 0 | 2 | yes |

The run of 2026-12-24 18:51 UTC failed (claim_refused). It had funded its link (`a1c0d2028d01001d88e03e1879fa57190142f7920ec07bf250fa2ae34ab01b6e`). That link was claimed 11 h 15 min later (`fa25c78a0638279860f6f4d1980538a55998dda19fabdb7cf4b2139cbd1fd761`) by the run of 2026-12-25 06:07 UTC.

Every run in the log:

| Started (UTC) | In a window | Way | Result | Deposit | Claim | Funding to claim | Ledger to ledger | Sponsor version |
|---|---|---|---|---|---|---|---|---|
| 2026-12-20 02:50:47 | no | A->B | ok | `23522a8c6dd2773ab3e72b8a63b6f28364b38ba0ab0a426ebfd31f78365f366a` | `f9bbd78bd3c20b9c22f6a1edc7688a42bf812dc3af8fe035cd0a837eeff16438` | 11 s | 5 s | 329e6cb |
| 2026-12-20 07:39:33 | yes | B->A | ok | `b93937a2f7703818d6558fca0ba650dedfed71cca4b3d9c839815d4466169d16` | `4c629200b10857547561f47aec50a1a51648baf8a2b9bb78f199e5caf5cbf1b3` | 11.3 s | 5 s | 329e6cb |
| 2026-12-20 19:11:12 | yes | A->B | ok | `3932f891bdd95d10b07fd4edfbb2fd40259de9cef635811a55bd7da5ec689c01` | `9b3ad611365ef0af9433bcc18584d4bb795412a70eadf2964536822622819c13` | 12.7 s | 5 s | 329e6cb |
| 2026-12-21 07:22:18 | yes | B->A | ok | `5f50c56ca8ec86b6aa2c59f2ad9567fcddfb4fcfbd6b1f7ccb509bdaa59ccf76` | `a027adb9d53df00b1f072efd7ddc4effd8531f930ab8b8cdafa4d89dc2eca819` | 11.2 s | 5 s | e38d22c |
| 2026-12-21 18:45:32 | yes | A->B | ok | `b838442ba00862a3782933fe280364bb25c64b5068aa2297680d344c5906afaa` | `4e348187c6c533fedc64e5925fadf67ee9660bc541b798e7f9d4c238b7a30fb0` | 21.3 s | 10 s | e38d22c |
| 2026-12-22 07:37:20 | yes | B->A | ok | `f83181eda9156282b6b54e19f276a42968c4b7431204578729cf087306893387` | `d83b1ee17fbc71699c642788c96ec450e89a24a338aec8090fd5d140803f1a7b` | 12.9 s | 5 s | e38d22c |
| 2026-12-22 19:09:32 | yes | A->B | ok | `e4fd151669172d464ab2d74e35532bc8dd789cc5e384624bff70faa6c0454d37` | `2b2feef877404e33fea166278050fc73c426d459bc969b2157cbcca94c1e2bd6` | 20.8 s | 10 s | e38d22c |
| 2026-12-22 21:24:03 | no | B->A | ok | `9c8ea5dbad0a618de92f11963d4636f8b9e6c8ecc3b1e56c614fc3de24f94708` | `55ae789ba879864c86ae21a6d25f41356c145f1502360cf1340f493babc99298` | 19.6 s | 10 s | 4ed98ec |
| 2026-12-23 06:17:18 | yes | A->B | ok | `06cc8eec39a2c03ae6d434d243093fb34c33ef9f6fef21e33fdf9a92f2b96150` | `07f118c0c4df2762c234dcecdcfc4c80e89035a583a884627cbe9f9036610066` | 15.4 s | 5 s | a93f6f7 |
| 2026-12-23 19:27:19 | yes | B->A | ok | `ee565178d72fd28f3321cea8db8e533eefff7ee653584335cdb745c4b24973a1` | `2c34a8f924fed2242dd3885bf16dce671d5edba35cb232942c7c73a8052eacb5` | 11.5 s | 5 s | a93f6f7 |
| 2026-12-24 06:49:32 | yes | A->B | ok | `cc139f05f6456fb3b7ac7011e01dd663c058d93c51c65b1ec6cd031786909e06` | `ea1d40ab33f21bf214643deab25587a94fee7ddee48472c20edcec9aec06a6ab` | 11.7 s | 5 s | a93f6f7 |
| 2026-12-24 18:51:31 | yes | B->A | failed (claim_refused) | `a1c0d2028d01001d88e03e1879fa57190142f7920ec07bf250fa2ae34ab01b6e` | `fa25c78a0638279860f6f4d1980538a55998dda19fabdb7cf4b2139cbd1fd761` (another run) | n/a | n/a | a93f6f7 |
| 2026-12-25 06:07:22 | yes | A->B | ok | `fd43e0a4122fc194a460c34595bd22f9efcf90b42d9a5b5d2928f3ba9bc9ea05` | `c219998e60fcee62ee62b93459cfd7c8a0b8e6221665be62b6a84b0438bf3420` | 13 s | n/a | a93f6f7 |
| 2026-12-25 18:02:18 | yes | B->A | ok | `5efe276304c767564bc07305bf5d961778b8460197cec1c1ec319a09a707bbda` | `7d8c3e58e3c2f315130863d4cd22cdafdcedee1c9f1486737eb68f257b2078f0` | 25.4 s | 10 s | 2405f61a |
| 2026-12-26 07:18:32 | yes | A->B | ok | `89172ed600be4599b7fd7b5de372854f4832a712c78469337d32dceffbcee938` | `004020871a63191dd6f6d4db663c771f069b852f61699b12c5879b64e018f690` | 18.9 s | 10 s | 2405f61a |
| 2026-12-26 19:07:38 | yes | B->A | ok | `799e75004bc139d153698a38591303ccebbd9925719fef4194b3976f20b3df9b` | `5d4c2d840ebca8efde7e77b6314cf221340f4f2e86c90188a97ae4585127dd03` | 16.9 s | 10 s | 2405f61a |
| 2026-12-27 06:51:32 | yes | A->B | ok | `92f20f4c9612bec79df8062e2deadb3cb7bd299c3cbef187c048824dc8672fe3` | `27b5db302ca3bc5acc0846258c0f4642bf00aaae5fa35a5327d06bdb6ab6877c` | 16.2 s | 10 s | 2405f61a |
| 2026-12-27 18:54:31 | yes | B->A | ok | `094d6c251b00930ecdb0066d95eea8c3a12ef659bd97ca76ee390abf9d2b2d31` | `bdf961136df709e668194345e8c67ab77a08b8778371291d3cca22d4601773f0` | 16.2 s | 10 s | 2405f61a |
