#!/usr/bin/env bash
# The upgrade rehearsal against a network's live escrow (SOW 3 D2). Read-only on the network: no
# key is read, nothing is signed or sent.
#
#   contracts/lumen-drop/rehearsal/run.sh testnet|mainnet [--account G... | --link drop:HEX ...]
#   WASM=evidence/sow3/mainnet-owner/lumen_drop-0.4.0.wasm contracts/lumen-drop/rehearsal/run.sh mainnet
#
# What follows the network goes to `escrow-snapshot`: one more account whose history is read for links,
# or a link by its id, for the records it says it did not find.
#
#   1. takes the wasm that is to be installed: the file WASM names, or this crate's own build
#      (`stellar contract build --locked`). While a proposal waits on the network it has to be the
#      file that was proposed: on mainnet the released one, whose hash a Mac build never has;
#   2. writes the escrow's live state: apps/sponsor `escrow-snapshot` (Horizon + Soroban RPC);
#   3. runs the opt-in test `upgrade_rehearsal_on_the_live_escrow` (src/rehearsal.rs) on them.
#
# Outputs, both gitignored, in this folder: <network>.snap and lumen_drop-next.wasm.
# SKIP_SNAPSHOT=1 reuses an existing <network>.snap.
set -euo pipefail

NETWORK="${1:-}"
case "$NETWORK" in testnet | mainnet) shift ;; *) echo "usage: [WASM=FILE] $0 testnet|mainnet [--account G... | --link drop:HEX ...]" >&2; exit 2 ;; esac
HERE="$(cd "$(dirname "$0")" && pwd)"
CRATE="$(cd "$HERE/.." && pwd)"
ROOT="$(git -C "$CRATE" rev-parse --show-toplevel)"
STELLAR="${STELLAR:-/opt/homebrew/bin/stellar}"
NEXT="$HERE/lumen_drop-next.wasm"

if [ -n "${WASM:-}" ]; then
  echo "== 1. the wasm to install: $WASM"
  [ -f "$WASM" ] || { echo "there is no file $WASM" >&2; exit 1; }
  cp "$WASM" "$NEXT"
else
  echo "== 1. the wasm to install: this crate's own build, version $(grep -m1 '^version' "$CRATE/Cargo.toml" | cut -d'"' -f2)"
  (cd "$CRATE" && "$STELLAR" contract build --locked --quiet)
  cp "${CARGO_TARGET_DIR:-$CRATE/target}/wasm32v1-none/release/lumen_drop.wasm" "$NEXT"
fi
echo "   sha256 $(shasum -a 256 "$NEXT" | cut -d' ' -f1) ($(wc -c <"$NEXT" | tr -d ' ') bytes)"

echo "== 2. the $NETWORK escrow's live state"
if [ "${SKIP_SNAPSHOT:-}" = "1" ] && [ -f "$HERE/$NETWORK.snap" ]; then
  echo "   reusing $HERE/$NETWORK.snap"
else
  (cd "$ROOT" && pnpm --silent --filter @lumenia/sponsor escrow-snapshot -- --network "$NETWORK" --out "$HERE/$NETWORK.snap" "$@")
fi

echo "== 3. the rehearsal"
cd "$CRATE"
LUMENDROP_SNAPSHOT="$HERE/$NETWORK.snap" LUMENDROP_WASM_TO="$NEXT" \
  cargo test --quiet --lib rehearsal::upgrade_rehearsal_on_the_live_escrow -- --ignored --nocapture
