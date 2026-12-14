#!/usr/bin/env bash
# SOW 3 D1/D2 on MAINNET: the owner's steps on the live escrow, exactly as rehearsed on testnet
# (ops/testnet-owner-rehearsal.sh, evidence/sow3/testnet-owner-rehearsal.md). Run by the OWNER.
# Nothing here runs without typing MAINNET, and every owner transaction needs two of the owner
# account's three keys (GBHB3NAY...BUK2 is 2-of-3, thresholds 2/2/2, since 2026-09-18).
#
#   ops/mainnet-owner.sh STAGE [ARGS]
#
#   status                  the owner's signers and thresholds, the installed code, the pending proposal
#   fetch VERSION           download the wasm the public release workflow built for lumen-drop-vVERSION,
#                           check its sha256 against contracts/lumen-drop/release-pins.txt and its
#                           build attestation (gh attestation verify); nothing is sent
#   upload VERSION          upload that wasm to mainnet, paid by PAYER (any funded key, not the owner)
#   install-030             the ONE-STEP install of 0.3.0 over the running 0.2.0: the last instant
#                           upgrade the escrow will ever accept
#   propose VERSION         propose that version under the seven-day notice (0.3.0 and later)
#   refusals                by simulation only, while a proposal is pending: an early install, an install
#                           of another hash and a second proposal are refused (#15, #16, #13)
#   cancel                  withdraw the pending proposal
#   install VERSION         install the proposed version once its notice has run
#   pause | unpause         the emergency brake on NEW links (claims and returns are never paused)
#   limits                  the limits in force and the pending raise (0.4.0 and later)
#   limits-lower L T        tighten at once to L USDC per link, T USDC in escrow (or set the first limits)
#   limits-propose L T      announce a raise; applicable seven days later, for 14 days
#   limits-apply L T        apply the announced raise (the same two values)
#   limits-cancel           withdraw the pending raise
#   limits-refusal          by simulation only, once limits are in force: a link one unit over the limit
#                           for one link is refused by the contract itself (#17)
#   send FILE               submit an envelope you signed elsewhere (see SIGNING)
#
# SIGNING. With OWNER_KEYS="<identity> <identity>" (two stellar CLI identities of the owner's keys) the
# script signs and sends. Without it, it writes the unsigned envelope to evidence/sow3/mainnet-owner/
# and stops: sign it with two keys elsewhere (Stellar Lab, Transaction > Sign; or LOBSTR), save the
# signed XDR to a file and run `send FILE`, which refuses an envelope whose transaction differs from
# the one built here.
#
# BEFORE AN INSTALL, tell the mainnet Worker which code is coming, or its watchdog halts the sponsor
# when the code changes: set LUMENDROP_WASM_NEXT = "<hash>" in [env.mainnet.vars] of
# apps/sponsor/wrangler.toml and deploy it (npx wrangler deploy --env mainnet). After the install, set
# LUMENDROP_WASM_HASH to the new hash, delete LUMENDROP_WASM_NEXT and deploy again.
#
# Every transaction sent is appended to evidence/sow3/mainnet-owner.md.
set -euo pipefail

S="${STELLAR:-/opt/homebrew/bin/stellar}"
NET=mainnet
ESCROW=CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4
OWNER=GBHB3NAY2ADZ3XAGJNO6UN6GWT2D3PC4DXEQ2SVBGPIX6N6RS4PRBUK2
HORIZON=https://horizon.stellar.org
REPO=getlumenia/lumenia
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
PINS="$ROOT/contracts/lumen-drop/release-pins.txt"
OUT="$ROOT/evidence/sow3/mainnet-owner"
LOG="$ROOT/evidence/sow3/mainnet-owner.md"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT"

now() { date -u +"%Y-%m-%d %H:%M"; }
sha() { shasum -a 256 "$1" | cut -d' ' -f1; }
pin_of() { awk -v v="$1" '$1 == v { print $2 }' "$PINS"; }
wasm_file() { echo "$OUT/lumen_drop-$1.wasm"; }
# A USDC amount ("5", "50.25") as the contract's 7-decimal integer; refuses anything else.
units() {
  python3 -c 'import sys
from decimal import Decimal, InvalidOperation
try:
    d = Decimal(sys.argv[1])
except InvalidOperation:
    sys.exit("not an amount: " + sys.argv[1])
if d < 0 or d != d.quantize(Decimal("0.0000001")):
    sys.exit("amounts are USDC with at most 7 decimals, not negative: " + sys.argv[1])
print(int(d * 10**7))' "$1"
}

log_row() {
  if [ ! -f "$LOG" ]; then
    printf '# Mainnet owner steps (SOW 3)\n\nThe mainnet escrow `%s`, owner `%s` (2-of-3). Written by `ops/mainnet-owner.sh`; each hash opens on stellar.expert.\n\n| UTC | Stage | Signed by | Transaction | Result |\n|---|---|---|---|---|\n' "$ESCROW" "$OWNER" >"$LOG"
  fi
  echo "| $(now) | $1 | $2 | \`$3\` | $4 |" >>"$LOG"
}

confirm() {
  echo "About to: $1 (MAINNET, escrow $ESCROW)."
  read -r -p "Type MAINNET to continue: " answer
  [ "$answer" = "MAINNET" ] || { echo "stopped; nothing was sent" >&2; exit 1; }
}

read_only() { "$S" contract invoke --id "$ESCROW" --source-account "$OWNER" --network "$NET" --send=no -- "$@" 2>/dev/null; }

installed_code() {
  "$S" contract fetch --id "$ESCROW" --network "$NET" --out-file "$WORK/live.wasm" >/dev/null 2>&1
  sha "$WORK/live.wasm"
}

checked_wasm() { # VERSION -> path of a wasm whose hash is the release pin
  local v="$1" f pin
  f="$(wasm_file "$v")"
  pin="$(pin_of "$v")"
  [ -n "$pin" ] || { echo "no pin for $v in $PINS" >&2; exit 1; }
  [ -f "$f" ] || { echo "missing $f: run '$0 fetch $v' first" >&2; exit 1; }
  [ "$(sha "$f")" = "$pin" ] || { echo "$f is $(sha "$f"), the pin for $v is $pin: refusing" >&2; exit 1; }
  echo "$f"
}

# Build an owner call, simulated, unsigned; record its transaction hash.
build_call() { # stage, then the contract call
  local stage="$1"
  shift
  "$S" contract invoke --id "$ESCROW" --source-account "$OWNER" --network "$NET" --build-only -- "$@" >"$WORK/call.raw"
  "$S" tx simulate --source-account "$OWNER" --network "$NET" <"$WORK/call.raw" >"$WORK/call.xdr"
  local file
  file="$OUT/$(printf '%s' "$stage" | tr -c 'A-Za-z0-9._-' '_').unsigned.xdr"
  cp "$WORK/call.xdr" "$file"
  "$S" tx hash --network "$NET" <"$file" >"$file.hash"
  echo "$file"
}

send_signed() { # stage, signed file, signers label
  local stage="$1" file="$2" who="$3" h out
  h="$("$S" tx hash --network "$NET" <"$file")"
  if out="$("$S" tx send --network "$NET" <"$file" 2>&1)"; then
    log_row "$stage" "$who" "$h" "ok"
    echo "   $stage: sent $h"
  else
    log_row "$stage" "$who" "$h" "FAILED: $(echo "$out" | tr '\n' ' ' | cut -c1-160)"
    echo "   $stage: FAILED ($h)" >&2
    echo "$out" >&2
    exit 1
  fi
}

run_owner() { # stage, then the contract call
  local stage="$1"
  shift
  local file
  file="$(build_call "$stage" "$@")" || { echo "   $stage: could not build or simulate; nothing was signed" >&2; exit 1; }
  if [ -z "${OWNER_KEYS:-}" ]; then
    echo "   unsigned envelope: $file"
    echo "   sign it with TWO of the owner's keys, save the signed XDR to a file, then: $0 send <file>"
    return 0
  fi
  read -r k1 k2 _ <<<"$OWNER_KEYS"
  [ -n "${k1:-}" ] && [ -n "${k2:-}" ] || { echo "OWNER_KEYS must name two identities" >&2; exit 1; }
  confirm "$stage, signed by $k1 and $k2"
  "$S" tx sign --sign-with-key "$k1" --network "$NET" <"$file" >"$WORK/s1.xdr"
  "$S" tx sign --sign-with-key "$k2" --network "$NET" <"$WORK/s1.xdr" >"$WORK/s2.xdr"
  send_signed "$stage" "$WORK/s2.xdr" "two keys ($k1, $k2)"
  SENT=1
}
SENT=0

must_refuse() {
  "$S" contract invoke --id "$ESCROW" --source-account "$OWNER" --network "$NET" --build-only -- "$@" >"$WORK/r.raw"
  if "$S" tx simulate --source-account "$OWNER" --network "$NET" <"$WORK/r.raw" >"$WORK/r.xdr" 2>"$WORK/r.err"; then
    echo "ACCEPTED"
  else
    grep -o -E 'Error\(Contract, #[0-9]+\)' "$WORK/r.err" | head -1 || echo "refused: $(tr '\n' ' ' <"$WORK/r.err" | cut -c1-120)"
  fi
}

case "${1:-status}" in
status)
  curl -fsS "$HORIZON/accounts/$OWNER" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("owner thresholds", d["thresholds"], "signers", [(s["key"][:6]+"..."+s["key"][-4:], s["weight"]) for s in d["signers"]])'
  echo "installed code $(installed_code)"
  echo "pending upgrade $(read_only pending_upgrade || echo '(no pending_upgrade: 0.2.0, which installs in one step)')"
  echo "paused $(read_only paused)"
  ;;
fetch)
  v="${2:?fetch VERSION}"
  pin="$(pin_of "$v")"
  [ -n "$pin" ] || { echo "no pin for $v in $PINS" >&2; exit 1; }
  gh release download "lumen-drop-v$v" --repo "$REPO" --pattern "lumen_drop-$v.wasm" --dir "$WORK/dl" --clobber
  f="$WORK/dl/lumen_drop-$v.wasm"
  [ "$(sha "$f")" = "$pin" ] || { echo "the release's wasm is $(sha "$f"), the pin for $v is $pin: refusing" >&2; exit 1; }
  gh attestation verify "$f" --repo "$REPO" >/dev/null || { echo "the build attestation does not verify: refusing" >&2; exit 1; }
  cp "$f" "$(wasm_file "$v")"
  echo "   $v: $(wasm_file "$v") = $pin, built and attested by the public workflow"
  ;;
upload)
  v="${2:?upload VERSION}"
  f="$(checked_wasm "$v")"
  : "${PAYER:?set PAYER to a funded stellar identity that pays the upload (not an owner key)}"
  confirm "upload the $v wasm ($(sha "$f" | cut -c1-12)...), paid by $PAYER"
  h="$("$S" contract upload --wasm "$f" --source-account "$PAYER" --network "$NET" 2>"$WORK/up.err")" || { cat "$WORK/up.err" >&2; exit 1; }
  log_row "upload $v" "$PAYER (payer)" "wasm $h" "ok"
  echo "   uploaded: $h"
  ;;
install-030)
  f="$(checked_wasm 0.3.0)"
  [ "$(installed_code)" != "$(sha "$f")" ] || { echo "0.3.0 is already installed"; exit 0; }
  echo "   reminder: LUMENDROP_WASM_NEXT = \"$(sha "$f")\" must be live on the mainnet Worker first"
  run_owner "install 0.3.0 (one step, over 0.2.0)" upgrade --new_wasm_hash "$(sha "$f")" --operator "$OWNER"
  [ "$SENT" = 0 ] || [ "$(installed_code)" = "$(sha "$f")" ] || { echo "the escrow does not run 0.3.0 after the install" >&2; exit 1; }
  [ "$SENT" = 0 ] || echo "   NEXT: set LUMENDROP_WASM_HASH = \"$(sha "$f")\" for the mainnet Worker, delete LUMENDROP_WASM_NEXT, deploy"
  ;;
propose)
  v="${2:?propose VERSION}"
  f="$(checked_wasm "$v")"
  run_owner "propose $v" propose_upgrade --new_wasm_hash "$(sha "$f")" --operator "$OWNER"
  ;;
refusals)
  pend="$(read_only pending_upgrade || true)"
  [ -n "$pend" ] && [ "$pend" != "null" ] || { echo "nothing is pending: propose first (the refusals are the timelock's)" >&2; exit 1; }
  ph="$(echo "$pend" | python3 -c 'import json,sys; print(json.load(sys.stdin)["wasm_hash"])')"
  other="$(printf 'not-a-release-%s' "$(date +%s)" | shasum -a 256 | cut -d' ' -f1)"
  for row in "early install of the proposed hash|15|upgrade --new_wasm_hash $ph --operator $OWNER" \
             "install of another hash|16|upgrade --new_wasm_hash $other --operator $OWNER" \
             "second proposal while one is pending|13|propose_upgrade --new_wasm_hash $other --operator $OWNER"; do
    what="${row%%|*}"; rest="${row#*|}"; code="${rest%%|*}"; call="${rest#*|}"
    # shellcheck disable=SC2086
    got="$(must_refuse $call)"
    log_row "refusal: $what" "none (simulated)" "no transaction" "$( [ "$got" = "Error(Contract, #$code)" ] && echo "refused, as it must be: $got" || echo "UNEXPECTED: $got")"
    echo "   $what: $got"
  done
  ;;
cancel)
  run_owner "cancel the pending proposal" cancel_upgrade --operator "$OWNER"
  if [ "$SENT" = 1 ]; then p="$(read_only pending_upgrade || true)"; [ -z "$p" ] || [ "$p" = "null" ] || { echo "still pending after cancel: $p" >&2; exit 1; }; fi
  ;;
install)
  v="${2:?install VERSION}"
  f="$(checked_wasm "$v")"
  echo "   reminder: LUMENDROP_WASM_NEXT = \"$(sha "$f")\" must be live on the mainnet Worker first"
  run_owner "install $v" upgrade --new_wasm_hash "$(sha "$f")" --operator "$OWNER"
  [ "$SENT" = 0 ] || [ "$(installed_code)" = "$(sha "$f")" ] || { echo "the escrow does not run $v after the install" >&2; exit 1; }
  [ "$SENT" = 0 ] || echo "   NEXT: set LUMENDROP_WASM_HASH = \"$(sha "$f")\" for the mainnet Worker, delete LUMENDROP_WASM_NEXT, deploy"
  ;;
pause)
  run_owner "pause" pause --caller "$OWNER"
  [ "$SENT" = 0 ] || [ "$(read_only paused)" = "true" ] || { echo "not paused after pause" >&2; exit 1; }
  ;;
unpause)
  run_owner "unpause" unpause --caller "$OWNER"
  [ "$SENT" = 0 ] || [ "$(read_only paused)" = "false" ] || { echo "still paused after unpause" >&2; exit 1; }
  ;;
limits)
  echo "in force $(read_only limits || echo '(no limits function: before 0.4.0)')"
  echo "pending $(read_only pending_limits || echo '(none)')"
  ;;
limits-lower | limits-propose | limits-apply)
  l="$(units "${2:?$1 PER_LINK_USDC TOTAL_USDC}")"
  t="$(units "${3:?$1 PER_LINK_USDC TOTAL_USDC}")"
  fn="${1#limits-}"
  case "$fn" in lower) fn=lower_limits ;; propose) fn=propose_limits ;; apply) fn=apply_limits ;; esac
  run_owner "$1 $2 per link, $3 in escrow" "$fn" --per_link "$l" --total "$t" --operator "$OWNER"
  [ "$SENT" = 0 ] || { echo "   in force $(read_only limits)"; echo "   pending $(read_only pending_limits || echo '(none)')"; }
  ;;
limits-cancel)
  run_owner "cancel the pending limits raise" cancel_limits --operator "$OWNER"
  ;;
limits-refusal)
  l="$(read_only limits | python3 -c 'import json,sys; print(json.load(sys.stdin)["per_link"])' 2>/dev/null || true)"
  [ -n "$l" ] || { echo "no limits in force: 0.4.0 and a first limits-lower come first" >&2; exit 1; }
  # The limit is checked before the token is asked for anything, so the caller needs no USDC.
  got="$(must_refuse deposit --from "$OWNER" --link "$(openssl rand -hex 32)" --amount "$((l + 1))" --expiry "$(($(date +%s) + 86400))")"
  what="a link of $((l + 1)) units, one over the limit of $l (7 decimals)"
  log_row "refusal: $what" "none (simulated)" "no transaction" "$( [ "$got" = "Error(Contract, #17)" ] && echo "refused, as it must be: $got" || echo "UNEXPECTED: $got")"
  echo "   $what: $got"
  ;;
send)
  file="${2:?send FILE}"
  want=""
  for hf in "$OUT"/*.unsigned.xdr.hash; do
    [ -f "$hf" ] || continue
    if [ "$("$S" tx hash --network "$NET" <"$file")" = "$(cat "$hf")" ]; then want="$(basename "$hf" .unsigned.xdr.hash)"; fi
  done
  [ -n "$want" ] || { echo "this envelope's transaction was not built by this script: refusing" >&2; exit 1; }
  confirm "send the signed envelope for stage '$want'"
  send_signed "$want" "$file" "signed elsewhere"
  ;;
*)
  echo "usage: $0 status|fetch V|upload V|install-030|propose V|refusals|cancel|install V|pause|unpause|limits|limits-lower L T|limits-propose L T|limits-apply L T|limits-cancel|limits-refusal|send FILE" >&2
  exit 2
  ;;
esac
