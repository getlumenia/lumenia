#!/usr/bin/env bash
# The upgrade rehearsal against a network's live escrow (SOW 3 D2). Read-only on the network: no
# key is read, nothing is signed or sent.
#
#   contracts/lumen-drop/rehearsal/run.sh testnet|mainnet
#
#   1. builds LumenDrop 0.3.0 from git (FROM_REF, default da04a00, the commit that made it) with the
#      pinned stellar-cli, and checks its sha256 when FROM_SHA256 is set;
#   2. builds this crate's wasm (`stellar contract build --locked`);
#   3. writes the escrow's live state: apps/sponsor `escrow-snapshot` (Horizon + Soroban RPC);
#   4. runs the opt-in test `upgrade_rehearsal_on_the_live_escrow` (src/rehearsal.rs) on them.
#
# Outputs, all gitignored, in this folder: <network>.snap, lumen_drop-0.3.0.wasm,
# lumen_drop-next.wasm, and .build-0.3.0/ (a cargo target dir kept between runs).
# SKIP_SNAPSHOT=1 reuses an existing <network>.snap.
set -euo pipefail

NETWORK="${1:-}"
case "$NETWORK" in testnet | mainnet) ;; *) echo "usage: $0 testnet|mainnet" >&2; exit 2 ;; esac
HERE="$(cd "$(dirname "$0")" && pwd)"
CRATE="$(cd "$HERE/.." && pwd)"
ROOT="$(git -C "$CRATE" rev-parse --show-toplevel)"
STELLAR="${STELLAR:-/opt/homebrew/bin/stellar}"
FROM_REF="${FROM_REF:-da04a00}"

echo "== 1. LumenDrop 0.3.0 from $FROM_REF"
SRC="$(mktemp -d)"
trap 'rm -rf "$SRC"' EXIT
git -C "$ROOT" archive "$FROM_REF" contracts/lumen-drop | tar -x -C "$SRC"
grep -q '^version = "0.3.0"' "$SRC/contracts/lumen-drop/Cargo.toml" || { echo "$FROM_REF is not LumenDrop 0.3.0" >&2; exit 1; }
(cd "$SRC/contracts/lumen-drop" && CARGO_TARGET_DIR="$HERE/.build-0.3.0" "$STELLAR" contract build --locked --quiet)
cp "$HERE/.build-0.3.0/wasm32v1-none/release/lumen_drop.wasm" "$HERE/lumen_drop-0.3.0.wasm"
FROM_GOT="$(shasum -a 256 "$HERE/lumen_drop-0.3.0.wasm" | cut -d' ' -f1)"
echo "   sha256 $FROM_GOT ($(wc -c <"$HERE/lumen_drop-0.3.0.wasm" | tr -d ' ') bytes, $("$STELLAR" --version | head -1))"
if [ -n "${FROM_SHA256:-}" ] && [ "$FROM_GOT" != "$FROM_SHA256" ]; then
  echo "   expected $FROM_SHA256: refusing to rehearse with a different build" >&2
  exit 1
fi

echo "== 2. this crate's wasm"
(cd "$CRATE" && "$STELLAR" contract build --locked --quiet)
cp "$CRATE/target/wasm32v1-none/release/lumen_drop.wasm" "$HERE/lumen_drop-next.wasm"
echo "   sha256 $(shasum -a 256 "$HERE/lumen_drop-next.wasm" | cut -d' ' -f1) ($(wc -c <"$HERE/lumen_drop-next.wasm" | tr -d ' ') bytes, version $(grep -m1 '^version' "$CRATE/Cargo.toml" | cut -d'"' -f2))"

echo "== 3. the $NETWORK escrow's live state"
if [ "${SKIP_SNAPSHOT:-}" = "1" ] && [ -f "$HERE/$NETWORK.snap" ]; then
  echo "   reusing $HERE/$NETWORK.snap"
else
  (cd "$ROOT" && pnpm --silent --filter @lumenia/sponsor escrow-snapshot -- --network "$NETWORK" --out "$HERE/$NETWORK.snap")
fi

echo "== 4. the rehearsal"
cd "$CRATE"
LUMENDROP_SNAPSHOT="$HERE/$NETWORK.snap" \
  LUMENDROP_WASM_FROM="$HERE/lumen_drop-0.3.0.wasm" \
  LUMENDROP_WASM_TO="$HERE/lumen_drop-next.wasm" \
  cargo test --quiet --lib rehearsal::upgrade_rehearsal_on_the_live_escrow -- --ignored --nocapture
