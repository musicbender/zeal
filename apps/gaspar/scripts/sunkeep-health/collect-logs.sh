#!/usr/bin/env bash
# Runs on the Pi (self-hosted runner). Exports the last N days of gaspar's journal, scrubs
# credentials, and encrypts the result so it can travel between jobs as an artifact.
# The repo is public: artifacts are downloadable by anyone, so plaintext never leaves here.
#
#   SUNKEEP_HEALTH_KEY=... collect-logs.sh <out-dir> [days]
#
# Needs: the runner user in the systemd-journal group (journalctl without sudo), openssl.
# Redaction rules mirror lib/redact.ts — keep them in sync.
set -euo pipefail

out_dir=${1:?usage: collect-logs.sh <out-dir> [days]}
days=${2:-8}
: "${SUNKEEP_HEALTH_KEY:?SUNKEEP_HEALTH_KEY must be set}"

mkdir -p "$out_dir"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

keys='access_token|refresh_token|id_token|client_secret|password|token|coulombToken|coulomb_sess|authorization|cookie|apiKey|api_key'

journalctl -u gaspar.service --since "-${days} days" -o json --no-pager \
	| sed -E \
		-e 's/(Bearer[[:space:]]+)[A-Za-z0-9._~+\/=-]+/\1[REDACTED]/Ig' \
		-e 's/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/[REDACTED_JWT]/g' \
		-e "s/((\\\\)*\"(${keys})(\\\\)*\"[[:space:]]*:[[:space:]]*(\\\\)*\")[^\"\\\\]+/\\1[REDACTED]/Ig" \
		-e "s/(^|[^A-Za-z0-9_])((${keys})=)[^&[:space:]\"\\\\]+/\\1\\2[REDACTED]/Ig" \
		-e 's/(^|[^0-9.])([0-9]{1,3}\.){3}[0-9]{1,3}([^0-9.]|$)/\1[IP]\3/g' \
	>"$work/journal.ndjson"

# Oldest retained entry for the unit, as "epoch.micros ..." — tells the digest whether the
# journal actually reaches back to the start of the window. `head` closing the pipe early
# is expected, hence the `|| true`.
{ journalctl -u gaspar.service -o short-unix --no-pager 2>/dev/null || true; } | head -n 1 >"$work/journal-oldest.txt" || true

lines=$(wc -l <"$work/journal.ndjson")
tar -C "$work" -czf - journal.ndjson journal-oldest.txt \
	| openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:SUNKEEP_HEALTH_KEY \
		-out "$out_dir/journal.tgz.enc"

echo "collect-logs: ${lines} journal records exported (encrypted)"
