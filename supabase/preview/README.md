# Temporary database previews

This tool creates two disposable PostgreSQL databases in memory using PGlite and PostGIS. It has no hosted mode, network database driver, linked project, API credentials or persistent data directory. It changes no portal pages.

## Run from the portal checkout

```powershell
Set-Location supabase/preview
npm ci --ignore-scripts --no-audit --no-fund
npm test
```

Install once with Node 20+ and repeat the install if the lockfile changes. After installation, `node rehearse.mjs` runs offline. It takes no target or connection arguments. Use only trusted, reviewed repository files.

## Preview a proposed migration

1. Add a new timestamped SQL file under `supabase/migrations/` after the released baseline. Avoid changing released migrations. Add matching isolated checks under `supabase/tests/`.
2. Run the command above. The runner replays the baseline, forks an in-memory copy, and applies newer migrations only in the copy. Confirm the reported candidate count. Zero candidates runs a regression check of the released schema.
3. A successful run reports all suites passing, an empty baseline and closed databases. A failure returns a nonzero exit code. Investigate the reported filename locally. The runner intentionally omits SQL and row values. Never put production data or credentials in fixtures.
4. Review access and behavior before a separately approved release. A passing test never pushes code or migrations. After deployment, align the filename and baseline constant with the verified hosted migration version. Keep earlier migration history intact.

## Isolation and coverage

- `bootstrap.sql` simulates Supabase roles, JWT claims, Auth tables, Storage, Vault and scheduler metadata. No scheduler or HTTP extension runs. `zones.sql` approximates hosted zone schema changes missing from the historical migration files.
- Before loading demo accounts, the runner disables all six simulated jobs and replaces the two outbound functions in memory. Checks reject a changed job list, active jobs, known HTTP markers, unexpected accounts or patient records, enabled email, Vault entries and network extensions. The marker checks are guardrails, not a general SQL security scanner.
- Guard tests deliberately introduce an active job, a dummy outbound marker and a synthetic account in separate transactions, then roll back. Test fixtures use placeholder identities and demo coverage polygons. The real `seed.sql` and launch cleanup scripts are never invoked.
- Each SQL suite runs in a transaction that rolls back. Existing tests with a success exception must return their declared message. New tests should raise on failure and finish normally on success. Avoid transaction-control statements in tests.
- This covers database behavior only. Hosted authentication, actual scheduler delivery, Storage APIs, Edge Functions, Realtime and browser behavior require separate checks. Never run these fixtures directly on a hosted project. A hosted branch needs separate approval for cost, isolation and cleanup because existing migration history includes live email and push targets.
