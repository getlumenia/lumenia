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
| 2026-12-26 15:11 | refusal: early install of the proposed hash | none (simulated) | `ledger 66201287, no transaction` | refused, as it must be: Error(Contract, #15) |
| 2026-12-26 15:11 | refusal: install of another hash | none (simulated) | `ledger 66201287, no transaction` | refused, as it must be: Error(Contract, #16) |
| 2026-12-26 15:11 | refusal: second proposal while one is pending | none (simulated) | `ledger 66201287, no transaction` | refused, as it must be: Error(Contract, #13) |
| 2026-12-27 18:26 | install_0.4.0 | lumenia-owner here, the second key in Laboratory | `5d6a0a95567d40a1168602fecb8494de7869e6b9dfc46446bcf948e4a84bf93d` | sent, waiting for the ledger |
| 2026-12-27 18:26 | install_0.4.0 | lumenia-owner here, the second key in Laboratory | `5d6a0a95567d40a1168602fecb8494de7869e6b9dfc46446bcf948e4a84bf93d` | ok |
| 2026-12-27 18:26 | read back after the install | none (read) | `ledger 66220904, no transaction` | runs f09e9f142582..., pending_upgrade null, get_owner GBHB3NAY2ADZ3XAGJNO6UN6GWT2D3PC4DXEQ2SVBGPIX6N6RS4PRBUK2: nothing pending, the owner unchanged |
| 2026-12-27 18:27 | limits-lower_5_per_link__50_in_escrow | lumenia-owner here, the second key in Laboratory | `217b524647d82acae8395f2a92bb37cd3f028d82f8db35cff822a5f633ab9ede` | sent, waiting for the ledger |
| 2026-12-27 18:27 | limits-lower_5_per_link__50_in_escrow | lumenia-owner here, the second key in Laboratory | `217b524647d82acae8395f2a92bb37cd3f028d82f8db35cff822a5f633ab9ede` | ok |
| 2026-12-27 18:27 | read back the limits | none (read) | `ledger 66220914, no transaction` | 5 USDC for one link (50000000 units), 50 USDC in the whole escrow (500000000 units) |
| 2026-12-27 18:27 | refusal: a link of 50000001 units, one over the limit of 50000000 (7 decimals) | none (simulated) | `ledger 66220914, no transaction` | refused, as it must be: Error(Contract, #17) |
| 2026-12-27 18:27 | list the links older than the sponsor's list | none (the sponsor's store) | `no transaction` | on it now: 41a30aa8...70804c, a0086ff6...5d0f4c, c01067e1...38fc40 |
