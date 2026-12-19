# Links that came back by themselves, testnet (SOW 3 D2)

Written by `pnpm -C apps/sponsor return-proof`, one block per link, newest last. Read-only: anybody can run it
again and get the same figures, for as long as the networks keep them (events about seven days, the
transactions for good).

## testnet PASS, link 4904c59e, read 2026-12-18 22:53:33 UTC

| | |
|---|---|
| Link (its public key) | `4904c59e7706d885f9792710007202aaad61ee00c7240e64697cf22d34b6952c` |
| Escrow | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` |
| Sender the escrow stored | `GACX7AUNCEUQXEMOF6SAUTAO6O4CU3JVEM5D7ZGIRX6NPQTBCCDDMATB` |
| Made | 2026-12-14 09:52:13 UTC, tx `acfdbc3d1ffad556771e8482406f701316324854e19d05067a9fa33fae93aa7c` |
| Expired | 2026-12-14 10:52:08 UTC |
| Returned | 2026-12-18 22:48:40 UTC, 4 d 11 h after the expiry, ledger 6322093, tx `038d3aa148e3da6f9d834b80bd5cac2ff57c38461e654958420df41d5c9b46c5` |
| Paid back | 0.10 USDC to `GACX7AUNCEUQXEMOF6SAUTAO6O4CU3JVEM5D7ZGIRX6NPQTBCCDDMATB` |
| Sent by | source `GAO4AQZ42ETN27CCHSC2CEH3NUSFBIT5CQYF3EK44NPBBQM7FBDGV5U2`, fee 0.0008708 XLM paid by `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL` (the sponsor) |
| Signatures | 2, none of them the sender's |

- ok: the transaction succeeded
- ok: it makes one call, return_drop on the escrow, for this link and nothing else
- ok: it closed after the expiry the escrow stored
- ok: it made one payment, from the escrow to the sender the escrow stored
- ok: it paid the whole amount, so nobody had claimed the link
- ok: every signature on it is the fee payer's or the source account's
- ok: the sender signed nothing: not the fee payer, not the source, not among the signatures
- ok: no authorization is attached to the call
- ok: the escrow's own event says the same: this link, this sender, this amount, in this transaction

## testnet PASS, link 092c1ada, read 2026-12-18 22:53:39 UTC

| | |
|---|---|
| Link (its public key) | `092c1adaff191f0c9b67157dba6a9fd80c2d919d5c41331c0f4bb74ca8743f0d` |
| Escrow | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` |
| Sender the escrow stored | `GACX7AUNCEUQXEMOF6SAUTAO6O4CU3JVEM5D7ZGIRX6NPQTBCCDDMATB` |
| Made | 2026-12-14 09:49:23 UTC, tx `9ae0c5c9d3ff6b528a5d2cc39d28d4262dce560780b6d6a7af9edd8b237676cc` |
| Expired | 2026-12-14 10:49:19 UTC |
| Returned | 2026-12-18 22:48:35 UTC, 4 d 11 h after the expiry, ledger 6322092, tx `0fdaaf2ac262e6bff7f40f40539bcb6aa8c419e4f901a93fb4a08eb5f626e741` |
| Paid back | 0.10 USDC to `GACX7AUNCEUQXEMOF6SAUTAO6O4CU3JVEM5D7ZGIRX6NPQTBCCDDMATB` |
| Sent by | source `GC2BE7V6P7KCX3A4GQL53MT4RZBS7K2QWP4ZSN7CNYGGWGTQGDWU7WVP`, fee 0.0008708 XLM paid by `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL` (the sponsor) |
| Signatures | 2, none of them the sender's |

- ok: the transaction succeeded
- ok: it makes one call, return_drop on the escrow, for this link and nothing else
- ok: it closed after the expiry the escrow stored
- ok: it made one payment, from the escrow to the sender the escrow stored
- ok: it paid the whole amount, so nobody had claimed the link
- ok: every signature on it is the fee payer's or the source account's
- ok: the sender signed nothing: not the fee payer, not the source, not among the signatures
- ok: no authorization is attached to the call
- ok: the escrow's own event says the same: this link, this sender, this amount, in this transaction

## testnet PASS, link 8c57b392, read 2026-12-19 00:21:16 UTC

| | |
|---|---|
| Link (its public key) | `8c57b392fd8ac5bd90dc87ffaaead993bd62eb05ab6193baf44259dfff7d0173` |
| Escrow | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` |
| Sender the escrow stored | `GACX7AUNCEUQXEMOF6SAUTAO6O4CU3JVEM5D7ZGIRX6NPQTBCCDDMATB` |
| Made | 2026-12-14 09:52:28 UTC, tx `5a5fc5c3141095a0984659c8e223b99daac0cec930c800d27ba1a525ab875747` |
| Expired | 2026-12-14 10:52:24 UTC |
| Returned | 2026-12-19 00:21:00 UTC, 4 d 13 h after the expiry, ledger 6323201, tx `9a5004e1937335374a8ee7360c42ce1233f73f382240b557e0e8feed312ca60c` |
| Paid back | 0.10 USDC to `GACX7AUNCEUQXEMOF6SAUTAO6O4CU3JVEM5D7ZGIRX6NPQTBCCDDMATB` |
| Sent by | source `GAMIWUQDHLRXRRBTMNKHTWUCFVGULU5Z6TL5DUVGVS7RLME6YMFX7FBF`, fee 0.0008708 XLM paid by `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL` (the sponsor) |
| Signatures | 2, none of them the sender's |

- ok: the transaction succeeded
- ok: it makes one call, return_drop on the escrow, for this link and nothing else
- ok: it closed after the expiry the escrow stored
- ok: it made one payment, from the escrow to the sender the escrow stored
- ok: it paid the whole amount, so nobody had claimed the link
- ok: every signature on it is the fee payer's or the source account's
- ok: the sender signed nothing: not the fee payer, not the source, not among the signatures
- ok: no authorization is attached to the call
- ok: the escrow's own event says the same: this link, this sender, this amount, in this transaction

