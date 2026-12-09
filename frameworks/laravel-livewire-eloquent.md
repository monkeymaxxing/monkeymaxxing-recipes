---
id: laravel-livewire-eloquent
title: Run Laravel with Livewire and Eloquent
category: frameworks
applies_to: [multi-server, one-server]
summary: Gets a Laravel app with Livewire and Eloquent ready to deploy, served by FrankenPHP.
author: monkeymaxxing
vetted_on: 2026-11-25
vetted_against:
  multi-server: v0.1.0
vetted_method: live-checkpoint
---

# Run Laravel with Livewire and Eloquent

The [Laravel example](laravel-livewire-eloquent/) is a small customer portal that stores private
records and documents and generates record-count reports. Laravel handles accounts and HTTP
requests, Livewire updates the records screen without full page reloads, Eloquent maps PHP models
to PostgreSQL rows, and FrankenPHP serves PHP and the bundled browser assets from one container.

Use this example to verify how Laravel integrates with the Stack before adapting your own app. The
[test record](laravel-livewire-eloquent/testing.md) separates what was measured locally from what
still needs live checks. Email verification, password recovery, and account administration aren't
included in this example.

## Check the example on an isolated Linux system

Copy `frameworks/laravel-livewire-eloquent/` into your app repository and run the commands below
from that copied directory (keep this guide open from the Stack checkout as a reference).

Use a disposable Linux host with Podman, PHP 8.4 or newer, Composer 2, Python 3, and Python's
`boto3` package. PHP needs the `pdo_pgsql`, `mbstring`, `dom`, `xml`, `curl`, `zip`, `intl`, and
`pcntl` extensions. The integration check starts PostgreSQL 17 and an S3-compatible test service in
containers, so ports 9090 and 9191 (HTTPS) must be free.

```sh
COMPOSER_CACHE_DIR="${TMPDIR:-/tmp}/laravel-composer-cache" composer install --no-interaction --no-progress
podman build --build-arg RELEASE=local-check --tag localhost/laravel-portal:check .
python3 tests/check_local.py localhost/laravel-portal:check
```

The script creates uniquely named containers, synthetic passwords, and a private temporary evidence
directory without touching your configured database or bucket, and cleans up the test containers
whether it passes or fails. If a check fails, inspect the evidence directory printed at the end.

A passing run verifies accounts, ownership, shared sessions, uploads, jobs, migrations,
reconnection, and graceful shutdown; the full list of checks and limits is in
[testing.md](laravel-livewire-eloquent/testing.md).

## Configure an app environment

The app needs a PostgreSQL database and an existing private R2 bucket (keep every app and
environment in separate databases and buckets). Supply settings through a protected env file or the
Stack's vault and role inputs, and never commit real secrets.

| Variable | Required value or purpose |
| --- | --- |
| `DATABASE_URL` | Stack-generated multi-host writer URL, described below |
| `APP_URL` | Public HTTPS origin, such as `https://portal.example.com` |
| `APP_KEY` | Random value made by the setup, shared by every web and jobs container; `config/app.php` derives the Laravel encryption key from it |
| `APP_ENV` | `production` normally, `staging` only for staging |
| `PORT` | Web port selected by the Stack |
| `WEB_CONCURRENCY` | PHP thread count selected by the Stack |
| `R2_ENDPOINT` | `https://ACCOUNT_ID.r2.cloudflarestorage.com` for your R2 account |
| `R2_BUCKET` | Existing private bucket for the selected environment |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Credentials restricted to the selected bucket |
| `FIXTURE_PASSWORD` | Runtime-only seed password, 12 to 72 bytes, needed only for staging seeds |

The setup makes `APP_KEY` as 64 random letters and digits. Laravel's AES-256-CBC needs a 32-byte key, so the app's `config/app.php` derives the key from the setup's value:

```php
'key' => 'base64:'.base64_encode(hash('sha256', env('APP_KEY'), true)),
```

Every web and jobs container receives the same `APP_KEY`, so the derived encryption key stays
consistent across containers; rotating `APP_KEY` invalidates existing cookies.

Production cookies require HTTPS (only the isolated test sets `SESSION_SECURE_COOKIE=false` for
loopback HTTP). Because sessions live in PostgreSQL, logins work across multiple app servers and no
customer state is kept on a container's local disk. Local writable directories hold only compiled
views and framework cache files. Since the Stack runs every container with a read-only file system,
list those paths under `writable_temporary_directories` in `mmx_project_settings.yml` (shown in the
next section): Blade compiles views into `/app/storage/framework/views`, and FrankenPHP's Caddy
writes its state under `/config/caddy` and `/data/caddy`. The Stack mounts each listed path as an
empty memory-backed directory on every container start.

### Database connections

Keep `DATABASE_URL` in the Stack's original form:

```text
postgresql://portal:ENCODED_PASSWORD@db01:5432,db02:5432/portal?target_session_attrs=read-write&connect_timeout=3
```

The Stack fills in real server addresses and an encoded password (using port `6432` for each server
when PgBouncer is enabled). Leave Laravel's `DB_URL` unset, because Laravel's default URL parser
drops the Stack's multi-host list.

`config/database.php` and `app/Database/` translate `DATABASE_URL` into PDO connection settings so
libpq (PostgreSQL's client library) picks a writable primary whenever a connection opens. Normal
HTTP reads stay on the primary so sessions and recent writes are always current; `DATABASE_READ_URL`
can still be supplied by the Stack, and only the explicit replica report command below opens a
replica connection. The connector also configures explicit TCP keepalive and TCP user timeout
values (listed below).

The URL converter accepts `target_session_attrs=read-write` or `prefer-standby`, a positive
`connect_timeout`, and an optional `sslmode`, failing loudly on unsupported options. Job
transactions apply a 12-second statement timeout and a 5-second lock timeout with `SET LOCAL`.
Because transaction-mode PgBouncer doesn't keep session-level web timeouts, web middleware wraps
session reads, auth lookups, and controller queries in a single transaction and applies the same
12-second statement and 5-second lock deadlines with `SET LOCAL`. The health check runs inside a
transaction with a 2-second `SET LOCAL` deadline (connection time per listed server is on top of
that), and persistent PDO connections stop normal requests from re-probing a dead first host on
every request.

By default, Laravel retries certain queries after a dropped connection. `NoReplayPostgresConnection`
disables that retry and returns the error instead, because PostgreSQL may have committed the write
before the reply was lost - check the saved state before retrying a mutation. Subsequent requests
and job transactions reconnect using the unchanged URL.

## Run each app process

The image runs as UID `1000`, starts FrankenPHP on `PORT` by default (using `WEB_CONCURRENCY` PHP
threads in classic request mode), serves files from `/app/public`, and ships with an empty
`/app/assets` directory. Livewire serves its own JavaScript through Laravel, so no Node build or
external asset host is needed.

Run migrations before starting a new release:

```sh
podman run --rm --network host --env-file /secure/portal.env \
  localhost/laravel-portal:check php artisan migrate --force
```

Migrations run once in order inside transactions. Migration 2 adds `records.description` with an
empty default so existing rows and older title-only inserts keep working; rolling back the image
doesn't revert database migrations.

Start web and jobs as separate processes:

```sh
podman run --name portal-web --network host --env-file /secure/portal.env \
  localhost/laravel-portal:check
podman run --name portal-jobs --network host --env-file /secure/portal.env \
  localhost/laravel-portal:check php artisan portal:jobs
```

For a manual test, run the two commands in separate terminals (the Stack manages them as systemd
services). `GET /healthz` returns 200 only once PostgreSQL responds and both migrations are present.
On `SIGTERM`, an in-flight web request or report finishes before exit, so give the container runtime
at least 25 seconds before forcing termination.

Reports use a PostgreSQL `FOR UPDATE SKIP LOCKED` row lock: a worker holds the lock while counting
only the owner's records and commits the output and completion in the same transaction. If a worker
is killed mid-run, the transaction rolls back and another worker claims the report. This example
uses `portal:jobs` instead of Laravel's `queue:work` because Laravel's standard database queue
reserves and acknowledges jobs in separate transactions.

## Seed staging and check the portal

Use only staging's database, bucket, and restricted credentials, supplying `APP_ENV=development` or
`APP_ENV=staging` along with `FIXTURE_PASSWORD` through the process environment:

```sh
podman run --rm --network host --env-file /secure/portal-staging.env \
  localhost/laravel-portal:check php artisan portal:seed-test-data
```

The seed creates two accounts (`barbara@example.com` and `michael@example.com`), each with one
record, one private document, and one pending report. Rerunning the seed preserves existing
passwords and records without creating duplicate fixture documents or reports (see the example's
[README](laravel-livewire-eloquent/README.md) for the exact fixture bytes). Wait to start workers
until you've recorded the pending fixture jobs.

Open the public app, sign in with the runtime fixture password, and test creating, editing, and
deleting a record, uploading and downloading a document through the authenticated link, and
requesting a report (which appears once a worker commits it).

To run automated HTTP checks across two web containers, export `PORTAL_URL_A`, `PORTAL_URL_B`, and
`FIXTURE_PASSWORD`, then run `python3 tests/check_http.py` after a fresh seed and before starting
workers. `check_http.py` writes synthetic test rows and checks shared sessions, cross-container
logout, ownership refusals, CSRF protection, and exact uploaded bytes.

## Prepare an additional app on a running Stack

These steps add a new app without disturbing existing ones - wait for the system owner to approve
the target release and environment before deploying. First build and publish the reviewed image,
using the full app commit ID as an immutable tag.

Add `laravel_portal` under `vars.apps` in your systems repository's `mmx_project_settings.yml`,
picking two unused ports from the Stack's `8001`-`8099` range and replacing the example registry and
bucket values:

```yaml
vars:
  apps:
    laravel_portal:
      image: ghcr.io/example/laravel-portal
      web_ports: [8005, 8006]
      health_url_path: /healthz
      migration_command: php artisan migrate --force
      jobs_command: php artisan portal:jobs
      jobs_connect_directly_to_postgres: false
      asset_directory: /app/assets
      writable_temporary_directories: [/app/storage/framework/views, /config/caddy, /data/caddy]
      database_name: laravel_portal
      env:
        APP_ENV: production
        APP_URL: https://portal.example.com
        R2_ENDPOINT: https://ACCOUNT_ID.r2.cloudflarestorage.com
      staging_env:
        APP_ENV: staging
        APP_URL: https://staging.portal.example.com
      secrets_from_vault:
        APP_KEY:
          where_the_value_comes_from: generated_by_the_setup
        R2_ACCESS_KEY_ID:
          where_the_value_comes_from: generated_by_the_setup
        R2_SECRET_ACCESS_KEY:
          where_the_value_comes_from: generated_by_the_setup
      production_uploads_r2_bucket: example-laravel-portal-production
      production_uploads_r2_key_variables:
        access_key_id: R2_ACCESS_KEY_ID
        secret_access_key: R2_SECRET_ACCESS_KEY
      restore_drill_check_queries:
        - name: the_migrations_came_back
          sql: >-
            select count(*) = 2 from migrations where migration in
            ('0001_01_01_000001_create_portal', '0001_01_01_000002_record_descriptions')
```

The setup (`set-up-outside-services`) makes the app's vault keys: the database password and `laravel_portal_<VARIABLE>` for each name in `secrets_from_vault`, and with staging01 their `staging_` copies. Nobody adds them by hand.
Pass the following entries through `app_secrets` in the production `app_server` and `jobs_server` role calls:

```yaml
laravel_portal_database_password: "{{ .secrets.laravel_portal_database_password }}"
laravel_portal_APP_KEY: "{{ .secrets.laravel_portal_APP_KEY }}"
laravel_portal_R2_ACCESS_KEY_ID: "{{ .secrets.laravel_portal_R2_ACCESS_KEY_ID }}"
laravel_portal_R2_SECRET_ACCESS_KEY: "{{ .secrets.laravel_portal_R2_SECRET_ACCESS_KEY }}"
```

For staging, keep the left-hand names and point each right-hand side at the separate
`staging_laravel_portal_...` vault keys. Leave `R2_BUCKET` out of `env`: the Stack fills it in from
`production_uploads_r2_bucket` (and from `staging_uploads_r2_bucket` on `staging01`), and
`every_server` rejects `R2_BUCKET` in `env` or `staging_env`. `env:` holds production's plain
settings, while `staging_env:` and `staging_uploads_r2_bucket` give `staging01` its own address and
bucket (`every_server` refuses `staging01` without them). Staging's bucket and credentials must only
access staging objects.

Pass the app's database password wherever the database roles expect app passwords (matching the
Stack's initial setup), and add the reviewed image tag under `deployed_image_tags` and the public
hostname under `public_host_names` in `inventories/servers.yml` while keeping all existing apps,
tags, hostnames, and secrets intact.

Run `mmx validate` before applying the systems configuration, then follow the Stack's
[app configuration in chapter 2 (get your app ready to deploy)](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/02_get_your_app_ready_to_deploy.md)
and [deploy-and-rollback procedure](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/deploy_and_roll_back_an_app_release.md).
Pushing to Git alone doesn't touch any server; the approved MMX run applies the release, running
migrations before shifting traffic to healthy new web containers.

Before users add data, the first restore drill only runs `the_migrations_came_back`. After seeding,
add checks for fixture ownership, documents, and report output. Because a PostgreSQL restore brings
back object keys and hashes but not S3 object bytes, verify upload backups and downloaded bytes
separately. An upload with an uncertain metadata commit can leave an unreferenced immutable object
in R2, so reconcile unreferenced objects against retained database backups before deleting anything.

## Prove the live release

Record the image ID, release string, migration versions, and HTTP results from every app server.
Confirm that real R2 credentials enforce private access and bucket isolation, reuse a signed-in
cookie across two app servers to confirm logout revokes it on both, and run two workers to verify
owner-only report counts and interrupted-job recovery.

Keep the web and jobs containers running while the Stack runs `switch_database_primary` to the
replica and back. Record any failed requests and the time until new writes succeed, and confirm
ownership, sessions, and report completion after each switch with no URL changes or container
restarts. Repeat through PgBouncer when enabled - the Node.js driver check doesn't prove PHP
behavior.

Run the Stack backup and restore procedures separately, including uploaded-byte verification, and
record recovery time and boundaries. Local container restarts and logical restores don't establish a
live Stack recovery claim.

## Set the database connection budget

Laravel opens one request connection per PHP thread rather than using a shared application pool.
`WEB_CONCURRENCY` sets the FrankenPHP thread count (defaulting to the server's CPU count on the
Stack). Set `WEB_CONCURRENCY=2` for one FrankenPHP process with two PHP threads; the single jobs
process uses one connection.

On four 8-CPU servers, the defaults allow 36 connections including jobs, rising to 68 during a
rolling deploy while old and new web containers overlap. On one app server with a web cap of two and
a jobs cap of one, steady-state use is at most three connections (five during deploy overlap). Add
other apps, migrations, and system connections before comparing against PostgreSQL's capacity. These
numbers are connection ceilings, not measured request throughput.

## Run FrankenPHP with the Stack security settings

The FrankenPHP base image marks `/usr/local/bin/frankenphp` with `cap_net_bind_service=ep`. Because
the Stack drops all Linux capabilities and sets `no-new-privileges`, Linux refuses to execute that
binary with `Operation not permitted`. Strip the file capability in your Dockerfile with
`RUN setcap -r /usr/local/bin/frankenphp` before switching users - the Stack assigns ports above
1024, so FrankenPHP doesn't need privileged-port access, and you should keep the Stack's security
settings intact. Verify the built image with
`docker run --rm --cap-drop ALL --security-opt no-new-privileges IMAGE frankenphp version`.

## Production admission check

A Stack deployment passed public health, fixture sign-in, record creation, and reading the saved
record on one app server (web allowance two, jobs allowance one), using direct multi-host PostgreSQL
URLs and real private R2 storage for both synthetic seed passes. This admission check doesn't by
itself prove database switchover, unresponsive-primary failover, replica reads, PgBouncer, browser
release overlap, or memory sizing.

## Replica aggregate and database disruptions

Run the administrative report command inside the app container with the Stack's environment file:

```sh
php scripts/replica_report.php
```

Laravel uses a named replica connection whose connector preserves
`target_session_attrs=prefer-standby` and `connect_timeout` in the libpq DSN. The command prints
`connection_purpose`, `database_server_address`, `is_replica`, and `record_count`: `read` uses
`DATABASE_READ_URL`, while `write` uses `DATABASE_URL` to report the primary's role and count
without modifying data. Stale aggregates can use the replica, whereas account sessions, job
reservations, and read-after-write queries stay on the primary. Because the aggregate spans all
accounts, keep this command administrative and never expose it as an unauthenticated HTTP endpoint.

Set `PDO::ATTR_TIMEOUT` from the URL's `connect_timeout` (PHP applies `PDO::ATTR_TIMEOUT` to libpq), enable
`PDO::ATTR_PERSISTENT: true`, and set `PDO::PGSQL_ATTR_DISABLE_PREPARES: true` so PDO sends bound
parameters without server-side named prepared statements. Without disabling prepares, native named
PDO statements aborted multi-query report transactions through PgBouncer even while simple web
writes succeeded. Persistent connections keep normal HTTP requests from probing a dead first host on
every request - without them, repeated 3-second probes exceeded the proxy's 3-second health timeout
when the primary became unreachable. The connector also sets `keepalives=1`, `keepalives_idle=30`,
`keepalives_interval=5`, `keepalives_count=3`, and `tcp_user_timeout=10000`. Apply job timeouts with
`SET LOCAL` rather than a session `SET` at login.

In the shared two-server test on 2026-11-04 (authenticated writes and reads every second, plus
queued jobs every five seconds), planned switchovers to the standby and back recovered without
restarting either the web or jobs container. Dropping database traffic promoted the standby in 29.64
seconds, and ten of the eleven examples recovered automatically while the old primary remained
isolated; Laravel required the persistent PDO connection fix above, after which it passed the
repeat failover check. The failover keeper then rejoined the returning server as a replica without a
manual Postgres restart. Note that the Stack's runbook covers permanent replacement rather than
temporary isolation and return.

## Real R2 upload checks

The production check on 2026-11-04 uploaded a 4,097-byte binary file and an 8 MiB binary file to
real Cloudflare R2, and both authenticated downloads matched the original bytes and SHA-256 hashes.
The larger file hit this example's 8 MiB limit (set to bound buffered request memory), so this run
didn't test a 20 MiB upload.

The tested client was Flysystem with `aws/aws-sdk-php` 3.402.5. Keep the account-specific
`R2_ENDPOINT`, region `auto`, and path-style addressing in `config/filesystems.php`. The pinned
client passed with its default checksum settings and needed no override. PHP is configured with
`upload_max_filesize=8M` and `post_max_size=10M` to leave headroom for the multipart envelope.
Private downloads are proxied through the authenticated `/documents/{id}` route rather than
presigned URLs. These results apply to the pinned client and settings, not every checksum algorithm
or future SDK upgrades.

The completed live check passed replica reporting both directly and through PgBouncer, routing the
replica aggregate to the standby and the writer connection to the primary. Authenticated writes,
reads, and background jobs kept working through PgBouncer after switchovers in both directions with
zero container restarts, and all eleven examples recovered while the unresponsive primary remained
isolated. Recovery timings include proxy health checks and client queues rather than driver
reconnect time alone; the follow-up connection reading one day later remains pending.

The final pooled job check also showed that a successful enqueue doesn't prove worker completion:
with PDO named statements enabled, durable jobs stayed stuck in the queue with SQLSTATE `25P02`,
whereas with `PDO::PGSQL_ATTR_DISABLE_PREPARES: true` the worker drained the queue normally. The
final check verifies completed output for every acknowledged job after a switchover.

## Browser release overlap and measured memory

After a real release, the already-open Livewire component saved a record without reloading and an
independent request read it back, with unchanged vendor JavaScript URL and bytes. (A database-drill
error dialog was dismissed and excluded from the verdict, after which the old component passed.)
This doesn't test a Livewire library upgrade or Vite asset changes, and because the fixture has a
single page, test lazy-loaded client routes separately if your app uses them.

The final production memory check on 2026-11-04 ran two PHP threads and one jobs process on the same
Debian 13 x86-64 server with 1,778 records in the database. RSS is resident process memory across
master and worker processes combined:

| Process group | Warm idle RSS, MiB | Observed load peak RSS, MiB |
| --- | ---: | ---: |
| Web | 122.1 | 165.1 |
| Jobs | 60.7 | 60.7 |

The sampler read each process group every 100 ms for about 18 seconds after stopping the failover
workload and browser polling, running four read clients alongside one client queuing twelve reports
and uploading two files at the 8 MiB limit through transaction-mode PgBouncer with the connection
limits above.

For a conservative RAM planning model, budget 488.7 MiB per app (two peak web generations plus one
jobs generation, with 25% growth headroom). Reserving 1 GiB for shared services and keeping 10% of
server RAM free gives roughly 5 apps on 4 GiB or 28 on 16 GiB. These are RAM-only projections at the
tested worker and thread counts, not load-tested capacity limits - CPU, data growth, and
PostgreSQL/PgBouncer limits may cap you sooner. Because RSS can double-count shared pages, the model
errs on the conservative side. Don't substitute the Stack's CPU-count default for the explicit
worker count measured here.

For local laptop test data, run migrations against your local PostgreSQL database and bucket, then
run:

```sh
APP_ENV=development php artisan portal:seed-test-data
```

Passing `--accounts 200000` (`php artisan portal:seed-test-data --accounts 200000`) generates enough
invented rows to expose slow queries. The default is two accounts; larger counts add accounts and
owned records without extra documents or reports, using one shared password hash and two set-based
SQL inserts to keep seeding fast. Keep real production data on production servers, and add any
missing data shapes to the seed or tests instead.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
