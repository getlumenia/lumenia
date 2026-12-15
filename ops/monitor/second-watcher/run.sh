#!/bin/sh
# Runs one of the second watcher's command-line tools from the sponsor package:
#
#   run.sh heartbeat [flags]       apps/sponsor/src/cli/heartbeat.ts
#   run.sh canary [flags]          apps/sponsor/src/cli/canary.ts
#   run.sh canary-setup [flags]    apps/sponsor/src/cli/canary-setup.ts
#   run.sh page [flags] < body     apps/sponsor/src/cli/page.ts
#   run.sh oz-follow [flags]       apps/sponsor/src/cli/oz-follow.ts
#
# The systemd units and the OpenZeppelin Monitor trigger call this, so every tool runs with the
# same Node (the pinned one install.sh put in $LUMENIA_HOME/node, else the first node on PATH)
# and the same working directory. Flags pass through unchanged; see each tool's header comment.
# This script prints nothing of its own except usage errors, and never a secret.
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
repo=$(CDPATH='' cd -- "$here/../../.." && pwd -P)
home=${LUMENIA_HOME:-${HOME:-/opt/lumenia-monitor}}

if [ -x "$home/node/bin/node" ]; then
  PATH="$home/node/bin:$PATH"
  export PATH
fi

if [ "$#" -lt 1 ]; then
  echo "usage: run.sh heartbeat|canary|canary-setup|page|oz-follow [flags]" >&2
  exit 2
fi
tool=$1
shift
case "$tool" in
  heartbeat | canary | canary-setup | page | oz-follow) ;;
  *)
    echo "run.sh: unknown tool '$tool' (heartbeat, canary, canary-setup, page or oz-follow)" >&2
    exit 2
    ;;
esac

cd "$repo/apps/sponsor"
if [ ! -d node_modules/tsx ]; then
  echo "run.sh: apps/sponsor/node_modules is missing; run ops/monitor/second-watcher/install.sh first" >&2
  exit 2
fi
exec node --import tsx "src/cli/$tool.ts" "$@"
