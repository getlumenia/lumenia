#!/usr/bin/env bash
# SOW 3 D1/D2 on MAINNET: the owner's steps on the live escrow, exactly as rehearsed on testnet
# (ops/testnet-owner-rehearsal.sh, evidence/sow3/testnet-owner-rehearsal.md). Run by the OWNER.
# Nothing here runs without typing MAINNET, and every owner transaction needs two of the owner
# account's three keys (GBHB3NAY...BUK2 is 2-of-3, thresholds 2/2/2, since 2026-09-18).
#
#   ops/mainnet-owner.sh STAGE [ARGS]
#
#   next                    THE ONE TO USE for the way to 0.4.0 and its first limits: reads the ledger, says which
#                           step comes next, and takes it, both signatures included. Run it again after
#                           anything that went wrong, and again on the day the notice has run (from a
#                           quarter of an hour before it, it waits); a step that is done is not repeated.
#                           The first limits are 5 USDC for one link and 50 USDC in the whole escrow;
#                           LIMITS="PER_LINK TOTAL" takes others. Last it puts the links that are older than
#                           the sponsor's list on it, so that they go home too. The stages below are its parts.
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
#   limits-refusal          once limits are in force: writes down what the escrow says they are and, by
#                           simulation only, that it refuses a link one unit over the limit for one (#17)
#   sign [FILE]             both signatures of the newest envelope (or FILE) in one go, then send it: the first
#                           key signs here, the second in Stellar Laboratory (see SIGNING)
#   check FILE              what an envelope does, whose signatures it carries, and whether it is ready to
#                           send; reads only
#   send FILE               submit an envelope you signed elsewhere (see SIGNING); refuses what `check` refuses
#
# SIGNING. With OWNER_KEYS="<identity> <identity>" (two stellar CLI identities of the owner's keys) the
# script signs and sends. Without it, a stage writes the unsigned envelope to evidence/sow3/mainnet-owner/
# and stops. `sign` then does the rest (`next` does both): it signs with the first key (OWNER_KEY, default
# lumenia-owner), checks everything that can be checked with one signature, puts the text on the
# clipboard, says what to do in Laboratory, waits, reads the clipboard itself, checks what came back and
# sends it. Reading the clipboard is its job because a person who copies the next command from a list
# overwrites the signature with it.
#
# In Laboratory (lab.stellar.org, Transactions > Import transaction, network Mainnet): with one signature
# of two the page already says "All required signatures are included" and offers "Submit transaction". It
# does not know that this account needs two. Choose "2 Sign transaction" on the right instead, then
# "Wallet extension", and copy the result with its box switched from JSON to XDR. In that order: an
# envelope with no signature yet has to be simulated there first, which changes it. The same button is
# there after signing: it stays unpressed, because what is sent from here is also written down here. (If it
# was pressed, nothing is lost: `next`, run again, finds the transaction on the ledger and records it.)
#
# `check` and `send` do the last part for a file that was signed some other way. Both refuse an envelope
# whose transaction differs from the one built here, one whose sequence number is used, and one that is
# not signed for mainnet by exactly two of the owner's keys.
#
# BEFORE AN INSTALL, tell the mainnet Worker which code is coming, or its watchdog halts the sponsor
# when the code changes: set LUMENDROP_WASM_NEXT = "<hash>" in [env.mainnet.vars] of
# apps/sponsor/wrangler.toml, commit, and deploy it with that commit's name (npx wrangler deploy --env
# mainnet --tag "$(git rev-parse --short HEAD)"). The script reads the commit the Worker runs from its
# /health, and neither signs nor sends an install that commit does not announce. After the install, set LUMENDROP_WASM_HASH to the new hash, delete LUMENDROP_WASM_NEXT and deploy again.
#
# Every transaction sent is appended to evidence/sow3/mainnet-owner.md.
set -euo pipefail

S="${STELLAR:-/opt/homebrew/bin/stellar}"
NET=mainnet
ESCROW=CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4
OWNER=GBHB3NAY2ADZ3XAGJNO6UN6GWT2D3PC4DXEQ2SVBGPIX6N6RS4PRBUK2
HORIZON=https://horizon.stellar.org
WORKER=https://lumenia-sponsor-mainnet.avakit.workers.dev
REPO=getlumenia/lumenia
RUNS_020="${RUNS_020:-38941538b964af2110a6fd2fae4c1c3de2ff6585ef0da5d1a59de2ce29edec6a}" # LumenDrop 0.2.0, built before there were releases
BID=10000 # stroops offered to get into a ledger, 0.001 XLM; the CLI's 100 is the least that ever gets in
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
# And back: 50000000 is 5, 502500000 is 50.25.
usdc() { python3 -c 'import sys; whole, part = divmod(int(sys.argv[1]), 10**7); print(("%d.%07d" % (whole, part)).rstrip("0").rstrip("."))' "$1"; }

log_row() {
  if [ ! -f "$LOG" ]; then
    printf '# Mainnet owner steps (SOW 3)\n\nThe mainnet escrow `%s`, owner `%s` (2-of-3). Written by `ops/mainnet-owner.sh`; each hash opens on stellar.expert.\n\n| UTC | Stage | Signed by | Transaction | Result |\n|---|---|---|---|---|\n' "$ESCROW" "$OWNER" >"$LOG"
  fi
  echo "| $(now) | $1 | $2 | \`$3\` | $4 |" >>"$LOG"
}

# The word before anything leaves. Asked until it is there or somebody stops: a slip or an Enter too many
# must not end a round that has both signatures. The dotted I is what a Turkish keyboard types.
KEPT=""
# Keys pressed while nothing was asked (an Enter to see whether it is alive) must not answer the next question.
forget_typed() { [ ! -t 0 ] || python3 -c 'import sys, termios; termios.tcflush(sys.stdin, termios.TCIFLUSH)' 2>/dev/null || true; }
confirm() {
  local answer
  forget_typed
  echo "About to: $1 (MAINNET, escrow $ESCROW)."
  while read -r -p "Type MAINNET to continue (q stops): " answer; do
    case "$answer" in
      MAINNET | mainnet | Mainnet | MAİNNET | maınnet | Maınnet) return 0 ;;
      q | Q) break ;;
    esac
  done
  echo "   stopped; nothing was sent${KEPT:+. Both signatures are kept; to send it later: $0 send $KEPT (or the same command again)}" >&2
  exit 1
}

# The CLI, started outside the home folder: below it, it finds ~/.stellar and repeats two lines about that for every
# identity, some fifty in one call, with a command nobody should run between two signatures.
cli() { (cd "$WORK" && "$S" "$@"); }

read_only() { "$S" contract invoke --id "$ESCROW" --source-account "$OWNER" --network "$NET" --send=no -- "$@" 2>/dev/null; }

# The hash of the code the escrow runs; nothing, and 1, when the RPC does not answer.
installed_code() {
  rm -f "$WORK/live.wasm"
  "$S" contract fetch --id "$ESCROW" --network "$NET" --out-file "$WORK/live.wasm" >/dev/null 2>&1 && sha "$WORK/live.wasm"
}
runs() { [ "$(installed_code)" = "$1" ]; } # HASH
on_ledger() { "$S" contract fetch --wasm-hash "$1" --network "$NET" --out-file "$WORK/code.wasm" >/dev/null 2>&1; } # HASH
pending_hash() { read_only pending_upgrade | python3 -c 'import json,sys; print((json.load(sys.stdin) or {}).get("wasm_hash", ""))' 2>/dev/null; }
proposed() { [ "$(pending_hash)" = "$1" ]; } # HASH
# The limits in force, "PER_LINK TOTAL" in the contract's units, or "none"; nothing, and 1, without an answer.
limits_now() {
  read_only limits | python3 -c 'import json,sys
d = json.load(sys.stdin)
print("none" if d is None else "%d %d" % (int(d["per_link"]), int(d["total"])))' 2>/dev/null
}
limited() { [ "$(limits_now)" = "$1 $2" ]; } # PER_LINK TOTAL
# What was just sent can take the RPC a ledger or two to show.
within_a_minute() { # COMMAND...
  local _
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
    if "$@"; then return 0; fi
    sleep 5
  done
  return 1
}
# Until a moment by the clock on the wall. One long `sleep` would stop counting while the computer sleeps.
wait_until() { # UNIX TIME
  local left
  while left=$(($1 - $(date +%s))) && [ "$left" -gt 0 ]; do
    [ ! -t 1 ] || printf '\r   %2d min %02d s left ' "$((left / 60))" "$((left % 60))"
    sleep "$((left < 5 ? left : 5))"
  done
  [ ! -t 1 ] || echo
}
local_time() { python3 -c 'import sys,time; print(time.strftime("%Y-%m-%d %H:%M", time.localtime(int(sys.argv[1]))))' "$1"; }
# What the record has where a transaction would be: the ledger it was read or simulated at, when the RPC says.
at_ledger() {
  local n
  n="$("$S" ledger latest --network "$NET" --output json 2>/dev/null | python3 -c 'import json,sys; print(int(json.load(sys.stdin)["sequence"]))' 2>/dev/null)" || n=""
  echo "${n:+ledger $n, }no transaction"
}
# After an install, what the escrow says about itself, read back and written down: nothing is pending and
# the owner did not change (SOW 3 D1). Read-only. An answer that is lost, or comes from a node that has not
# seen the install yet, is asked for again before it is written down as what the escrow says.
read_back() { # WHAT HASH
  local pend owner said try
  for try in 1 2 3 4 5 6; do
    pend="$(read_only pending_upgrade || echo '(no answer)')"
    owner="$(read_only get_owner | tr -d '"' || echo '(no answer)')"
    if [ "$pend" = null ] && [ "$owner" = "$OWNER" ]; then said="nothing pending, the owner unchanged"; break; fi
    said="NOT as expected: read the escrow before anything else"
    [ "$try" = 6 ] || sleep 5
  done
  log_row "read back $1" "none (read)" "$(at_ledger)" "runs ${2:0:12}..., pending_upgrade $pend, get_owner $owner: $said"
  echo "   read back: pending_upgrade $pend, get_owner $owner ($said)"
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

fetch_wasm() { # VERSION
  local v="$1" pin f
  pin="$(pin_of "$v")"
  [ -n "$pin" ] || { echo "no pin for $v in $PINS" >&2; exit 1; }
  gh release download "lumen-drop-v$v" --repo "$REPO" --pattern "lumen_drop-$v.wasm" --dir "$WORK/dl" --clobber
  f="$WORK/dl/lumen_drop-$v.wasm"
  [ "$(sha "$f")" = "$pin" ] || { echo "the release's wasm is $(sha "$f"), the pin for $v is $pin: refusing" >&2; exit 1; }
  gh attestation verify "$f" --repo "$REPO" >/dev/null || { echo "the build attestation does not verify: refusing" >&2; exit 1; }
  cp "$f" "$(wasm_file "$v")"
  echo "   $v: $(wasm_file "$v") = $pin, built and attested by the public workflow"
}

upload_wasm() { # VERSION; whoever calls it has asked
  local v="$1" f h
  f="$(checked_wasm "$v")" || exit 1
  log_row "upload $v" "$PAYER (payer)" "wasm $(sha "$f")" "sent, waiting for the ledger"
  echo "   sending the file of $v; this can take a minute, do not interrupt it"
  if ! h="$("$S" contract upload --wasm "$f" --source-account "$PAYER" --network "$NET" --inclusion-fee "$BID" 2>"$WORK/up.err")"; then
    log_row "upload $v" "$PAYER (payer)" "wasm $(sha "$f")" "FAILED: $(reason "$(cat "$WORK/up.err")")"
    cat "$WORK/up.err" >&2
    echo "   run this again: what did land is not paid for twice" >&2
    exit 1
  fi
  log_row "upload $v" "$PAYER (payer)" "wasm $h" "ok"
  echo "   uploaded: $h"
}

# What putting a file on the ledger costs at most, in XLM, asked by simulation.
upload_price() { # VERSION
  "$S" contract upload --wasm "$(wasm_file "$1")" --source-account "$OWNER" --network "$NET" --inclusion-fee "$BID" --build-only >"$WORK/p.raw" 2>/dev/null &&
    "$S" tx simulate --source-account "$OWNER" --network "$NET" <"$WORK/p.raw" >"$WORK/p.xdr" 2>/dev/null &&
    "$S" tx decode <"$WORK/p.xdr" 2>/dev/null | python3 -c 'import json,sys; print("%.2f" % (int(json.load(sys.stdin)["tx"]["tx"]["fee"]) / 1e7 + 0.005))' 2>/dev/null
}

# The files of these versions on the ledger, paid by PAYER: the ones that are missing, after one question.
put_files() { # VERSION...
  local v price cost=0 missing="" names
  for v in "$@"; do on_ledger "$(pin_of "$v")" || missing="$missing $v"; done
  [ -n "$missing" ] || return 0
  names="${missing# }"
  names="${names// / and }"
  echo "   the contract file of $names has to be on the ledger first, and is not there yet"
  for v in $missing; do
    [ -f "$(wasm_file "$v")" ] || fetch_wasm "$v"
    checked_wasm "$v" >/dev/null || exit 1
    price="$(upload_price "$v")" || { echo "   the RPC does not answer: run this again in a minute" >&2; exit 1; }
    cost="$(python3 -c 'import sys; print("%.2f" % (float(sys.argv[1]) + float(sys.argv[2])))' "$cost" "$price")"
  done
  payer_has "$(python3 -c 'import sys; print("%.2f" % (float(sys.argv[1]) + 1))' "$cost")" || exit 1
  confirm "put the contract file of $names on the ledger, for at most $cost XLM from $PAYER"
  for v in $missing; do upload_wasm "$v"; done
}

# The payer of the uploads: there, and with enough in it. Says what is missing and returns 1.
payer_has() { # XLM
  local key has
  key="$("$S" keys address "$PAYER" 2>/dev/null)" || key=""
  if [ -z "$key" ]; then
    echo "   there is no account called $PAYER on this computer yet. Make it, and send 75 XLM to the address the second line prints:"
    echo "      stellar keys generate $PAYER --network mainnet"
    echo "      stellar keys address $PAYER"
    return 1
  fi
  has="$(curl -sS --max-time 20 "$HORIZON/accounts/$key" 2>/dev/null | python3 -c 'import json,sys
d = json.load(sys.stdin)
print(0 if d.get("status") == 404 else next(b["balance"] for b in d["balances"] if b["asset_type"] == "native"))' 2>/dev/null)" || has=""
  [ -n "$has" ] || { echo "   Horizon does not say what $PAYER holds: run this again in a minute"; return 1; }
  python3 -c 'import sys; sys.exit(float(sys.argv[1]) < float(sys.argv[2]))' "$has" "$1" ||
    { echo "   $PAYER holds $has XLM and this needs $1. Send it more, then run this again: $key"; return 1; }
  echo "   paid by $PAYER ($key), which holds $has XLM"
}

# The CLI's reason in one line, without the notes it prints before it.
reason() { printf '%s' "$1" | grep -v -E 'local config was found|config migrate' | tr '\n' ' ' | sed 's/.*error: //' | cut -c1-160; }

# Build an owner call, simulated, unsigned; record its transaction hash. It runs inside $( ), where
# bash forgets `set -e`, so every step says for itself that it failed: until 2026-12-15 a refused
# simulation left an empty file here and the script called it an envelope to sign.
build_call() { # stage, then the contract call
  local stage="$1" file
  shift
  file="$OUT/$(printf '%s' "$stage" | tr -c 'A-Za-z0-9._-' '_').unsigned.xdr"
  rm -f "$file" "$file.hash"
  # What the CLI says is shown when it fails, its reason alone, and not at all when it does not.
  cli contract invoke --id "$ESCROW" --source-account "$OWNER" --network "$NET" --inclusion-fee "$BID" --build-only -- "$@" >"$WORK/call.raw" 2>"$WORK/call.err" ||
    { echo "   $(reason "$(cat "$WORK/call.err")")" >&2; return 1; }
  cli tx simulate --source-account "$OWNER" --network "$NET" <"$WORK/call.raw" >"$WORK/call.xdr" 2>"$WORK/call.err" ||
    { echo "   $(reason "$(cat "$WORK/call.err")")" >&2; return 1; }
  [ -s "$WORK/call.xdr" ] || return 1
  cli tx hash --network "$NET" <"$WORK/call.xdr" >"$WORK/call.hash" || return 1
  cp "$WORK/call.xdr" "$file" && cp "$WORK/call.hash" "$file.hash" || return 1
  echo "$file"
}

# What an envelope does and who signed it, as five lines: the call, the code it names (or a dash), the
# amounts it names (or a dash), the owner's keys that have not signed, and "ok", "no" or "later" with a sentence about its signatures and
# its sequence number. Returns 2 when it cannot tell, because an answer is missing. A signature names its key by
# the key's last four bytes; whether it is genuine, and made for this network, node can tell.
read_envelope() { # FILE HASH
  local account
  account="$(curl -fsS --max-time 20 "$HORIZON/accounts/$OWNER" 2>/dev/null)" || account=""
  case "$account" in '{'*) ;; *) echo "   Horizon does not answer just now. Nothing is wrong with the file" >&2; return 2 ;; esac
  "$S" tx decode <"$1" 2>/dev/null | python3 -c 'import base64, json, subprocess, sys
account, digest = json.loads(sys.argv[1]), sys.argv[2]
raw = lambda key: base64.b32decode(key)[1:-2]
owner = {raw(s["key"])[-4:].hex(): s["key"] for s in account["signers"] if s["key"][0] == "G" and s["weight"] > 0}
short = lambda key: key[:6] + "..." + key[-4:]
try:
    envelope = json.load(sys.stdin)["tx"]
    call = envelope["tx"]["operations"][0]["body"]["invoke_host_function"]["host_function"]["invoke_contract"]
    signatures = envelope["signatures"]
    hints = [s["hint"] for s in signatures]
except Exception:
    sys.exit("   this envelope is not a contract call")
VERIFY = """const c = require("node:crypto"); const [key, digest, signature] = process.argv.slice(1).map((h) => Buffer.from(h, "hex"));
const k = c.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key]), format: "der", type: "spki" });
process.exit(signature.length === 64 && c.verify(null, digest, k, signature) ? 0 : 3)"""
def genuine(s):
    try:
        return subprocess.run(["node", "-e", VERIFY, raw(owner[s["hint"]]).hex(), digest, s["signature"]], capture_output=True, timeout=20).returncode != 3
    except (OSError, subprocess.TimeoutExpired):
        return True  # no node here: the network will say
print(call["function_name"])
print(next((a["bytes"] for a in call["args"] if isinstance(a, dict) and "bytes" in a), "-"))
print(" and ".join("%s (%g USDC)" % (a["i128"], int(a["i128"]) / 1e7) for a in call["args"] if isinstance(a, dict) and "i128" in a) or "-")
print(" or ".join(short(key) for hint, key in owner.items() if hint not in hints) or "-")
foreign = [h for h in hints if h not in owner]
names = " and ".join(short(owner[h]) for h in dict.fromkeys(hints) if h in owner)
ahead = int(envelope["tx"]["seq_num"]) - int(account["sequence"])
if ahead < 1:
    print("no its sequence number is used: it was sent already, or the owner account has sent something else since. Read status before anything else")
elif ahead > 1:
    print("later Horizon has not seen the last transaction of the owner account yet. Nothing is wrong with the file")
elif foreign:
    print("no signed by a key that is not one of the owner account: the last bytes are " + ", ".join(foreign))
elif not hints:
    print("no nobody has signed it yet")
elif len(set(hints)) < len(hints):
    print("no signed twice with the same key, " + short(owner[max(hints, key=hints.count)]) + ". The second signature has to come from another of the three")
elif len(hints) < 2:
    print("no signed by " + names + " only; one more of the owner account is needed")
elif len(hints) > 2:
    print("no signed by three keys; the network refuses a signature it does not need. Two are enough")
elif not all(genuine(s) for s in signatures):
    print("no a signature is not valid on mainnet: was Laboratory set to Mainnet?")
else:
    print("ok signed by " + names)' "$account" "$2"
}

# An install changes the code of the escrow, and a Worker nobody told halts the sponsor for that, claims
# and take-backs included. Its /health names the commit it was deployed from: that commit has to
# announce this very code. Returns 2 when the Worker does not answer.
worker_expects() { # HASH
  local tag vars
  tag="$(curl -fsS --max-time 20 "$WORKER/health" 2>/dev/null | python3 -c 'import json,sys; d=json.load(sys.stdin); print("halted" if d["halt"]["halted"] else d["version"]["tag"])' 2>/dev/null)" || { echo "the mainnet Worker does not say how it is ($WORKER/health)"; return 2; }
  [ "$tag" != halted ] || { echo "the mainnet sponsor is halted: find out why before anything else"; return 1; }
  case "$tag" in '' | None | *[!0-9a-f]*) echo "the mainnet Worker does not name its commit: deploy it again with --tag <commit>"; return 1 ;; esac
  vars="$(git -C "$ROOT" show "$tag:apps/sponsor/wrangler.toml" 2>/dev/null | sed -n '/^\[env\.mainnet\.vars\]/,/^\[/p')" || vars=""
  [ -n "$vars" ] || { echo "the mainnet Worker runs commit $tag, which is not in this checkout: git pull, then again"; return 1; }
  if ! grep -E "^LUMENDROP_WASM_(NEXT|HASH) = \"$1\"" <<<"$vars" >/dev/null; then
    echo "the mainnet Worker (commit $tag) was not told about ${1:0:12}...: it would halt the sponsor. Deploy it with LUMENDROP_WASM_NEXT = \"$1\" first"
    return 1
  fi
  echo "the mainnet Worker (commit $tag) expects this code"
}

# A secret key or a seed phrase, which is what is on a clipboard right after a key was moved to a wallet.
looks_secret() { # FILE
  tr '\n\r\t' '   ' <"$1" | LC_ALL=C grep -cE '(^|[^A-Z2-7])S[A-Z2-7]{55}([^A-Z2-7]|$)|(^| )([a-z]{3,8} +){11}[a-z]{3,8}( |$)' >/dev/null
}

# Everything an envelope is asked before it is sent. Sets STAGE, CALL, CODE, AMOUNTS and OTHERS; says what is wrong
# and returns 1, or 2 when only an answer is missing and the same file can be right in a minute. With
# `none` or `one` it carries that many signatures yet, and all the rest has to be right.
ready_to_send() { # FILE [none|one]
  local file="$1" h hf lines verdict worker rc=0
  STAGE=""
  [ -f "$file" ] || { echo "   there is no file $file"; return 1; }
  if ! h="$("$S" tx hash --network "$NET" <"$file" 2>/dev/null)"; then
    if looks_secret "$file"; then
      echo "   that is a SECRET KEY or a seed phrase. It is neither shown nor kept"
      return 1
    fi
    echo "   this is not a transaction envelope as XDR text (from Laboratory: switch the box from JSON to XDR before copying). It starts with:"
    echo "      $(head -c 60 "$file" | LC_ALL=C tr -d '\000-\037')"
    return 1
  fi
  for hf in "$OUT"/*.unsigned.xdr.hash; do
    [ -s "$hf" ] || continue
    if [ "$h" = "$(cat "$hf")" ]; then STAGE="$(basename "$hf" .unsigned.xdr.hash)"; fi
  done
  [ -n "$STAGE" ] || { echo "   this envelope's transaction was not built by this script (or the stage was built again since): refusing"; return 1; }
  lines="$(read_envelope "$file" "$h" 2>&1)" || { rc=$?; echo "$lines"; return "$rc"; }
  { read -r CALL; read -r CODE; read -r AMOUNTS; read -r OTHERS; read -r verdict; } <<<"$lines"
  echo "   stage:      $STAGE"
  echo "   call:       $CALL$([ "$CODE" = - ] || echo " ${CODE:0:12}...")$([ "$AMOUNTS" = - ] || echo " $AMOUNTS")"
  echo "   signatures: ${verdict#* }"
  [ "${verdict%% *}" != later ] || return 2
  case "${2:-both} $verdict" in
  "none no nobody has signed it"* | "one no signed by "*" only; one more"* | "both ok "*) ;;
  *) return 1 ;;
  esac
  if [ "$CALL" = upgrade ]; then
    worker="$(worker_expects "$CODE")" || { rc=$?; echo "   worker:     $worker"; return "$rc"; }
    echo "   worker:     $worker"
  fi
}

send_signed() { # stage, signed file, signers label
  local stage="$1" file="$2" who="$3" h out
  h="$(cli tx hash --network "$NET" <"$file")"
  # Written down before it leaves: an interrupted wait must not look like nothing happened.
  log_row "$stage" "$who" "$h" "sent, waiting for the ledger"
  echo "   $stage: sending $h"
  echo "   this can take a minute; do not interrupt it (if you did: '$0 status' says whether it landed)"
  if out="$("$S" tx send --network "$NET" <"$file" 2>&1)"; then
    log_row "$stage" "$who" "$h" "ok"
    echo "   $stage: landed"
    sleep 6 # the RPC is several nodes, and for a moment one of them can still answer from the ledger before
  else
    log_row "$stage" "$who" "$h" "FAILED: $(reason "$out")"
    echo "   $stage: FAILED ($h)" >&2
    echo "   $(reason "$out")" >&2
    # A pair of signatures is kept for an answer that did not come. What the network itself refused is refused again,
    # whoever sends it: it is built and signed anew. Two are the exception: a bid that was too low for that minute, and
    # a sequence number, which a node that is behind calls wrong (whether it is used is asked before every send).
    case "$out" in *TxInsufficientFee* | *TxBadSeq*) ;; *Tx[ABDFIMNST][a-z]*) rm -f "$file" ;; esac
    echo "   It can still have landed if only the answer came too late: '$0 status' says so. If it did not," >&2
    echo "   run '$0 next' again: one transaction is never applied twice, and signatures that are good are kept." >&2
    echo "   (A stage of its own: '$0 send $file'. On TxBadSeq build the stage again.)" >&2
    exit 1
  fi
}

# Whether the ledger has this transaction, and it worked.
landed() { [ "$(curl -fsS --max-time 20 "$HORIZON/transactions/$1" 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["successful"])' 2>/dev/null)" = True ]; } # HASH
# A run that was cut off after sending, or a transaction sent from the page itself, leaves its row open or has none.
# The next run asks the ledger about the envelope it built, and writes down what it finds.
settle() { # STAGE
  local name h
  name="$(printf '%s' "$1" | tr -c 'A-Za-z0-9._-' '_')"
  h="$(cat "$OUT/$name.unsigned.xdr.hash" 2>/dev/null)" || return 0
  ! grep -F "| \`$h\` | ok" "$LOG" >/dev/null 2>&1 || return 0
  landed "$h" || return 0
  log_row "$name" "two of the owner's keys" "$h" "ok, read from the ledger by a later run"
  echo "   $1: it is on the ledger ($h)"
}

# What `send` and `sign` do once an envelope is ready.
send_ready() { # FILE, signers label
  confirm "send the signed envelope for stage '$STAGE'"
  send_signed "$STAGE" "$1" "$2"
  [ "$CALL" = upgrade ] || return 0
  within_a_minute runs "$CODE" || { echo "   the escrow does not show ${CODE:0:12}... yet: run '$0 next' again in a minute" >&2; exit 1; }
  echo "   the escrow runs ${CODE:0:12}... now"
  read_back "after the install" "$CODE"
  echo "   not yours, for the mainnet Worker's next deploy: LUMENDROP_WASM_HASH = \"$CODE\", and the next release or nothing in LUMENDROP_WASM_NEXT"
  echo "   A mail about this comes within a quarter of an hour and tells you to halt if it was not you. It was: do nothing"
}

# The same for an envelope on its way through the signatures, with patience for a Horizon or a Worker that
# does not answer. What was said is in $WORK/said; when it is a no, it is shown and the script ends.
right_so_far() { # FILE none|one
  local try rc
  for try in 1 2 3 4 5 6; do
    rc=0
    ready_to_send "$1" "$2" >"$WORK/said" || rc=$?
    [ "$rc" != 0 ] || return 0
    [ "$rc" = 2 ] && [ "$try" != 6 ] || break
    [ "$try" != 1 ] || { cat "$WORK/said"; echo "   asking again for a minute"; }
    sleep 10
  done
  cat "$WORK/said" >&2
  echo "   nothing was sent" >&2
  exit 1
}

# Both signatures of an envelope, kept by a run that was stopped or cut off, and still good. What was said is in
# $WORK/said. When an answer stays away for a minute the script ends, before the pair is thrown away for that.
kept_pair() { # UNSIGNED FILE
  local two="${1%.unsigned.xdr}.signed.xdr" try rc
  [ -s "$1" ] && [ -f "$two" ] || return 1
  for try in 1 2 3 4 5 6; do
    rc=0
    ready_to_send "$two" >"$WORK/said" 2>&1 || rc=$?
    [ "$rc" = 2 ] || return "$rc"
    [ "$try" = 6 ] || sleep 10
  done
  cat "$WORK/said" >&2
  echo "   both signatures of this are kept, and nothing was sent: run '$0 next' again in a minute" >&2
  exit 1
}

# A wallet can hand back its own signature alone: then the first one is put beside it again.
with_first() { # FILE ONE
  [ "$("$S" tx hash --network "$NET" <"$1" 2>/dev/null)" = "$("$S" tx hash --network "$NET" <"$2" 2>/dev/null)" ] || return 0
  "$S" tx decode <"$1" >"$WORK/got.json" 2>/dev/null || return 0
  "$S" tx decode <"$2" >"$WORK/one.json" 2>/dev/null || return 0
  python3 -c 'import json, sys
got, one = (json.load(open(path)) for path in sys.argv[1:3])
theirs, ours = got["tx"]["signatures"], one["tx"]["signatures"]
if all(s in theirs for s in ours):
    sys.exit(1)
got["tx"]["signatures"] = ours + theirs
json.dump(got, sys.stdout)' "$WORK/got.json" "$WORK/one.json" >"$WORK/both.json" 2>/dev/null || return 0
  if "$S" tx encode <"$WORK/both.json" >"$WORK/both.xdr" 2>/dev/null; then cp "$WORK/both.xdr" "$1"; fi
}

# Both signatures of one envelope, and then it is sent: the first key signs here, the second in a browser.
# What can be wrong is said before the first one is made, so nobody goes to the browser for nothing.
sign_and_send() { # FILE
  local file="$1" key="${OWNER_KEY:-lumenia-owner}" want one two back answer rc others
  want="$(basename "$file" .unsigned.xdr)"
  one="${file%.unsigned.xdr}.one.xdr"
  two="${file%.unsigned.xdr}.signed.xdr"
  back="$WORK/back.xdr"
  right_so_far "$file" none
  if kept_pair "$file" && [ "$STAGE" = "$want" ]; then
    echo "   both signatures of this are here from before"
    cat "$WORK/said"
    KEPT="$two"
    send_ready "$two" "$key here, the second key in Laboratory"
    return
  fi
  echo "   the first signature, by $key: $(basename "$file")"
  "$S" tx sign --sign-with-key "$key" --network "$NET" <"$file" >"$one" || { rm -f "$one"; echo "   $key could not sign it" >&2; exit 1; }
  right_so_far "$one" one
  cat "$WORK/said"
  others="$OTHERS"
  pbcopy <"$one"
  cat <<TEXT

   It is on the clipboard. The second signature, in the browser:
     1. Open https://lab.stellar.org/transaction/import in a NEW tab. (A tab
        that was used before still holds the last transaction.) Top right:
        choose Mainnet, then press "Switch to mainnet".
     2. Paste, and scroll down to "Operations". It must show
          $CALL$([ "$CODE" = - ] || echo " and ${CODE:0:8}")$([ "$AMOUNTS" = - ] || echo ", $AMOUNTS")
     3. On the right choose "2 Sign transaction", then "Wallet extension",
        then "Sign with wallet". The key that is open in the wallet has to be
          $others
        If a list of wallets comes up, choose the one that holds that key.
     4. In "Signed transaction" switch JSON to XDR and press the copy icon.
     5. Come back here. Copy nothing else in between.
     Do NOT press "Submit transaction", neither before nor after signing: it
     is sent from here. The page says that all signatures are there; it does
     not know that this account needs two.
TEXT
  forget_typed
  while :; do
    read -r -p "   Press Enter when the signed XDR is on the clipboard (q stops): " answer || exit 1
    case "$answer" in q | Q) echo "   stopped; nothing was sent from here. To go on, tonight or any other day: '$0 next'. (The file with one signature: $one)" >&2; exit 1 ;; esac
    echo "   reading it..."
    pbpaste >"$back"
    with_first "$back" "$one"
    rc=0
    ready_to_send "$back" >"$WORK/said" || rc=$?
    cat "$WORK/said"
    if [ "$rc" = 0 ] && [ "$STAGE" = "$want" ]; then break; fi
    if [ "$STAGE" = "$want" ] && grep -q 'its sequence number is used' "$WORK/said"; then
      # "Submit transaction" pressed on the page after the wallet had signed: it went from there, and is done.
      if landed "$(cat "$file.hash")"; then
        log_row "$want" "$key here, the second key in Laboratory" "$(cat "$file.hash")" "ok, submitted in Laboratory"
        echo "   $want: landed, submitted on the page. There is nothing more to sign for this one"
        return
      fi
      echo "   There is nothing more to sign for this one: another transaction of the owner account took its number." >&2
      echo "   Nothing is lost. Run '$0 next' again in a minute: it reads the ledger and goes on from there" >&2
      exit 1
    fi
    if [ "$rc" = 2 ]; then
      echo "   nothing to do in Laboratory: press Enter again in a minute"
      continue
    fi
    if [ -n "$STAGE" ] && [ "$STAGE" != "$want" ]; then echo "   that is $STAGE, and this is about $want: the tab still holds the last transaction"; fi
    pbcopy <"$one"
    echo "   not ready. The text with the first signature is on the clipboard again: in Laboratory press \"Start over\""
    echo "   and \"Clear all\" (or open a new tab), paste it, sign with $others, copy the XDR, and come back"
  done
  cp "$back" "$two"
  KEPT="$two"
  send_ready "$two" "$key here, the second key in Laboratory"
}

run_owner() { # stage, then the contract call
  local stage="$1"
  shift
  local file
  file="$(build_call "$stage" "$@")" || { echo "   $stage: could not build or simulate it (the reason is above); there is nothing to sign" >&2; exit 1; }
  if [ -z "${OWNER_KEYS:-}" ]; then
    echo "   unsigned envelope: $file"
    echo "   next: $0 sign    (both signatures, then it is sent; SIGNING at the top of this script says how)"
    return 0
  fi
  read -r k1 k2 _ <<<"$OWNER_KEYS"
  [ -n "${k1:-}" ] && [ -n "${k2:-}" ] || { echo "OWNER_KEYS must name two identities" >&2; exit 1; }
  if [ "$1" = upgrade ]; then
    local worker
    worker="$(worker_expects "$3")" || { echo "   $worker" >&2; echo "   nothing was signed or sent" >&2; exit 1; }
    echo "   $worker"
  fi
  confirm "$stage, signed by $k1 and $k2"
  "$S" tx sign --sign-with-key "$k1" --network "$NET" <"$file" >"$WORK/s1.xdr"
  "$S" tx sign --sign-with-key "$k2" --network "$NET" <"$WORK/s1.xdr" >"$WORK/s2.xdr"
  ready_to_send "$WORK/s2.xdr" || { echo "   nothing was sent" >&2; exit 1; }
  cp "$WORK/s2.xdr" "${file%.unsigned.xdr}.signed.xdr"
  send_signed "$stage" "${file%.unsigned.xdr}.signed.xdr" "two keys ($k1, $k2)"
  SENT=1
}
SENT=0

# One step of `next`: built, signed twice, sent.
step() { # stage, then the contract call
  local stage="$1" file
  shift
  if [ -n "${OWNER_KEYS:-}" ]; then run_owner "$stage" "$@"; return; fi
  # Both signatures are here from a run that was stopped or cut off: sent as they are. Built again, the simulated rent
  # is a few stroops less, the hash is another one, and the browser round would be asked for once more.
  file="$OUT/$(printf '%s' "$stage" | tr -c 'A-Za-z0-9._-' '_').unsigned.xdr"
  if kept_pair "$file"; then sign_and_send "$file"; return; fi
  # Asked twice: one answer of the RPC can get lost, and that is not a no.
  file="$(build_call "$stage" "$@" || { sleep 10; build_call "$stage" "$@"; })" ||
    { echo "   $stage: could not build or simulate it (the reason is above); there is nothing to sign, and nothing was sent. Run '$0 next' again in a minute" >&2; exit 1; }
  sign_and_send "$file"
}

# What the contract answers to a call that it has to refuse with NUMBER, by simulation: its error, or ACCEPTED.
# A question that did not arrive is asked again, and so is another answer than that one: it can come from a node
# that has not seen the last transaction yet. The last answer counts.
must_refuse() { # NUMBER, then the contract call
  local number="$1" try no answer=""
  shift
  for try in 1 2 3 4 5 6; do
    if cli contract invoke --id "$ESCROW" --source-account "$OWNER" --network "$NET" --build-only -- "$@" >"$WORK/r.raw" 2>"$WORK/r.err" &&
      cli tx simulate --source-account "$OWNER" --network "$NET" <"$WORK/r.raw" >"$WORK/r.xdr" 2>"$WORK/r.err"; then
      no="ACCEPTED"
    else
      no="$(grep -o -E 'Error\(Contract, #[0-9]+\)' "$WORK/r.err" | sed -n 1p)" || no=""
    fi
    answer="${no:-$answer}"
    [ "$no" != "Error(Contract, #$number)" ] || break
    [ "$try" = 6 ] || sleep 5
  done
  echo "${answer:-no answer: $(reason "$(cat "$WORK/r.err")")}"
}

# By simulation only, while a proposal is pending: what the timelock refuses, written to the log.
show_refusals() {
  local pend ph other row what rest code call got at
  pend="$(read_only pending_upgrade)" || { echo "the RPC does not answer, or the escrow still runs 0.2.0, which has no proposals: read '$0 status'" >&2; exit 1; }
  [ "$pend" != "null" ] || { echo "nothing is pending: propose first (the refusals are the timelock's)" >&2; exit 1; }
  ph="$(echo "$pend" | python3 -c 'import json,sys; print(json.load(sys.stdin)["wasm_hash"])')"
  other="$(printf 'not-a-release-%s' "$(date +%s)" | shasum -a 256 | cut -d' ' -f1)"
  at="$(at_ledger)"
  for row in "early install of the proposed hash|15|upgrade --new_wasm_hash $ph --operator $OWNER" \
             "install of another hash|16|upgrade --new_wasm_hash $other --operator $OWNER" \
             "second proposal while one is pending|13|propose_upgrade --new_wasm_hash $other --operator $OWNER"; do
    what="${row%%|*}"; rest="${row#*|}"; code="${rest%%|*}"; call="${rest#*|}"
    # shellcheck disable=SC2086
    got="$(must_refuse "$code" $call)"
    log_row "refusal: $what" "none (simulated)" "$at" "$( [ "$got" = "Error(Contract, #$code)" ] && echo "refused, as it must be: $got" || echo "UNEXPECTED: $got")"
    echo "   $what: $got"
  done
}

# Once limits are in force: what the escrow says they are, and what it says to a link one unit over the
# limit for one, both written to the log. The limit is checked before the token is asked for anything, so
# whoever asks needs no USDC. Returns 1 when the escrow does not refuse it, or does not answer.
show_limits() { # [PER_LINK TOTAL], when this run has read them before: then a node that does not know them is behind
  local now l t what got at
  [ $# = 0 ] || within_a_minute limited "$1" "$2" || { echo "the RPC does not show the limits just now" >&2; return 1; }
  now="${*:-$(limits_now)}" || { echo "the RPC does not answer, or the escrow runs a version before 0.4.0, which has no limits: read '$0 status'" >&2; return 1; }
  [ "$now" != none ] || { echo "no limits in force: a first limits-lower comes first" >&2; return 1; }
  read -r l t <<<"$now"
  at="$(at_ledger)"
  log_row "read back the limits" "none (read)" "$at" "$(usdc "$l") USDC for one link ($l units), $(usdc "$t") USDC in the whole escrow ($t units)"
  echo "   in force: $(usdc "$l") USDC for one link, $(usdc "$t") USDC in the whole escrow"
  got="$(must_refuse 17 deposit --from "$OWNER" --link "$(openssl rand -hex 32)" --amount "$((l + 1))" --expiry "$(($(date +%s) + 86400))")"
  what="a link of $((l + 1)) units, one over the limit of $l (7 decimals)"
  if [ "$got" = "Error(Contract, #17)" ]; then
    log_row "refusal: $what" "none (simulated)" "$at" "refused, as it must be: $got"
    echo "   $what: refused, as it must be: $got"
  else
    log_row "refusal: $what" "none (simulated)" "$at" "UNEXPECTED: $got"
    echo "   $what: UNEXPECTED: $got" >&2
    return 1
  fi
}

# The sponsor sends home the links on its list, and it lists a link when it carries the deposit. What was
# deposited before there was a list is on none, so it is put there once (apps/sponsor `return-backfill`: it
# reads public history and the escrow, writes the list, and signs nothing). Needs pnpm, and the list's
# address and key in apps/sponsor/.dev.vars. 1 when it did not work: nothing is lost, and it can be done later.
OLD_LINKS="list the links older than the sponsor's list"
list_old_links() {
  local listed
  # From the repository: pnpm's version is taken from the folder one stands in, and another one refuses to run here.
  (cd "$ROOT" && pnpm --silent -C "$ROOT/apps/sponsor" return-backfill --network "$NET" --store .dev.vars --apply) >"$WORK/listed" 2>&1 || { tail -3 "$WORK/listed" | sed 's/^/      /' >&2; return 1; }
  # Its rows: 41a30aa8...70804c (drop)  2026-08-02 11:35  listed  541c16ce75e1...
  if awk '$5 == "unread" { found = 1 } END { exit !found }' "$WORK/listed"; then
    echo "      one of them could not be read from the escrow" >&2
    return 1
  fi
  listed="$(awk '$5 == "listed" || $5 == "already-listed" { printf "%s%s", (n++ ? ", " : ""), $1 }' "$WORK/listed")"
  log_row "$OLD_LINKS" "none (the sponsor's store)" "no transaction" "on it now: ${listed:-no link is open}"
  echo "   on it now: ${listed:-no link is open}"
  echo "   The sponsor sends an expired link back to its sender by itself, two at a time, at minutes 3, 18, 33 and 48. Nobody signs"
}

case "${1:-status}" in
status)
  curl -fsS --max-time 20 "$HORIZON/accounts/$OWNER" 2>/dev/null |
    python3 -c 'import json,sys; d=json.load(sys.stdin); print("owner thresholds", d["thresholds"], "signers", [(s["key"][:6]+"..."+s["key"][-4:], s["weight"]) for s in d["signers"]])' 2>/dev/null ||
    echo "the owner account: Horizon does not answer just now"
  live="$(installed_code)" || { echo "the escrow: the RPC does not answer just now, which says nothing about it. Ask again in a minute" >&2; exit 1; }
  echo "installed code $live"
  if [ "$live" = "$RUNS_020" ]; then
    echo "pending upgrade: 0.2.0 has none, it installs in one step"
  else
    echo "pending upgrade $(read_only pending_upgrade || echo '(the RPC does not answer just now: ask again in a minute)')"
  fi
  echo "paused $(read_only paused || echo '(the RPC does not answer just now)')"
  echo "limits $(read_only limits || echo '(none before 0.4.0, or the RPC does not answer just now)')"
  ;;
fetch)
  fetch_wasm "${2:?fetch VERSION}"
  ;;
upload)
  v="${2:?upload VERSION}"
  f="$(checked_wasm "$v")"
  : "${PAYER:?set PAYER to a funded stellar identity that pays the upload (not an owner key)}"
  confirm "upload the $v wasm ($(sha "$f" | cut -c1-12)...), paid by $PAYER"
  upload_wasm "$v"
  ;;
install-030)
  f="$(checked_wasm 0.3.0)"
  [ "$(installed_code)" != "$(sha "$f")" ] || { echo "0.3.0 is already installed"; exit 0; }
  echo "   reminder: LUMENDROP_WASM_NEXT = \"$(sha "$f")\" must be live on the mainnet Worker first"
  run_owner "install 0.3.0 (one step, over 0.2.0)" upgrade --new_wasm_hash "$(sha "$f")" --operator "$OWNER"
  [ "$SENT" = 0 ] || [ "$(installed_code)" = "$(sha "$f")" ] || { echo "the escrow does not run 0.3.0 after the install" >&2; exit 1; }
  [ "$SENT" = 0 ] || read_back "after the install" "$(sha "$f")"
  [ "$SENT" = 0 ] || echo "   NEXT: set LUMENDROP_WASM_HASH = \"$(sha "$f")\" for the mainnet Worker, delete LUMENDROP_WASM_NEXT, deploy"
  ;;
propose)
  v="${2:?propose VERSION}"
  f="$(checked_wasm "$v")"
  run_owner "propose $v" propose_upgrade --new_wasm_hash "$(sha "$f")" --operator "$OWNER"
  ;;
refusals)
  show_refusals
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
  [ "$SENT" = 0 ] || read_back "after the install" "$(sha "$f")"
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
  show_limits
  ;;
sign)
  file="${2:-}"
  if [ -z "$file" ]; then
    # shellcheck disable=SC2012 # the script named these files itself
    file="$(ls -t "$OUT"/*.unsigned.xdr 2>/dev/null | head -1 || true)"
    [ -n "$file" ] || { echo "there is nothing to sign: build a stage first" >&2; exit 1; }
  fi
  sign_and_send "$file"
  ;;
next)
  PAYER="${PAYER:-lumenia-payer}"
  p3="$(pin_of 0.3.0)"
  p4="$(pin_of 0.4.0)"
  read -r link_usdc escrow_usdc <<<"${LIMITS:-5 50}"
  link_units="$(units "$link_usdc")"
  escrow_units="$(units "${escrow_usdc:?LIMITS=\"PER_LINK TOTAL\", both in USDC}")"
  [ "$link_units" -le "$escrow_units" ] || { echo "LIMITS is \"PER_LINK TOTAL\": $link_usdc for one link is more than $escrow_usdc in the whole escrow" >&2; exit 1; }
  link_usdc="$(usdc "$link_units")" # one spelling, so that one transaction has one name
  escrow_usdc="$(usdc "$escrow_units")"
  # A Mac left alone goes to sleep, and this may have to wait: it is kept awake for as long as this runs.
  if command -v caffeinate >/dev/null; then caffeinate -di -w $$ >/dev/null 2>&1 & fi
  # What this run saw land is remembered. The RPC is several nodes: one that is behind would have the same thing
  # signed once more.
  seen="" limits_seen=""
  while :; do
    live="${seen:-$(within_a_minute installed_code)}" || { echo "the RPC does not answer: run this again in a minute" >&2; exit 1; }
    if [ "$live" = "$RUNS_020" ]; then
      echo "== The escrow runs 0.2.0. Next: 0.3.0, the last change that needs no notice"
      worker="$(worker_expects "$p3")" || { echo "   $worker" >&2; echo "   nothing was signed or sent" >&2; exit 1; }
      put_files 0.3.0 0.4.0
      step "install 0.3.0 (one step, over 0.2.0)" upgrade --new_wasm_hash "$p3" --operator "$OWNER"
      within_a_minute runs "$p3" || { echo "   the escrow does not run 0.3.0 yet: run this again in a minute" >&2; exit 1; }
      seen="$p3"
      continue
    fi
    if [ "$live" = "$p4" ]; then
      now="${limits_seen:-$(within_a_minute limits_now)}" || { echo "the RPC does not answer: run this again in a minute" >&2; exit 1; }
      settle "install 0.4.0"
      grep "^|[^|]*| read back after the install |.*| runs ${p4:0:12}.*the owner unchanged |" "$LOG" >/dev/null 2>&1 || read_back "after the install" "$p4"
      if [ "$now" = none ]; then
        echo "== The escrow runs 0.4.0. Next, and last: its first limits, $link_usdc USDC for one link and $escrow_usdc USDC in the whole escrow"
        echo "   They hold at once. Smaller ones later do too; bigger ones need seven days of notice."
        echo "   (Other numbers: q at the next question, then LIMITS=\"PER_LINK TOTAL\" $0 next)"
        step "limits-lower $link_usdc per link, $escrow_usdc in escrow" lower_limits --per_link "$link_units" --total "$escrow_units" --operator "$OWNER"
        within_a_minute limited "$link_units" "$escrow_units" || { echo "   the RPC does not show the limits yet: run this again in a minute" >&2; exit 1; }
        limits_seen="$link_units $escrow_units"
        continue
      fi
      settle "limits-lower $link_usdc per link, $escrow_usdc in escrow"
      read -r l t <<<"$now"
      echo "== The escrow runs 0.4.0 and has its limits: $(usdc "$l") USDC for one link, $(usdc "$t") USDC in the whole escrow"
      if [ "$now" != "$link_units $escrow_units" ]; then
        echo "   NOT the $link_usdc and $escrow_usdc of this run: only the first ones are set here. If nobody you know set them, stop and say so." >&2
        echo "   Smaller ones: '$0 limits-lower PER_LINK TOTAL', then '$0 sign'. Bigger ones: '$0 limits-propose PER_LINK TOTAL'," >&2
        echo "   then '$0 sign', and seven days of notice" >&2
      fi
      # Asked once more only when no run before this one could write the refusal down.
      if ! grep -q '^|[^|]*| refusal: a link of .*refused, as it must be' "$LOG" 2>/dev/null; then
        show_limits "$l" "$t" || { echo "   the refusal is not on record yet: run this again in a minute" >&2; exit 1; }
      fi
      once_more=""
      if ! grep -qF "| $OLD_LINKS |" "$LOG" 2>/dev/null; then
        echo "== Links from before the sponsor kept a list of what goes home by itself: they are put on it now"
        list_old_links || { once_more=" But run '$0 next' once more in a few minutes, for the old links."; echo "   not on the list yet. Nothing is lost by that" >&2; }
      fi
      echo "== Done. Nothing is left to sign.$once_more Next, and not yours: the mainnet Worker is deployed again with the new hash"
      echo "   Mails about this come by themselves: the events \"upgraded\" and \"limits_lowered\", \"re-pin the Worker\" (that is the"
      echo "   deploy above), and perhaps links that are overdue. They ask whether it was you. It was: do nothing."
      echo "   Another subject, or one with CRITICAL in it, needs a look"
      exit 0
    fi
    [ "$live" = "$p3" ] || { echo "the escrow runs code this script does not know, ${live:0:12}...: stop, and find out who installed it" >&2; exit 1; }
    pend="$(within_a_minute read_only pending_upgrade)" || { echo "the RPC does not answer: run this again in a minute" >&2; exit 1; }
    if [ "$pend" = null ]; then
      echo "== The escrow runs 0.3.0. Next: the proposal of 0.4.0, with seven days of notice"
      put_files 0.4.0
      step "propose 0.4.0" propose_upgrade --new_wasm_hash "$p4" --operator "$OWNER"
      within_a_minute proposed "$p4" || { echo "   the RPC does not show the proposal yet: run this again in a minute" >&2; exit 1; }
      echo "   what the escrow refuses from now on, asked by simulation:"
      show_refusals
      continue
    fi
    read -r ph ready <<<"$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); print(d["wasm_hash"], d["not_before"])' "$pend")"
    if [ "$ph" != "$p4" ]; then
      echo "something else is proposed, ${ph:0:12}...: if that was not you, two of the owner's keys are in somebody else's hands. Withdraw it: '$0 cancel', then '$0 sign'" >&2
      exit 1
    fi
    # The contract asks the ledger's clock, which is a few seconds behind this one.
    left=$((ready + 15 - $(date +%s)))
    if [ "$left" -gt 900 ]; then
      echo "== 0.4.0 is proposed. It can be installed from $(local_time "$ready") (this computer's time). Nothing to do until then; run '$0 next' again after that"
      exit 0
    fi
    if [ "$left" -gt 0 ]; then
      echo "== 0.4.0 is proposed. It can be installed from $(local_time "$ready") (this computer's time). Waiting for that; leave this open"
      echo "   It goes on by itself: press nothing, and keep the lid open"
      wait_until "$((ready + 15))"
    fi
    echo "== The seven days are over. Next: 0.4.0"
    step "install 0.4.0" upgrade --new_wasm_hash "$p4" --operator "$OWNER"
    within_a_minute runs "$p4" || { echo "   the escrow does not run 0.4.0 yet: run this again in a minute" >&2; exit 1; }
    seen="$p4"
  done
  ;;
check)
  ready_to_send "${2:?check FILE}" || { echo "   NOT ready to send"; exit 1; }
  echo "   ready: $0 send $2"
  ;;
send)
  file="${2:?send FILE}"
  ready_to_send "$file" || { echo "   nothing was sent" >&2; exit 1; }
  send_ready "$file" "signed elsewhere"
  ;;
*)
  echo "usage: $0 next|status|fetch V|upload V|install-030|propose V|refusals|cancel|install V|pause|unpause|limits|limits-lower L T|limits-propose L T|limits-apply L T|limits-cancel|limits-refusal|sign [FILE]|check FILE|send FILE" >&2
  exit 2
  ;;
esac
