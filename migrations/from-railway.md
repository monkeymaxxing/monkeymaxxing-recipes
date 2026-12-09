---
id: from-railway
title: Move from Railway to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves a Railway app, with its database and private stored files.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Railway to your own system

## Variances and guidance needs

Once you export PostgreSQL and the private bucket objects, the Railway portal
runs without any Railway dependency. Phase 1 verifies the export and a
standalone rehearsal, and the live cutover also passed account, file, job, and
schedule checks; see the [test record](from-railway/test-record.md) for measured
timings and limits. Full Stack disaster recovery remains a separate check.

| Railway behavior | Destination behavior and guidance |
| --- | --- |
| Source PostgreSQL 18.6 | The Stack runs PostgreSQL 17, so rehearse the actual logical restore before assuming compatibility. |
| PostgreSQL 18 dump session settings | For a Postgres 18-to-17 restore, the script strips only `SET transaction_timeout = 0;` and stops on any other SQL error. |
| Railway private database hostname | Switch to the Stack's multi-host `DATABASE_URL` and the copied Node primary-discovery helper. |
| Bucket uses virtual-host addressing | Keep `S3_FORCE_PATH_STYLE=false` for Railway; local loopback storage needs `true`. Verify your real destination provider's addressing mode separately. |
| Node sends `statement_timeout` at login | PgBouncer rejects that startup parameter, so keep a client query timeout and set `SET LOCAL statement_timeout` inside transactions instead. |
| First Stack start runs migrations | Create the empty destination database and import the final export before starting the app - the restore tool refuses a database that already has tables. |
| Separate worker and Railway cron services | `npm run jobs` runs both report workers and the five-minute UTC archive schedule inside the Stack jobs container. |
| Source worker pause controls reports | On the destination, the pause flag halts both reports and scheduled runs so imported jobs stay idle until you resume them. |
| Application-owned bcrypt authentication | Restore `users.password_hash` untouched; no password reset or external auth service is needed. |
| Host-bound login cookies | Returning users sign in again at the new hostname, and PostgreSQL keeps sessions shared across destination web servers. |
| Trial account | Export while access is active (no paid upgrade is required), and check remaining credits before starting. |

This example is a hand-written Express portal; adapt the checks if your app uses
a different schema or auth provider. Don't call the migration finished while
anything on the destination still points at a Railway database, bucket, worker,
or cron service.

## 1. Collect the source facts

Before copying data, the coding agent inventories the running Railway app:
source Git revision, dependency lockfile, Postgres version, bucket endpoint and
addressing mode, all service variable names, cron expressions and timezone,
external integrations, and pending and completed jobs (including completed
report output).

Gather repository access, PostgreSQL credentials, the public TCP proxy address,
and bucket credentials separately - Railway's private database hostnames aren't
reachable from a laptop. Read variables and proxy details through the
authenticated Railway console or CLI, saving secret values straight into
protected files and printing only variable names.

Clone your source repository and save a tarball at the exact commit:

```sh
git clone YOUR_SOURCE_REPOSITORY source-app
git -C source-app rev-parse HEAD
git -C source-app archive --output="$HOME/railway-export-code.tar" HEAD
chmod 600 "$HOME/railway-export-code.tar"
```

Replace `YOUR_SOURCE_REPOSITORY` with your repository URL, and keep database
exports and credentials outside the app repository. The repo gives you source
code, SQL migrations, the Dockerfile, and `package-lock.json`, not database rows
or uploaded files.

Before a final production export, pause source writes and disable Railway's
worker and cron execution under an approved maintenance window. For a read-only
rehearsal, leave Railway settings untouched and reuse an already-paused worker.
Note that the export script verifies the app's worker pause flag, but it can't
disable Railway's separate cron service - the PostgreSQL snapshot simply records
receipts as of the export timestamp.

## 2. Export PostgreSQL and objects

You need Node.js 22 or newer and PostgreSQL 18's `pg_dump` for the Postgres 18
source. PostgreSQL doesn't guarantee loading a newer major version's dump into
an older server (see the
[PostgreSQL pg_dump documentation](https://www.postgresql.org/docs/18/app-pgdump.html)),
and the narrow compatibility tweak here applies only to this tested schema.

From the copied `from-railway/` directory, install dependencies:

```sh
export npm_config_cache="${TMPDIR:-/tmp}/railway-npm-cache"
npm ci --prefix app --omit=dev --no-audit --no-fund
umask 077
```

In a protected directory outside Git, create the three JSON files below, filling
credentials from your authorized source exports without printing them:

- `source-database.json`: `host` and numeric `port` (from Railway's public TCP
  proxy), `user`, `password`, `database`, and `ssl`. Use
  `"ssl":{"rejectUnauthorized":true}` whenever you have a verified certificate.
  Because the tested Railway image used a self-signed certificate, the rehearsal
  used `false` for that source connection only - TLS still encrypts traffic, but
  `false` skips server identity verification, so use a trusted certificate if
  available.
- `source-storage.json`: `endpoint`, `region`, `bucketName` (the bucket's
  physical name), `accessKeyId`, `secretAccessKey`, and `"forcePathStyle":false`
  (see the [Railway bucket documentation](https://docs.railway.com/storage-buckets)).
- `variable-names.json`: maps each service name (database, web, worker, and
  cron) to an array of variable names with no secret values. For this example
  portal, record the source schedule as `*/5 * * * *`, UTC, `npm run cron`; if
  your app uses a different schedule, update the export manifest and destination
  code before rehearsing.

Point the environment at those files and pick a fresh export directory:

```sh
export SOURCE_DATABASE_CONFIG_FILE="$HOME/railway-private/source-database.json"
export SOURCE_STORAGE_CONFIG_FILE="$HOME/railway-private/source-storage.json"
export SOURCE_VARIABLE_NAMES_FILE="$HOME/railway-private/variable-names.json"
export EXPORT_DIR="$HOME/railway-private/export-001"
export PG_DUMP=/usr/lib/postgresql/18/bin/pg_dump
node data-transfer.mjs export
```

Set `PG_DUMP` to your installed PostgreSQL 18 binary. Expected output starts
with `EXPORT_PASS`. The script refuses an existing export directory so it won't
clobber an earlier run, opens a read-only PostgreSQL transaction, and passes its
snapshot to `pg_dump`. In `manifest.json`, it records every table's row count
and SHA-256 hash, migration checksums, job states, and variable names; treat
`snapshot.json` as sensitive account data because it holds exact rows including
password and session token hashes. Object export pages through the entire bucket
(including unreferenced objects) and checks every document's byte length and
SHA-256 against the database - if concurrent uploads cause a mismatch, freeze
uploads and export into a new directory.

Keep `postgres.dump`, `snapshot.json`, `manifest.json`, and `objects/` together,
copy them to the rehearsal host over an authenticated encrypted connection, and
store the synthetic fixture password in a separate mode-600 file. Never put
passwords in command arguments, source files, reports, or Git.

## 3. Prepare a disposable destination

Run these steps as `root` on an isolated Debian 13 test host with PostgreSQL 17
already listening on `127.0.0.1:5432` and Python 3, Node.js 22, `npm`, Podman,
and PostgreSQL client tools installed. The tested Postgres 17 `pg_restore` reads
this archive fine; switch to `pg_restore` 18 if your client can't read yours.

Start a local S3 mock for the standalone rehearsal:

```sh
podman run -d --name railway-rehearsal-storage --network host \
  --env SERVER_ADDRESS=127.0.0.1 \
  docker.io/adobe/s3mock@sha256:ab01a6946750f451ca215a47e91030695b260e4003b8a5a6201d25029b8fca92
```

Wait until `curl --fail http://127.0.0.1:9090/` succeeds. This local mock tests
S3 request and byte compatibility, not real production bucket authorization.
Create a fresh PostgreSQL database and bucket for each rehearsal:

```sh
export REHEARSAL_NAME=railway_first
export REHEARSAL_SETTINGS_DIR=/root/railway-first-settings
python3 tests/prepare-rehearsal.py
. "$REHEARSAL_SETTINGS_DIR/destination.env"
node tests/create-rehearsal-bucket.mjs
```

`prepare-rehearsal.py` creates a fresh database role and database and writes
destination credentials to a mode-600 `destination.env`. It puts an unreachable
loopback address ahead of the real primary in the URL so the restore also
exercises multi-host fallback. It refuses to overwrite existing settings and
never drops an existing database or role.

## 4. Restore and run customer checks

Leave destination jobs paused until restored rows and object bytes pass exact
comparison. Only restore archives from a trusted source, since `pg_restore` runs
SQL inside the destination database (see the
[pg_restore documentation](https://www.postgresql.org/docs/18/app-pgrestore.html)).

```sh
export EXPORT_DIR=/root/railway-private/export-001
export FIXTURE_PASSWORD_FILE=/root/railway-private/fixture-password
node data-transfer.mjs restore
npm run check --prefix app
export ALLOW_DISPOSABLE_REHEARSAL=true
node tests/rehearsal.mjs
```

Expected output includes `RESTORE_PASS` and `REHEARSAL_PASS`. The restore
requires an empty database, refuses to overwrite existing bucket keys, and
compares every restored table against `snapshot.json` before any login touches
sessions. On a Postgres 18-to-17 restore, it strips only the unsupported
`transaction_timeout` line, runs the SQL in a single transaction, and stops on
any other error. If object import fails after the database loads, keep the
export and start the next rehearsal against a fresh empty destination.

`rehearsal.mjs` signs in as Barbara and Michael with their existing passwords,
checks preserved UUIDs, tests shared sessions across two web servers, ownership
rules, CRUD, file bytes, logout, and new registration. It then unpauses only
this isolated copy to test queue locking, an interrupted transaction, concurrent
workers, duplicate-safe UTC scheduling across two schedulers, and clean
`SIGTERM` shutdown of `npm run jobs`. Results go into `restore-result.json` and
`rehearsal-result.json` inside `EXPORT_DIR`. Because the rehearsal modifies
data, never reuse that database as your final production import.

To run an independent replay, copy the original export into a separate private
directory, choose a new `REHEARSAL_NAME`, settings directory, and
`REHEARSAL_FIRST_PORT`, and repeat sections 3 and 4 from scratch.

## 5. Prepare the Stack release

Build the container image from `app/Dockerfile` using `app/` as the build
context, keeping migration SQL files byte-for-byte identical because the
restored ledger checks their checksums. Run `npm run migrate` during deployment
before starting web and jobs containers, since neither entry point runs
migrations on its own.

Add the app entry below under `vars.apps` in `mmx_project_settings.yml`,
replacing the example image, database name, R2 endpoint, and bucket with your
own values and picking two unused web ports from TCP 8001-8099. Start with one
web process per app server and budget every process's connection pool -
including overlapping release generations, jobs containers, and direct migration
connections. Follow the Stack's admission rule and add PgBouncer before the
total crosses 70 connections, sizing combined PgBouncer pools across all
admitted databases (the default pool size won't cover unlimited apps).

```yaml
vars:
  apps:
    railway_portal:
      image: registry.example.com/team/railway-portal
      web_ports: [8001, 8002]
      health_url_path: /healthz
      migration_command: npm run migrate
      jobs_command: npm run jobs
      jobs_connect_directly_to_postgres: false
      asset_directory: /app/web
      database_name: railway_portal
      env:
        NODE_ENV: production
        WEB_CONCURRENCY: "1"
        S3_ENDPOINT: https://example-account.r2.cloudflarestorage.com
        S3_REGION: auto
        S3_BUCKET: example-portal-uploads
        S3_FORCE_PATH_STYLE: "false"
      secrets_from_vault:
        S3_ACCESS_KEY_ID:
          where_the_value_comes_from: generated_by_the_setup
        S3_SECRET_ACCESS_KEY:
          where_the_value_comes_from: generated_by_the_setup
      production_uploads_r2_bucket: example-portal-uploads
      production_uploads_r2_key_variables:
        access_key_id: S3_ACCESS_KEY_ID
        secret_access_key: S3_SECRET_ACCESS_KEY
      restore_drill_check_queries:
        - name: the_migrations_came_back
          sql: select count(*) = 2 from schema_migrations
```

The Stack supplies `DATABASE_URL`, `DATABASE_READ_URL`, `PORT`, and
`WEB_CONCURRENCY` (this portal reads from the primary pool, so
`DATABASE_READ_URL` goes unused). Because uploads live in R2, the two S3 key
variables map to the app's R2 key generated by setup via
`production_uploads_r2_key_variables`. Pass the vault keys through `app_secrets`
in the deployment playbook and never leave Railway credentials in destination
containers. For `railway_portal`, add these entries to each production
app-server and jobs-server `app_secrets` block:

```yaml
app_secrets:
  railway_portal_database_password: "{{ .secrets.railway_portal_database_password }}"
  railway_portal_S3_ACCESS_KEY_ID: "{{ .secrets.railway_portal_S3_ACCESS_KEY_ID }}"
  railway_portal_S3_SECRET_ACCESS_KEY: "{{ .secrets.railway_portal_S3_SECRET_ACCESS_KEY }}"
```

`set-up-outside-services` creates those three vault keys automatically, so nobody
adds them by hand. Keep existing apps' entries in each mapping intact; on
staging, keep the unprefixed left-hand keys above and point them to the
`staging_railway_portal_*` vault keys. For a laptop or staging environment, seed
synthetic data with `npm run seed-test-data` (setting `APP_URL` and
`FIXTURE_PASSWORD`) instead of copying production accounts or documents. Don't
add a host cron timer or a second cron container - every job container can run
the archive loop safely because the PostgreSQL receipt prevents duplicate work.

For a production-only move, exclude the app from staging using the Stack's
environment-selection setting before running shared playbooks (simply omitting a
staging image tag doesn't exclude an app), and keep staging's database and
credentials separate.

Create the empty destination database first through the Stack's utility-server
procedure - applying only the required database stages and dependencies -
without starting the app or running migrations yet. Confirm the database is
empty and that the imported `controls.worker_paused` value will keep jobs idle.
Once the final import passes, run the normal configuration and deploy
procedures; because the migration ledger is already intact, the deploy's
migration step becomes a verified no-op.

Before opening production traffic, verify the running image, `Secure` cookies
over HTTPS, real private R2 access, and shared sessions across two app servers.
Run the Stack's Node switchover check and portal writes during
`switch_database_primary` without restarting containers, run an initial
migration-only restore drill before adding data-dependent queries, then verify
accounts, ownership, records, jobs, and separately restored object bytes. Follow
your systems repository's deployment and rollback procedure for the production
release.

## 6. Freeze, import, and switch users

Phase 1 touches no DNS and stops no Railway service. A live cutover needs
separate approval for source maintenance, destination deployment, and later
source deletion - approving a rehearsal doesn't authorize deleting production
resources.

Before maintenance starts, prepare the destination image, private bucket,
hostname, credentials, and empty database, confirm the runtime pull token can
fetch the private image, and set up uploaded-file backups via the Stack's
uploads-backup procedure. Keep the protected rehearsal export until the final
export and live destination checks pass.

Log every cutover milestone in UTC:

1. Record the last successful source request and the maintenance start time,
   then stop the Railway web deployment so all HTTP writes - including logins
   and uploads - stop. Because this portal has no read-only switch, stopping
   only the worker leaves customer writes open.
2. Stop the Railway worker, disable the Railway cron schedule, and stop any
   in-flight cron run. Re-read service settings and confirm the old web endpoint
   no longer responds (Railway can still show deployment status `SUCCESS` after
   stopping, so check `deploymentStopped=true` instead). Leave Railway
   PostgreSQL and the bucket running for the export.
3. Run the section 2 export command into a fresh protected directory. Confirm
   source rows and receipts stay frozen after execution stops; the export
   captures pending jobs, completed output, schedule receipts, password hashes,
   permissions, and object bytes.
4. Load the export into the empty destination database and private bucket with
   section 4's restore command, requiring exact table digests and object byte
   hashes before signing in. Never run the destructive rehearsal suite against
   the final production database.
5. Start the app through the Stack's normal configuration and release
   procedures while keeping the imported worker pause active during checks, and
   verify the running release on every app server.
6. Sign in over the destination HTTPS hostname as both existing users with their
   existing passwords, verifying stable user IDs, admin permissions, owned
   records, document bytes, and completed reports. Confirm users can't access
   another user's data and non-admins can't control the worker.
7. Confirm Railway's worker and cron are still off, then sign in as the admin
   and click **Resume worker** on the destination. Verify pending imported
   reports complete cleanly and the five-minute UTC schedule writes a single new
   receipt without duplicates.
8. Switch traffic to the destination hostname, update links and integrations,
   and record the first successful destination request. Measure total downtime
   from source stop to verified destination availability, and track export,
   import, deploy, verification, and traffic-switch times separately.

Only one side may run reports or scheduled tasks after the export boundary. In
this example, the schedule archives reports older than 30 days, so a new receipt
confirms the scheduler ran even if no report is old enough to archive yet.
Missed five-minute windows aren't replayed, since the next run still catches all
completed reports older than 30 days; if your schedules send messages or charge
customers, define and test catch-up behavior before migrating.

Don't treat rehearsal timings as guaranteed production downtime, and don't treat
an HTTP health check alone as proof that accounts, private files, and jobs work.
Keep Railway intact until every destination check passes with zero Railway
connections.

## 7. Your own domain and rollback

Because Railway owns `up.railway.app`, you can't take that hostname with you.
Moving to a new hostname means users have to sign in again (cookies are bound to
their hostname), though restored password hashes keep their existing passwords
working with no reset. Update bookmarks, links, webhooks, and OAuth or auth
redirect URLs accordingly.

If you're moving a custom domain, give the coding agent access to its DNS
provider. Add the hostname to destination routing and verify HTTPS before
touching public DNS, lower the DNS record's TTL ahead of maintenance if the
provider allows it, then point the record to the destination and verify both DNS
resolution and live requests. Keep the old Railway app stopped during DNS
propagation so writes can't split across two databases. With Cloudflare Tunnel,
configure both tunnel ingress and the Stack's app routing - a DNS record alone
doesn't prove traffic reaches the right app.

Before the destination takes any writes, rolling back means restarting the
frozen Railway services, re-enabling cron, reversing DNS, and verifying source
logins before ending maintenance. Once the destination accepts writes, rolling
back requires reconciling destination rows, uploaded files, jobs, and schedule
receipts first - flipping DNS back alone can drop customer changes or duplicate
work. During Railway's deletion grace period, cancelling deletion recovers the
source project (still needing reconciliation before returning traffic). After
permanent deletion, rebuilding requires the retained export, which stops at the
snapshot boundary.

## 8. Stop and delete the source

Check your approved cleanup scope to make sure you have the exact Railway
project and environment, confirm every destination database and storage address
is off Railway, and record both the passing checks and the final export path.
Stop the remaining Railway database deployment, then delete the approved project
(which covers its services, database volume, native bucket, and provider
hostname). Railway keeps a 48-hour deletion grace period - note whether deletion
is pending or permanent, leave the grace period intact unless immediate removal
was approved, and never touch unrelated projects, the Railway account, or
billing settings.

Verify active and deleted project lists using an account-level credential or the
authenticated dashboard, reporting zero active projects separately from
permanent deletion (a failing project-scoped token isn't proof of deletion since
tokens can also expire or be revoked). Confirm the destination still serves
users and files afterward, then record what was deleted, the observed result,
where retained exports live, measured downtime, and rollback limits.

## Fill a laptop or staging with test data

Use this command to populate a laptop database or staging environment with
synthetic test data. After setting up your local database and bucket, run
migrations, start the app, export `APP_URL` and `FIXTURE_PASSWORD`, and run from
`app/`:

```sh
APP_ENV=development npm run seed-test-data
```

For staging, use `APP_ENV=staging` with its own database and bucket. Pass a
larger count such as `npm run seed-test-data -- --accounts 200000` to generate
enough rows to surface slow queries: the count includes the two fixed accounts,
and extra accounts are bulk-inserted through `DATABASE_URL` with one record each
and no files or report jobs. Reruns fill in missing rows, and passing a smaller
count doesn't delete anything.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
