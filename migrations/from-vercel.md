---
id: from-vercel
title: Move from Vercel to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves a Vercel app, including the users, private files, jobs, and settings that a code export leaves behind.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Vercel to your own system

## Variances and guidance needs

Exporting code alone doesn't move users, private files, background jobs, or
platform settings. This guide walks through rehearsing a full service
replacement before running a separate production cutover. The
[copyable app](from-vercel/) runs a private customer portal outside Vercel, and
the [test record](from-vercel/testing.md) lists what has been verified and
which live checks remain.

| Source difference | Guidance and destination behavior |
| --- | --- |
| v0 generates code; Vercel hosts the app. | The tested source was hand-written on Vercel, so this rehearsal proves Vercel service portability without needing another v0 generation or purchase. |
| Neon PostgreSQL 18 supplied the source database. | Keep the original `pg_dump` archive and read it with matching PostgreSQL 18 clients. The tested schema restored cleanly into PostgreSQL 17. |
| Managed Neon Auth owns users and password hashes. | Export `neon_auth` alongside `public` and import password hashes into app-owned accounts. Users keep their passwords and sign in again. |
| Native auth sessions and signing keys belong to the old identity service. | Keep the native archive private; destination sessions start empty and use revocable PostgreSQL rows. |
| Private Vercel Blob lives outside Postgres. | Export every object's bytes and match object keys, lengths, and SHA-256 hashes before importing into a private S3-compatible bucket. |
| Vercel Functions dispatch reports through `after` and `waitUntil`. | A dedicated destination jobs process claims PostgreSQL rows with `SKIP LOCKED`, committing report output and completion together. |
| Vercel Cron calls an authenticated HTTP route at 03:00 UTC. | The jobs process handles daily archiving through a database lock and a unique UTC date, removing the public Cron route and shared secret. |
| Platform settings hold variables outside Git. | Save every variable name separately and recreate destination secrets in your secret store - never bake native credentials into the destination image. |
| Vercel handles process scaling and networking. | The destination reads `PORT` and `WEB_CONCURRENCY`, exposes `/healthz`, and connects through the Stack's multi-host PostgreSQL helper. |
| Edge, middleware, and image features vary per app. | This source uses Node handlers with no Edge middleware, `next/image`, ISR, or Server Actions, so none of those needed replacement here. |

The rehearsal runs on invented accounts and documents without touching source
rows, jobs, schedules, DNS, or deployments. Because these synthetic reports
have no external side effects, real customer queues still need exclusive
ownership during cutover. Neither export nor rehearsal requires a purchase or
plan upgrade, though your existing account plan and transfer allowances still
apply.

## Prepare the export package

You provide an existing source export (or authorize read-only access if part of
it is missing). Before running the destination, your coding agent inventories
these artifacts:

- Source code, Git revision, dependency lockfile, and `vercel.json`.
- A custom-format `pg_dump` containing both `public` and `neon_auth`.
- Downloaded Blob objects along with their object keys, original filenames, byte counts, and SHA-256 hashes.
- Every source environment variable name, including integration-generated names.
- Job state, completed output, Cron definitions, and how the source currently processes jobs.
- A protected copy of the synthetic users' password for the login check.

Reuse verified exports you already have, and re-export only what's missing. If
you need a fresh database archive, load source database credentials into
protected PostgreSQL environment variables and run a matching `pg_dump` without
passing a password on the command line:

```sh
umask 077
pg_dump --format=custom --schema=public --schema=neon_auth \
  --file "$NATIVE_ARCHIVE"
```

`NATIVE_ARCHIVE` points to the private archive file while PostgreSQL reads
connection details from the environment. Keep the archive and password hashes
outside Git with directory mode `700` and file mode `600`, since the full
archive can contain signing keys and session tokens.

For missing files, download them through Vercel Blob's authenticated private
download path and compare the full paginated Blob listing against every
database document row - stop if any object is missing or a digest disagrees.
Save downloaded files under their original filenames, or name each file by its
SHA-256 digest when original filenames collide.

Record all environment variable names in a non-secret JSON file:

```json
{"env_var_names":["DATABASE_URL","DATABASE_URL_UNPOOLED","NEON_AUTH_BASE_URL","NEON_AUTH_COOKIE_SECRET","BLOB_READ_WRITE_TOKEN","CRON_SECRET"]}
```

Include every integration-generated name from the project inventory (the
verified source had 21 names, including `PG*`, `POSTGRES_*`, and
`VITE_NEON_AUTH_URL` aliases; the snippet above shows only the app's six
required names). List names via the Vercel project environment API or
dashboard, and keep actual values out of reports and ordinary logs.

## Copy and build the portable app

Copy `migrations/from-vercel/` into your app repository, then build and test
from that directory on your Linux build host using Node 24:

```sh
export npm_config_cache="${TMPDIR:-/tmp}/vercel-exit-npm"
export NEXT_TELEMETRY_DISABLED=1
npm ci
npm test
npm run build
```

The build needs no database or storage credentials; the lockfile pins Next.js
16.4.5 and the compatible password utility. The app shares the Next.js
framework example's runtime, PostgreSQL helper, storage layer, and HTTP layout.
Its portable browser forms and API paths replace the source UI and
`/api/portal` routes while preserving stable IDs - if external clients or
bookmarks hit the old API URLs, adapt those paths before a production cutover.

## Restore the archive for offline extraction

Restore the archive into a fresh, isolated scratch database (separate from the
destination app database) so the export command can read the original source
tables in a read-only transaction. When your existing archive is complete, no
live connection to the source is needed.

Set these paths in your protected process environment:

| Variable | Required value |
| --- | --- |
| `NATIVE_ARCHIVE` | Private custom archive containing the native schemas |
| `PG_RESTORE` | Path to matching version 18 `pg_restore` |
| `PRIVATE_EXPORT_DIR` | New protected directory for `native.sql`, `snapshot.json`, and `objects/` |
| `SOURCE_CODE_DIR` | Exported source directory containing `vercel.json` |
| `BLOB_EXPORT_DIR` | Previously verified downloaded object files |
| `SOURCE_ENV_NAMES_FILE` | JSON inventory containing `env_var_names` |
| `SOURCE_DATABASE_URL` | Protected connection URL for the isolated scratch database |

Extract SQL from the archive without printing data to the terminal:

```sh
python3 scripts/prepare-archive.py
```

The script strips only the redundant `CREATE SCHEMA public` line (since a fresh
PostgreSQL database already has `public`), leaves native table definitions and
rows untouched, and refuses to overwrite an existing `native.sql`.

Load the scratch database connection settings into PostgreSQL's protected
environment, confirm you are pointing at the scratch database, then restore the
SQL and generate the canonical snapshot:

```sh
psql --set ON_ERROR_STOP=1 --file "$PRIVATE_EXPORT_DIR/native.sql"
npm run export-snapshot
```

The snapshot captures account hashes, stable IDs, owned data, jobs, schedule
history, source migration history, and environment names, while copying object
files under their SHA-256 names and checking them against metadata. The export
refuses unsupported identity states, external identity providers,
organizations, or unexpected Cron schedules - add explicit mappings first if
your app uses them. Because PostgreSQL downgrades aren't guaranteed in general,
test each incoming schema against your destination PostgreSQL version (see the
[PostgreSQL export documentation](https://www.postgresql.org/docs/current/app-pgdump.html)).

## Supply destination settings

Assign an empty destination PostgreSQL database and an empty private
S3-compatible bucket, and have your coding agent confirm ownership of both
before importing so it never touches another app's data.

| Variable | Required value |
| --- | --- |
| `DATABASE_URL` | `postgresql://portal:PASSWORD@db01:5432,db02:5432/portal?target_session_attrs=read-write&connect_timeout=3` |
| `APP_ORIGIN` | Exact HTTPS origin, such as `https://portal.example.com`, without a trailing slash |
| `PORT` | Assigned free web port, such as `8007` |
| `WEB_CONCURRENCY` | Positive web worker count |
| `R2_ENDPOINT` | Private test S3 endpoint, or `https://ACCOUNT_ID.r2.cloudflarestorage.com` |
| `R2_BUCKET` | Bucket assigned only to this app and environment |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Credentials restricted to the assigned bucket |
| `PRIVATE_EXPORT_DIR` | Protected canonical snapshot directory |

`PASSWORD` and `ACCOUNT_ID` are placeholders; store real credentials in your
protected environment or secret store. Drop source credentials from the
destination environment - the destination doesn't use `NEON_AUTH_*`,
`BLOB_READ_WRITE_TOKEN`, `CRON_SECRET`, or Vercel tokens. Use a loopback S3
mock only for isolated tests; real R2 authorization still needs its own live
check.

## Import without starting jobs

Keep destination web and job processes stopped while migrating and importing
the snapshot:

```sh
npm run migrate
npm run migrate
npm run import-snapshot
npm run import-snapshot
```

Expect two destination migration versions and a clean idempotent import: the
second `import-snapshot` run re-checks storage and recognizes the identical
snapshot, while refusing a modified snapshot or a populated database with no
import receipt. Don't edit `snapshot.json` after importing.

The import preserves account, record, document, and report UUIDs, keeps native
passwords and document keys intact, and stores source migration history in the
import receipt. Conditional object writes protect existing bytes: if a database
import fails partway through and leaves verified objects in the bucket, an
unchanged retry reuses identical bytes while conflicting bytes trigger a clear
failure.

Native sessions are invalidated on purpose, so returning users sign in again
(no native signing key is used at the destination). If you import from inside a
container, mount only the protected snapshot directory read-only and give the
container's `node` user ownership of the mounted copy while keeping directory
mode `700` and file mode `600` - never make credential exports world-readable.
Password reset, social login, organization roles, and email delivery are
outside this two-account fixture.

## Replay the source behavior

Point the automated rehearsal at a fresh destination database and bucket - the
rehearsal creates, edits, and processes synthetic data and refuses to run if an
`accounts` table already exists. Pass `FIXTURE_PASSWORD` through the protected
environment without printing it, and choose two unused local ports:

```sh
export TEST_WEB_PORTS=8041,8042
npm run test-rehearsal
```

The rehearsal runs migrations, imports twice, and starts two destination web
processes. Signing in with each exported user's original password, it verifies
stable IDs, ownership, descriptions, exact file hashes, cross-server sessions,
jobs, scheduling, and logout revocation. When finished, it stops only its own
child processes and leaves the synthetic destination data in place for
inspection.

To inspect an imported copy in a browser, start a separate copy:

```sh
npm run web
```

Open the HTTPS origin, sign in with each existing account, check its record and
file, and download the file to compare against the original SHA-256 hash.
Browsers need HTTPS because the session cookie sets `Secure` (API tests send
cookies explicitly over private HTTP).

After verifying the imported pending jobs, start the destination worker:

```sh
npm run jobs
```

The jobs process polls the queue and schedules daily archiving at or after
03:00 UTC, catching the current day's run if started late. Concurrent workers
coordinate on one unique daily row so archiving and its schedule receipt commit
together, marking completed reports older than 30 days while keeping their
output. If a worker stops mid-run, its open transaction rolls back and leaves
unfinished reports available. To test archiving immediately on synthetic data,
run:

```sh
node scripts/manage.mjs archive-reports
```

That records a manual run without consuming the scheduled daily slot.

## Check new destination behavior

Point the inherited framework suite at another empty PostgreSQL database and
private test bucket, set `APP_ENV=staging` and `FIXTURE_PASSWORD`, and run:

```sh
export TEST_WEB_PORTS=8051,8052
node tests/services.mjs
```

The suite covers registration, owned CRUD, uploads, concurrent and interrupted
workers, additive migrations, deadlines, and graceful shutdown. The seed
command (`npm run seed-test-data`) requires `APP_ENV=development` or
`APP_ENV=staging` and must never replace an imported source dataset.

If your test guest owns the PostgreSQL service exclusively, you can also enable
the restart check:

```sh
export TEST_DATABASE_RESTART_ARGV='["pg_ctlcluster","17","main","restart"]'
node tests/services.mjs
```

Note that a database restart verifies reconnection after a disconnect, not
primary promotion.

## Prepare the later Stack deployment

Build the reviewed source on the target architecture:

```sh
podman build --build-arg RELEASE=REVIEWED_COMMIT \
  --tag ghcr.io/example/vercel-exit:REVIEWED_COMMIT .
```

The image runs as the unprivileged `node` user with commands
`node scripts/web.mjs`, `node scripts/manage.mjs migrate`, and
`node scripts/manage.mjs jobs`. To add the app to your systems repository, have
your coding agent inventory existing ports, databases, buckets, vault entries,
and release tags first, then pick unused names and ports (this example uses
`vercel_portal` and ports 8007 and 8008).

Add this block under `vars.apps` in `mmx_project_settings.yml`:

```yaml
vercel_portal:
  image: ghcr.io/example/vercel-exit
  web_ports: [8007, 8008]
  health_url_path: /healthz
  migration_command: node scripts/manage.mjs migrate
  jobs_command: node scripts/manage.mjs jobs
  jobs_connect_directly_to_postgres: false
  asset_directory: /app/.next/static
  database_name: vercel_portal
  env:
    APP_ORIGIN: https://portal.example.com
    R2_BUCKET: example-vercel-exit-production
    R2_ENDPOINT: https://ACCOUNT_ID.r2.cloudflarestorage.com
  secrets_from_vault:
    R2_ACCESS_KEY_ID:
      where_the_value_comes_from: generated_by_the_setup
    R2_SECRET_ACCESS_KEY:
      where_the_value_comes_from: generated_by_the_setup
  production_uploads_r2_bucket: example-vercel-exit-production
  production_uploads_r2_key_variables:
    access_key_id: R2_ACCESS_KEY_ID
    secret_access_key: R2_SECRET_ACCESS_KEY
  restore_drill_check_queries:
    - name: the_migrations_came_back
      sql: select count(*) = 2 from schema_migrations where version in ('0001_portal.sql', '0002_record_descriptions.sql')
```

Set `asset_directory` to `/app/.next/static` (never an empty directory) so the
Stack keeps the current and previous releases' bundles mounted and open browser
pages can still fetch their JavaScript across a release switch.

Provision private buckets through your standard account procedure. Running
`set-up-outside-services` generates the vault keys
`vercel_portal_database_password` and `vercel_portal_<VARIABLE>` for each name
in `secrets_from_vault` (plus `staging_` copies when `staging01` is enabled);
nobody adds them by hand, and secret values stay out of Git. Make sure
production's `R2_BUCKET` matches `production_uploads_r2_bucket`.

In `playbooks/every_server.yml`, keep existing entries intact and add the
database password to production's database role input:

```yaml
database_passwords:
  vercel_portal: "{{ .secrets.vercel_portal_database_password }}"
```

And to staging's database role input:

```yaml
database_passwords:
  vercel_portal: "{{ .secrets.staging_vercel_portal_database_password }}"
```

Extend `app_secrets` for production's `app_server` and `jobs_server` role
calls:

```yaml
vercel_portal_database_password: "{{ .secrets.vercel_portal_database_password }}"
vercel_portal_R2_ACCESS_KEY_ID: "{{ .secrets.vercel_portal_R2_ACCESS_KEY_ID }}"
vercel_portal_R2_SECRET_ACCESS_KEY: "{{ .secrets.vercel_portal_R2_SECRET_ACCESS_KEY }}"
```

For staging's `app_server`, keep the same left-hand names and point them to the
staging vault keys:

```yaml
vercel_portal_database_password: "{{ .secrets.staging_vercel_portal_database_password }}"
vercel_portal_R2_ACCESS_KEY_ID: "{{ .secrets.staging_vercel_portal_R2_ACCESS_KEY_ID }}"
vercel_portal_R2_SECRET_ACCESS_KEY: "{{ .secrets.staging_vercel_portal_R2_SECRET_ACCESS_KEY }}"
```

Because `env:` applies the same values to every environment, `staging01` would
read production's `APP_ORIGIN` and `R2_BUCKET` unless overridden - tell the
person before adding `staging01`.

In `inventories/servers.yml`, add a `vercel_portal` entry to
`deployed_image_tags.staging`, `deployed_image_tags.production`,
`public_host_names.staging`, and `public_host_names.production`, using the
reviewed full commit tag and distinct public host names. Follow your initial
setup steps to add tunnel routing and Cloudflare Access protection for staging
while preserving existing app routes.

Run `mmx validate` in the systems repository and review the changes and
checklist entries with the person before applying configuration through
`every_server` (which creates the new database, settings, and containers). Read
MMX's output before continuing.

For staging deploys, production deploys (with their approval step), and
rollbacks, follow `operating_guides/deploy_and_roll_back_an_app_release.md`:

```sh
./server_management_scripts/run_mmx_on_util01 run deploy --var environment_name=staging
```

Because that command deploys every app's configured release in the target
environment, check all requested tags first so an unapproved pending tag from
another app doesn't slip in.

Point the first restore drill at migrations only, adding data checks after the
import is verified. Phase 1 doesn't include a production deployment.

## Keep cutover and rollback explicit

Phase 2 requires your approval and the shared Stack system. Freeze source
writes and explicit job dispatch before taking the final export, and disable
the source Cron schedule before destination scheduling takes over. Import the
final snapshot into a fresh destination, re-verify every account, row, object,
and job mapping, and switch traffic only once those checks pass.

Confirm the destination works when source services are unreachable. Keep app
processes running through planned primary switches in both directions, checking
HTTP sessions, unique writes, private downloads, and report output after
reconnecting (and repeat through transaction-mode PgBouncer if enabled). Run
independent database and object restores and compare them against the saved
manifest.

Before destination writes begin, rollback is simply pointing traffic back to
the untouched source. Once the destination accepts writes, the two systems
diverge, so rolling back requires reconciling destination changes first - never
blindly repeat an uncertain write or restore an old snapshot over newer data.
Record actual downtime, any data gaps, and rollback boundaries during cutover.

If your incoming app uses `next/image`, middleware, caching, or Server Actions,
inventory every dependency before cutover and follow the
[Next.js self-hosting guide](https://nextjs.org/docs/app/guides/self-hosting)
for shared caches, action keys, and release skew. See Vercel's
[private Blob documentation](https://vercel.com/docs/vercel-blob/private-storage)
for why object credentials and bytes must be exported separately.

## Fill a laptop or staging with test data

To populate a laptop database or staging environment with invented test data,
configure your local database and bucket settings, run migrations, supply
`FIXTURE_PASSWORD`, and run:

```sh
APP_ENV=development npm run seed-test-data
```

For staging, use `APP_ENV=staging` with its own database and bucket. Pass
`--accounts 200000` (`npm run seed-test-data -- --accounts 200000`) to generate
enough rows to expose slow queries. That count includes the two fixed accounts;
extra accounts get one owned record each with no documents or report jobs.
Reruns add any missing rows, while a smaller count removes nothing.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
