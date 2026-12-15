#!/bin/sh
# Sets up the second watcher on a Linux host with systemd, as the unprivileged user that runs it.
# See README.md in this folder for the one-time root steps that come first (user, linger).
#
#   ~/repo/ops/monitor/second-watcher/install.sh
#
# Idempotent: run it again after every `git pull` of the checkout. It never overwrites a filled-in
# env file or a key, never prints a secret (tool output goes to 0600 logs under ~/state), and
# never enables the mainnet canary.
#
# What it does, in order:
#   1. checks the host: Linux, not root, the user's systemd manager reachable, lingering on;
#   2. lays out ~ (etc/ keys/ state/ 0700, oz/) and links ~/repo to this checkout if needed;
#   3. installs Node (pinned version + sha256) into ~/node unless LUMENIA_SKIP_NODE=1;
#   4. installs the sponsor package's dependencies with pnpm (pinned, frozen lockfile);
#   5. installs OpenZeppelin Monitor (pinned release + sha256) into ~/oz/bin and links the configs
#      of the networks in LUMENIA_OZ_NETWORKS (default "testnet mainnet"; empty skips the monitor);
#      its rules then run on the ledgers they can match (LUMENIA_OZ_MODE=follow, the default) or on
#      every ledger (LUMENIA_OZ_MODE=stream, about 180 GB a day for both networks; refused while the
#      pinned release cannot read what an RPC answers today);
#   6. copies the env templates to ~/etc where none exists yet (0600);
#   7. installs the user units, enables the heartbeat (and the testnet canary once its keys
#      exist, and the monitor's rules + their liveness check when configured), and lists the timers.
#
# Environment knobs: LUMENIA_OZ_NETWORKS, LUMENIA_OZ_MODE, LUMENIA_SKIP_NODE=1 (use the node on PATH,
# >= 20.6). On a host with other services, set the limits first (README.md).
set -eu
umask 077

NODE_VERSION=24.21.0
NODE_SHA256_X64=6e1db87ef58b8819e5d5402eff1536491b18edd8eb7bee5ef7897876e88dc5ff
NODE_SHA256_ARM64=724282c3b43aec998aa9527380465b45d229e021b58035f5f4f63095eabfe5d5
# with its hash, so corepack refuses any other file under that version
PNPM_VERSION=9.12.0+sha512.4abf725084d7bcbafbd728bfc7bee61f2f791f977fd87542b3579dcb23504d170d46337945e4c66485cd12d588a0c0e570ed9c477e7ccdd8507cf05f3f92eaca
OZ_VERSION=1.7.0
OZ_SHA256_X64=4b907cedfca06eb724afd854bbdadf960e1bc3aeb61b856b18bb1b1f19ab7ee7
OZ_SHA256_ARM64=cdad7e4401ab0bdfb78671ada5be82900fe0d8a98d179a84d4c0e7568d34283d

say() { printf 'install: %s\n' "$*"; }
quiet() { systemctl --user "$@" >/dev/null 2>&1; }
die() {
  printf 'install: %s\n' "$*" >&2
  exit 1
}

# Reads KEY=value lines into the environment without evaluating them (a URL with & or ? in it
# must not reach a shell), the way systemd's EnvironmentFile= would.
load_env_file() {
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in '' | '#'*) continue ;; esac
    key=${line%%=*}
    value=${line#*=}
    case "$key" in '' | *[!A-Za-z0-9_]*) continue ;; esac
    export "$key=$value"
  done <"$1"
}

# fetch URL SHA256 DEST: download over https, refuse anything whose sha256 is not the pinned one.
fetch() {
  tmp=$(mktemp "$3.XXXXXX")
  if ! curl -fsSL --proto '=https' --tlsv1.2 --retry 3 -o "$tmp" "$1"; then
    rm -f "$tmp"
    die "download failed: $1"
  fi
  got=$(sha256sum "$tmp" | cut -d' ' -f1)
  if [ "$got" != "$2" ]; then
    rm -f "$tmp"
    die "checksum mismatch for $1 (expected $2, got $got)"
  fi
  mv -f "$tmp" "$3"
}

# ---- 1. the host ---------------------------------------------------------------------------
[ "$(uname -s)" = Linux ] || die "this kit is for a Linux host with systemd"
[ "$(id -u)" -ne 0 ] || die "run this as the unprivileged watcher user, not root (README.md, one-time setup)"
for c in curl tar gzip sha256sum git systemctl loginctl mktemp; do
  command -v "$c" >/dev/null 2>&1 || die "missing command: $c"
done
[ -n "${HOME:-}" ] && [ -d "$HOME" ] || die "HOME is not set to an existing directory"
user=$(id -un)
home=$HOME
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
repo=$(CDPATH='' cd -- "$here/../../.." && pwd -P)
[ -f "$repo/apps/sponsor/package.json" ] || die "$repo does not look like the Lumenia repository"

XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
export XDG_RUNTIME_DIR
linger=$(loginctl show-user "$user" -p Linger --value 2>/dev/null || echo unknown)
[ "$linger" = yes ] || die "lingering is not on for $user (got: $linger). As root: loginctl enable-linger $user"
systemctl --user show-environment >/dev/null 2>&1 ||
  die "cannot reach $user's systemd manager (XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR). Log in as $user over SSH, or as root: machinectl shell $user@"

case "$(uname -m)" in
  x86_64 | amd64)
    node_arch=x64 node_sha=$NODE_SHA256_X64 oz_target=x86_64-unknown-linux-gnu oz_sha=$OZ_SHA256_X64
    ;;
  aarch64 | arm64)
    node_arch=arm64 node_sha=$NODE_SHA256_ARM64 oz_target=aarch64-unknown-linux-gnu oz_sha=$OZ_SHA256_ARM64
    ;;
  *) die "unsupported CPU: $(uname -m)" ;;
esac

oz_networks=${LUMENIA_OZ_NETWORKS-testnet mainnet}
for net in $oz_networks; do
  case "$net" in testnet | mainnet) ;; *) die "LUMENIA_OZ_NETWORKS: unknown network '$net' (testnet, mainnet)" ;; esac
done
oz_mode=${LUMENIA_OZ_MODE:-follow}
case "$oz_mode" in follow | stream) ;; *) die "LUMENIA_OZ_MODE: '$oz_mode' is neither follow nor stream" ;; esac
if [ "$oz_mode" = stream ] && [ "$OZ_VERSION" = 1.7.0 ] && [ -n "$oz_networks" ]; then
  die "LUMENIA_OZ_MODE=stream: in its own loop OpenZeppelin Monitor 1.7.0 judges no ledger at all, because it cannot read what an RPC answers today (ops/monitor/README.md, 'How they run'). Nothing was changed"
fi

# ---- 2. layout -----------------------------------------------------------------------------
mkdir -p "$home/etc" "$home/keys" "$home/state" "$home/tmp" "$home/oz/bin" "$home/oz/data" \
  "$home/oz/config/networks" "$home/oz/config/monitors" "$home/.config/systemd/user"
chmod 700 "$home/etc" "$home/keys" "$home/state"
find "$home/keys" "$home/etc" -type f -exec chmod 600 {} +
if [ "$repo" != "$home/repo" ]; then
  if [ -L "$home/repo" ] || [ ! -e "$home/repo" ]; then
    ln -sfn "$repo" "$home/repo"
    say "linked $home/repo to $repo"
  else
    die "$home/repo exists and is not this checkout ($repo); move one of them"
  fi
fi

# ---- 3. Node -------------------------------------------------------------------------------
if [ "${LUMENIA_SKIP_NODE:-0}" = 1 ]; then
  command -v node >/dev/null 2>&1 || die "LUMENIA_SKIP_NODE=1 but there is no node on PATH"
  say "using $(command -v node) ($(node --version)); it needs --import support (Node 20.6 or newer)"
else
  if [ ! -x "$home/node/bin/node" ] || [ "$("$home/node/bin/node" --version 2>/dev/null)" != "v$NODE_VERSION" ]; then
    say "installing Node $NODE_VERSION ($node_arch) into $home/node"
    work=$(mktemp -d "$home/.node-install.XXXXXX")
    fetch "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-$node_arch.tar.gz" "$node_sha" "$work/node.tar.gz"
    mkdir "$work/node"
    tar -xzf "$work/node.tar.gz" -C "$work/node" --strip-components=1
    rm -rf "$home/node.old"
    if [ -d "$home/node" ]; then mv "$home/node" "$home/node.old"; fi
    mv "$work/node" "$home/node"
    rm -rf "$work" "$home/node.old"
  fi
  PATH="$home/node/bin:$PATH"
  export PATH
fi

# ---- 4. the sponsor package's dependencies -------------------------------------------------
say "installing apps/sponsor's dependencies (pnpm ${PNPM_VERSION%%+*}, frozen lockfile; log: $home/state/install-pnpm.log)"
if ! (cd "$repo" && NODE_ENV=development COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_HOME="$home/.cache/corepack" \
  corepack "pnpm@$PNPM_VERSION" install --frozen-lockfile --filter "@lumenia/sponsor..." >"$home/state/install-pnpm.log" 2>&1); then
  die "pnpm install failed; see $home/state/install-pnpm.log"
fi
[ -d "$repo/apps/sponsor/node_modules/tsx" ] || die "apps/sponsor/node_modules/tsx is missing after pnpm install"

# ---- 5. OpenZeppelin Monitor ---------------------------------------------------------------
oz_ready=0
# shellcheck disable=SC2086 # the network list is meant to split on spaces
set -- $oz_networks
if [ "$#" -gt 0 ]; then
  want="$OZ_VERSION $oz_target $oz_sha"
  if [ ! -x "$home/oz/bin/openzeppelin-monitor" ] || [ "$(cat "$home/oz/bin/.release" 2>/dev/null)" != "$want" ]; then
    say "installing OpenZeppelin Monitor v$OZ_VERSION ($oz_target) into $home/oz/bin"
    work=$(mktemp -d "$home/.oz-install.XXXXXX")
    fetch "https://github.com/OpenZeppelin/openzeppelin-monitor/releases/download/v$OZ_VERSION/openzeppelin-monitor-v$OZ_VERSION-$oz_target.tar.gz" "$oz_sha" "$work/oz.tar.gz"
    mkdir "$work/x"
    tar -xzf "$work/oz.tar.gz" -C "$work/x"
    bin=$(find "$work/x" -type f -name openzeppelin-monitor | head -n 1)
    [ -n "$bin" ] || die "the release archive holds no openzeppelin-monitor binary"
    cp "$bin" "$home/oz/bin/openzeppelin-monitor.new"
    chmod 755 "$home/oz/bin/openzeppelin-monitor.new"
    mv -f "$home/oz/bin/openzeppelin-monitor.new" "$home/oz/bin/openzeppelin-monitor"
    printf '%s\n' "$want" >"$home/oz/bin/.release"
    rm -rf "$work"
  fi
  [ ! -e "$home/oz/.env" ] || die "$home/oz/.env exists: the monitor would load it over ~/etc/oz.env. Remove it."
  if [ -e "$home/oz/config/triggers" ] && [ ! -L "$home/oz/config/triggers" ]; then
    die "$home/oz/config/triggers is a real directory; remove it so it can link to the repository"
  fi
  ln -sfn "$repo/ops/monitor/triggers" "$home/oz/config/triggers"
  chmod go-w "$repo"/ops/monitor/triggers/scripts/*.js # a checkout under umask 002 leaves them writable by the group
  # A run that met half of the links would pass ledgers over for the rule file it did not see. So no run goes
  # on meanwhile, a network is linked after its rules, and the timer is back as soon as the links are whole:
  # whatever ends this script after that, the rules are on.
  timer=0
  if quiet is-active lumenia-oz-follow.timer; then timer=1; fi
  quiet stop lumenia-oz-follow.timer lumenia-oz-follow.service || true
  case "$(systemctl --user show -p ActiveState --value lumenia-oz-follow.service 2>/dev/null || true)" in
    '' | inactive | failed) ;;
    *)
      if [ "$timer" = 1 ]; then quiet start lumenia-oz-follow.timer || true; fi
      die "a run of the monitor's rules does not stop; try again in a few minutes"
      ;;
  esac
  trap 'printf "%s\n" "install: the links of the rules are half made and the rules are STOPPED (the line above says why): run install.sh again" >&2' EXIT
  find "$home/oz/config/networks" "$home/oz/config/monitors" -maxdepth 1 -name '*.json' -type l -exec rm -f {} +
  for net in "$@"; do
    for m in "$repo"/ops/monitor/monitors/*_"$net".json; do
      ln -s "$m" "$home/oz/config/monitors/$(basename "$m")"
    done
    ln -s "$repo/ops/monitor/networks/stellar_$net.json" "$home/oz/config/networks/stellar_$net.json"
  done
  trap - EXIT
  if [ "$timer" = 1 ]; then quiet start lumenia-oz-follow.timer || die "could not start lumenia-oz-follow.timer again: the rules are stopped"; fi
  oz_ready=1
  say "OpenZeppelin Monitor watches: $*"
else
  find "$home/oz/config/networks" "$home/oz/config/monitors" -maxdepth 1 -name '*.json' -type l -exec rm -f {} +
  say "LUMENIA_OZ_NETWORKS is empty: the OpenZeppelin Monitor stays off"
fi

# ---- 6. env files --------------------------------------------------------------------------
fresh=""
for f in pager.env oz.env watcher.env; do
  if [ ! -e "$home/etc/$f" ]; then
    cp "$here/$f.example" "$home/etc/$f"
    fresh="$fresh $f"
    say "created $home/etc/$f from the template (0600): fill it in"
  fi
  chmod 600 "$home/etc/$f"
done
if ! grep -Eq '^LUMENIA_PAGER_TOKEN=.+' "$home/etc/pager.env"; then
  say "WARNING: no LUMENIA_PAGER_TOKEN in $home/etc/pager.env yet: everything runs, nothing pages"
fi

# ---- 7. units ------------------------------------------------------------------------------
for u in "$here"/lumenia-*.service "$here"/lumenia-*.timer; do
  cp "$u" "$home/.config/systemd/user/"
  chmod 644 "$home/.config/systemd/user/$(basename "$u")"
done
systemctl --user daemon-reload
systemctl --user enable --now lumenia-heartbeat.timer >/dev/null 2>&1 || die "could not enable lumenia-heartbeat.timer (systemctl --user status lumenia-heartbeat.timer)"
say "heartbeat timer enabled (every 15 minutes)"

if [ -f "$home/keys/canary-testnet-a.secret" ] && [ -f "$home/keys/canary-testnet-b.secret" ]; then
  systemctl --user enable --now lumenia-canary-testnet.timer >/dev/null 2>&1 || die "could not enable lumenia-canary-testnet.timer"
  say "testnet canary timer enabled (twice a day)"
else
  say "testnet canary: no keys yet. Run: $here/run.sh canary-setup --network testnet --dir $home/keys ; then run install.sh again"
fi

if systemctl --user is-enabled --quiet lumenia-canary-mainnet.timer 2>/dev/null; then
  say "mainnet canary timer is ENABLED (by the owner); runs still need LUMENIA_CANARY_MAINNET=enabled in $home/etc/watcher.env"
else
  say "mainnet canary: installed, not enabled (README.md, 'Enabling the mainnet canary')"
fi

# off UNIT...: stopped and not started again at boot, or this script ends here: two runners at once would
# write one checkpoint between them.
off() {
  quiet disable --now "$@" || true
  for u in "$@"; do
    ! quiet is-active "$u" || die "$u is still running; stop it, then run install.sh again"
  done
}
if [ "$oz_ready" = 1 ]; then
  load_env_file "$home/etc/oz.env"
  # It ends with 0 whatever it found (v1.7.0, src/main.rs), so its last line decides.
  if (cd "$home/oz" && RUST_LOG=info ./bin/openzeppelin-monitor --check >"$home/state/oz-check.log" 2>&1) &&
    grep -q 'Configuration validation completed successfully' "$home/state/oz-check.log" && ! grep -q 'ERROR' "$home/state/oz-check.log"; then
    say "openzeppelin-monitor --check passed"
  else
    die "openzeppelin-monitor --check failed; see $home/state/oz-check.log (it may name your RPC URLs)"
  fi
  if [ "$oz_mode" = follow ]; then
    off lumenia-oz-monitor.service
    quiet enable --now lumenia-oz-follow.timer || die "could not enable lumenia-oz-follow.timer"
    say "OpenZeppelin Monitor rules run every 5 minutes on the ledgers they can match"
  else
    off lumenia-oz-follow.timer
    case "$fresh" in
      *oz.env*)
        quiet enable lumenia-oz-monitor.service || die "could not enable lumenia-oz-monitor.service"
        say "OpenZeppelin Monitor enabled but NOT started: review the RPC URLs in $home/etc/oz.env, then run install.sh again"
        ;;
      *)
        quiet enable lumenia-oz-monitor.service || die "could not enable lumenia-oz-monitor.service"
        systemctl --user restart lumenia-oz-monitor.service
        say "OpenZeppelin Monitor (re)started in its own loop: every ledger of $oz_networks is downloaded"
        ;;
    esac
  fi
  quiet enable --now lumenia-oz-liveness.timer || die "could not enable lumenia-oz-liveness.timer"
  say "liveness check every 15 minutes"
else
  off lumenia-oz-monitor.service lumenia-oz-follow.timer lumenia-oz-liveness.timer
fi

systemctl --user list-timers 'lumenia-*' --all --no-pager || true
say "done. Logs: journalctl --user -u 'lumenia-*' --since today"
