---
id: django-pg
title: Run Django with PostgreSQL
category: frameworks
applies_to: [stack, solo]
summary: Gets a Django app ready to deploy, with Gunicorn as the web server and WhiteNoise serving static files.
author: monkeymaxxing
vetted_on: 2026-11-25
vetted_against:
  stack: v0.7.1
vetted_method: live-checkpoint
---

# Run Django with PostgreSQL

## Variances and guidance needs

Django doesn't parse `DATABASE_URL` natively. Instead of using a generic URL parser, this example
uses psycopg 3's own connection-string parser in `portal/settings.py` so every host, port,
writable-server rule, and connection timeout from the Stack's `DATABASE_URL` stays intact without
modifying the URL outside the app. All HTTP reads stay on the primary so accounts, sessions, and
records reflect recent writes immediately; `DATABASE_READ_URL` is used only by the explicit replica
report command below.

Gunicorn starts `WEB_CONCURRENCY` worker processes with four threads each by default, and Django
keeps at most one database connection per active thread for up to 600 seconds. Connection health
checks run before reuse, and a failed view query closes its connection so the next request opens a
fresh one and selects the writable primary again. Budget connections for both overlapping releases
during a deploy, every app server, and each separate jobs process.

`bin/portal migrate` serializes concurrent migration runners with a transaction advisory lock, and
Django records ordered migrations in `django_migrations`. Both supplied migrations are
transactional: migration 2 keeps a database default on the new `description` column so the previous
release's title-only inserts keep working during a rolling deploy or rollback. The Stack runs the
migration command once before replacing web and job containers.

The report queue claims rows with `FOR UPDATE SKIP LOCKED` and holds the row lock until the report
commits. Concurrent workers skip locked rows, and a stopped worker releases its lock so another
worker picks up the unfinished report. There is no external broker and no dedicated PostgreSQL
session.

`collectstatic` builds fingerprinted CSS into `/app/staticfiles`, and WhiteNoise serves those files
through Gunicorn. Set the Stack's `asset_directory` to `/app/staticfiles` so assets from the
previous release stay available during a deploy. Always build assets in the image before publishing
- never run `collectstatic` at web startup.

Django uses its built-in password hashing and PostgreSQL-backed sessions, and every container in an
environment must share the same `SECRET_KEY`. Secure cookies require public HTTPS, and every
mutation requires an `Origin` header matching `APP_ORIGIN` (replacing Django's form-token
middleware for this same-origin API).

Database errors are surfaced directly rather than retried: the app never replays a failed HTTP
mutation automatically, because a dropped reply can still follow a committed write - inspect saved
records before resubmitting. View-level database failures return HTTP 503, while framework
session-response failures can return HTTP 500; later requests open fresh connections automatically.

This guide prepares an additional app on an existing Stack system. The
[test record](django-pg/testing.md) separates what was verified locally from what still requires
live Stack proof.

## Copy and build

Copy [the app directory](django-pg/) into your app repository. Use Python 3.12 or newer with the
supplied `requirements.txt` on a Linux build host (the pinned binary psycopg wheel bundles libpq for
the supported build architecture). Run the commands below from the copied app directory:

```sh
python3 -m venv "${TMPDIR:-/tmp}/django-portal-venv"
. "${TMPDIR:-/tmp}/django-portal-venv/bin/activate"
export PIP_CACHE_DIR="${TMPDIR:-/tmp}/django-portal-pip"
python -m pip install -r requirements.txt
```

Keep the virtual environment active for every local command, and store credentials in your secret
store or a protected process environment - never commit secrets or put shared credentials in the
copied repository.

| Variable | Required value |
| --- | --- |
| `DATABASE_URL` | `postgresql://django_portal:PASSWORD@db01:5432,db02:5432/django_portal?target_session_attrs=read-write&connect_timeout=3` |
| `APP_ORIGIN` | Exact HTTPS origin, such as `https://portal.example.com`, without a trailing slash |
| `SECRET_KEY` | A randomly generated Django secret, shared by all containers of this app and environment |
| `PORT` | Assigned listener port, such as `8009` |
| `WEB_CONCURRENCY` | Positive number of Gunicorn worker processes |
| `R2_ENDPOINT` | `https://ACCOUNT_ID.r2.cloudflarestorage.com` |
| `R2_BUCKET` | Private bucket assigned to this app and environment |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Credentials restricted to the assigned bucket |
| `APP_ENV` | `development` or `staging` for synthetic seeding |
| `FIXTURE_PASSWORD` | Runtime seed/check password, 12 to 72 bytes |

Generate `SECRET_KEY` with `python -c 'import secrets; print(secrets.token_urlsafe(64))'` and store
it directly in your secret store rather than pasting it into logs or reports. Browsers require HTTPS
for the Secure session cookie (direct private HTTP tests send the cookie explicitly), and every
mutation requires an `Origin` header matching `APP_ORIGIN`.

Compile assets, run migrations once, and start the web server:

```sh
python manage.py check
python manage.py makemigrations --check --dry-run
python manage.py collectstatic --noinput
bin/portal migrate
bin/portal web
```

In another terminal with the same environment, run `bin/portal jobs`. Open the HTTPS origin to
register, manage records, upload private files, and request reports, then click **Refresh data and
reports** to view completed output. The `/healthz` endpoint verifies a live database connection.

The image build runs `collectstatic` with a build-only key and no database credentials:

```sh
podman build --tag ghcr.io/example/django-portal:REVIEWED_COMMIT .
```

Replace `REVIEWED_COMMIT` with the full reviewed app commit. The image runs as UID 1000, defaults to
`bin/portal web`, and has no entrypoint so Stack migration and job commands can override the default
command. Publish the reviewed image and verify its registry digest before changing server settings.

## Prove isolated services

Use an empty PostgreSQL 17 database (owned by the app's database role) and a separate private test
bucket, with no production data or customer credentials. The test runner needs Python 3 with
psycopg 3, which the app virtual environment already includes.

Supply the settings above, including `APP_ENV=staging`, and pick two unused ports:

```sh
export TEST_WEB_PORTS=8071,8072
python tests/services.py
```

The runner applies migration 1, inserts title-only rows, and applies migration 2. It then seeds
twice, starts two web processes and two report workers, and verifies shared sessions, logout
revocation, ownership, CRUD, exact document bytes, interrupted jobs, and graceful web and job
shutdown. Synthetic rows stay in the database for restore inspection, and child logs are written
under `${TEST_LOG_DIR:-/tmp}` with no passwords or cookies.

You can optionally supply `TEST_PROMOTE_ARGV` as a JSON command array in an isolated environment
where you own every dependent service. That command must stop the old primary and promote a
synchronized standby without changing the host list so the runner can verify that the surviving web
process and existing session keep working (a restart alone doesn't prove primary selection).

## Synthetic staging data

Run `bin/portal seed-test-data` twice before starting workers. Seeding requires `APP_ENV=development`
or `APP_ENV=staging` plus a runtime `FIXTURE_PASSWORD`, and rerunning it preserves existing
passwords, records, documents, and jobs.

| Account | Record title | Description | Document | Exact UTF-8 bytes |
| --- | --- | --- | --- | --- |
| `barbara@example.com` | Barbara invoice | First synthetic record | `barbara-note.txt` | `Barbara synthetic document` plus LF |
| `michael@example.com` | Michael invoice | Second synthetic record | `michael-note.txt` | `Michael synthetic document` plus LF |

Each account starts with one record, one document, and one pending report; completed reports contain
`record_count=1` plus LF before later CRUD checks add rows. Django stores random-key signed sessions
in PostgreSQL and password hashes in its native account table, so logging out deletes the database
session across all app servers.

Uploads are private and capped at 8 MiB to bound memory and transfer time, with immutable object
keys and SHA-256 checksums stored in PostgreSQL. If a metadata write fails, an unreferenced object
can remain in R2 - reconcile saved keys before deleting anything, and never delete an object after
an uncertain database commit. This example omits password recovery, email verification, and abuse
controls; public deployments need login rate limits at ingress.

## Prepare an additional Stack app

Your coding agent edits the team's systems repository for this section. First inventory existing
apps, databases, buckets, ports, image tags, and host names, then reserve unused names and ports
(this example uses `django_portal` and ports 8009/8010) while keeping all existing entries intact.

Add under `vars.apps` in `mmx_project_settings.yml`:

```yaml
django_portal:
  image: ghcr.io/example/django-portal
  web_ports: [8009, 8010]
  health_url_path: /healthz
  migration_command: bin/portal migrate
  jobs_command: bin/portal jobs
  jobs_connect_directly_to_postgres: false
  asset_directory: /app/staticfiles
  database_name: django_portal
  env:
    APP_ORIGIN: https://portal.example.com
    R2_ENDPOINT: https://ACCOUNT_ID.r2.cloudflarestorage.com
  staging_env:
    APP_ORIGIN: https://staging.portal.example.com
  secrets_from_vault:
    SECRET_KEY:
      where_the_value_comes_from: generated_by_the_setup
    R2_ACCESS_KEY_ID:
      where_the_value_comes_from: generated_by_the_setup
    R2_SECRET_ACCESS_KEY:
      where_the_value_comes_from: generated_by_the_setup
  production_uploads_r2_bucket: example-django-portal-production
  production_uploads_r2_key_variables:
    access_key_id: R2_ACCESS_KEY_ID
    secret_access_key: R2_SECRET_ACCESS_KEY
  restore_drill_check_queries:
    - name: the_migrations_came_back
      sql: SELECT count(*) = 2 FROM django_migrations WHERE app = 'portal' AND name IN ('0001_initial', '0002_record_descriptions')
```

Create separate private staging and production buckets with scoped keys. Leave `R2_BUCKET` out of
`env`: the Stack populates it from `production_uploads_r2_bucket` (and from
`staging_uploads_r2_bucket` on `staging01`), and `every_server` rejects `R2_BUCKET` in `env` or
`staging_env`. Extend the upload-backup reader's bucket scope and enable upload backups when needed,
because database backups don't include uploaded object bytes.

`set-up-outside-services` creates the vault keys `django_portal_database_password` and
`django_portal_<VARIABLE>` for every entry in `secrets_from_vault` (plus `staging_` copies when
`staging01` is configured). Nobody adds them by hand; keep secret values out of Git.

Extend `database_passwords` in production's database role call in `playbooks/every_server.yml`:

```yaml
database_passwords:
  django_portal: "{{ .secrets.django_portal_database_password }}"
```

Extend staging's database role call:

```yaml
database_passwords:
  django_portal: "{{ .secrets.staging_django_portal_database_password }}"
```

Add these mappings to production's `app_secrets` for `app_server` and `jobs_server` role calls:

```yaml
django_portal_database_password: "{{ .secrets.django_portal_database_password }}"
django_portal_SECRET_KEY: "{{ .secrets.django_portal_SECRET_KEY }}"
django_portal_R2_ACCESS_KEY_ID: "{{ .secrets.django_portal_R2_ACCESS_KEY_ID }}"
django_portal_R2_SECRET_ACCESS_KEY: "{{ .secrets.django_portal_R2_SECRET_ACCESS_KEY }}"
```

For staging's `app_server` call, keep the same left-hand names and point each right-hand side at the
corresponding `staging_django_portal_` vault key. `env:` holds production's plain settings, while
`staging_env:` and `staging_uploads_r2_bucket` give `staging01` its own origin and bucket
(`every_server` refuses `staging01` without them). Extend the app's mappings in
`playbooks/end_connections_that_use_an_old_database_password.yml` following the existing app's
pattern so the database password and all three app secrets have rotation mappings.

In `inventories/servers.yml`, add `django_portal` entries to `deployed_image_tags.staging`,
`deployed_image_tags.production`, `public_host_names.staging`, and `public_host_names.production`
using the reviewed full commit tag and distinct HTTPS host names. Create proxied CNAME records
pointing to the existing tunnel IDs (the inventory renders locally managed tunnel ingress to Caddy
while keeping existing routes intact). The Stack's
[Add staging01](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/add_staging01.md)
procedure puts staging host names behind Cloudflare Access; also check that your cache rules cover
the new host names.

Run `mmx validate` in the systems repository and review the diff before applying `every_server`
through the normal procedure. Initial setup can start the new app in every configured environment,
so read MMX's output before moving on.

Follow `operating_procedures/deploy_and_roll_back_an_app_release.md` for later releases:

```sh
./server_management_scripts/run_mmx_on_util01 run deploy --var environment_name=staging
```

A deploy affects every configured release in that environment, so verify all app tags before running
a shared-environment deploy. Production deploys follow the operating procedure's approval step.

## Seed, switch, restore, and roll back

On staging only, run the tested image with staging's settings and secrets:

```sh
podman run --rm --network host \
  --env-file /etc/django_portal/django_portal_settings.env \
  --env-file /etc/django_portal/django_portal.env \
  --env APP_ENV=staging --env FIXTURE_PASSWORD \
  ghcr.io/example/django-portal:REVIEWED_COMMIT bin/portal seed-test-data
```

Run the seed twice, passing `FIXTURE_PASSWORD` through the protected process environment, and check
the fixture rows and completed reports before running further CRUD tests. From a host on the
application network, verify two app servers:

```sh
python3 tests/check_portal.py \
  --server-a http://app001:8009 --server-b http://app002:8009 \
  --origin https://portal.example.com
```

Repeat registration, editing, upload, download, reports, and logout in a real browser over HTTPS,
checking form labels, keyboard navigation, and stylesheet loading. Keep web and job processes
running during `switch_database_primary` in both directions, recording any failed requests, process
IDs, and time until a new write succeeds. Verify sessions, owned files, and jobs afterward without
replaying failed mutations, and repeat through transaction-mode PgBouncer if enabled.

Before any app data exists, the first restore drill only checks `the_migrations_came_back`. After
seeding, save a manifest of accounts, password hashes, session rows, records, object keys and
checksums, pending jobs, completed output, and migration versions. Compare restored rows against the
manifest, restore objects into an isolated bucket, and download every restored object to verify its
bytes. Record recovery time and distinguish database recovery from whole-system recovery.

Rolling back reuses the previous image while keeping the additive description migration. Afterward,
verify a title-only insert, existing records, previous-release asset delivery through the Stack's
mounted asset directory, and the actual running image on every app server.

## Set the database connection budget

Django holds one PostgreSQL connection per active Gunicorn thread (four threads per worker by
default). Set `WEB_THREADS=2` and `WEB_CONCURRENCY=1` to cap web connections at two; the single jobs
process uses one connection.

On four 8-CPU servers, the defaults allow 132 connections including jobs, and a rolling release can
temporarily raise that ceiling to 260 while old and new web containers overlap. On one app server
with a web cap of two and a jobs cap of one, steady-state use is at most three connections (five
during deploy overlap). Add other apps, migrations, and system connections before comparing against
PostgreSQL's capacity. These numbers are connection ceilings, not measured request throughput.

## Production admission check

A Stack deployment passed public health, fixture sign-in, record creation, and reading the saved
record on one app server (web allowance two, jobs allowance one), using direct multi-host PostgreSQL
URLs and real private R2 storage for both synthetic seed passes. This admission check doesn't by
itself prove database switchover, unresponsive-primary failover, replica reads, PgBouncer, browser
release overlap, or memory sizing.

## Replica aggregate and database disruptions

Run the administrative report command inside the app container with the Stack's environment file:

```sh
PYTHONPATH=. python scripts/replica_report.py
```

Django uses a named replica connection with `.using("replica")`, and psycopg/libpq picks the standby
from the unchanged multi-host URL. The command prints `connection_purpose`,
`database_server_address`, `is_replica`, and `record_count`: the `read` connection uses
`DATABASE_READ_URL`, while the `write` connection uses `DATABASE_URL` to report the primary's role
and count without modifying data. Stale aggregates can safely read from the replica, while account
sessions, job reservations, and read-after-write queries stay on the primary. Because the aggregate
spans all accounts, keep this command administrative and never expose it as an unauthenticated HTTP
endpoint.

For transaction-mode PgBouncer, remove statement and lock timeouts from connection
`OPTIONS["options"]`, apply them with `SET LOCAL` inside `transaction.atomic()`, and set
`DISABLE_SERVER_SIDE_CURSORS: True`. Migration `PGOPTIONS` still connects directly to Postgres.

In the shared two-server test on 2026-11-04 (authenticated writes and reads every second, plus
queued jobs every five seconds), planned switchovers to the standby and back recovered without
restarting either the web or jobs container. Dropping database traffic promoted the standby in 29.64
seconds, and ten of the eleven examples recovered automatically while the old primary remained
isolated (Laravel required a separate connection timeout fix). The failover keeper then rejoined the
returning server as a replica without a manual Postgres restart. Note that the Stack's runbook
covers permanent replacement rather than temporary isolation and return.

## Real R2 upload checks

The production check on 2026-11-04 uploaded a 4,097-byte binary file and an 8 MiB binary file to
real Cloudflare R2, and both authenticated downloads matched the original bytes and SHA-256 hashes.
The larger file hit this example's 8 MiB limit (set to bound buffered request memory), so this run
didn't test a 20 MiB upload.

The tested client was django-storages `S3Storage` with `boto3`/`botocore`. Keep the account-specific
`R2_ENDPOINT`, region `auto`, path-style addressing, `signature_version: s3v4`, and
`default_acl: None` in `portal/settings.py`. The pinned client passed with its default checksum
settings and needed no checksum override. Private downloads are proxied through the authenticated
`/documents/{id}` route rather than presigned URLs. These results apply to the pinned client and
settings, not every checksum algorithm or future SDK upgrades.

The completed live check passed replica reporting both directly and through PgBouncer, routing the
replica aggregate to the standby and the writer connection to the primary. Authenticated writes,
reads, and background jobs kept working through PgBouncer after switchovers in both directions with
zero container restarts, and all eleven examples recovered while the unresponsive primary remained
isolated. Recovery timings include proxy health checks and client queues rather than driver
reconnect time alone; the follow-up connection reading one day later remains pending.

## Browser release overlap and measured memory

After a real release, the already-open page saved a record without reloading and an independent
request read it back. Direct origin checks on old JS/CSS URLs also returned matching bytes and
content types. Because this fixture has a single page, test lazy-loaded client routes separately if
your app uses them.

The final production memory check on 2026-11-04 ran one Gunicorn web worker (two threads) and one
jobs process on the same Debian 13 x86-64 server with 1,553 records in the database. RSS is resident
process memory across master and worker processes combined:

| Process group | Warm idle RSS, MiB | Observed load peak RSS, MiB |
| --- | ---: | ---: |
| Web | 87.7 | 133.7 |
| Jobs | 62.7 | 62.7 |

The sampler read each process group every 100 ms for about 18 seconds after stopping the failover
workload and browser polling, running four read clients alongside one client queuing twelve reports
and uploading two files at the 8 MiB limit through transaction-mode PgBouncer with the connection
limits above.

For a conservative RAM planning model, budget 412.6 MiB per app (two peak web generations plus one
jobs generation, with 25% growth headroom). Reserving 1 GiB for shared services and keeping 10% of
server RAM free gives roughly 6 apps on 4 GiB or 33 on 16 GiB. These are RAM-only projections at
the tested worker and thread counts, not load-tested capacity limits - CPU, data growth, and
PostgreSQL/PgBouncer limits may cap you sooner. Because RSS can double-count shared pages, the
model errs on the conservative side. Don't substitute the Stack's CPU-count default for the explicit
worker count measured here.

For local laptop test data, run migrations against your local PostgreSQL database and bucket, then
run:

```sh
APP_ENV=development bin/portal seed-test-data
```

Passing `--accounts 200000` (`bin/portal seed-test-data --accounts 200000`) generates enough
invented rows to expose slow queries. The default is two accounts; larger counts add accounts and
owned records without extra documents or reports. Keep real production data on production servers,
and add any missing data shapes to the seed or tests instead.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack or Solo release and are outside core support.
