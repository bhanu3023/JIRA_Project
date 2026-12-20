# scripts/

One-off maintenance scripts. None of these run as part of the app; they are
run by hand when needed.

| Folder | What's in it |
|---|---|
| `checks/` | Read-only investigations: `check-*`, `verify-*`, `inspect-*`, `diagnose-*`, `report-*`, `audit-check-*`, … |
| `fixes/` | Data repairs: `fix-*`, `audit-fix-*`, `recover-*`, `repair-*`, `cleanup-*`, `bulk-*`, … |
| `backfills/` | Fill in missing or derived data: `backfill-*` |
| `migrations/` | Jira imports and syncs, board migrations, renames: `migrate-*`, `import-*`, `sync-*`, `patch-*` |
| `setup/` | Schema, statuses, queues, workflows, access grants: `setup-*`, `add-*`, `create-*`, `grant-*`, … |
| `manual-tests/` | Hand-run tests against real services (mail sending, Jira API): `test-*` |

Two files stay elsewhere on purpose:

- `seed-queues.mjs` is at the repo root, because `deploy.sh` runs it from there.
- `scripts/ts-test-resolver*.mjs` is used by `npm test`.

## Running a script

Run from the repo root, so relative paths such as `.env` resolve the same as
before:

```
node scripts/checks/check-sla-policies.mjs
```

On the server, inside the app container (the image copies the whole repo to `/app`):

```
docker exec jira_app node scripts/fixes/fix-upload-placeholder-text.mjs
```

Older notes and commit messages may give a script's path at the repo root,
such as `docker cp fix-upload-placeholder-text.mjs jira_app:/app/`. Find it by
its file name in the folders above.
