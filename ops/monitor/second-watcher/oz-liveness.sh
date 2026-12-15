#!/bin/sh
# Pages when the OpenZeppelin Monitor on this host stops advancing.
#
# $OZ_DIR/data/<network slug>_last_block.txt is rewritten by every run of lumenia-oz-follow that left
# nothing open (every 5 minutes), or by the monitor itself in its own loop (once a minute). For every
# network this host watches (one symlink per network in $OZ_DIR/config/networks), the file must be
# younger than LUMENIA_OZ_STALL_MINUTES (default 15). A stale or missing file opens or updates the GitHub
# issue labelled oz-monitor-stalled; the first healthy run after a page resolves it. No network at all, or a
# link to a file that is gone, is a fault as well: install.sh turns this check off where none is wanted.
#
# Run by lumenia-oz-liveness.timer every 15 minutes. Prints one line per network; never a secret.
# EXIT: 0 healthy (or resolved), 1 stalled (paged), 3 stalled and the pager failed.
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
home=${LUMENIA_HOME:-${HOME:-/opt/lumenia-monitor}}
oz_dir=${LUMENIA_OZ_DIR:-$home/oz}
state_dir=${LUMENIA_STATE_DIR:-$home/state}
env_file=${LUMENIA_PAGER_ENV:-$home/etc/pager.env}
stall_minutes=${LUMENIA_OZ_STALL_MINUTES:-15}
label=oz-monitor-stalled
marker=$state_dir/oz-liveness.paged

case "$stall_minutes" in
  '' | *[!0-9]*)
    echo "oz-liveness: LUMENIA_OZ_STALL_MINUTES must be a whole number of minutes" >&2
    exit 2
    ;;
esac

now=$(date +%s)
problems=""
stalled=""
checked=0
for cfg in "$oz_dir"/config/networks/*.json; do
  [ -e "$cfg" ] || [ -L "$cfg" ] || continue
  slug=$(basename "$cfg" .json)
  checked=$((checked + 1))
  if [ ! -e "$cfg" ]; then
    echo "oz-liveness: $slug: its configuration is a link to a file that is gone"
    stalled="$stalled $slug"
    problems="$problems
- $slug: its configuration is a link to a file that is gone, so nothing is watched there"
    continue
  fi
  file=$oz_dir/data/${slug}_last_block.txt
  if [ ! -f "$file" ]; then
    echo "oz-liveness: $slug: no checkpoint yet ($file is missing)"
    stalled="$stalled $slug"
    problems="$problems
- $slug: the monitor has written no checkpoint yet"
    continue
  fi
  mtime=$(stat -c %Y "$file" 2>/dev/null || stat -f %m "$file")
  age=$(((now - mtime) / 60))
  block=$(tr -dc '0-9' <"$file")
  if [ "$age" -ge "$stall_minutes" ]; then
    echo "oz-liveness: $slug: STALLED, last ledger ${block:-?} processed $age min ago"
    stalled="$stalled $slug"
    problems="$problems
- $slug: last ledger ${block:-?} was processed $age minutes ago (limit $stall_minutes)"
  else
    echo "oz-liveness: $slug: ok, last ledger ${block:-?} processed $age min ago"
  fi
done

if [ "$checked" -eq 0 ]; then
  echo "oz-liveness: no network is linked in $oz_dir/config/networks: nothing is watched"
  stalled=" none"
  problems="
- no network is linked, so nothing is watched: run install.sh again"
fi

if [ -z "$problems" ]; then
  if [ -f "$marker" ]; then
    if "$here/run.sh" page --label "$label" --resolve "The OpenZeppelin Monitor is advancing again on every watched network." \
      --env-file "$env_file" --state-dir "$state_dir"; then
      rm -f "$marker"
    else
      echo "oz-liveness: healthy again, but the pager could not resolve the issue (will retry)" >&2
    fi
  fi
  exit 0
fi

body="The OpenZeppelin Monitor on the second watcher has stopped advancing:
$problems

On the watcher host, \`journalctl --user -u lumenia-oz-follow --since -1h\` says why in its last lines: an
RPC endpoint that does not answer or is behind, or a ledger that waits because the monitor could not judge it
or its page did not go out (in the monitor's own loop the unit is \`lumenia-oz-monitor\`). While it stands
still, the sponsor Worker's own watchdog is the only one watching the escrow's governance events and the
sponsor account.

Runbook: ops/monitor/second-watcher/README.md"
if printf '%s\n' "$body" | "$here/run.sh" page --label "$label" --title "OpenZeppelin Monitor stalled on the second watcher" \
  --fingerprint "stalled:$stalled" --env-file "$env_file" --state-dir "$state_dir"; then
  : >"$marker"
  exit 1
fi
echo "oz-liveness: the pager failed" >&2
exit 3
