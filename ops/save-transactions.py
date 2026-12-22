#!/usr/bin/env python3
"""What the ledger says about every transaction the SOW 3 evidence names, saved next to it.

    python3 ops/save-transactions.py

A hash in evidence/sow3/*.md opens in an explorer for as long as that network keeps its history, and testnet
is reset now and then. So each one is kept here as Horizon gave it: the ledger, the time, who paid, the
envelope, the result and the signatures, one line of JSON for each, oldest first, in
evidence/sow3/transactions-testnet.jsonl and evidence/sow3/transactions-mainnet.jsonl. What was saved once
stays, also when its network has forgotten it. A 64-digit number that neither network knows as a transaction
(a code hash, a link's id) is left out and counted.

Read-only, no keys, Python's own library. An answer that does not come ends the run with nothing written.
"""
import json
import re
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent / "evidence" / "sow3"
HORIZON = {"testnet": "https://horizon-testnet.stellar.org", "mainnet": "https://horizon.stellar.org"}
KEEP = ("hash", "ledger", "created_at", "successful", "source_account", "fee_account", "fee_charged", "operation_count", "envelope_xdr", "result_xdr", "signatures")


def ask(network: str, tx: str) -> dict | None:
    """The transaction as Horizon has it, or None when it has none of that hash."""
    for wait in (1, 2, 4, 8, 16, 0):
        try:
            with urllib.request.urlopen(f"{HORIZON[network]}/transactions/{tx}", timeout=20) as answer:
                full = json.load(answer)
                return {name: full[name] for name in KEEP}
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return None
            why = str(error)
        except (OSError, ValueError, KeyError) as error:
            why = repr(error)
        time.sleep(wait)
    raise SystemExit(f"{network} did not answer for {tx}: {why}. Nothing was written; run this again")


def main() -> None:
    named = sorted({tx for page in HERE.glob("*.md") for tx in re.findall(r"\b[0-9a-f]{64}\b", page.read_text())})
    found: set[str] = set()
    for network in HORIZON:
        path = HERE / f"transactions-{network}.jsonl"
        saved = {row["hash"]: row for row in map(json.loads, path.read_text().splitlines())} if path.exists() else {}
        missing = [tx for tx in named if tx not in saved]
        with ThreadPoolExecutor(max_workers=6) as pool:
            for row in pool.map(lambda tx: ask(network, tx), missing):
                if row:
                    saved[row["hash"]] = row
        rows = sorted(saved.values(), key=lambda row: (row["created_at"], row["hash"]))
        path.write_text("".join(json.dumps(row) + "\n" for row in rows))
        found |= saved.keys()
        failed = [row["hash"] for row in rows if not row["successful"]]
        print(f"{network}: {len(rows)} transactions, {rows[0]['created_at']} to {rows[-1]['created_at']}, {len(failed)} of them failed {failed or ''}".rstrip())
    print(f"{len([tx for tx in named if tx not in found])} other 64-digit numbers are no transaction on either network")


if __name__ == "__main__":
    sys.exit(main())
