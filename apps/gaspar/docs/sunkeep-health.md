# Sunkeep health check

A weekly GitHub Actions job (`.github/workflows/sunkeep-health.yml`) that looks for sunkeep
problems in gaspar's logs and the `charging_event` table, has Claude triage them against
the code, and files GitHub issues.

```
collect  [self-hosted, magus]   journalctl → scrub secrets → encrypt → artifact
triage   [ubuntu-latest]        decrypt → audit DB (read-only role) → digest
                                → Claude (Read/Grep/Glob only) → decisions JSON
                                → publish.ts: issues + weekly report
```

Code: `apps/gaspar/scripts/sunkeep-health/`. Triage instructions for Claude:
`.claude/skills/sunkeep-triage.md`. Thresholds: `lib/types.ts` (`THRESHOLDS`).

## Privacy — the repo is public

Workflow logs, job summaries, artifacts and issues on this repo are visible to anyone. So:

- Logs are scrubbed (`collect-logs.sh`, mirrored in `lib/redact.ts`) and **encrypted on the
  Pi** before upload. Gaspar's logger also redacts credential fields at the source
  (`@repo/logger`).
- Steps print counts only. Full results (digest, Claude's output, the issue plan) are in the
  encrypted `sunkeep-health-results` artifact.
- Claude has no shell, no write access and no GitHub access. `publish.ts` validates its
  output, scrubs it again and is the only thing that writes to GitHub.
- The weekly report contains totals and finding titles only. Finding issues contain a
  root-cause write-up; the triage instructions forbid raw log lines, timestamps and
  schedules.

## What it flags

| Source | Rule                                                          | Severity |
| ------ | ------------------------------------------------------------- | -------- |
| Logs   | Sunkeep disabled itself (Tesla/ChargePoint auth)              | high     |
| Logs   | gaspar crashed, fatal log, uncaught exception                 | high     |
| Logs   | A manual disable was undone by a restart                      | high     |
| Logs   | Any `error`-level sunkeep message                             | medium   |
| Logs   | Same warning ≥ 6 ticks in a row, or ≥ 30× in the week         | low      |
| DB     | Event still open after 12h                                    | high     |
| DB     | ≥ 2 sessions stopped with `error`/`unknown`                   | medium   |
| DB     | ≥ 5 sessions under 10 min within 24h (flapping)               | medium   |
| DB     | Energy estimated for most sessions / missing on long sessions | low      |
| Both   | No automatic sessions all week while sunkeep stayed enabled   | low      |
| Ops    | Journal doesn't reach back the full 8 days                    | low      |

Forced sessions are excluded from the behaviour checks, and a week where sunkeep was
disabled (e.g. grid charging) doesn't trigger "no sessions".

Each finding has a stable id. An open issue for the same id gets a "seen again" comment
instead of a duplicate; if the old issue was closed, a new one links back to it. At most 5
new issues per run.

## Setup

1. **Encryption key.** Generate one and save it as the repository secret `SUNKEEP_HEALTH_KEY`
   (keep a copy for decrypting results):
   ```bash
   openssl rand -base64 32
   ```
2. **Read-only database role.** In the Neon SQL editor:
   ```sql
   CREATE ROLE sunkeep_audit WITH LOGIN PASSWORD '<generate one>';
   GRANT USAGE ON SCHEMA public TO sunkeep_audit;
   GRANT SELECT ON charging_event TO sunkeep_audit;
   ```
   Save its connection string as the secret `SUNKEEP_AUDIT_DATABASE_URL`. Never use the app's
   `DATABASE_URL` here: the `setting` table holds live Tesla and ChargePoint tokens. Without
   this secret the check still runs on logs alone.
3. **Journal access on the Pi.** Let the runner read gaspar's journal without sudo, and keep
   at least two weeks of history:
   ```bash
   sudo usermod -aG systemd-journal <runner-user>
   sudo systemctl restart actions.runner.musicbender-zeal.magus.service
   # /etc/systemd/journald.conf: Storage=persistent, MaxRetentionSec=2week
   sudo systemctl restart systemd-journald
   ```
4. **Anthropic federation rule.** The workflow exchanges a GitHub OIDC token for an Anthropic
   access token (IDs are in the workflow). Make sure the rule accepts tokens from `main`
   (`repo:musicbender/zeal:ref:refs/heads/main`), where scheduled runs happen.

## Running it

- **Dry run:** Actions → _Sunkeep Health_ → _Run workflow_ (dry run is on by default). Nothing
  is posted; download `sunkeep-health-results` and decrypt:
  ```bash
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:SUNKEEP_HEALTH_KEY \
    -in results.tgz.enc | tar -xz   # → digest.json, report.md, claude.json, plan.json
  ```
  `plan.json` lists the issues it would have opened.
- **Live:** run with dry run off, or uncomment the `schedule` in the workflow
  (Mondays 15:41 UTC).
- **Locally:** the scripts run with `pnpm --filter gaspar exec tsx scripts/sunkeep-health/<script>.ts`;
  see each file's header. Tests: `pnpm --filter gaspar test`.
