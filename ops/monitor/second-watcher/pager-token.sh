#!/bin/sh
# Puts the pager's GitHub token where the tools read it (~/etc/pager.env, 0600). It is asked for here and not
# shown, so it lands in no command line and in no shell history. From anywhere:
#
#   ssh -t <the watcher's host> sudo -iu lumenia-monitor repo/ops/monitor/second-watcher/pager-token.sh
#
# The token: GitHub > Settings > Developer settings > Fine-grained tokens, for the one repository, with the one
# permission Issues: Read and write (README.md, "The pager"). It is tried before it is kept; with a yes a test
# page is opened and closed again, the only proof that it may write.
# EXIT: 0 kept, 1 refused (nothing was changed) or the test page failed.
set -eu
umask 077

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
env_file=${LUMENIA_PAGER_ENV:-$HOME/etc/pager.env}
state_dir=${LUMENIA_STATE_DIR:-$HOME/state}
no() {
  printf '%s\n' "$*" >&2
  exit 1
}
[ -f "$env_file" ] || no "there is no $env_file yet: run install.sh first"

printf 'Paste the GitHub token (it is not shown) and press Enter: '
if [ -t 0 ]; then
  trap 'stty echo' EXIT INT TERM
  stty -echo
fi
IFS= read -r token || token=""
if [ -t 0 ]; then
  stty echo
  trap - EXIT INT TERM
fi
echo
case "$token" in
  github_pat_* | ghp_*) ;;
  *) no "that does not look like a GitHub token (github_pat_...). Nothing was changed." ;;
esac
case "$token" in *[!A-Za-z0-9_]*) no "there is something in it that no token has. Nothing was changed." ;; esac

repo=$(sed -n 's/^LUMENIA_PAGER_REPO=//p' "$env_file" | tail -n 1)
repo=${repo:-getlumenia/lumenia}
# The token goes to curl on its standard input: an argument would be in the process list.
status=$(printf 'header = "authorization: Bearer %s"\n' "$token" |
  curl -sS -o /dev/null -w '%{http_code}' --max-time 20 -K - "https://api.github.com/repos/$repo/issues?per_page=1" || true)
[ "$status" = 200 ] || no "GitHub does not take this token for $repo (HTTP ${status:-none}). Nothing was changed."

new=$(mktemp "$env_file.XXXXXX")
grep -v '^LUMENIA_PAGER_TOKEN=' "$env_file" >"$new" || true
printf 'LUMENIA_PAGER_TOKEN=%s\n' "$token" >>"$new"
mv -f "$new" "$env_file"
echo "kept. The watcher pages from its next run on."

printf 'Open a test page in %s and close it again? It is a public issue. [y/N] ' "$repo"
read -r answer || answer=""
case "$answer" in y | Y | yes) ;; *) exit 0 ;; esac
echo "This is a test: the second watcher can open a page." |
  "$here/run.sh" page --label watcher-test --title "Test: the second watcher can page" --fingerprint test \
    --env-file "$env_file" --state-dir "$state_dir" || no "the token is kept, but GitHub refused the issue: give it Issues: Read and write"
# GitHub lists a new issue under its label a little after it is made: on 2026-12-20 a close right
# after the open found none, and this line still said "closed". Ask a few times, and say what happened.
closed=""
for _ in 1 2 3 4 5 6; do
  out="$("$here/run.sh" page --label watcher-test --resolve "The test worked; nothing to do." --env-file "$env_file" --state-dir "$state_dir" 2>&1)" ||
    no "the test page is open and could not be closed: close it by hand"
  case "$out" in *": closed"*) closed=yes; break ;; esac
  sleep 5
done
[ -n "$closed" ] || no "the test page is open: GitHub did not list it in 30 s. The token works; close the issue by hand"
echo "the test page was opened and closed"
