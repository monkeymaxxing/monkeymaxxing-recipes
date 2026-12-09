---
id: from-replit
title: Move from Replit to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves a Replit app, with its database and stored files, after a practice run.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Replit to your own system

## Variances and guidance needs

This guide walks through a practice migration of a Replit customer portal to PostgreSQL and S3-compatible object storage, keeping existing accounts, passwords, ownership, private files, jobs, and schedules intact. The [working files](from-replit/) provide a complete destination app.

The tested source ran on Replit's **development** database and development preview, because publishing failed on the free plan; no public source deployment is claimed. Since Replit keeps development and published production databases separate, confirm which database actually holds your data before exporting.

The tested app used custom bcrypt authentication, so existing password hashes carry over unchanged. Neither inspected source app used Replit Auth, so leaving managed authentication remains untested.

Because Replit App Storage doesn't speak the S3 API and a database dump captures file references without file bytes, the export script downloads every object separately and checks each document against its database hash. During rehearsal, SDK 1.0.0 returned a Buffer tuple, which the exporter explicitly handles.

The tested source ran PostgreSQL 16.10 while the destination runs PostgreSQL 17. Use a `pg_dump` version compatible with your source and restore into the same or a newer major version. Exporting required no upgrade, payment, or Agent credits during testing, though provider limits can change.

In this example, the daily archive task lives in PostgreSQL and runs inside the jobs process rather than using a Replit Scheduled Deployment - if your app uses Replit schedules, inventory them separately.

Phase 1 leaves the source untouched apart from the temporary export files; it doesn't switch traffic or stop the source. See the [test record](from-replit/test_record.md) for what was proven in rehearsal versus what still needs a live deployment check.

## What you and your coding agent do

You identify the right source environment and approve the later cutover window, while your coding agent exports the source, restores it into an isolated destination, and verifies returning users and private files. Keep the source running until the later cutover passes all checks.

The exporter takes a single consistent database snapshot (a point-in-time view of all tables) and uses it for both `pg_dump` and the row audit so they agree. Because object storage doesn't share that database snapshot, pause writes before taking the final SQL and object export for cutover.

## Prepare the source inventory

Ask your agent to record:

- The project URL, project ID, Git revision, lockfile, runtime versions, and whichever database environment holds live data.
- User IDs, account identifiers, password-hash format, identity issuer and subject pairs, and session storage.
- Record IDs and owners, file keys and SHA-256 checksums, pending jobs, completed output, schedules, and pause controls.
- Secret **names** (never print their values), service connections, OAuth callbacks, webhooks, and external scheduled tasks.

A SHA-256 checksum lets you verify that exported and imported file bytes match exactly. Keep all exports outside Git in an encrypted working directory with mode `700` on directories and mode `600` on files, because they contain password hashes and session records.

The tested app stores custom identities as `(issuer, subject, user_id)`. Keep those rows intact even when the issuer names Replit, because record ownership points to stable application UUIDs; new registrations use `AUTH_ISSUER` (default `urn:portal:password`).

If your app uses Replit Auth or Clerk, inspect the live identity rows and check what the provider can actually export. Record issuer, subject, stable application ID, verification status, OAuth links, MFA requirements, and recovery paths separately. Never match accounts by email alone - confirm the mapping through a returning user's owned records. Managed auth providers may not expose password verifiers or portable sessions, so plan a tested account-linking or password-reset flow when credential export isn't available, and keep in mind that staying on managed auth after moving your code is only a partial exit. Replit's [identity migration guidance](https://docs.replit.com/features/auth-and-identity/plan-custom-auth-migration) covers migrating into Clerk rather than exporting from managed auth.

## Export through the native Replit Shell

Open the target project and select **Shell** from the tool picker. For this example, open the Shell in the populated development environment; use production only if production holds the data you want to move.

Copy `scripts/export_replit.mjs` from the working files into the source project root as `export_replit.mjs`. The source project needs its existing `pg` and `@replit/object-storage` dependencies installed (the tested source pins SDK `1.0.0`).

Check `git status --short` and commit any intended application changes through your team's normal review flow before exporting. Because `git archive` only packages committed files, check untracked and ignored files separately for required assets, and never commit credentials to Git.

Run from the source project root:

```sh
umask 077
pg_dump --version
export EXPORT_DIR=migration-export
node export_replit.mjs
```

Successful output starts with `EXPORT_COMPLETE`. The script refuses to write into an existing directory, so pick a fresh directory for each snapshot. If it fails partway through, inspect the error before trusting any partial files. The script is read-only and makes no changes to the source database or App Storage.

The export directory contains:

| File | Contents |
| --- | --- |
| `source.zip` | Git revision, application code, migrations, and lockfile |
| `database.dump` | Custom-format PostgreSQL dump without source roles or grants |
| `tables.json` | Full public-table audit, including users, hashes, sessions, jobs, and schedules |
| `objects/<sha256>` | Raw bytes for every listed App Storage object |
| `manifest.json` | Revision, versions, table counts, object keys, checksums, and environment variable names |

`secret_env_names` lists every environment variable name in the process, mixing ordinary runtime variables with secrets. Cross-check that list against Replit's Secrets tool and your app config, and provision fresh destination credentials separately since Replit-managed storage credentials aren't portable.

Pull the export directory off Replit using the project's file download tools or a protected archive. For a small fixture, an authenticated Shell can transfer an archive in base64 chunks decoded directly into a protected local file - never paste exports into chat or reports. Verify the archive checksum before extracting, then verify every checksum in `manifest.json`. The rehearsal ran native `git archive`, `pg_dump`, and SDK downloads without a paid plan; see the [App Storage SDK](https://docs.replit.com/cloud-services/storage-and-databases/object-storage/typescript-api-reference) reference for the storage methods used.

## Prepare an independent destination

Start with a disposable PostgreSQL 17 database and a private S3-compatible bucket for the rehearsal, using dedicated credentials scoped only to those resources. Never restore into a database that already holds live data, because `pg_restore` can overwrite or conflict with existing tables. The rehearsal uses S3Mock for isolated S3 API checks; real Cloudflare R2 authorization needs a separate live test.

Copy the working directory into your app repository. The destination app runs on Node.js 24.22.1 with Express, `pg`, `bcryptjs`, and the AWS S3 SDK, importing no Replit packages at runtime (only the source-side exporter script needs Replit's SDK).

Create a protected destination environment file from `environment.example`, replacing every `REPLACE_WITH_...` placeholder and the example database hosts. Keep real credentials in your deployment's protected environment or secret manager, and never commit the filled-in file.

Required destination settings:

| Setting | Meaning |
| --- | --- |
| `DATABASE_URL` | PostgreSQL URL listing every Stack database server with `target_session_attrs=read-write` |
| `S3_ENDPOINT`, `S3_REGION` | S3 API endpoint and signing region; R2 uses region `auto` |
| `S3_BUCKET` | Private destination bucket |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | The app's bucket-scoped R2 key generated by the Stack setup |
| `PORT`, `WEB_CONCURRENCY` | Web port and worker-process count |
| `AUTH_ISSUER` | Issuer string for new local password identities |
| `APP_ENV` | `production`, or `staging` when seeding synthetic test data |

The app sends all database operations to the primary, using `pg_with_multiple_database_servers.mjs` to pick the writable server when opening a connection. The app never automatically replays a failed HTTP mutation with an uncertain commit - after an ambiguous error, inspect the stored record or job before retrying.

Build the container image from the copied working directory:

```sh
podman build -t localhost/portal-from-replit:rehearsal .
```

Add `--platform linux/amd64` if you are building on another architecture for AMD64 servers, and log the build result and source revision in your test record.

## Restore and rehearse

Pass destination PostgreSQL connection settings privately through `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE`, and `PGPASSWORD`, targeting a single destination primary (don't pass a multi-server URL straight to Node's standard `pg` client). Set the database owner role before restoring, then run:

```sh
pg_restore --no-owner --no-acl --exit-on-error --dbname "$PGDATABASE" migration-export/database.dump
```

Keep `worker_paused=true` and destination schedules paused while preparing for a final cutover. In this fixture, the source already has the worker paused, and the SQL restore preserves those control flags; Phase 1 exercises workers only inside the isolated destination.

Assuming `destination.env` is a mode-600 file next to the transferred `migration-export/` directory, verify the export, upload the file bytes, and run migrations. The one-shot import containers use `--user 0` only so they can read the mode-600 export files; the production web process still runs as `node`:

```sh
podman run --rm --user 0 --network host --env-file destination.env \
  -e EXPORT_DIR=/export -v "$PWD/migration-export:/export:ro" \
  localhost/portal-from-replit:rehearsal node scripts/verify_export.mjs
podman run --rm --user 0 --network host --env-file destination.env \
  -e EXPORT_DIR=/export -v "$PWD/migration-export:/export:ro" \
  localhost/portal-from-replit:rehearsal node scripts/import_objects.mjs
podman run --rm --network host --env-file destination.env \
  localhost/portal-from-replit:rehearsal node database.mjs
```

For the supplied fixture, expect `Imported and downloaded 2 objects with exact byte equality.` The migration step must preserve the restored ledger, original checksums, and all source row IDs, and running it a second time should change nothing.

For the automated replay, always start from a fresh disposable restore because the suite mutates records, sessions, controls, schedules, and jobs - never run it against your live destination. Pass the original fixture password through `FIXTURE_PASSWORD` without writing it into commands or reports.

Because tests are excluded from the production image, run them using the Node base image with the app source mounted (installing dependencies into your disposable copy first):

```sh
podman run --rm --network host --env-file destination.env \
  -e npm_config_cache=/tmp/npm-cache -v "$PWD:/app" -w /app \
  docker.io/library/node:24.22.1-alpine npm ci --no-audit --no-fund
podman run --rm --network host --env-file destination.env \
  -e EXPORT_DIR=/export -e REHEARSAL_CONFIRM=disposable-destination \
  -v "$PWD:/app:ro" -v "$PWD/migration-export:/export:ro" -w /app \
  docker.io/library/node:24.22.1-alpine npm test
```

The test suite verifies every restored row before modifying anything. It exercises existing-password logins, stable IDs, cross-process sessions and logout, ownership refusals, CRUD, and private file bytes, along with queue behavior (concurrent claims, killed-worker rollback, completion output, and the actual jobs command), persisted due schedules under concurrency, and connection-termination recovery without restarting web processes. Note that terminating a database connection tests reconnection, not a real primary switchover.

To fill a laptop database or staging environment with synthetic test data, migrate your local database and bucket from the rehearsal steps, then run:

```sh
APP_ENV=development node seed_test_data.mjs
```

Supply `FIXTURE_PASSWORD` at runtime (use `APP_ENV=staging` with a separate bucket on staging). Pass `--accounts 200000` to create enough rows to surface slow queries (the total includes the two fixed accounts). Reruns add only missing data, passing a smaller count deletes nothing, and the command never imports production data.

## Prepare the Stack app entry

Follow the [Stack app contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/docs/design.md#the-app-contract) and your systems repository's setup guide. The example uses these entry points:

| Purpose | Command |
| --- | --- |
| Web | `node web.mjs` |
| Migrations | `node database.mjs` |
| Jobs and persisted schedules | `node jobs_runner.mjs` |
| Laptop or staging test data | `node seed_test_data.mjs` |
| Health | `/healthz` |

Web processes don't run migrations, jobs, or schedules - the Stack runs `migration_command` before switching traffic to a new release. Migrations use transaction-level advisory locks with a five-second lock timeout, and jobs use transaction locks too, so `jobs_connect_directly_to_postgres` stays `false`. Set `asset_directory` to `/app/assets` (the portal embeds its CSS and JavaScript in HTML and needs no separate static files).

Under `vars.apps.portal`, register the image, database name, two free web ports, commands, bucket, and S3 settings. Add `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` under `secrets_from_vault` with `where_the_value_comes_from: generated_by_the_setup`, and map them in `production_uploads_r2_key_variables` as `access_key_id` and `secret_access_key` so the setup generates a bucket-scoped R2 key for the app. The setup command (`set-up-outside-services`) creates `<app>_<VARIABLE>` vault keys, which you pass through `app_secrets` in `playbooks/every_server.yml` as `<app>_<VARIABLE>: "{{ .secrets.<app>_<VARIABLE> }}"`. The Stack supplies `DATABASE_URL`, `PORT`, and the worker count automatically. Set `production_uploads_r2_bucket` to your destination bucket so upload backups include the app's files.

For the first restore drill, start with only the migration check:

```yaml
restore_drill_check_queries:
  - name: the_migrations_came_back
    sql: SELECT count(*) = 2 FROM schema_migrations
```

Once real fixture data is loaded, add account, ownership, document metadata, and job checks, and download restored objects separately to compare bytes - a clean SQL restore proves nothing about object-storage recovery.

## Later live checks and cutover

Phase 1 is a rehearsal only and doesn't authorize a live cutover. Before cutting over, your agent must complete these checks on the real destination system:

1. Deploy through the systems repository's standard release procedure.
2. Verify sessions and logout across two live app servers.
3. Run `switch_database_primary` without restarting app processes or changing URLs, verifying fresh writes, owned reads, sessions, and worker recovery.
4. Run the Node database switchover check from the Stack skill, and repeat it through PgBouncer if PgBouncer is enabled.
5. Verify real R2 permissions, private access, uploaded bytes, and independent upload recovery.
6. Restore database backups and verify accounts, IDs, password verifiers, ownership, jobs, schedules, the migration ledger, and file references.

For final cutover, pause source writes, drain in-flight requests, and stop source workers and schedules before taking a final SQL snapshot and object export. Re-verify counts, ownership, hashes, and pending or completed work, then restore into the prepared destination with destination workers and schedules still paused. Enable jobs and schedules in exactly one location once data checks pass, switch traffic, sign in as a returning user, and verify private downloads and owned records. Stop the source, confirm the destination keeps working, and record your measured downtime and last accepted source write.

Before the destination accepts writes, you can roll back by pointing traffic back at the untouched source. Once destination writes start, the source is stale, so rolling back requires pausing writes and reconciling changed rows and objects first. Never run workers against two independently restored databases, because row locks protect only workers sharing the same database. Keep your export archives until rollback and recovery checks are done, then delete them using your team's protected-file disposal process.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
