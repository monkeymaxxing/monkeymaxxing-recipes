---
id: from-heroku
title: Move from Heroku to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves a Heroku app, with its database and stored files, and checks that the copy works before you switch.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Heroku to your own system

## Variances and guidance needs

This guide walks through exporting a Heroku customer portal and verifying that the exported copy runs cleanly on independent PostgreSQL and S3-compatible storage. Phase 1 covers export and standalone rehearsal; production cutover and live Stack checks follow afterward. Heroku's `Procfile` declares separate commands for `web`, `worker`, and `clock` processes, where the `clock` process waits for a scheduled UTC time and triggers recurring work.

| Heroku source behavior | Migration guidance |
| --- | --- |
| Heroku Postgres 18.4 | Rehearse the actual logical restore on PostgreSQL 17. The tested fixture restored without rewriting SQL. |
| Provider-owned `_heroku` schema and `pg_stat_statements` | Keep a raw native dump if needed, but exclude provider diagnostics from the portable app dump. Inventory any app dependencies first. |
| No native object storage | Export the separate S3-compatible store. A database dump holds object keys, not uploaded file bytes. |
| App-owned bcrypt accounts | Keep password hashes and UUIDs unchanged so returning users can sign in with their existing passwords. |
| Host-bound cookies | Users sign in again at the destination hostname, and database-backed sessions stay shared across destination app servers. |
| Scheduler add-on | Jobs live only in Heroku's dashboard with no export API, so record commands and UTC schedules separately. |
| A `clock` Procfile process | The command and timer are versioned in code; export the daily UTC setting and dyno formation too. |
| Separate worker and clock dynos | The Stack's single jobs command supervises both processes, and `JOBS_PAUSED=true` keeps both idle until cutover. |
| Heroku Postgres TLS | Use TLS when exporting from Heroku, then use the Stack's private multi-host URL and Node helper at the destination. |
| Prorated Basic dynos and Essential Postgres | Stop dynos during export, and delete source services once migration checks pass to end billing. |

The example is a handwritten Express app with seven tables, and the exporter targets that schema - inventory any extra tables, functions, extensions, large objects, and external integrations before adapting another app. Heroku's [clock process guide](https://devcenter.heroku.com/articles/scheduled-jobs-custom-clock-processes) explains this code-defined scheduling pattern, which is useful when you want schedule behavior in source control instead of the Scheduler dashboard. The archive task runs in a bounded SQL transaction keyed to a single unique UTC date.

## Collect the source facts

Record the source repo commit, lockfile, runtime and PostgreSQL versions, attached services, and config-var names, along with user UUIDs, ownership, document keys and hashes, pending jobs, completed output, migrations, and scheduling state. Never print passwords, session tokens, database URLs, storage keys, or full password hashes, and keep all exports and credential files outside the code repo under `umask 077`.

Export the source code from your private Git host or local checkout. For example, to archive a specific private GitHub revision:

```sh
umask 077
mkdir -p "$HOME/heroku-private"
gh api repos/GITHUB_OWNER/REPOSITORY/tarball/SOURCE_COMMIT \
  > "$HOME/heroku-private/source-code.tar.gz"
```

Substitute your recorded repository and commit SHA. Make sure the archive keeps `Procfile`, `package-lock.json`, ordered migrations, and the clock code; remember that a code export never contains database rows or uploaded files.

## Stop source execution

Before taking the final export of a live app, open an approved maintenance window and stop web writes, workers, and scheduled execution together. For this three-process source:

```sh
heroku ps:scale web=0 worker=0 clock=0 --app YOUR_SOURCE_APP
heroku ps --json --app YOUR_SOURCE_APP > "$HOME/heroku-private/source-dynos.json"
```

Replace `YOUR_SOURCE_APP` with your Heroku app name, confirm no source dynos are still running before marking execution stopped, and disable any Scheduler add-on jobs or external webhook writers too. For a read-only rehearsal, use an already-frozen copy instead of altering a live production app just to test.

Leave source execution stopped until cutover or an explicit rollback - only one environment may run pending reports and daily archive tasks at a time.

## Prepare the export inputs

From the Monkeymaxxing Recipes repository root, install [the example](from-heroku/README.md)'s pinned Node dependencies:

```sh
cd migrations/from-heroku
npm ci --prefix app --ignore-scripts --no-audit --no-fund
umask 077
```

Use Node.js 24 and PostgreSQL 18 client tools when exporting from Postgres 18, because `pg_dump` must be at least as new as the source server. PostgreSQL doesn't guarantee loading a newer dump into an older version (see the [pg_dump documentation](https://www.postgresql.org/docs/18/app-pgdump.html)). The tested fixture's schema and data restored cleanly onto PostgreSQL 17.11 without SQL edits, though any other app needs its own restore test.

Create three mode-600 JSON files in your private directory, loading authorized source credentials directly into them rather than pasting secrets into chat or command arguments.

`source-database.json` needs these fields:

```json
{
  "host": "postgres.example.com",
  "port": 5432,
  "user": "portal",
  "password": "REPLACE_FROM_THE_PROTECTED_SOURCE_CREDENTIAL",
  "database": "portal",
  "ssl": {"rejectUnauthorized": false}
}
```

That matches [Heroku's pg TLS example](https://devcenter.heroku.com/articles/connecting-heroku-postgres). Setting `rejectUnauthorized` to `false` encrypts the connection without verifying the server certificate, so use a trusted CA when available and never carry this source workaround over as a blanket destination TLS policy.

`source-storage.json` configures the separate object bucket:

```json
{
  "endpoint": "https://s3.example.com",
  "region": "us-east-1",
  "bucketName": "example-portal-uploads",
  "accessKeyId": "REPLACE_FROM_THE_PROTECTED_SOURCE_CREDENTIAL",
  "secretAccessKey": "REPLACE_FROM_THE_PROTECTED_SOURCE_CREDENTIAL",
  "forcePathStyle": true
}
```

Fill in the source provider's endpoint, region, addressing mode, and a bucket-scoped key (the tested source used a dedicated private Backblaze B2 bucket with path-style requests). Don't reuse a public status-page bucket or another app's storage key.

`source-metadata.json` records the source revision, schedule, and stopped execution state:

```json
{
  "source_commit": "REPLACE_WITH_THE_RECORDED_SOURCE_COMMIT",
  "code_archive_file": "/home/person/heroku-private/source-code.tar.gz",
  "execution_state": {
    "source_execution_stopped": true,
    "formation": [
      {"type": "web", "quantity": 0},
      {"type": "worker", "quantity": 0},
      {"type": "clock", "quantity": 0}
    ]
  },
  "variable_names": {
    "heroku_app": [
      "DATABASE_URL", "DATABASE_SSL", "COOKIE_SECURE", "JOBS_PAUSED",
      "ARCHIVE_DAILY_UTC_TIME", "NODE_ENV", "WEB_CONCURRENCY",
      "S3_ENDPOINT", "S3_REGION", "S3_BUCKET", "S3_FORCE_PATH_STYLE",
      "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"
    ]
  },
  "schedule": {
    "process_type": "clock",
    "command": "node clock.mjs",
    "daily_utc_time": "00:00",
    "timezone": "UTC",
    "occurrence_table": "schedule_runs"
  },
  "source_facts": {}
}
```

Fill in the real archive path, commit SHA, stopped dyno formation, config-var names, and schedule, and populate `source_facts` with the non-secret IDs, ownership counts, hashes, states, and versions you collected. If you have a protected pre-export row snapshot for a fixture, add its full path in `baseline_snapshot_file` so the exporter aborts if the source rows drifted. Remember that this file only records state already verified on Heroku - setting `source_execution_stopped` to `true` doesn't stop dynos by itself.

## Export code, SQL, rows, and objects

```sh
export SOURCE_DATABASE_CONFIG_FILE="$HOME/heroku-private/source-database.json"
export SOURCE_STORAGE_CONFIG_FILE="$HOME/heroku-private/source-storage.json"
export SOURCE_METADATA_FILE="$HOME/heroku-private/source-metadata.json"
export EXPORT_DIR="$HOME/heroku-private/export-001"
export PG_DUMP=/usr/lib/postgresql/18/bin/pg_dump
export PG_RESTORE=/usr/lib/postgresql/18/bin/pg_restore
node data-transfer.mjs export
```

Point `PG_DUMP` and `PG_RESTORE` at your installed PostgreSQL 18 binaries. Expected output begins with `EXPORT_PASS`, and the exporter refuses to write into an already-existing `EXPORT_DIR`. A repeatable-read snapshot keeps the table reads and `pg_dump` locked to the same point in time.

The exporter covers `users`, `sessions`, `records`, `documents`, `report_jobs`, `schedule_runs`, and `schema_migrations` - every app table in this fixture, including bcrypt hashes, ownership, sessions, completed report output, and schedule receipts. It skips Heroku-owned diagnostic objects the app doesn't touch; keep a separate raw native dump if you need to inspect provider-specific dependencies.

The export directory holds:

- `source-code.tar.gz`, the private source revision.
- `postgres.dump`, the custom-format app database archive.
- `postgres.sql`, plain SQL generated from that archive using the source-major `pg_restore`.
- `snapshot.json`, exact table rows, including sensitive account and session data.
- `manifest.json`, versions, table counts and checksums, code and dump checksums, schedule settings, config names, and object metadata.
- `objects/`, bytes for all listed bucket objects, including any currently unreferenced keys.

The exporter paginates bucket listings and verifies every document reference against the downloaded bytes, storing files under checksum-derived local names while keeping original keys in `manifest.json`. A Postgres restore won't bring back those files. If concurrent uploads trigger a mismatch, keep the failed export for diagnosis, freeze writes, and export again into a new directory.

Keep the whole export directory together, and never commit SQL, snapshots, fixture passwords, or exports containing account data.

## Restore into an isolated destination

Use a fresh Debian 13 Linux test machine with PostgreSQL 17, Node.js 24, npm, Python 3, and Podman. Copy the export directory and synthetic fixture password over an authenticated encrypted connection, storing the password in a mode-600 file; no source database or storage credentials are needed on the destination.

To spin up a standalone S3-compatible test service:

```sh
podman run -d --name heroku-rehearsal-storage \
  --publish 127.0.0.1:9090:9090 \
  --env debug=false \
  docker.io/adobe/s3mock@sha256:cf5b4f0b6200c4b636b779b93db1847419f6bd082c0b6cd88ee409dcaa350f9b
```

Wait for S3Mock to answer on loopback port 9090 before creating a bucket. Note that S3Mock checks S3 API and byte compatibility, not real destination bucket permissions. Create a fresh role, database, bucket, and settings directory for each rehearsal:

```sh
export REHEARSAL_NAME=heroku_first
export REHEARSAL_FIRST_PORT=18081
export REHEARSAL_SETTINGS_DIR=/root/heroku-first-settings
python3 tests/prepare-rehearsal.py
. "$REHEARSAL_SETTINGS_DIR/destination.env"
node tests/create-rehearsal-bucket.mjs
export EXPORT_DIR=/root/heroku-private/export-001
export FIXTURE_PASSWORD_FILE=/root/heroku-private/fixture-password
node data-transfer.mjs restore
export ALLOW_DISPOSABLE_REHEARSAL=true
node tests/rehearsal.mjs
```

The settings helper refuses to overwrite an existing directory and never drops an existing database or role. It writes fresh mode-600 destination credentials with a database URL that lists an unreachable loopback address ahead of the real primary, exercising the copied multi-host helper's fallback path.

Expected output starts with `RESTORE_PASS`, followed by a JSON block with `passed: true`. The restore requires an empty destination database and aborts if any destination object key already exists. It loads the SQL unchanged in a single transaction with `ON_ERROR_STOP`, verifies every table against `snapshot.json`, and checks that every restored object matches its exported length and SHA-256 hash. If object upload fails after SQL loads, keep the export and retry into a fresh empty destination. Only restore trusted exports, because loading SQL executes arbitrary statements in the destination database.

The rehearsal test signs in both returning users with their existing passwords and preserved UUIDs, then checks owned records, exact private downloads, new uploads, CRUD, foreign-owner refusals, and cross-instance session revocation. It exercises report generation with concurrent workers (killing a worker mid-transaction), verifies that overlapping schedule runs commit only one daily archive via the combined report/clock command, and checks new account registration and graceful shutdown. Because the rehearsal mutates its restored copy, never reuse that copy for a production import.

For an independent replay by a fresh agent, start with a separate app copy, export copy, installation, database, bucket, settings directory, and port pair, and run through the instructions without help from the original author.

## Prepare the Stack release

Build `app/Dockerfile` using `app/` as the build context. Keep restored migration SQL byte-for-byte identical, since the migration ledger checks checksums. Run `npm run migrate` before starting the web and jobs containers - neither entry point runs migrations automatically on startup.

Add an app entry in your systems repository, substituting your own image, database name, storage settings, and unused ports:

```yaml
vars:
  apps:
    portal:
      image: ghcr.io/example/portal
      web_ports: [8001, 8002]
      health_url_path: /healthz
      migration_command: npm run migrate
      jobs_command: npm run jobs
      jobs_connect_directly_to_postgres: false
      asset_directory: /app/web
      database_name: portal
      env:
        NODE_ENV: production
        DATABASE_SSL: "false"
        COOKIE_SECURE: "true"
        JOBS_PAUSED: "true"
        ARCHIVE_DAILY_UTC_TIME: "00:00"
        S3_ENDPOINT: https://s3.example.com
        S3_REGION: auto
        S3_BUCKET: example-portal-uploads
        S3_FORCE_PATH_STYLE: "true"
      secrets_from_vault:
        S3_ACCESS_KEY_ID:
          where_the_value_comes_from: generated_by_the_setup
        S3_SECRET_ACCESS_KEY:
          where_the_value_comes_from: generated_by_the_setup
      production_uploads_r2_bucket: example-portal-uploads
      production_uploads_r2_key_variables:
        access_key_id: S3_ACCESS_KEY_ID
        secret_access_key: S3_SECRET_ACCESS_KEY
```

Point `S3_ENDPOINT`, `S3_REGION`, and `S3_FORCE_PATH_STYLE` at your real destination store. Uploads move into R2, so `set-up-outside-services` creates the R2 key pair and wires its two variable names through `production_uploads_r2_key_variables`. The Stack supplies `DATABASE_URL`, `PORT`, and `WEB_CONCURRENCY` automatically. The copied Node helper selects a writable database server without retrying uncertain mutations, and `jobs_connect_directly_to_postgres` stays `false` because jobs use transaction-scoped row locks. Don't leave the source B2 bucket configured as the destination store if you're claiming a full storage exit.

Keep `JOBS_PAUSED=true` while running exact restore checks, then switch to `JOBS_PAUSED=false` and deploy once you're ready for the destination to take over background work. Restarting the jobs container picks up the change; overlapping containers are safe because PostgreSQL transactions guard report rows and daily schedule receipts.

## Cutover, rollback, and cleanup

Before production cutover, verify two real app servers, database-primary switching without app restarts, PgBouncer, real destination bucket privacy, and Stack backup and object recovery - a standalone rehearsal on one machine doesn't prove any of those. Run a migration-only restore check on the first Stack deployment before adding fixture-dependent assertions.

When you're ready for real traffic, repeat the approved source write freeze and final export, verify exact destination rows and object bytes before unpausing jobs and the clock, and log measured downtime, pending and completed states, final source timestamp, and which side is executing work.

Until the destination accepts writes, rolling back simply returns traffic and execution to the frozen source. Once the destination accepts writes, you must reconcile new records, files, job outputs, and schedule receipts before rolling back - never run source and destination workers at the same time against separate copies of pending jobs.

After cutover is verified, delete the Heroku app and confirm both the app and its add-ons are gone. Empty only the dedicated source bucket - including retained versions and delete markers if versioning is enabled - confirm both current and version listings are empty, and have the owner delete the bucket and scoped access key. Keep the protected exports and original source archive for your agreed recovery window.

## Fill a laptop or staging with test data

Use this command to populate a developer laptop or staging environment with synthetic data. Once your local database and bucket are ready, run migrations, start the app, set `APP_URL` and `FIXTURE_PASSWORD`, and run from `app/`:

```sh
APP_ENV=development npm run seed-test-data
```

For staging, set `APP_ENV=staging` against staging's own database and bucket. Running `npm run seed-test-data -- --accounts 200000` generates enough rows to surface slow queries (the total includes the two fixed accounts; extra accounts are inserted via bulk SQL over `DATABASE_URL` with one record each and no files or report jobs). Reruns fill in any missing rows, and passing a smaller count won't delete existing rows.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
