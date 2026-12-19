# The canary on testnet (SOW 3 D3)

Written by `pnpm -C apps/sponsor canary-report --network testnet --log ... --write` from the canary's own log. One cent by link between two accounts of our own, twice a day, through the public routes.

## testnet: not yet 7 consecutive days

Read 2026-12-19 00:19 UTC from the canary's own log: 7 runs, 7 passed, 0 failed, 0 skipped (a skipped run is one a halted sponsor turned away). A day counts when it has 2 runs that passed and none that did not.
Longest run of such days: 3 (2026-12-16 to 2026-12-18). Funding to claim: median 12.2 s, longest 15 s.

| Day (UTC) | Passed | Failed | Skipped | On schedule |
|---|---|---|---|---|
| 2026-12-15 | 1 | 0 | 0 | no |
| 2026-12-16 | 2 | 0 | 0 | yes |
| 2026-12-17 | 2 | 0 | 0 | yes |
| 2026-12-18 | 2 | 0 | 0 | yes |

The runs of 2026-12-16 to 2026-12-18:

| Started (UTC) | Way | Result | Deposit | Claim | Funding to claim | Ledger to ledger | Sponsor version |
|---|---|---|---|---|---|---|---|
| 2026-12-16 04:10:32 | B->A | ok | `bafb6ff45365ef61f4b974bad181ead8538907b75b2e3a4ce32a0ce5c2e3836f` | `9353174a0ba2141a9f415e3018bddf35ce02102b3eb24c1da04e1e86e57dcc21` | 10.7 s | 5 s | 8036bba |
| 2026-12-16 15:59:31 | A->B | ok | `a212c35c44d01cca54e0ffb5c6c5630b86687a9c60cf4a65d696df8adefeeaa6` | `6ca120e28d3943550c40f7c5bcf8384a70c7a00819f174d96a8526294151c63e` | 10.7 s | 5 s | 8036bba |
| 2026-12-17 04:25:31 | B->A | ok | `3855bd34467f11d517d5e881e2cf5f35551b8c08a2f4dd4dd241e16067fc96b5` | `fd952dc4efd4dabbc7199fd2214da45ac708bd0ed28ff867fdb1e7d4d5641dc0` | 12.2 s | 5 s | 8036bba |
| 2026-12-17 17:19:31 | A->B | ok | `44961240c2a0c6250924ee122c67c336c7e9ec6001d5989053af46085faba370` | `86f38b6e612be39f8c9701c63c6277e0f3213821d54de094fb154d495aea20f3` | 12.6 s | 5 s | 8036bba |
| 2026-12-18 04:14:31 | B->A | ok | `f66c3f77161ab7d52bb4daa54b216d6eb583081c20b17ae2b12b06057e616abc` | `864baf2223bae8402b336084d375918f5f9761eae84ba3613d90a3b7877e78e2` | 12 s | 5 s | 8036bba |
| 2026-12-18 16:32:18 | A->B | ok | `4db998395c642275316b2db768eacfb9e11a289ff6b81148dbef14e2397b3cb7` | `7aa2890f88c03b2ac6584e5a1f7a21d9b9c7304db4de72d4688fb63d751dae42` | 15 s | 5 s | 8036bba |
