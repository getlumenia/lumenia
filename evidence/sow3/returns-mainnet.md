# Links that came back by themselves, mainnet (SOW 3 D2)

Written by `pnpm -C apps/sponsor return-proof`, one block per link, newest last. Read-only: anybody can run it
again and get the same figures, for as long as the networks keep them (events about seven days, the
transactions for good).

## mainnet PASS, link 41a30aa8, read 2026-12-27 18:34:18 UTC

| | |
|---|---|
| Link (its public key) | `41a30aa82e6d1b41ce353842bb6c388ca76bced004d9535b71278e02ea70804c` |
| Escrow | `CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4` |
| Sender the escrow stored | `GDQERTP3W5EXDJVKMTRRJD2PQM3WHIGY2IO366TKYWADPWSK7WQPZH4A` |
| Made | 2026-07-26 11:35:54 UTC, tx `541c16ce75e13d7197c283973a937d6a347895e7eb0b9d565488b55e2cd69594` |
| Expired | 2026-08-02 11:35:50 UTC |
| Returned | 2026-12-27 18:33:23 UTC, 147 d 6 h after the expiry, ledger 66220985, tx `6e1e693ec7d9ab6090f645f626cf668d2628f1b72869c1cef4075cdc6715d9d0` |
| Paid back | 0.50 USDC to `GDQERTP3W5EXDJVKMTRRJD2PQM3WHIGY2IO366TKYWADPWSK7WQPZH4A` |
| Sent by | source `GC4FCJACZIB4UT2ASL4ZEIFO6KB6GSEWRNEPPT65ACIXF3D6OXFO2S5T`, fee 0.0517485 XLM paid by `GBLBAKFVTS2GSEOUK3AKOZAO3I6T34YHNJPG4DMF5JODVWJDJIPDYZZ2` (the sponsor) |
| Signatures | 2, none of them the sender's: `GCZTVP3XMIR5JCHUSIPOXDKBNJTLABNEENYLGPIZTQNGLGPN47O4XIDZ`, `GC4FCJACZIB4UT2ASL4ZEIFO6KB6GSEWRNEPPT65ACIXF3D6OXFO2S5T` |

- ok: the transaction succeeded
- ok: it makes one call, return_drop on the escrow, for this link and nothing else
- ok: it closed after the expiry the escrow stored
- ok: it made one payment, from the escrow to the sender the escrow stored
- ok: it paid the whole amount, so nobody had claimed the link
- ok: every signature on it is the fee payer's or the source account's
- ok: the sender signed nothing: not the fee payer, not the source, not among the signatures
- ok: no authorization is attached to the call
- ok: the escrow's own event says the same: this link, this sender, this amount, in this transaction

## mainnet PASS, link a0086ff6, read 2026-12-27 18:34:43 UTC

| | |
|---|---|
| Link (its public key) | `a0086ff606ec56e0c5b621a4bd26f1effc5aa8b981d2d65a21a75043b55d0f4c` |
| Escrow | `CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4` |
| Sender the escrow stored | `GDQERTP3W5EXDJVKMTRRJD2PQM3WHIGY2IO366TKYWADPWSK7WQPZH4A` |
| Made | 2026-07-26 11:38:09 UTC, tx `63ffe0fa8af5f57544124fc216396da6b386f2bd326ee69a200415a1cb64ade9` |
| Expired | 2026-08-02 11:38:06 UTC |
| Returned | 2026-12-27 18:33:28 UTC, 147 d 6 h after the expiry, ledger 66220986, tx `3b93e189bc2eb84b0c13a235cb4630f9bdedab6558e6833b16f4424d387f1bca` |
| Paid back | 0.50 USDC to `GDQERTP3W5EXDJVKMTRRJD2PQM3WHIGY2IO366TKYWADPWSK7WQPZH4A` |
| Sent by | source `GBXJXVL6J7HO5FKOKO2YQYAY36WMX7QUN2GE4GACH4DSBNI7I5PVX22F`, fee 0.0517485 XLM paid by `GBLBAKFVTS2GSEOUK3AKOZAO3I6T34YHNJPG4DMF5JODVWJDJIPDYZZ2` (the sponsor) |
| Signatures | 2, none of them the sender's: `GCZTVP3XMIR5JCHUSIPOXDKBNJTLABNEENYLGPIZTQNGLGPN47O4XIDZ`, `GBXJXVL6J7HO5FKOKO2YQYAY36WMX7QUN2GE4GACH4DSBNI7I5PVX22F` |

- ok: the transaction succeeded
- ok: it makes one call, return_drop on the escrow, for this link and nothing else
- ok: it closed after the expiry the escrow stored
- ok: it made one payment, from the escrow to the sender the escrow stored
- ok: it paid the whole amount, so nobody had claimed the link
- ok: every signature on it is the fee payer's or the source account's
- ok: the sender signed nothing: not the fee payer, not the source, not among the signatures
- ok: no authorization is attached to the call
- ok: the escrow's own event says the same: this link, this sender, this amount, in this transaction

## mainnet PASS, link c01067e1, read 2026-12-27 18:49:34 UTC

| | |
|---|---|
| Link (its public key) | `c01067e1cf4392598dd801ede6a3d4df144392268de4468f4429b9ab8838fc40` |
| Escrow | `CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4` |
| Sender the escrow stored | `GDQERTP3W5EXDJVKMTRRJD2PQM3WHIGY2IO366TKYWADPWSK7WQPZH4A` |
| Made | 2026-07-26 11:38:59 UTC, tx `a26279cd032a151149875cb5b860af03a7501da00c96d2625adf14372f1691cd` |
| Expired | 2026-08-02 11:38:52 UTC |
| Returned | 2026-12-27 18:48:18 UTC, 147 d 7 h after the expiry, ledger 66221164, tx `b97207f8cb7f3a5309fdd24df2abfdb508a168567f97fde22e36b859352dab5e` |
| Paid back | 0.50 USDC to `GDQERTP3W5EXDJVKMTRRJD2PQM3WHIGY2IO366TKYWADPWSK7WQPZH4A` |
| Sent by | source `GDFVDHAOK4ZBE673IY2FF5MCDKY76OXB7M7TVMMWE57EHJTUUBNV44EU`, fee 0.0517485 XLM paid by `GBLBAKFVTS2GSEOUK3AKOZAO3I6T34YHNJPG4DMF5JODVWJDJIPDYZZ2` (the sponsor) |
| Signatures | 2, none of them the sender's: `GCZTVP3XMIR5JCHUSIPOXDKBNJTLABNEENYLGPIZTQNGLGPN47O4XIDZ`, `GDFVDHAOK4ZBE673IY2FF5MCDKY76OXB7M7TVMMWE57EHJTUUBNV44EU` |

- ok: the transaction succeeded
- ok: it makes one call, return_drop on the escrow, for this link and nothing else
- ok: it closed after the expiry the escrow stored
- ok: it made one payment, from the escrow to the sender the escrow stored
- ok: it paid the whole amount, so nobody had claimed the link
- ok: every signature on it is the fee payer's or the source account's
- ok: the sender signed nothing: not the fee payer, not the source, not among the signatures
- ok: no authorization is attached to the call
- ok: the escrow's own event says the same: this link, this sender, this amount, in this transaction

