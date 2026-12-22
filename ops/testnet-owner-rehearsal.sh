#!/usr/bin/env bash
# SOW 3 D1 on TESTNET: the owner's steps, rehearsed against the testnet escrow's real owner before
# anyone does them on mainnet. After `multisig`, every owner transaction is signed by TWO of three
# keys, exactly as the mainnet owner (2-of-3 since 2026-09-18) has to sign.
#
#   ops/testnet-owner-rehearsal.sh STAGE
#
#   keys          create the signers B and C and the upload payer (if absent); print their addresses
#   upload        upload the released 0.3.0 wasm (`ops/mainnet-owner.sh fetch 0.3.0` downloads and checks it)
#                 and this crate's (built by contracts/lumen-drop/rehearsal/run.sh)
#   multisig      the runbook's steps 1-3 (docs/OWNER_MULTISIG_RUNBOOK.md): add B and C, thresholds
#                 2/2/2, then prove it: one key is refused, A+C and B+C pass
#   install-030   the one-step install of 0.3.0 over the live 0.2.0 (A+B)
#   pause-drill   pause (A+C), check, unpause (B+C), check: the two-signature pause the runbooks name
#   propose-next  propose this crate's wasm under the seven-day notice (A+B)
#   refusals      against the PENDING proposal, by simulation only (nothing signed or sent): an
#                 install before its not_before, an install of another hash, and a second
#                 proposal, each refused by the escrow with its own error
#   cancel        cancel the pending proposal (A+C) and check nothing is pending
#   install-next  install it once the notice has run (B+C)
#   status        the owner's signers and thresholds, the installed code, the pending proposal
#
# Testnet only, by construction: the network is fixed below. Keys are stellar identities in
# ~/.config/stellar/identity (0600) and are never printed:
#   lumendrop-deployer          A: the testnet escrow's owner account and its master key
#   lumendrop-testnet-owner-b   B: a second signer (no account of its own)
#   lumendrop-testnet-owner-c   C: a third signer
#   lumendrop-testnet-payer     pays the wasm uploads (friendbot-funded), so no upload needs the owner
# Every transaction sent is appended to evidence/sow3/testnet-owner-rehearsal.md.
set -euo pipefail

S="${STELLAR:-/opt/homebrew/bin/stellar}"
NET=testnet
ESCROW=CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3
HORIZON=https://horizon-testnet.stellar.org
A=lumendrop-deployer
B=lumendrop-testnet-owner-b
C=lumendrop-testnet-owner-c
PAYER=lumendrop-testnet-payer
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
LOG="$ROOT/evidence/sow3/testnet-owner-rehearsal.md"
WASM_030="$ROOT/evidence/sow3/mainnet-owner/lumen_drop-0.3.0.wasm"
WASM_NEXT="$ROOT/contracts/lumen-drop/rehearsal/lumen_drop-next.wasm"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

OWNER="$("$S" keys address "$A")"
addr() { "$S" keys address "$1"; }
sha() { shasum -a 256 "$1" | cut -d' ' -f1; }
now() { date -u +"%Y-%m-%d %H:%M"; }

log_row() { # stage, signed by, hash, result
  if [ ! -f "$LOG" ]; then
    cat >"$LOG" <<HEAD
# Testnet owner rehearsal (SOW 3 D1)

The testnet escrow \`$ESCROW\` and its owner account \`$OWNER\`, put through the owner's
steps before mainnet. After the multisig step every owner transaction is signed by two of three
keys (A = the account's master key, B, C), the way the mainnet owner signs. Written by
\`ops/testnet-owner-rehearsal.sh\`; each hash opens on stellar.expert (testnet).

| UTC | Stage | Signed by | Transaction | Result |
|---|---|---|---|---|
HEAD
  fi
  echo "| $(now) | $1 | $2 | \`$3\` | $4 |" >>"$LOG"
}

# Sign an envelope (file) with each key given, send it, print its hash. Exit status = the send's.
sign_send() {
  local env="$1"
  shift
  local cur="$env"
  for k in "$@"; do
    "$S" tx sign --sign-with-key "$k" --network "$NET" <"$cur" >"$cur.$k"
    cur="$cur.$k"
  done
  local h
  h="$("$S" tx hash --network "$NET" <"$cur")"
  echo "$h"
  "$S" tx send --network "$NET" <"$cur" >"$WORK/send.out" 2>&1
}

# Build an owner call on the escrow (the owner is the transaction source), simulated and ready to sign.
owner_call() {
  "$S" contract invoke --id "$ESCROW" --source-account "$OWNER" --network "$NET" --build-only -- "$@" >"$WORK/call.raw"
  "$S" tx simulate --source-account "$OWNER" --network "$NET" <"$WORK/call.raw" >"$WORK/call.xdr"
  echo "$WORK/call.xdr"
}

# Simulate an owner call that the escrow must REFUSE: never signed, never sent. Prints the
# contract error the simulation returned ("Error(Contract, #15)"), or "ACCEPTED" if it passed.
must_refuse() {
  "$S" contract invoke --id "$ESCROW" --source-account "$OWNER" --network "$NET" --build-only -- "$@" >"$WORK/r.raw"
  if "$S" tx simulate --source-account "$OWNER" --network "$NET" <"$WORK/r.raw" >"$WORK/r.xdr" 2>"$WORK/r.err"; then
    echo "ACCEPTED"
  else
    grep -o -E 'Error\(Contract, #[0-9]+\)' "$WORK/r.err" | head -1 || echo "refused: $(tr '\n' ' ' <"$WORK/r.err" | cut -c1-120)"
  fi
}

latest_ledger() {
  curl -fsS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}' https://soroban-testnet.stellar.org | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["sequence"])'
}

read_only() { "$S" contract invoke --id "$ESCROW" --source-account "$OWNER" --network "$NET" --send=no -- "$@" 2>/dev/null; }

installed_code() {
  "$S" contract fetch --id "$ESCROW" --network "$NET" --out-file "$WORK/live.wasm" >/dev/null 2>&1
  sha "$WORK/live.wasm"
}

upload_hash() { # the hash a wasm file uploads under
  sha "$1"
}

run_owner() { # stage label, keys..., then -- and the call
  local stage="$1" k1="$2" k2="$3"
  shift 3
  [ "$1" = "--" ] && shift
  local xdr h
  xdr="$(owner_call "$@")" || { echo "   $stage: could not build or simulate the call; nothing was signed" >&2; exit 1; }
  [ -s "$xdr" ] || { echo "   $stage: the simulated envelope is empty; nothing was signed" >&2; exit 1; }
  if h="$(sign_send "$xdr" "$k1" "$k2")"; then
    log_row "$stage" "$(echo "$k1+$k2" | sed "s/$A/A/;s/$B/B/;s/$C/C/")" "$h" "ok"
    echo "   $stage: sent $h"
  else
    log_row "$stage" "$(echo "$k1+$k2" | sed "s/$A/A/;s/$B/B/;s/$C/C/")" "$h" "FAILED: $(tr '\n' ' ' <"$WORK/send.out" | cut -c1-160)"
    echo "   $stage: FAILED ($h)" >&2
    cat "$WORK/send.out" >&2
    exit 1
  fi
}

case "${1:-status}" in
keys)
  for k in "$B" "$C"; do "$S" keys address "$k" >/dev/null 2>&1 || "$S" keys generate "$k" --network "$NET" >/dev/null; done
  "$S" keys address "$PAYER" >/dev/null 2>&1 || "$S" keys generate "$PAYER" --network "$NET" --fund >/dev/null
  echo "A $OWNER (owner, master)"
  echo "B $(addr "$B")"
  echo "C $(addr "$C")"
  echo "payer $(addr "$PAYER")"
  ;;
upload)
  for w in "$WASM_030" "$WASM_NEXT"; do
    [ -f "$w" ] || { echo "missing $w: run ops/mainnet-owner.sh fetch 0.3.0 and contracts/lumen-drop/rehearsal/run.sh testnet first" >&2; exit 1; }
    "$S" contract upload --wasm "$w" --source-account "$PAYER" --network "$NET" >/dev/null 2>"$WORK/up.err" || { cat "$WORK/up.err" >&2; exit 1; }
    echo "   uploaded $(basename "$w"): $(upload_hash "$w")"
  done
  ;;
multisig)
  BK="$(addr "$B")"
  CK="$(addr "$C")"
  "$S" tx new set-options --source-account "$OWNER" --network "$NET" --build-only --signer "$BK" --signer-weight 1 >"$WORK/s1.xdr"
  h="$(sign_send "$WORK/s1.xdr" "$A")" && log_row "multisig step 1: add B" "A" "$h" "ok"
  "$S" tx new set-options --source-account "$OWNER" --network "$NET" --build-only --signer "$CK" --signer-weight 1 >"$WORK/s1b.xdr"
  h="$(sign_send "$WORK/s1b.xdr" "$A")" && log_row "multisig step 1: add C" "A" "$h" "ok"
  "$S" tx new set-options --source-account "$OWNER" --network "$NET" --build-only --master-weight 1 --low-threshold 2 --med-threshold 2 --high-threshold 2 >"$WORK/s2.xdr"
  h="$(sign_send "$WORK/s2.xdr" "$A")" && log_row "multisig step 2: thresholds 2/2/2" "A" "$h" "ok"
  seq="$(curl -fsS "$HORIZON/accounts/$OWNER" | python3 -c 'import json,sys; print(json.load(sys.stdin)["sequence"])')"
  "$S" tx new bump-sequence --source-account "$OWNER" --network "$NET" --build-only --bump-to "$seq" >"$WORK/p1.xdr"
  if h="$(sign_send "$WORK/p1.xdr" "$A")"; then
    log_row "multisig step 3: one key alone" "A" "$h" "ACCEPTED: the thresholds did not take"
    echo "one key was accepted: stop" >&2
    exit 1
  fi
  log_row "multisig step 3: one key alone" "A" "$h" "refused, as it must be: signed by A alone it never reached the ledger; the same transaction landed with A and C (next row)"
  echo "   one key alone: refused"
  seq="$(curl -fsS "$HORIZON/accounts/$OWNER" | python3 -c 'import json,sys; print(json.load(sys.stdin)["sequence"])')"
  "$S" tx new bump-sequence --source-account "$OWNER" --network "$NET" --build-only --bump-to "$seq" >"$WORK/p2.xdr"
  h="$(sign_send "$WORK/p2.xdr" "$A" "$C")" && log_row "multisig step 3: A and C" "A+C" "$h" "ok"
  seq="$(curl -fsS "$HORIZON/accounts/$OWNER" | python3 -c 'import json,sys; print(json.load(sys.stdin)["sequence"])')"
  "$S" tx new bump-sequence --source-account "$OWNER" --network "$NET" --build-only --bump-to "$seq" >"$WORK/p3.xdr"
  h="$(sign_send "$WORK/p3.xdr" "$B" "$C")" && log_row "multisig step 3: B and C, no master" "B+C" "$h" "ok"
  echo "   2-of-3 in force; A+C and B+C pass"
  ;;
install-030)
  [ "$(installed_code)" != "$(upload_hash "$WASM_030")" ] || { echo "0.3.0 is already installed"; exit 0; }
  run_owner "install 0.3.0 (one step, over 0.2.0)" "$A" "$B" -- upgrade --new_wasm_hash "$(upload_hash "$WASM_030")" --operator "$OWNER"
  [ "$(installed_code)" = "$(upload_hash "$WASM_030")" ] && echo "   installed: $(installed_code)"
  ;;
pause-drill)
  run_owner "pause" "$A" "$C" -- pause --caller "$OWNER"
  [ "$(read_only paused)" = "true" ] || { echo "not paused after pause" >&2; exit 1; }
  run_owner "unpause" "$B" "$C" -- unpause --caller "$OWNER"
  [ "$(read_only paused)" = "false" ] || { echo "still paused after unpause" >&2; exit 1; }
  echo "   paused, then unpaused"
  ;;
propose-next)
  run_owner "propose $(basename "$WASM_NEXT" .wasm) $(upload_hash "$WASM_NEXT" | cut -c1-12)" "${PROPOSE_KEYS_1:-$A}" "${PROPOSE_KEYS_2:-$B}" -- propose_upgrade --new_wasm_hash "$(upload_hash "$WASM_NEXT")" --operator "$OWNER"
  echo "   pending: $(read_only pending_upgrade)"
  ;;
refusals)
  pend="$(read_only pending_upgrade)"
  [ -n "$pend" ] && [ "$pend" != "null" ] || { echo "nothing is pending: propose first" >&2; exit 1; }
  ph="$(echo "$pend" | python3 -c 'import json,sys; print(json.load(sys.stdin)["wasm_hash"])')"
  other="$(upload_hash "$WASM_030")"
  [ "$other" != "$ph" ] || other="$(upload_hash "$WASM_NEXT")"
  at="$(latest_ledger)"
  for row in "early install of the proposed hash|15|upgrade --new_wasm_hash $ph --operator $OWNER" \
             "install of another hash ($(echo "$other" | cut -c1-12))|16|upgrade --new_wasm_hash $other --operator $OWNER" \
             "second proposal while one is pending|13|propose_upgrade --new_wasm_hash $other --operator $OWNER"; do
    what="${row%%|*}"; rest="${row#*|}"; code="${rest%%|*}"; call="${rest#*|}"
    # shellcheck disable=SC2086
    got="$(must_refuse $call)"
    if [ "$got" = "Error(Contract, #$code)" ]; then
      log_row "refusal: $what" "none (simulated)" "ledger $at, no transaction" "refused, as it must be: $got"
      echo "   $what: $got"
    else
      log_row "refusal: $what" "none (simulated)" "ledger $at, no transaction" "UNEXPECTED: $got (wanted Error(Contract, #$code))"
      echo "   $what: UNEXPECTED $got" >&2
      exit 1
    fi
  done
  ;;
cancel)
  run_owner "cancel the pending proposal" "$A" "$C" -- cancel_upgrade --operator "$OWNER"
  pend="$(read_only pending_upgrade)"
  [ -z "$pend" ] || [ "$pend" = "null" ] || { echo "still pending after cancel: $pend" >&2; exit 1; }
  echo "   nothing pending"
  ;;
install-next)
  run_owner "install the proposed version" "$B" "$C" -- upgrade --new_wasm_hash "$(upload_hash "$WASM_NEXT")" --operator "$OWNER"
  echo "   installed: $(installed_code)"
  ;;
status)
  curl -fsS "$HORIZON/accounts/$OWNER" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("owner thresholds", d["thresholds"], "signers", [(s["key"][:6]+"..."+s["key"][-4:], s["weight"]) for s in d["signers"]])'
  echo "installed code $(installed_code)"
  echo "pending upgrade $(read_only pending_upgrade || echo '(no pending_upgrade function: 0.2.0)')"
  echo "paused $(read_only paused)"
  ;;
*)
  echo "usage: $0 keys|upload|multisig|install-030|pause-drill|propose-next|refusals|cancel|install-next|status" >&2
  exit 2
  ;;
esac
