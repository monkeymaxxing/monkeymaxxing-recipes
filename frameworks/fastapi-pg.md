---
id: fastapi-pg
title: Run FastAPI with PostgreSQL
category: frameworks
applies_to: [stack, solo]
summary: Gets a FastAPI app ready to deploy, with psycopg connection pools and Gunicorn running Uvicorn workers.
author: monkeymaxxing
vetted_on: 2026-11-25
vetted_against:
  stack: v0.7.1
vetted_method: live-checkpoint
---

# Run FastAPI with PostgreSQL

## Variances and guidance needs

FastAPI doesn't ship with accounts, sessions, migrations, a job queue, or a process manager. This example fills those gaps with psycopg 3, PostgreSQL tables, Argon2 password hashes, boto3, and Gunicorn running the separate `uvicorn-worker` package.

Psycopg passes the Stack's multi-host `DATABASE_URL` straight to libpq, where `target_session_attrs=read-write` picks a writable server for every new connection. All HTTP reads stay on the primary so sessions and newly saved records are immediately consistent; only the administrative replica report command below uses `DATABASE_READ_URL`. You don't need any Stack URL or database architecture changes.

Each Gunicorn worker defaults to a psycopg pool of up to four connections, and `WEB_CONCURRENCY` controls how many workers run. When budgeting connections, count every app server, both releases overlapping during a deploy, and each separate job process. The pool checks connections before reuse and drops broken ones so the next request reconnects across the original host list. Failed mutations are never retried automatically, because a dropped reply can still follow a committed write - inspect saved data before resubmitting. Queries have a 5-second server deadline and pool checkout has an 8-second deadline, while host TCP keepalive settings still govern silent network drops.

The migration command takes a transaction advisory lock and records ordered SQL files in `schema_migrations`, committing both the schema changes and the ledger update in one transaction. Migration 2 adds a `description` column with an empty-string default so the older title-only SQL shape stays valid. Run migrations once before switching releases.

The report queue holds each job's row lock until both the output and the completion update commit. `FOR UPDATE SKIP LOCKED` lets multiple workers run safely without an external broker or a dedicated database session, and if a worker dies mid-transaction, the job stays pending for another worker. On `SIGTERM`, the job worker stops taking new work and finishes its current job, while Gunicorn gives HTTP workers 25 seconds to drain in-flight requests.

The image bundles fingerprinted CSS under `/app/assets`, with no frontend build step needed. Keep `asset_directory: /app/assets` so assets from the previous release stay available during a deploy. Content-hashed JavaScript and CSS files are cached for a year because their bytes never change for a given filename, whereas pages and API responses return `Cache-Control: no-store` and are never cached. Sessions use random cookie tokens whose SHA-256 hashes live in PostgreSQL, so no shared signing secret is required. Every mutation checks for an exact match against the configured `Origin`. Secure cookies require public HTTPS; private HTTP checks send the cookie explicitly.

This guide prepares an additional app on an existing Stack system. The [test record](fastapi-pg/testing.md) separates what has been proved in isolated checks from what still needs a live Stack run.

## Copy and build

Copy [the app directory](fastapi-pg/) into your app repository. Use Python 3.12 or newer with the included `requirements.txt` on a Linux build host (the pinned binary psycopg wheel bundles libpq for the supported build architecture). Run these commands from the copied app directory:

```sh
python3 -m venv "${TMPDIR:-/tmp}/fastapi-portal-venv"
. "${TMPDIR:-/tmp}/fastapi-portal-venv/bin/activate"
export PIP_CACHE_DIR="${TMPDIR:-/tmp}/fastapi-portal-pip"
python -m pip install -r requirements.txt
python -m unittest discover -s tests -p cache_test.py
```

Keep the virtual environment active for every local command. Store credentials in your secret store or protected process environment - never commit them or keep shared credentials in the copied repository.

| Variable | Required value |
| --- | --- |
| `DATABASE_URL` | `postgresql://fastapi_portal:PASSWORD@db01:5432,db02:5432/fastapi_portal?target_session_attrs=read-write&connect_timeout=3` |
| `APP_ORIGIN` | Exact HTTPS origin, such as `https://portal.example.com`, without a trailing slash |
| `PORT` | Assigned listener port, such as `8011` |
| `WEB_CONCURRENCY` | Positive number of Gunicorn worker processes |
| `R2_ENDPOINT` | `https://ACCOUNT_ID.r2.cloudflarestorage.com` |
| `R2_BUCKET` | Private bucket assigned to this app and environment |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Credentials restricted to the assigned bucket |
| `APP_ENV` | `development` or `staging` for synthetic seeding |
| `FIXTURE_PASSWORD` | Runtime seed/check password, 12 to 72 bytes |

Browsers require HTTPS to store the `Secure` session cookie, while direct private HTTP tests send the cookie explicitly. Every mutation requires an `Origin` header matching `APP_ORIGIN` exactly.

Run migrations once, then start the web server:

```sh
bin/portal migrate
bin/portal web
```

In another terminal with the same environment, run `bin/portal jobs`. Open the HTTPS origin to register an account, manage records, upload private files, and request reports; click **Refresh data and reports** to view completed output. The `/healthz` endpoint verifies a real database connection.

Build the container image without database credentials:

```sh
podman build --tag ghcr.io/example/fastapi-portal:REVIEWED_COMMIT .
```

Replace `REVIEWED_COMMIT` with the full reviewed app commit SHA. The image runs as UID 1000 and defaults to `bin/portal web`, with no entrypoint so the Stack's migration and job commands can replace the default command cleanly. Publish the reviewed image and verify its registry digest before changing server settings.

## Prove isolated services

Use an empty PostgreSQL 17 database (where the app role owns its database and tables) and a separate private test bucket, with no production data or customer credentials. The test runner needs Python 3 with psycopg 3, which the app virtual environment already provides.

Set the variables from the table above (including `APP_ENV=staging`) and pick two unused ports:

```sh
export TEST_WEB_PORTS=8071,8072
python tests/services.py
```

The test runner applies migration 1, inserts title-only rows, and runs concurrent migration commands for migration 2. It then seeds twice, starts two web processes and two report workers, and verifies shared sessions, logout revocation, ownership checks, CRUD, exact document bytes, interrupted jobs, and graceful web and job shutdown. Synthetic rows are left behind so you can inspect restores. Child logs are written under `${TEST_LOG_DIR:-/tmp}` without passwords or cookies.

You can optionally supply a primary-promotion command in `TEST_PROMOTE_ARGV` as a JSON command array. Only use that in an isolated environment where you own every dependent service: the command must stop the old primary and promote an existing synchronized standby while keeping the host list unchanged, and the runner verifies the surviving web process and existing session afterward. A plain restart doesn't prove primary selection.

## Synthetic staging data

Run `bin/portal seed-test-data` twice before starting workers. Seeding requires `APP_ENV=development` or `APP_ENV=staging` along with a runtime `FIXTURE_PASSWORD`; running it again leaves existing passwords, records, documents, and jobs intact.

| Account | Record title | Description | Document | Exact UTF-8 bytes |
| --- | --- | --- | --- | --- |
| `barbara@example.com` | Barbara invoice | First synthetic record | `barbara-note.txt` | `Barbara synthetic document` plus LF |
| `michael@example.com` | Michael invoice | Second synthetic record | `michael-note.txt` | `Michael synthetic document` plus LF |

Each account starts with one record, one document, and one pending report (which contains `record_count=1` plus LF once completed, before later CRUD checks add more records). Sessions store hashed random tokens in PostgreSQL, accounts store Argon2 password hashes, and logout deletes the session row so requests hitting another app server are rejected right away.

Uploads are private and capped at 8 MiB to bound memory and transfer time, with a 9 MiB cap on the full HTTP request including multipart overhead. Passwords accept 12 to 72 UTF-8 bytes to bound hashing work and match the fixture contract. The database stores immutable object keys and SHA-256 checksums. If a metadata write fails, it can leave an unreferenced object behind - reconcile saved keys before deleting any object, and never delete one after an uncertain database commit. This example leaves out password recovery, email verification, and abuse controls, so add ingress login rate limits before opening it to the public.

## Prepare an additional Stack app

Your coding agent edits your systems repository for this section. Start by inventorying existing apps, databases, buckets, ports, image tags, and host names, then reserve unused names and ports (this example uses `fastapi_portal` and ports 8011 and 8012) while leaving all existing app entries and image tags untouched.

Add this entry under `vars.apps` in `mmx_project_settings.yml`:

```yaml
fastapi_portal:
  image: ghcr.io/example/fastapi-portal
  web_ports: [8011, 8012]
  health_url_path: /healthz
  migration_command: bin/portal migrate
  jobs_command: bin/portal jobs
  jobs_connect_directly_to_postgres: false
  asset_directory: /app/assets
  database_name: fastapi_portal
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
  production_uploads_r2_bucket: example-fastapi-portal-production
  production_uploads_r2_key_variables:
    access_key_id: R2_ACCESS_KEY_ID
    secret_access_key: R2_SECRET_ACCESS_KEY
  restore_drill_check_queries:
    - name: the_migrations_came_back
      sql: SELECT count(*) = 2 FROM schema_migrations WHERE version IN ('0001_portal.sql', '0002_record_descriptions.sql')
```

Create separate private staging and production buckets with scoped keys. Leave `R2_BUCKET` out of `env`: the Stack sets it from `production_uploads_r2_bucket` (and `staging_uploads_r2_bucket` on `staging01`), and `every_server` rejects `R2_BUCKET` in `env` or `staging_env`. Extend the upload-backup reader's bucket scope and enable upload backups when needed, since database backups don't include uploaded object bytes.

`set-up-outside-services` creates the vault keys `fastapi_portal_database_password` and `fastapi_portal_<VARIABLE>` for each name under `secrets_from_vault`, plus `staging_` copies when `staging01` exists. Nobody adds them by hand; keep secret values out of Git.

Add the database password to production's database role call in `playbooks/every_server.yml`:

```yaml
database_passwords:
  fastapi_portal: "{{ .secrets.fastapi_portal_database_password }}"
```

Extend staging's database role call:

```yaml
database_passwords:
  fastapi_portal: "{{ .secrets.staging_fastapi_portal_database_password }}"
```

Add these mappings to production's `app_secrets` for `app_server` and `jobs_server` role calls:

```yaml
fastapi_portal_database_password: "{{ .secrets.fastapi_portal_database_password }}"
fastapi_portal_R2_ACCESS_KEY_ID: "{{ .secrets.fastapi_portal_R2_ACCESS_KEY_ID }}"
fastapi_portal_R2_SECRET_ACCESS_KEY: "{{ .secrets.fastapi_portal_R2_SECRET_ACCESS_KEY }}"
```

For staging's `app_server` call, keep the same left-hand names and point each right-hand side at its `staging_fastapi_portal_` vault key. `env:` holds production's non-secret settings; when `staging01` exists, `staging_env:` gives staging its own address and `staging_uploads_r2_bucket` gives it its own bucket (`every_server` fails for `staging01` without them). Extend the app's entries in `playbooks/end_connections_that_use_an_old_database_password.yml` following the existing app's pattern - the database password and both app secrets need rotation mappings.

In `inventories/servers.yml`, add a `fastapi_portal` entry to `deployed_image_tags.staging`, `deployed_image_tags.production`, `public_host_names.staging`, and `public_host_names.production`, using the reviewed full commit tag and distinct HTTPS host names. Create proxied CNAME records pointing to your existing tunnel IDs (the inventory renders locally managed tunnel ingress to Caddy). Keep existing routes intact, put the staging host names behind Cloudflare Access using the Stack's [Add staging01](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/add_staging01.md) procedure, and verify that cache rules cover the new host names.

Run `mmx validate` in the systems repository and review the changes before applying `every_server` through the normal procedure. Initial configuration can start the new app in every configured environment, so read MMX's output before moving on.

Follow `operating_procedures/deploy_and_roll_back_an_app_release.md` for later releases:

```sh
./server_management_scripts/run_mmx_on_util01 run deploy --var environment_name=staging
```

Deploying updates every configured app release in that environment, so check every app's requested tag first. Production deploys follow the approval step in the operating procedure.

## Seed, switch, restore, and roll back

On staging only, run the tested image with staging's settings and secrets:

```sh
podman run --rm --network host \
  --env-file /etc/fastapi_portal/fastapi_portal_settings.env \
  --env-file /etc/fastapi_portal/fastapi_portal.env \
  --env APP_ENV=staging --env FIXTURE_PASSWORD \
  ghcr.io/example/fastapi-portal:REVIEWED_COMMIT bin/portal seed-test-data
```

Run the seed twice, passing `FIXTURE_PASSWORD` through the protected process environment, and verify the fixture rows and completed reports before running further CRUD checks. From a host that can reach the private app network, verify two app servers:

```sh
python3 tests/check_portal.py \
  --server-a http://app001:8011 --server-b http://app002:8011 \
  --origin https://portal.example.com
```

Repeat registration, record editing, upload, download, reports, and logout in a browser over HTTPS, checking form labels, keyboard navigation, and stylesheet delivery. Keep web and job processes running while running `switch_database_primary` in both directions. Record any failed requests, process IDs, and how long it takes until a unique new write succeeds, then verify sessions, owned files, and jobs afterward. Never blindly replay a failed mutation. Repeat these checks through transaction-mode PgBouncer if enabled.

The first restore drill checks only `the_migrations_came_back` before app data exists. After seeding, save a manifest of accounts, password hashes, session rows, records, object keys and checksums, pending jobs, completed output, and migration versions, then compare restored rows against it. Restore objects into an isolated bucket, download every restored reference, and compare bytes. Record recovery times separately for the database restore and whole-system recovery.

Rollback reuses the previous image while keeping the additive `description` migration. Verify a title-only insert and existing records after rolling back, test previous-release asset delivery through the Stack's mounted asset directory, and confirm the actual running image on every app server.

## Set the database connection budget

`DATABASE_POOL_MAX_CONNECTIONS` sets the maximum pool size per process (the example defaults to 4). Set `DATABASE_POOL_MAX_CONNECTIONS: "2"` under `env` and `database_connections_per_worker_process: 2` in the Stack app entry as shown above. Because the Stack passes the same `env` to web, jobs, and migration containers, the job container also gets a 2-connection ceiling. For standalone runs, set the variable in the process environment. Set `WEB_CONCURRENCY=1` to keep one web worker, since each extra process opens its own pool.

On four 8-CPU servers, the default web concurrency and connection settings allow up to 144 connections including jobs, and a rolling deploy can push that to 272 while old and new web processes overlap. With one app server, a web ceiling of 2, and a jobs ceiling of 2, steady use is at most 4 connections, rising to 6 during a rolling deploy. Add other apps, migrations, and system connections before comparing against PostgreSQL's connection limit. These numbers are connection ceilings, not measured request throughput.

## Production admission check

A Stack deployment passed public health, fixture sign-in, record creation, and reading back the saved record on one app server with a web ceiling of 2 PostgreSQL connections and a jobs ceiling of 1. Web and jobs used direct multi-host PostgreSQL URLs, and both synthetic seed passes succeeded against real private R2 storage. That admission check doesn't prove database switchover, silent-primary loss, replica reads, PgBouncer, browser release overlap, or memory sizing.

## Replica aggregate and database disruptions

Run the administrative report command inside the app container using the Stack's environment file:

```sh
python scripts/replica_report.py
```

Psycopg handles the Stack's multi-host URL and `target_session_attrs=prefer-standby` directly. The command prints `connection_purpose`, `database_server_address`, `is_replica`, and `record_count`: the `read` connection uses `DATABASE_READ_URL`, while the `write` connection uses `DATABASE_URL` to report the primary's role and count without modifying data. Stale aggregates can safely read from the replica, while sessions, job reservations, and read-after-write flows stay on the primary. Because this aggregate spans all accounts, keep it administrative and never expose it as an unauthenticated HTTP endpoint.

Remove `-c statement_timeout` from pool connection options and run `SET LOCAL statement_timeout` inside each transaction instead (migration `PGOPTIONS` still connects directly to Postgres).

In the shared two-server test on 2026-11-04, authenticated writes and reads ran every second with queued jobs every five seconds. Planned switches to the second database server and back recovered without restarting this example's web or job container. Under a silent database traffic drop, the standby promoted in 29.64 seconds. In the initial silent-loss run across the framework examples, ten recovered automatically while the old primary stayed isolated (Laravel needed a separate connection-timeout fix). When the isolated database came back, the failover keeper rejoined it as a replica without a manual Postgres restart. Note that the Stack procedure covers permanent replacement but doesn't yet have an explicit temporary-isolation return procedure.

## Real R2 upload checks

The production check on 2026-11-04 uploaded a 4,097-byte binary file and an 8 MiB binary file to real Cloudflare R2, and both authenticated downloads matched the original bytes and SHA-256 checksums. The larger file hit this example's 8 MiB cap (chosen to bound buffered request memory), so it didn't test a 20 MiB upload.

The test used boto3/botocore. Keep the account-specific `R2_ENDPOINT`, region `auto`, and path-style addressing in `storage.py`. The pinned client worked with its default checksum settings and needed no checksum-calculation override. The example proxies private downloads through its authenticated `/documents/{id}` route rather than presigned URLs. These results apply to the pinned client and settings, not every checksum algorithm or an untested SDK upgrade.

The completed live check passed replica reporting both directly and through PgBouncer - the replica aggregate hit the standby while the writer connection hit the primary. Authenticated writes, reads, and background jobs kept working through PgBouncer after switches in both directions, with no web or job container restarts during the successful failover checks, and all eleven framework examples recovered while the unreachable primary remained isolated. Recovery times include proxy health checks and client queues rather than driver reconnect time alone. The 24-hour follow-up connection reading from the procedure is still pending.

## Browser release overlap and measured memory

After a real release, the open page from the old release saved a record without reloading, and an independent request read it back. Direct checks of old JS and CSS URLs against the new origin also returned matching bytes and content types. Because this fixture only has one page, its in-page actions don't cover lazy navigation to another client route - test those separately if your app uses them.

The final production memory check on 2026-11-04 ran one web worker and one jobs process on the same Debian 13 x86-64 server with 1,564 records in the database. RSS (resident process memory) includes master and worker processes:

| Process group | Warm idle RSS, MiB | Observed load peak RSS, MiB |
| --- | ---: | ---: |
| Web | 104.9 | 170.6 |
| Jobs | 72.7 | 72.7 |

The sampler polled each process group every 100 ms for about 18 seconds under a short load of four read clients plus one client queuing twelve reports and uploading two 8 MiB files (with database-disruption traffic and test-browser polling stopped first). All measured processes ran on the same app server through transaction-mode PgBouncer with the connection limits above.

For conservative RAM planning, reserve 517.3 MiB per app - two peak web generations plus one jobs generation, with 25% headroom. Setting aside 1 GiB for shared services and leaving 10% of server RAM free fits 5 such apps in 4 GiB or 26 in 16 GiB. Those are RAM-only estimates for the measured worker counts, not load-tested app ceilings; CPU, data growth, and PostgreSQL or PgBouncer capacity can tighten the limit first. Because RSS can double-count shared pages, the model errs on the safe side - don't swap in the Stack's CPU-count default for the explicit worker count measured here.

For laptop test data, run migrations against your local PostgreSQL database and local bucket, then run:

```sh
APP_ENV=development bin/portal seed-test-data
```

`bin/portal seed-test-data --accounts 200000` generates enough synthetic rows to surface slow queries. The default is two accounts; larger counts add accounts and owned records without extra documents or reports. Keep production data on production servers, and add any missing data shape to the seed or a test instead.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack or Solo release and are outside core support.
