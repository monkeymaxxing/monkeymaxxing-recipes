---
id: express-pg
title: Run Express with PostgreSQL
category: frameworks
applies_to: [multi-server, one-server]
summary: Gets an Express app ready to deploy, with the Stack's database helper and Node's cluster module.
author: monkeymaxxing
vetted_on: 2026-11-25
vetted_against:
  multi-server: v0.1.0
vetted_method: live-checkpoint
---

# Run Express with PostgreSQL

## Variances and guidance needs

Express 5 doesn't bundle accounts, sessions, migrations, a job queue, or a process manager. This example builds those pieces with `pg`, PostgreSQL tables, bcrypt password hashes, the AWS S3 SDK, and Node's `cluster` module. You need Node 24; exact dependency versions and the copied database helper ship with the app.

Plain `pg` can't parse the Stack's multi-host URL or select a writable database server on its own, so every connection goes through the unchanged `lib/pg_with_multiple_database_servers.mjs` helper. It chooses a server when opening a connection rather than per query, and it only accepts `target_session_attrs` and `connect_timeout` in the URL - other parameters such as `sslmode` are rejected. Don't pass `DATABASE_URL` directly to `pg` or replace it with a fixed primary. HTTP reads stay on the primary for immediate session consistency, while `DATABASE_READ_URL` is used only by the explicit replica report command below. No Stack URL or database architecture changes are required.

Each cluster worker defaults to a four-connection pool, with `WEB_CONCURRENCY` controlling the worker count. Budget connections across every app server, both overlapping releases during a deploy, and separate job processes. The helper catches idle and held connection errors so they don't crash the Node process, and failed transactions discard their connection so later requests pick the current primary again. The app never replays failed HTTP mutations because a lost reply can follow a successful commit; inspect saved records before resubmitting. Queries have a 5-second server deadline and an 8-second client deadline, pool checkout also has an 8-second deadline, and host TCP keepalive settings still govern silent network failures.

Ordered SQL migrations and their ledger commit together under a transaction advisory lock. Migration 2 adds `records.description` with an empty default, which keeps older title-only inserts working during a rolling deploy. The report queue holds a `FOR UPDATE SKIP LOCKED` row lock until output is saved and the job completes, so a killed transaction leaves its report pending for another worker without needing an external broker or dedicated session.

Node's `cluster` module runs the web workers. On `SIGTERM`, workers stop accepting new requests and drain in-flight work for up to 25 seconds before forced exit; job workers finish their current transaction first. The image bundles fingerprinted CSS under `/app/assets`, so no frontend build step is needed. Keep `asset_directory: /app/assets` configured so previous-release assets stay reachable during deploys. Content-hashed JavaScript and CSS files are cached for a year because their filenames change whenever their bytes do, while pages and API responses are never cached.

Sessions use random cookie tokens stored as SHA-256 hashes in PostgreSQL, so no signing secret is needed. Every mutation requires an exact match on the configured `Origin`, Secure cookies require public HTTPS, and both the API and home page send `Cache-Control: no-store`. This example leaves out password recovery, email verification, and public abuse controls.

The [test record](express-pg/testing.md) separates what has been measured in isolated checks from what still needs live Stack proof.

## Copy and build

Copy [the app directory](express-pg/) into your app repository, then run these commands from that directory on a Linux build host with Node 24:

```sh
export npm_config_cache="${TMPDIR:-/tmp}/express-portal-npm"
npm ci --no-audit --no-fund
npm run check
node --test tests/*.test.mjs
npm ls pg
npm ls pg-native
```

`npm ls pg` must show one copy of `pg` 8, and `npm ls pg-native` must show an empty tree (exiting with status 1 because the package isn't installed, which is expected). Don't install `pg-native` or another database driver.

Keep credentials in your secret store or protected process environment - never commit them or store shared credentials in the copied repository.

| Variable | Required value |
| --- | --- |
| `DATABASE_URL` | `postgresql://express_portal:PASSWORD@db01:5432,db02:5432/express_portal?target_session_attrs=read-write&connect_timeout=3` |
| `APP_ORIGIN` | Exact HTTPS origin, such as `https://portal.example.com`, without a trailing slash |
| `PORT` | Assigned listener port, such as `8013` |
| `WEB_CONCURRENCY` | Positive number of Node cluster worker processes |
| `R2_ENDPOINT` | `https://ACCOUNT_ID.r2.cloudflarestorage.com` |
| `R2_BUCKET` | Private bucket assigned to this app and environment |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Credentials restricted to the assigned bucket |
| `APP_ENV` | `development` or `staging` for synthetic seeding |
| `FIXTURE_PASSWORD` | Runtime seed/check password, 12 to 72 bytes |

Browsers require HTTPS to store the Secure session cookie, while direct private HTTP tests send the cookie header explicitly. Every mutation requires an `Origin` header that matches `APP_ORIGIN` exactly.

Run migrations once, then start the web server:

```sh
bin/portal migrate
bin/portal web
```

In another terminal with the same protected environment, run `bin/portal jobs`. Open the HTTPS origin to register, manage records, upload private files, and request reports, then click **Refresh data and reports** to read completed output. The `/healthz` endpoint verifies a live database connection.

Build the container image without database credentials:

```sh
podman build --tag ghcr.io/example/express-portal:REVIEWED_COMMIT .
```

Replace `REVIEWED_COMMIT` with the full reviewed app commit. The image runs as UID 1000, defaults to `bin/portal web`, and has no entrypoint, so the Stack's migration and job commands can override the default command directly. Publish the reviewed image and verify its registry digest before changing server settings.

## Prove isolated services

Use an empty PostgreSQL 17 database (where the database role owns its database and tables) and a separate private test bucket. The test runner needs Python 3 with `psycopg` 3 in a dedicated virtual environment, while Node runs the actual app processes:

```sh
python3 -m venv "${TMPDIR:-/tmp}/express-tests-venv"
. "${TMPDIR:-/tmp}/express-tests-venv/bin/activate"
export PIP_CACHE_DIR="${TMPDIR:-/tmp}/express-tests-pip"
python -m pip install 'psycopg[binary]==3.3.7'
```
Don't use production data or customer credentials in this test.

Supply the settings above, including `APP_ENV=staging`, and choose two unused ports:

```sh
export TEST_WEB_PORTS=8071,8072
python tests/services.py
```

The runner applies migration 1, inserts title-only rows, and runs concurrent migration commands for migration 2. It then seeds twice, starts two web processes, and runs two report workers to check shared sessions, logout revocation, ownership, CRUD, exact document bytes, interrupted jobs, and graceful web and job shutdown. Synthetic rows stay in the database for restore inspection, and child logs go under `${TEST_LOG_DIR:-/tmp}` without passwords or cookies.

You can optionally supply a promotion command through `TEST_PROMOTE_ARGV` as a JSON command array, but only in an isolated environment where you own every dependent service. That command must stop the old primary and promote an existing synchronized standby while keeping the host list unchanged. The runner then verifies that the surviving web process and existing session still work - a restart alone doesn't prove primary selection.

## Synthetic staging data

Run `bin/portal seed-test-data` twice before starting workers. Seeding requires `APP_ENV=development` or `APP_ENV=staging` along with a runtime `FIXTURE_PASSWORD`, and rerunning it preserves existing passwords, records, documents, and jobs.

| Account | Record title | Description | Document | Exact UTF-8 bytes |
| --- | --- | --- | --- | --- |
| `barbara@example.com` | Barbara invoice | First synthetic record | `barbara-note.txt` | `Barbara synthetic document` plus LF |
| `michael@example.com` | Michael invoice | Second synthetic record | `michael-note.txt` | `Michael synthetic document` plus LF |

Each account starts with one record, one document, and one pending report, and each completed report contains `record_count=1` plus LF before later CRUD checks add more records. Sessions store hashed random tokens in PostgreSQL and accounts store bcrypt password hashes, so logging out deletes the database session and revokes access on every app server.

To bound memory, parsing work, and transfer duration, uploads are private, capped at 8 MiB, and accept one file with no extra fields, while form fields are capped at 64 KiB. Passwords accept 12 to 72 UTF-8 bytes because bcrypt uses at most 72 bytes. The database records immutable object keys and SHA-256 checksums. If a metadata write fails after an upload, an unreferenced object can remain in storage - reconcile saved keys before deleting it, and never delete an object after an uncertain database commit because the commit may have succeeded even if the reply was lost. This hosting example excludes password recovery, email verification, and abuse controls, so public use needs ingress login limits.

## Prepare an additional Stack app

The coding agent edits the team's systems repository for this section. Inventory existing apps, databases, buckets, ports, image tags, and host names first, then reserve unused names and ports (this example uses `express_portal` and ports 8013/8014) while preserving all existing app entries and image tags.

The app doesn't write to its own disk, so leave `writable_temporary_directories` out.

Add under `vars.apps` in `mmx_project_settings.yml`:

```yaml
express_portal:
  image: ghcr.io/example/express-portal
  web_ports: [8013, 8014]
  health_url_path: /healthz
  migration_command: bin/portal migrate
  jobs_command: bin/portal jobs
  jobs_connect_directly_to_postgres: false
  asset_directory: /app/assets
  database_name: express_portal
  database_connections_per_worker_process: 2
  env:
    DATABASE_POOL_MAX_CONNECTIONS: "2"
    APP_ORIGIN: https://portal.example.com
    R2_ENDPOINT: https://ACCOUNT_ID.r2.cloudflarestorage.com
  staging_env:
    APP_ORIGIN: https://staging.portal.example.com
  secrets_from_vault:
    R2_ACCESS_KEY_ID:
      where_the_value_comes_from: generated_by_the_setup
    R2_SECRET_ACCESS_KEY:
      where_the_value_comes_from: generated_by_the_setup
  production_uploads_r2_bucket: example-express-portal-production
  production_uploads_r2_key_variables:
    access_key_id: R2_ACCESS_KEY_ID
    secret_access_key: R2_SECRET_ACCESS_KEY
  restore_drill_check_queries:
    - name: the_migrations_came_back
      sql: SELECT count(*) = 2 FROM schema_migrations WHERE version IN ('0001_portal.sql', '0002_record_descriptions.sql')
```

Create separate private staging and production buckets with scoped keys. Leave `R2_BUCKET` out of `env`: the Stack populates it from `production_uploads_r2_bucket` (and from `staging_uploads_r2_bucket` on `staging01`), and `every_server` refuses `R2_BUCKET` in `env` or `staging_env`. Extend the upload-backup reader's bucket scope and enable uploads backups when needed, because database backups don't include uploaded object bytes.

`set-up-outside-services` creates the vault keys `express_portal_database_password` and `express_portal_<VARIABLE>` for each name in `secrets_from_vault`, plus `staging_` copies when `staging01` exists. Don't add them by hand, and keep secret values out of Git.

Extend `database_passwords` in production's database role call in `playbooks/every_server.yml`:

```yaml
database_passwords:
  express_portal: "{{ .secrets.express_portal_database_password }}"
```

Extend staging's database role call:

```yaml
database_passwords:
  express_portal: "{{ .secrets.staging_express_portal_database_password }}"
```

Add these mappings to production's `app_secrets` for `app_server` and `jobs_server` role calls:

```yaml
express_portal_database_password: "{{ .secrets.express_portal_database_password }}"
express_portal_R2_ACCESS_KEY_ID: "{{ .secrets.express_portal_R2_ACCESS_KEY_ID }}"
express_portal_R2_SECRET_ACCESS_KEY: "{{ .secrets.express_portal_R2_SECRET_ACCESS_KEY }}"
```

For staging's `app_server` call, keep each left-hand name above and use the matching `staging_express_portal_` vault key on the right. `env:` holds production's plain settings, while `staging_env:` gives `staging01` its own address and `staging_uploads_r2_bucket` gives it its own bucket (`every_server` refuses `staging01` without them). Extend the app's mappings in `playbooks/end_connections_that_use_an_old_database_password.yml` following the existing app's pattern so the database password and both app secrets can rotate.

In `inventories/servers.yml`, add an `express_portal` entry to `deployed_image_tags.staging`, `deployed_image_tags.production`, `public_host_names.staging`, and `public_host_names.production` using the reviewed full commit tag and distinct HTTPS host names. Create proxied CNAME records pointing to the existing tunnel IDs; the inventory renders locally managed tunnel ingress to Caddy while preserving existing routes. The Stack's [Add staging01](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/add_staging01.md) procedure puts the staging host names behind Cloudflare Access. Verify that your cache rules cover the new host names.

Run `mmx validate` in the systems repository and review the diff before applying `every_server` through the existing procedure. Because the initial configuration run can start the new app in every configured environment, read MMX's output carefully before continuing.

Follow `operating_guides/deploy_and_roll_back_an_app_release.md` for later releases:

```sh
./server_management_scripts/run_mmx_on_util01 run deploy --var environment_name=staging
```

A shared-environment deploy affects every configured app in that environment, so check every app's requested tag before running it. Production deployments follow the operating guide's approval step.

## Seed, switch, restore, and roll back

On staging only, run the tested image with staging's settings and secrets:

```sh
podman run --rm --network host \
  --env-file /etc/express_portal/express_portal_settings.env \
  --env-file /etc/express_portal/express_portal.env \
  --env APP_ENV=staging --env FIXTURE_PASSWORD \
  ghcr.io/example/express-portal:REVIEWED_COMMIT bin/portal seed-test-data
```

Run the seed twice, supplying `FIXTURE_PASSWORD` through the protected process environment, and verify exact fixture values and completed reports before running further CRUD checks. From a host with application-network access, verify two app servers:

```sh
python3 tests/check_portal.py \
  --server-a http://app001:8013 --server-b http://app002:8013 \
  --origin https://portal.example.com
```

Repeat registration, editing, upload, download, reports, and logout in a browser over public HTTPS, checking labels, keyboard navigation, and stylesheet delivery. Keep web and job processes running during `switch_database_primary` in both directions. Record failed requests, process IDs, and the time until a new unique write succeeds, then verify sessions, owned files, and jobs afterward without blindly replaying failed mutations. Repeat the checks through transaction-mode PgBouncer when enabled.

The first restore drill checks only `the_migrations_came_back` before app data exists. After seeding, save a manifest of accounts, password hashes, session rows, records, object keys and checksums, pending jobs, completed output, and migration versions, then compare restored rows against it. Restore uploaded objects into an isolated bucket, download every restored reference to verify its bytes, and record recovery time while distinguishing database recovery from whole-system recovery.

Rollback reuses the previous image while keeping the additive description migration in place. Afterward, verify a title-only insert, existing records, previous-release asset delivery through the Stack's mounted asset directory, and the actual running image on every app server.

## Set the database connection budget

`DATABASE_POOL_MAX_CONNECTIONS` sets the maximum pool size per process (defaulting to 4 in this example). Set `DATABASE_POOL_MAX_CONNECTIONS: "2"` under `env` and `database_connections_per_worker_process: 2` in the Stack app entry as shown above. Because the Stack passes the same `env` to web, jobs, and migration containers, the job container also gets a 2-connection pool. For standalone runs, pass the value through the process environment, and set `WEB_CONCURRENCY=1` if you want a single web worker (each additional worker process opens its own pool).

On four 8-CPU servers, the default web concurrency and connection settings allow 144 connections including jobs, and a rolling release can push that to 272 while old and new web processes overlap. With one app server, a web allowance of 2, and a jobs allowance of 2, steady use is at most 4 connections and a rolling release allows 6. Add other apps, migrations, and system connections before comparing with PostgreSQL's capacity. These figures are connection allowances, not measured request throughput.

## Production admission check

A Stack deployment passed public health, fixture sign-in, record creation, and reading the saved record. It ran on one app server with a web allowance of 2 PostgreSQL connections and a jobs allowance of 1, using direct multi-host PostgreSQL URLs, and both synthetic seed passes completed against real private R2 storage. This check doesn't prove database switchover, silent-primary loss, replica reads, PgBouncer, browser release overlap, or memory sizing.

## Replica aggregate and database disruptions

Run the administrative report command inside the app container with the Stack's environment file:

```sh
node scripts/replica_report.mjs
```

The multi-host helper implements `prefer-standby`, since `node-postgres` doesn't handle multi-host routing on its own. The command prints `connection_purpose`, `database_server_address`, `is_replica`, and `record_count`: the `read` connection uses `DATABASE_READ_URL`, and the `write` connection uses `DATABASE_URL` to report the primary's role and count without changing data. A stale aggregate can safely read from a replica, while account sessions, job reservations, and read-after-write flows stay on the primary. Because the aggregate spans all accounts, treat this command as administrative only and never expose it as an unauthenticated HTTP endpoint.

Remove `statement_timeout` and `idle_in_transaction_session_timeout` from `node-postgres` startup settings, and set statement and lock timeouts with `SET LOCAL` after `BEGIN` instead. Keep `query_timeout` to bound the client request.

The shared two-server test on 2026-11-04 ran authenticated writes and reads every second alongside queued jobs every five seconds. Planned switches to the second server and back recovered without restarting the web or job container. Under a silent database traffic drop, the standby was promoted in 29.64 seconds; ten of the eleven framework examples recovered automatically while the old primary stayed isolated (Laravel needed a connection-timeout fix). The failover keeper then rejoined the returning database as a replica without a manual Postgres restart, though the system procedure covers permanent replacement rather than a temporary-isolation return.

## Real R2 upload checks

The production check on 2026-11-04 uploaded a 4,097-byte binary file and an 8 MiB binary file to real Cloudflare R2, and both authenticated downloads matched the original bytes and SHA-256 checksums. The larger file hit this example's 8 MiB limit (which bounds buffered request memory) rather than testing a 20 MiB upload.

The tested client was `@aws-sdk/client-s3` 3.1161.0. Keep the account-specific `R2_ENDPOINT`, region `auto`, and path-style addressing in `lib/storage.mjs`. That pinned client passed with its checksum defaults, so no checksum-calculation override was needed. The app proxies private downloads through its authenticated `/documents/{id}` route and has no presigned-download route. These results apply to the pinned client and settings, not every checksum algorithm or an untested SDK upgrade.

The completed live check passed replica reporting both directly and through PgBouncer, routing the replica aggregate to the standby and the writer connection to the primary. Authenticated writes, reads, and background jobs continued through PgBouncer after switches in both directions without restarting any web or job container, and all eleven framework examples recovered while the isolated primary stayed unreachable. Recovery measurements include proxy health checks and client queues rather than driver reconnect time alone. The procedure's next-day connection check remains pending.

## Browser release overlap and measured memory

A page loaded before the real release saved a record afterward without reloading, and an independent request read it back. Direct origin checks for old JS and CSS URLs also returned matching bytes and content types. Because this fixture has a single application page, its in-page actions don't cover lazy navigation to another client route; test those routes separately if your app uses them.

The final production memory check on 2026-11-04 ran one web worker and one jobs process on the same Debian 13 x86-64 server with 1,507 records loaded. RSS is resident process memory and includes both master and worker processes:

| Process group | Warm idle RSS, MiB | Observed load peak RSS, MiB |
| --- | ---: | ---: |
| Web | 131.7 | 187.3 |
| Jobs | 86.7 | 86.8 |

The sampler read each process group every 100 ms for about 18 seconds while four read clients and one client queuing 12 reports and uploading two 8 MiB files ran against the app. The database-disruption workload and test-browser polling were stopped beforehand, and all measured processes ran on the same app server through transaction-mode PgBouncer with the connection limits above.

For a conservative RAM planning model, reserve 576.8 MiB per app - enough for two overlapping peak web generations and one jobs generation, plus 25% growth room. Reserving 1 GiB for shared services and keeping 10% of server RAM free yields 4 such apps in 4 GiB or 23 in 16 GiB. These are RAM-only projections at the measured worker count, not load-tested app counts: CPU, data growth, and PostgreSQL or PgBouncer capacity can tighten the limit. Because RSS can double-count shared pages, the model is conservative; don't swap in the Stack's CPU-count default for the explicit worker count measured here.

That load run returned 292 successful responses and one `GET /reports` that timed out after 20.024 seconds with no HTTP response. The 180 memory samples are valid, but the HTTP load isn't recorded as passed and the failing layer wasn't isolated, so this run doesn't establish a memory ceiling and the RAM projection carries that open finding.

For laptop test data, migrate against your local PostgreSQL database and local bucket, then run:

```sh
APP_ENV=development bin/portal seed-test-data
```

Passing `--accounts 200000` (`bin/portal seed-test-data --accounts 200000`) generates enough invented rows to surface slow queries; the default is 2 accounts, and larger totals add accounts and owned records without extra documents or reports. Production data stays on production servers - add any missing data shape to the seed or a test instead.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
