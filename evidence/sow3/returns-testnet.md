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

## testnet PASS, link 9e6781ca, read 2026-12-19 21:16:02 UTC

| | |
|---|---|
| Link (its public key) | `9e6781cae5a690e0bebae38e2fce7a57d5682dee1324a0e894399df4faef1a84` |
| Escrow | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` |
| Sender the escrow stored | `GCPLAOOVAQKKWBOGZDVWI5K6ZPJQZ63O7AFKIKXRNW3DHZY5JOL3SKBU` |
| Made | 2026-12-18 23:56:35 UTC, tx `1f8ee28898aa149788de1eafe8e085ec35c148b6841c7617310b0ae9123dc1c8` |
| Expired | 2026-12-19 05:56:32 UTC |
| Returned | 2026-12-19 06:03:35 UTC, 7 min 3 s after the expiry, ledger 6327312, tx `78d899b6f25ef10592a9a74e08a9c8debcd575cc2e11d8242c09d45b409325ba` |
| Paid back | 0.30 USDC to `GCPLAOOVAQKKWBOGZDVWI5K6ZPJQZ63O7AFKIKXRNW3DHZY5JOL3SKBU` |
| Sent by | source `GCY2HPGEZBI7VCYOQ3K5RW3UDCHXGFGWVGQUSVUXKQLGIBQZFQE2Y6BW`, fee 0.0008708 XLM paid by `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL` (the sponsor) |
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

## testnet PASS, link 80494eb6, read 2026-12-19 21:16:13 UTC

| | |
|---|---|
| Link (its public key) | `80494eb655b465e2c5a0c5a22043ce12042dca6eae62ed97b972bfe3ea1c287e`, a group link: 3 shares of 0.10 USDC, 1 taken |
| Escrow | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` |
| Sender the escrow stored | `GANXVBXEMAFIEMIKDIM2SGQ5G7TQKQBPJ4JVPYJI2ASMBKONFVNTLJ7Z` |
| Made | 2026-12-18 23:57:20 UTC, tx `122ebf61eed01289ee73d633a34b232252c5967fbdbd1616029dc836bff25a45` |
| Share taken | 2026-12-18 23:57:35 UTC, tx `7143419189d122c62ce47cfa1aff808b0f7e27b79edf83e1be5e45b2b956709b` |
| Expired | 2026-12-19 05:57:17 UTC |
| Returned | 2026-12-19 06:03:40 UTC, 6 min 23 s after the expiry, ledger 6327313, tx `3cc89fe66f854342a71e572cae2032f47cb824ac8a0617628e2eb3c95e17ce98` |
| Paid back | 0.20 USDC to `GANXVBXEMAFIEMIKDIM2SGQ5G7TQKQBPJ4JVPYJI2ASMBKONFVNTLJ7Z` |
| Sent by | source `GAMIWUQDHLRXRRBTMNKHTWUCFVGULU5Z6TL5DUVGVS7RLME6YMFX7FBF`, fee 0.0008764 XLM paid by `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL` (the sponsor) |
| Signatures | 2, none of them the sender's |

- ok: the transaction succeeded
- ok: it makes one call, return_pool on the escrow, for this link and nothing else
- ok: it closed after the expiry the escrow stored
- ok: it made one payment, from the escrow to the sender the escrow stored
- ok: it paid everything nobody had taken: the pot less the shares claimed before the expiry
- ok: every signature on it is the fee payer's or the source account's
- ok: the sender signed nothing: not the fee payer, not the source, not among the signatures
- ok: no authorization is attached to the call
- ok: the escrow's own event says the same: this link, this sender, this amount, in this transaction

## testnet PASS, link 5f1d6879, read 2026-12-19 22:54:33 UTC

| | |
|---|---|
| Link (its public key) | `5f1d6879b300f9f9e10aaf37dc43b4490d6465030885b9d7965a9ce1d08320b4` |
| Escrow | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` |
| Sender the escrow stored | `GAKBWXQ3UAPFWRRPGVY3BFAKBUVCCFR5WTBPL2IDEX5BUVAZWZTZYM4Z` |
| Made | 2026-12-19 21:16:31 UTC, tx `361021082285627753cbd86c686d62694e45b9a1df25215743a380522df9adc0` |
| Expired | 2026-12-19 21:18:57 UTC |
| Returned | 2026-12-19 21:33:36 UTC, 14 min 39 s after the expiry, ledger 6338472, tx `0b3439c68f2fc0890407a524370125fe8baa2a3ddc1ffa771d42752f91ed13f0` |
| Paid back | 0.30 USDC to `GAKBWXQ3UAPFWRRPGVY3BFAKBUVCCFR5WTBPL2IDEX5BUVAZWZTZYM4Z` |
| Sent by | source `GC5UQNMY4UC3XLFQG62BLC2QJEQ6XVV4JMN4VGDBAMLNP2XPMVZ4DRUJ`, fee 0.0008708 XLM paid by `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL` (the sponsor) |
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

## testnet PASS, link c9a5d961, read 2026-12-19 23:36:12 UTC

| | |
|---|---|
| Link (its public key) | `c9a5d961942efa4f334e534b2c5e725a3102873880307b180ad920ac1afb1ccc` |
| Escrow | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` |
| Sender the escrow stored | `GA3F4SUBWIB5BC57LFBRB722ULVJWHVERFDH5JBN56CAX2WICR3P46QM` |
| Made | 2026-12-19 22:54:56 UTC, tx `b6949a9ba3e54b4629ca1a4753861715ee21aa179ee8a03276ee30e349e174e5` |
| Expired | 2026-12-19 22:57:21 UTC |
| Returned | 2026-12-19 23:03:31 UTC, 6 min 10 s after the expiry, ledger 6339551, tx `7b6f79349d3c97d441bdf1c2c8a26339490a1ee337c8f03dd1ad9d192613ec32` |
| Paid back | 0.30 USDC to `GA3F4SUBWIB5BC57LFBRB722ULVJWHVERFDH5JBN56CAX2WICR3P46QM` |
| Sent by | source `GBIMBIR6T6DZUUIOUTLDUSD4MFGDQL6YKO7TLK3DYRWTXIVHI6XRASHD`, fee 0.0008708 XLM paid by `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL` (the sponsor) |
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

## testnet PASS, link 015f750c, read 2026-12-19 23:36:16 UTC

| | |
|---|---|
| Link (its public key) | `015f750c3db9ec7c0bf85c9c6ce8364d8aea3249a0724a7b0a674fd59ed34d24`, a group link: 3 shares of 0.10 USDC, 1 taken |
| Escrow | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` |
| Sender the escrow stored | `GARSSQUC5F6ZR3DY4FOPQEF5CKYG2FTQ7Q22VGANAKNGNIWFMLNJYYT6` |
| Made | 2026-12-19 23:04:31 UTC, tx `a4405da5106f88c5868d9f9bff34ae0f023f9cb2779154f86071daf9529c7da5` |
| Share taken | 2026-12-19 23:04:46 UTC, tx `a11e7191e10ccc471db8b67ee57048d3355a8a9a23b32b53249d2f9f42a2ed51` |
| Expired | 2026-12-19 23:06:54 UTC |
| Returned | 2026-12-19 23:18:36 UTC, 11 min 42 s after the expiry, ledger 6339732, tx `67a462055ab4a88445bb59665ae0acb05d2dd779b944cdb182d734bc3200eae5` |
| Paid back | 0.20 USDC to `GARSSQUC5F6ZR3DY4FOPQEF5CKYG2FTQ7Q22VGANAKNGNIWFMLNJYYT6` |
| Sent by | source `GA4432CYFUYQAUFBC5QAZBA2SIR6XDGUDZATJDV4WJWQNN4N4BOVD753`, fee 0.0008764 XLM paid by `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL` (the sponsor) |
| Signatures | 2, none of them the sender's |

- ok: the transaction succeeded
- ok: it makes one call, return_pool on the escrow, for this link and nothing else
- ok: it closed after the expiry the escrow stored
- ok: it made one payment, from the escrow to the sender the escrow stored
- ok: it paid everything nobody had taken: the pot less the shares claimed before the expiry
- ok: every signature on it is the fee payer's or the source account's
- ok: the sender signed nothing: not the fee payer, not the source, not among the signatures
- ok: no authorization is attached to the call
- ok: the escrow's own event says the same: this link, this sender, this amount, in this transaction

## testnet PASS, link fabdd33b, read 2026-12-22 22:40:58 UTC

| | |
|---|---|
| Link (its public key) | `fabdd33b1a8685142baf605d5100fbe47b26a289e553691a6da9c3267c418f76` |
| Escrow | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` |
| Sender the escrow stored | `GCFOBDHGZ5EO2TEJI4LD7FRCLXKPJVVBIZP4SHYRTO2G2UB33JMJXIKZ` |
| Made | 2026-12-14 05:12:07 UTC, tx `b9d7e2ea8001e06aef38d98f87ce7b9c3c88f4ce703a5bc1b72912234f01902f` |
| Expired | 2026-12-21 05:12:02 UTC |
| Returned | 2026-12-21 05:18:31 UTC, 6 min 29 s after the expiry, ledger 6361331, tx `7a85102f3b9a345b10fbdc7761fd9ac30798fe6e045f016855938b95dc6b0d0f` |
| Paid back | 0.50 USDC to `GCFOBDHGZ5EO2TEJI4LD7FRCLXKPJVVBIZP4SHYRTO2G2UB33JMJXIKZ` |
| Sent by | source `GAO4AQZ42ETN27CCHSC2CEH3NUSFBIT5CQYF3EK44NPBBQM7FBDGV5U2`, fee 0.0249595 XLM paid by `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL` (the sponsor) |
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

## testnet PASS, link 6e359fe7, read 2026-12-22 22:41:06 UTC

| | |
|---|---|
| Link (its public key) | `6e359fe72e0b14403ef65b447f45f24003b00448cd68626632f711cbdff6eb29` |
| Escrow | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` |
| Sender the escrow stored | `GCQQH5SJ52ZUP3TCUWPQEDUFT6SCTDD4F6ZSVE25VN34ZXMVW3WIIXPR` |
| Made | 2026-12-14 17:43:58 UTC, tx `208e55f759ed149f3fb40ede1e3f10ce1313734e83d4e5c39fe7a5072b63ba2d` |
| Expired | 2026-12-21 17:43:55 UTC |
| Returned | 2026-12-21 17:48:32 UTC, 4 min 37 s after the expiry, ledger 6370331, tx `176d63eeecac47ec42723a4148411e3cdc9e758ff0ee6961017190337b8a60c9` |
| Paid back | 0.10 USDC to `GCQQH5SJ52ZUP3TCUWPQEDUFT6SCTDD4F6ZSVE25VN34ZXMVW3WIIXPR` |
| Sent by | source `GCMXCF2PO7IGCWEGW6TY4CQPN6GLQXDZU7THSDXC4TH5IXUM7NDJQH2H`, fee 0.0276579 XLM paid by `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL` (the sponsor) |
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

## testnet PASS, link 8eb9d28f, read 2026-12-25 23:36:13 UTC

| | |
|---|---|
| Link (its public key) | `8eb9d28fcc40539faf6f42dc305c326ca6f6af9946f8360722dbd5408b88e904` |
| Escrow | `CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3` |
| Sender the escrow stored | `GBAW6XPFXHLR2HXFUSUAPZSIOIPW7BRBKUIV5KPGKSTMU2YROZZZKTKI` |
| Made | 2026-12-18 22:52:25 UTC, tx `8189e70ecb7e59e982f3707b33be6ab9efc64d3f4bb3e2009bcbe761808adbe6` |
| Expired | 2026-12-25 22:52:23 UTC |
| Returned | 2026-12-25 23:03:34 UTC, 11 min 11 s after the expiry, ledger 6443231, tx `aeba064d384a690179356afc362ea4d94afd8f0c01517492a24dd8b86a969a2d` |
| Paid back | 0.30 USDC to `GBAW6XPFXHLR2HXFUSUAPZSIOIPW7BRBKUIV5KPGKSTMU2YROZZZKTKI` |
| Sent by | source `GDXXFPMYH7MG2PTQGWGEQFFKOS6DL53XTENF3J5OM66G5WFCXI5ZSWQU`, fee 0.0040401 XLM paid by `GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL` (the sponsor) |
| Signatures | 2, none of them the sender's: `GB5I7PPVKV5AXFNPJCOH4P2WWG3UGJJBEEHMLCCH2KOPTQX7NXDJVOXI`, `GDXXFPMYH7MG2PTQGWGEQFFKOS6DL53XTENF3J5OM66G5WFCXI5ZSWQU` |

- ok: the transaction succeeded
- ok: it makes one call, return_drop on the escrow, for this link and nothing else
- ok: it closed after the expiry the escrow stored
- ok: it made one payment, from the escrow to the sender the escrow stored
- ok: it paid the whole amount, so nobody had claimed the link
- ok: every signature on it is the fee payer's or the source account's
- ok: the sender signed nothing: not the fee payer, not the source, not among the signatures
- ok: no authorization is attached to the call
- ok: the escrow's own event says the same: this link, this sender, this amount, in this transaction

