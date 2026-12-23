# Mainnet owner steps (SOW 3)

The mainnet escrow `CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4`, owner `GBHB3NAY2ADZ3XAGJNO6UN6GWT2D3PC4DXEQ2SVBGPIX6N6RS4PRBUK2` (2-of-3). Written by `ops/mainnet-owner.sh`; each hash opens on stellar.expert.

| UTC | Stage | Signed by | Transaction | Result |
|---|---|---|---|---|
| 2026-12-19 23:45 | upload 0.3.0 | lumenia-payer (payer) | `wasm a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366` | sent, waiting for the ledger |
| 2026-12-19 23:45 | upload 0.3.0 | lumenia-payer (payer) | `wasm a51afdd3b3111a5597bb1fcb2aa2343b880dc0dab3cecf28627dfa2890981366` | ok |
| 2026-12-19 23:45 | upload 0.4.0 | lumenia-payer (payer) | `wasm f09e9f14258250732aad9c82be0c07892e5fbff66d325cb461a0f421bbf05dcc` | sent, waiting for the ledger |
| 2026-12-19 23:45 | upload 0.4.0 | lumenia-payer (payer) | `wasm f09e9f14258250732aad9c82be0c07892e5fbff66d325cb461a0f421bbf05dcc` | ok |
| 2026-12-19 23:49 | install_0.3.0__one_step__over_0.2.0_ | lumenia-owner here, the second key in Laboratory | `26cb72faa28592e071570427a4629624f16d0c97c010098b27fd955a53f705d4` | sent, waiting for the ledger |
| 2026-12-19 23:49 | install_0.3.0__one_step__over_0.2.0_ | lumenia-owner here, the second key in Laboratory | `26cb72faa28592e071570427a4629624f16d0c97c010098b27fd955a53f705d4` | ok |
| 2026-12-19 23:49 | read back after the install | none (read) | `no transaction` | runs a51afdd3b311..., pending_upgrade null, get_owner GBHB3NAY2ADZ3XAGJNO6UN6GWT2D3PC4DXEQ2SVBGPIX6N6RS4PRBUK2: nothing pending, the owner unchanged |
| 2026-12-19 23:52 | propose_0.4.0 | lumenia-owner here, the second key in Laboratory | `c7640ff67a70ac760bbb1d78c02a6929a0ed7f44ca437b736b5a65b8640a7690` | sent, waiting for the ledger |
| 2026-12-19 23:52 | propose_0.4.0 | lumenia-owner here, the second key in Laboratory | `c7640ff67a70ac760bbb1d78c02a6929a0ed7f44ca437b736b5a65b8640a7690` | ok |
| 2026-12-19 23:52 | refusal: early install of the proposed hash | none (simulated) | `no transaction` | refused, as it must be: Error(Contract, #15) |
| 2026-12-19 23:52 | refusal: install of another hash | none (simulated) | `no transaction` | refused, as it must be: Error(Contract, #16) |
| 2026-12-19 23:52 | refusal: second proposal while one is pending | none (simulated) | `no transaction` | refused, as it must be: Error(Contract, #13) |
| 2026-12-23 00:14 | refusal: early install of the proposed hash | none (simulated) | `ledger 66138695, no transaction` | refused, as it must be: Error(Contract, #15) |
| 2026-12-23 00:14 | refusal: install of another hash | none (simulated) | `ledger 66138695, no transaction` | refused, as it must be: Error(Contract, #16) |
| 2026-12-23 00:14 | refusal: second proposal while one is pending | none (simulated) | `ledger 66138695, no transaction` | refused, as it must be: Error(Contract, #13) |
