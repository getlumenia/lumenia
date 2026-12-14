# The second watcher

An independent watcher on its own Linux host, next to the watchdog that runs inside each sponsor
Worker (SOW 3 D3: "no single scheduler, no single node"). It runs as one unprivileged user under
that user's own systemd instance, opens no port, and touches nothing outside its home directory
and its user units, so it can share a host with other services.

## What runs where

| Unit | When | What it does | Pages with label |
|---|---|---|---|
| `lumenia-heartbeat.timer` + `.service` | every 15 minutes (at :07, :22, :37, :52, catching up after downtime) | Reads both Workers' `/health` (read-only): reachable, on the right network, not halted, able to sign, watchdog stamp younger than 35 minutes, last full watchdog run younger than 3 hours, mainnet alerting configured, the last mail to the owner not refused by the mail provider, clocks within 5 minutes. `apps/sponsor/src/cli/heartbeat.ts` | `vps-heartbeat`; `vps-pager-token` two weeks before the pager token expires |
| `lumenia-canary-testnet.timer` + `.service` | twice a day: a window opens at 03:20 and 15:20, the run lands in the following 2 hours | Funds a one-cent link from one canary account and claims it into the other through the testnet sponsor's public routes (`/v2-deposit`, `/v2-claim`), times funding to claim, checks the balance arrived. `apps/sponsor/src/cli/canary.ts` | `canary-testnet` |
| `lumenia-canary-mainnet.timer` + `.service` | the same at 05:40 and 17:40; **installed, not enabled** | The same with real USDC on mainnet. Off until the owner turns it on (below). | `canary-mainnet` |
| `lumenia-oz-monitor.service` | always on | OpenZeppelin Monitor v1.7.0 with the rules in `ops/monitor/` (the escrows' governance events and `upgrade()` calls, value leaving the sponsor accounts). `ops/monitor/README.md` | `oz-monitor-testnet`, `oz-monitor-mainnet` |
| `lumenia-oz-liveness.timer` + `.service` | every 15 minutes (at :11, :26, :41, :56) | Pages when the monitor's per-network checkpoint stops moving for 15 minutes; resolves the page when it moves again. `oz-liveness.sh` | `oz-monitor-stalled` |

Everything in the heartbeat and in the monitor is read-only. The canaries sign their own deposits
and claims with their own two accounts; nothing on this host holds a sponsor, owner or faucet key.

Files in this folder: `install.sh` (sets the host up, idempotent), `run.sh` (runs one of the
sponsor package's CLIs with the right Node), `oz-liveness.sh`, the nine unit files, and three env
templates (`pager.env.example`, `oz.env.example`, `watcher.env.example`, placeholders only).

On the host, after installation:

```
/opt/lumenia-monitor/            the watcher user's home (0750)
  repo/                          a checkout of this repository (install.sh links it if it lives elsewhere)
  node/                          Node 24.21.0, sha256-pinned by install.sh
  etc/   (0700)                  pager.env, oz.env, watcher.env, all 0600
  keys/  (0700)                  canary-<network>-a.secret, canary-<network>-b.secret, 0600
  state/ (0700)                  heartbeat-last.json, canary-<network>-state.json (a pending link's key, 0600),
                                 canary-<network>.jsonl (one line per run), pager-<label>.json, install logs
  oz/bin/openzeppelin-monitor    v1.7.0, sha256-pinned by install.sh
  oz/config/                     links into repo/ops/monitor (only the networks being watched)
  oz/data/                       the monitor's per-network checkpoints
  .config/systemd/user/          the units, copied by install.sh
```

## Requirements

A Linux host with systemd 243 or newer (the mainnet canary's lock uses `ExecCondition`), glibc
(Debian 12 or Ubuntu 22.04 or newer), x86_64 or aarch64, with `curl`, `git`, `tar`, `gzip`,
`sha256sum`. Outbound HTTPS to: both Workers (`*.avakit.workers.dev`), Horizon and Soroban RPC on
both networks, `friendbot.stellar.org` (testnet canary setup), `api.github.com` (the pager), and at
install time `nodejs.org`, `github.com` (the monitor release) and `registry.npmjs.org` (pnpm). Check
the RPC bandwidth note in `ops/monitor/README.md` ("RPC load") before pointing the monitor at
mainnet through a public endpoint.

## One-time setup

As root, once (a regular user, not a `--system` one, so `journalctl --user` finds its logs):

```bash
useradd --create-home --home-dir /opt/lumenia-monitor --shell /bin/bash lumenia-monitor
chmod 750 /opt/lumenia-monitor
loginctl enable-linger lumenia-monitor        # timers keep running without a login session
```

Then as that user:

```bash
sudo -iu lumenia-monitor                      # or: machinectl shell lumenia-monitor@
export XDG_RUNTIME_DIR=/run/user/$(id -u)     # sudo does not set it; systemctl --user needs it
git clone https://github.com/getlumenia/lumenia.git ~/repo
~/repo/ops/monitor/second-watcher/install.sh
```

The first run installs Node, the sponsor package's dependencies and the monitor, copies the three
env templates to `~/etc` (0600), enables the heartbeat, and enables the monitor without starting
it. Then:

1. **Pager token**: put a token in `~/etc/pager.env` ("The pager" below). Until then everything
   runs and logs, and nothing pages.
2. **RPC endpoints**: review `~/etc/oz.env`; a private provider for mainnet if you have one. To run
   the monitor on testnet only for now: `LUMENIA_OZ_NETWORKS=testnet ~/repo/ops/monitor/second-watcher/install.sh`.
3. **Testnet canary accounts** (testnet only, free):
   `~/repo/ops/monitor/second-watcher/run.sh canary-setup --network testnet --dir ~/keys`
   makes the two key files, funds both accounts from friendbot, adds the Circle testnet USDC
   trustline and takes one test dollar from the testnet sponsor's `/faucet`.
4. Run `install.sh` again: it now runs `openzeppelin-monitor --check`, starts the monitor and its
   liveness check, and enables the testnet canary timer.
5. Prove each piece once by hand:

```bash
systemctl --user start lumenia-heartbeat.service && journalctl --user -u lumenia-heartbeat -n 5
systemctl --user start lumenia-canary-testnet.service && tail -n 1 ~/state/canary-testnet.jsonl
journalctl --user -u lumenia-oz-monitor -n 20     # one "Processing blocks" line per network per minute
```

and replay a past governance ledger through the monitor (`ops/monitor/README.md`, "Testing a rule
against a past ledger"; the dry-run switch prints the page instead of opening an issue).

Updating later: `cd ~/repo && git pull --ff-only && ~/repo/ops/monitor/second-watcher/install.sh`.
It re-checks the monitor's configuration and restarts it; it never overwrites an env file or a key.

## The pager

A page is a GitHub issue in `LUMENIA_PAGER_REPO` (default `getlumenia/lumenia`), opened by
`apps/sponsor/src/lib/github-issue.ts` through `run.sh page`. One issue stays open per label: a new
problem opens one, the same problem again comments at most once every 6 hours, a different problem
comments at once. The heartbeat, the canaries and the liveness check close their issue on the
first healthy run after it; a monitor issue (`oz-monitor-*`) is about one transaction, so a person
closes it. To get the page on a phone, watch the repository's issues in GitHub (Watch > Custom >
Issues) and allow push notifications in the GitHub app.

The token: a fine-grained personal access token with access to that one repository and one
permission, Issues: Read and write. Give it an expiry; the heartbeat opens a `vps-pager-token` issue
two weeks before it runs out, while it can still page. It lives only in `~/etc/pager.env` (0600; the
tools refuse to read the file when anyone else can).

The repository is public, so a page carries only public data: transaction hashes, ledgers, contract
and account addresses, decoded event arguments, what each Worker's public `/health` said. Never a
host name, a path on the host, or a secret.

## Reading the logs

```bash
systemctl --user list-timers 'lumenia-*' --all       # next and last run of every timer
systemctl --user --failed                             # units whose last run exited non-zero
journalctl --user -u lumenia-heartbeat --since today
journalctl --user -u lumenia-canary-testnet --since -2d
journalctl --user -u lumenia-oz-monitor -f            # follow the monitor
journalctl --user -u lumenia-oz-liveness -n 20
cat ~/state/heartbeat-last.json                       # the last heartbeat's findings
tail -n 3 ~/state/canary-testnet.jsonl                # one JSON line per canary run (no secrets)
```

A canary line holds the outcome, the direction (`A->B` or `B->A`), `depositSeconds`,
`claimSeconds`, `fundToClaimSeconds` (funding request to claim confirmed), both ledgers and both
transaction hashes, and the balances after the run. A unit shows `failed` when its last run exited
non-zero: for the heartbeat that means it found a problem (1), was misconfigured (2) or could not
page (3); for a canary that the run failed (1), a key file is missing or too open (2), or it passed
but could not page (3); for the liveness check that the monitor stalled (1, 3). The journal line
before the exit says which. If `journalctl --user` shows nothing, the host's journald keeps no
per-user files; as root, `journalctl _UID=$(id -u lumenia-monitor)` shows the same lines.

## How to stop

```bash
systemctl --user disable --now lumenia-canary-testnet.timer          # one piece
LUMENIA_OZ_NETWORKS=testnet ~/repo/ops/monitor/second-watcher/install.sh   # stop watching mainnet with the monitor
LUMENIA_OZ_NETWORKS= ~/repo/ops/monitor/second-watcher/install.sh          # stop the monitor altogether
systemctl --user disable --now lumenia-heartbeat.timer lumenia-canary-testnet.timer \
  lumenia-canary-mainnet.timer lumenia-oz-liveness.timer lumenia-oz-monitor.service   # everything
```

The mainnet canary alone: `systemctl --user disable --now lumenia-canary-mainnet.timer`, or set
`LUMENIA_CANARY_MAINNET=disabled` in `~/etc/watcher.env` (every run is then skipped). A run in
progress finishes; a link it funded and did not claim is finished by its next run, or stays
reclaimable by its sender in the escrow.

To remove it from the host: stop everything as above, `rm ~/.config/systemd/user/lumenia-*` and
`systemctl --user daemon-reload`; move any USDC and XLM out of the canary accounts (the keys are in
`~/keys`); then as root `loginctl disable-linger lumenia-monitor` and `userdel -r lumenia-monitor`.

## Enabling the mainnet canary

The mainnet canary moves real money: one cent of USDC from one canary account to the other and
back, twice a day, through the same public routes a user's browser calls. The sponsor pays the
fees, as it does for every user. Two locks keep it off: `install.sh` never enables its timer, and
the unit skips every run until `LUMENIA_CANARY_MAINNET=enabled` is in `~/etc/watcher.env`. In order:

1. `~/repo/ops/monitor/second-watcher/run.sh canary-setup --network mainnet --dir ~/keys` makes
   the two key files and prints their public keys. It signs nothing.
2. Send each account about 2 XLM from a wallet you control (base reserve, one trustline, fees).
3. `run.sh canary-setup --network mainnet --dir ~/keys --trustline` adds the USDC trustline to each
   account (the only mainnet transaction this tool signs; a fraction of a cent in fees).
4. Send at least 0.01 USDC to account A (a few cents leaves room).
5. Approve both public keys on the mainnet pilot allowlist (`PILOT_MODE=1` admits only approved
   wallets to `/v2-deposit`; both accounts deposit, in turn).
6. **Know which budget applies.** An approved wallet has `PILOT_MAX_TX` (default 5)
   ledger-confirmed value operations for its lifetime. An account listed in `CANARY_ACCOUNTS`
   (step 7) has six per UTC day instead (`PILOT_CANARY_TX_PER_DAY` changes the number), so the
   canary's one deposit a day from each account does not use it up (`budgetOf` in
   `apps/sponsor/src/lib/pilot.ts`). Nothing else is relaxed: both accounts still need the approval
   of step 5 and stay under every cap. This holds only on a mainnet Worker that runs a version with
   that function and after step 7. Before then the lifetime budget applies, and from about the sixth
   day every run fails with "pilot limit reached: 5 transactions used".
7. Add both public keys, comma-separated, to the mainnet Worker's `CANARY_ACCOUNTS` variable and
   deploy it, so the budget of step 6 applies and their transfers never count as usage
   (`apps/sponsor/src/lib/canary-accounts.ts`). `/health` then lists both under `canary.accounts`.
8. One run by hand, without paging:
   `run.sh canary --network mainnet --key-a ~/keys/canary-mainnet-a.secret --key-b ~/keys/canary-mainnet-b.secret --state ~/state/canary-mainnet-state.json --log ~/state/canary-mainnet.jsonl --no-page`
9. Set `LUMENIA_CANARY_MAINNET=enabled` in `~/etc/watcher.env`, then
   `systemctl --user enable --now lumenia-canary-mainnet.timer`.

## What this host does not cover

If the host itself dies, nothing on it pages: an external dead-man's switch (a service that pages
when a periodic ping stops) is the missing piece. The monitor's own limits (operations that move no
value, protocol 30 envelopes) are listed in `ops/monitor/README.md`; the Worker watchdog covers
them.
