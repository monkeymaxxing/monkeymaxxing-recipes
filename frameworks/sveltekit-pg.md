---
id: sveltekit-pg
title: Run SvelteKit with PostgreSQL
category: frameworks
applies_to: [multi-server, one-server]
summary: Gets a SvelteKit app ready to deploy with adapter-node. The last release's frontend files stay available, so open pages keep working during a deploy.
author: monkeymaxxing
vetted_on: 2026-11-25
vetted_against:
  multi-server: v0.1.0
vetted_method: live-checkpoint
---

# Run SvelteKit with PostgreSQL

## Variances and guidance needs

SvelteKit 3.1.1 doesn't include accounts, sessions, migrations, a job queue, or a process manager,
so this example pairs `adapter-node` 6.0.1 with `pg`, PostgreSQL tables, `bcrypt`, the AWS S3 SDK,
and Node `cluster`. It requires Node 24; exact dependencies and the copied database helper ship with
the app.

Plain `pg` can't parse the Stack's multi-host `DATABASE_URL` or select a writable primary, so every
connection goes through the unchanged `lib/pg_with_multiple_database_servers.mjs` helper. The helper
selects a writable server when opening a connection (never per query) without changing the Stack URL
or database layout - never pass `DATABASE_URL` directly to `pg` or hardcode a single primary. Normal
HTTP reads stay on the primary so sessions and recent writes are always current; `DATABASE_READ_URL`
is used only by the explicit replica report command below.

Each cluster worker defaults to a pool of four connections, and `WEB_CONCURRENCY` controls the
worker count - budget connections across every app server, both overlapping releases during a
deploy, and separate jobs processes. The helper catches idle and held connection errors without
crashing the Node process, discards failed transaction connections, and lets later requests select
the current primary again. Failed HTTP mutations are never replayed automatically because a lost
reply can still follow a committed write, so inspect saved records before resubmitting. Queries have
a 5-second server deadline and an 8-second client deadline, pool checkout has an 8-second deadline,
and host TCP keepalive settings govern unresponsive network peers.

Ordered SQL migrations and their ledger commit together under a transaction advisory lock. Migration
2 adds `records.description` with an empty default so title-only inserts from the previous release
keep working. The report queue holds a `FOR UPDATE SKIP LOCKED` row lock until output and completion
commit, so a killed worker leaves its report pending with no external broker or dedicated session.

Node `cluster` manages the web workers: on `SIGTERM`, workers stop accepting new requests and drain
in-flight work for up to 25 seconds before forced exit, while job workers finish their current
transaction. Building with `npm run build` writes the Node server under `build/`, and the image
retains `build/client` (including fingerprinted frontend assets and the portal stylesheet). Set
`asset_directory: /app/build/client` so assets from the previous release remain available during a
deploy.

The Node launcher in `scripts/web.mjs` serves `/_app/immutable/` and `/assets/` ahead of the
compiled SvelteKit handler, using `lib/retained-assets.mjs` to read mounted files on each request
rather than relying on a build-time manifest. The retained-assets handler accepts `GET` and `HEAD`,
detects content types (copy the complete example including the locked `mime-types` dependency), and
rejects dot segments, hidden paths, and escaping symlinks. Content-hashed JS and CSS files are cached for a year
because their bytes never change at a given URL, while pages and API responses send
`Cache-Control: no-store`. In a live release that changed asset names, direct origin checks
(bypassing Cloudflare) confirmed all 36 old asset URLs - including compressed variants - returned
exact bytes and content types.

Sessions use random cookie tokens stored as SHA-256 hashes in PostgreSQL, so no signing secret is
needed. Secure cookies require public HTTPS, and every mutation requires an `Origin` header matching
`APP_ORIGIN`. Password recovery, email verification, and public abuse controls aren't included in
this example.

The [test record](sveltekit-pg/testing.md) separates what was measured in isolated checks from what
still needs live Stack proof.

## Copy and build

Copy [the app directory](sveltekit-pg/) into your app repository and run these commands from the
copied app directory on a Linux build host with Node 24:

```sh
export npm_config_cache="${TMPDIR:-/tmp}/sveltekit-portal-npm"
npm ci --no-audit --no-fund
npm run check
npm run build
npm ls pg
npm ls pg-native
```

`npm ls pg` must show one copy of `pg` 8, and `npm ls pg-native` should show an empty tree and exit
with status 1 (expected when the package isn't installed). Do not install `pg-native` or another
database driver.

Store credentials in your secret store or a protected process environment - never commit secret
values or place shared credentials in the copied repository.

| Variable | Required value |
| --- | --- |
| `DATABASE_URL` | `postgresql://sveltekit_portal:PASSWORD@db01:5432,db02:5432/sveltekit_portal?target_session_attrs=read-write&connect_timeout=3` |
| `APP_ORIGIN` | Exact HTTPS origin, such as `https://portal.example.com`, without a trailing slash |
| `PORT` | Assigned listener port, such as `8017` |
| `WEB_CONCURRENCY` | Positive number of Node cluster worker processes |
| `R2_ENDPOINT` | `https://ACCOUNT_ID.r2.cloudflarestorage.com` |
| `R2_BUCKET` | Private bucket assigned to this app and environment |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Credentials restricted to the assigned bucket |
| `APP_ENV` | `development` or `staging` for synthetic seeding |
| `FIXTURE_PASSWORD` | Runtime seed/check password, 12 to 72 bytes |

Browsers require HTTPS for the Secure session cookie (direct private HTTP tests send the cookie
explicitly), and every mutation requires an `Origin` header matching `APP_ORIGIN`.

Run migrations once, then start the web server:

```sh
bin/portal migrate
bin/portal web
```

In another terminal with the same environment, run `bin/portal jobs`. Open the HTTPS origin to
register, manage records, upload private files, and request reports, then click **Refresh data and
reports** to view completed output. The `/healthz` endpoint verifies a live database connection.

Build the image without database credentials:

```sh
podman build --tag ghcr.io/example/sveltekit-portal:REVIEWED_COMMIT .
```

Replace `REVIEWED_COMMIT` with the full reviewed app commit. The image runs as UID 1000, defaults to
`bin/portal web`, and has no entrypoint so Stack migration and job commands can override the default
command. Publish the reviewed image and verify its registry digest before changing server settings.

## Prove isolated services

Use an empty PostgreSQL 17 database (owned by the app's database role) and a separate private test
bucket, with no production data or customer credentials. The test runner needs Python 3 with
psycopg 3 (on Debian, install `python3-venv` first); set up a separate test virtual environment
while Node runs the app processes themselves:

```sh
python3 -m venv "${TMPDIR:-/tmp}/sveltekit-tests-venv"
. "${TMPDIR:-/tmp}/sveltekit-tests-venv/bin/activate"
export PIP_CACHE_DIR="${TMPDIR:-/tmp}/sveltekit-tests-pip"
python -m pip install 'psycopg[binary]==3.3.7'
```
Supply the settings above, including `APP_ENV=staging`, and pick two unused ports:

```sh
export TEST_WEB_PORTS=8073,8074
python tests/services.py
```

The runner applies migration 1, inserts title-only rows, and runs concurrent migration commands for
migration 2. It then seeds twice, starts two web processes and two report workers, and verifies
shared sessions, logout revocation, ownership, CRUD, exact document bytes, interrupted jobs, and
graceful web and job shutdown. Synthetic rows stay in the database for restore inspection, and child
logs are written under `${TEST_LOG_DIR:-/tmp}` with no passwords or cookies.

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
`record_count=1` plus LF before later CRUD checks add rows. Sessions store hashed random tokens in
PostgreSQL, accounts store bcrypt password hashes, and logging out deletes the database session
across all app servers.

Uploads are private and capped at 8 MiB to bound memory and transfer time. URL-encoded forms are
capped at 64 KiB, multipart requests allow one file plus 64 KiB of envelope overhead, and passwords
accept 12 to 72 UTF-8 bytes (bcrypt's 72-byte limit). PostgreSQL stores immutable object keys and
SHA-256 checksums. If a metadata write fails, an unreferenced object can remain in R2 - reconcile
saved keys before deleting anything, and never delete an object after an uncertain database commit.
This example omits password recovery, email verification, and abuse controls; public deployments need
login rate limits at ingress.

## Prepare an additional Stack app

Your coding agent edits the team's systems repository for this section. First inventory existing
apps, databases, buckets, ports, image tags, and host names, then reserve unused names and ports
(this example uses `sveltekit_portal` and ports 8017/8018) while keeping all existing entries
intact.

Add under `vars.apps` in `mmx_project_settings.yml`:

```yaml
sveltekit_portal:
  image: ghcr.io/example/sveltekit-portal
  web_ports: [8017, 8018]
  health_url_path: /healthz
  migration_command: bin/portal migrate
  jobs_command: bin/portal jobs
  jobs_connect_directly_to_postgres: false
  asset_directory: /app/build/client
  database_name: sveltekit_portal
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
  production_uploads_r2_bucket: example-sveltekit-portal-production
  production_uploads_r2_key_variables:
    access_key_id: R2_ACCESS_KEY_ID
    secret_access_key: R2_SECRET_ACCESS_KEY
  restore_drill_check_queries:
    - name: the_migrations_came_back
      sql: SELECT count(*) = 2 FROM schema_migrations WHERE version IN ('0001_portal.sql', '0002_record_descriptions.sql')
```

Create separate private staging and production buckets with scoped keys. Leave `R2_BUCKET` out of
`env`: the Stack populates it from `production_uploads_r2_bucket` (and from
`staging_uploads_r2_bucket` on `staging01`), and `every_server` rejects `R2_BUCKET` in `env` or
`staging_env`. Extend the upload-backup reader's bucket scope and enable upload backups when needed,
because database backups don't include uploaded object bytes.

`set-up-outside-services` creates the vault keys `sveltekit_portal_database_password` and
`sveltekit_portal_<VARIABLE>` for every entry in `secrets_from_vault` (plus `staging_` copies when
`staging01` is configured). Nobody adds them by hand; keep secret values out of Git.

Extend `database_passwords` in production's database role call in `playbooks/every_server.yml`:

```yaml
database_passwords:
  sveltekit_portal: "{{ .secrets.sveltekit_portal_database_password }}"
```

Extend staging's database role call:

```yaml
database_passwords:
  sveltekit_portal: "{{ .secrets.staging_sveltekit_portal_database_password }}"
```

Add these mappings to production's `app_secrets` for `app_server` and `jobs_server` role calls:

```yaml
sveltekit_portal_database_password: "{{ .secrets.sveltekit_portal_database_password }}"
sveltekit_portal_R2_ACCESS_KEY_ID: "{{ .secrets.sveltekit_portal_R2_ACCESS_KEY_ID }}"
sveltekit_portal_R2_SECRET_ACCESS_KEY: "{{ .secrets.sveltekit_portal_R2_SECRET_ACCESS_KEY }}"
```

For staging's `app_server` call, keep the same left-hand names and point each right-hand side at the
corresponding `staging_sveltekit_portal_` vault key. `env:` holds production's plain settings, while
`staging_env:` and `staging_uploads_r2_bucket` give `staging01` its own origin and bucket
(`every_server` refuses `staging01` without them). Extend the app's mappings in
`playbooks/end_connections_that_use_an_old_database_password.yml` following the existing app's
pattern so the database password and both app secrets have rotation mappings.

In `inventories/servers.yml`, add `sveltekit_portal` entries to `deployed_image_tags.staging`,
`deployed_image_tags.production`, `public_host_names.staging`, and `public_host_names.production`
using the reviewed full commit tag and distinct HTTPS host names. Create proxied CNAME records
pointing to the existing tunnel IDs (the inventory renders locally managed tunnel ingress to Caddy
while keeping existing routes intact). The Stack's
[Add staging01](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/add_staging01.md)
procedure puts staging host names behind Cloudflare Access; also check that your cache rules cover
the new host names.

Run `mmx validate` in the systems repository and review the diff before applying `every_server`
through the normal procedure. Initial setup can start the new app in every configured environment,
so read MMX's output before moving on.

Follow `operating_guides/deploy_and_roll_back_an_app_release.md` for later releases:

```sh
./server_management_scripts/run_mmx_on_util01 run deploy --var environment_name=staging
```

A deploy affects every configured release in that environment, so verify all app tags before running
a shared-environment deploy. Production deploys follow the operating guide's approval step.

## Seed, switch, restore, and roll back

On staging only, run the tested image with staging's settings and secrets:

```sh
podman run --rm --network host \
  --env-file /etc/sveltekit_portal/sveltekit_portal_settings.env \
  --env-file /etc/sveltekit_portal/sveltekit_portal.env \
  --env APP_ENV=staging --env FIXTURE_PASSWORD \
  ghcr.io/example/sveltekit-portal:REVIEWED_COMMIT bin/portal seed-test-data
```

Run the seed twice, passing `FIXTURE_PASSWORD` through the protected process environment, and check
the fixture rows and completed reports before running further CRUD tests. From a host on the
application network, verify two app servers:

```sh
python3 tests/check_portal.py \
  --server-a http://app001:8017 --server-b http://app002:8017 \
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

## Move from Vercel or Netlify

Swap the hosting-specific adapter for `@sveltejs/adapter-node`, keeping server routes and hooks in
the Node build. In SvelteKit 3, configuration lives in `vite.config.js` and the `ORIGIN` env var was
removed, so this custom Node launcher sets canonical host and protocol headers from runtime
`APP_ORIGIN` before invoking the generated adapter handler (preventing client headers from spoofing
the origin). The launcher also enforces the upload body limit and listener host, and drains HTTP on
`SIGTERM` before closing the database pool. Keep secrets in runtime server variables and never
bundle them into public environment variables.

Before migrating, inventory provider functions, Edge bindings, scheduled tasks, image transforms,
and storage. Move provider functions into Node server routes, move recurring work to your scheduler,
and move long-running reports into the PostgreSQL jobs command (static output can't run private
server routes). Provider auth, object storage, and databases need their own migration plans -
exporting the frontend alone doesn't bring user accounts or uploaded files with it.

This fixture exercises standard route handlers and a single Svelte page. If your app uses remote
functions, form actions, streaming, or image services, test those separately along with exact public
origins, proxy settings, Secure cookies, and cross-release frontend assets. See the
[adapter-node documentation](https://svelte.dev/docs/kit/adapter-node) when adapting an existing
app.

## Set the database connection budget

`DATABASE_POOL_MAX_CONNECTIONS` caps the pool size per process (defaulting to 4). Set
`DATABASE_POOL_MAX_CONNECTIONS: "2"` under `env` and `database_connections_per_worker_process: 2` in
the Stack app entry as shown above (for standalone runs, pass it via the process environment).
Because the Stack gives web, jobs, and migration containers the same `env`, the jobs container also
allows two connections. Set `WEB_CONCURRENCY=1` to run a single web worker; every additional process
creates its own pool.

On four 8-CPU servers, the defaults allow 144 connections including jobs, rising to 272 during a
rolling deploy while old and new web containers overlap. On one app server with a web cap of two and
a jobs cap of two, steady-state use is at most four connections (six during deploy overlap). Add
other apps, migrations, and system connections before comparing against PostgreSQL's capacity. These
numbers are connection ceilings, not measured request throughput.

## Production admission check

A Stack deployment passed public health, fixture sign-in, record creation, and reading the saved
record on one app server (web allowance two, jobs allowance one), using direct multi-host PostgreSQL
URLs and real private R2 storage for both synthetic seed passes. This admission check doesn't by
itself prove database switchover, unresponsive-primary failover, replica reads, PgBouncer, browser
release overlap, or memory sizing.

## Replica aggregate and database disruptions

Run the administrative report command inside the app container with the Stack's environment file:

```sh
node scripts/replica_report.mjs
```

The Stack's multi-host helper handles `prefer-standby` routing (plain `node-postgres` doesn't
implement multi-host routing). The command prints `connection_purpose`, `database_server_address`,
`is_replica`, and `record_count`: `read` uses `DATABASE_READ_URL`, while `write` uses `DATABASE_URL`
to report the primary's role and count without modifying data. Stale aggregates can use the replica,
while account sessions, job reservations, and read-after-write queries stay on the primary. Because
the aggregate spans all accounts, keep this command administrative and never expose it as an
unauthenticated HTTP endpoint.

For transaction-mode PgBouncer, drop `statement_timeout` and `idle_in_transaction_session_timeout`
from `node-postgres` startup settings, apply statement and lock timeouts with `SET LOCAL` after
`BEGIN`, and keep `query_timeout` to bound the client request.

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

The tested client was `@aws-sdk/client-s3` 3.1161.0. Keep the account-specific `R2_ENDPOINT`, region
`auto`, and path-style addressing in `lib/storage.mjs`. The pinned client passed with its default
checksum settings and needed no override. Private downloads are proxied through the authenticated
`/documents/{id}` route rather than presigned URLs. These results apply to the pinned client and
settings, not every checksum algorithm or future SDK upgrades.

The completed live check passed replica reporting both directly and through PgBouncer, routing the
replica aggregate to the standby and the writer connection to the primary. Authenticated writes,
reads, and background jobs kept working through PgBouncer after switchovers in both directions with
zero container restarts, and all eleven examples recovered while the unresponsive primary remained
isolated. Recovery timings include proxy health checks and client queues rather than driver
reconnect time alone; the follow-up connection reading one day later remains pending.

## Browser release overlap and measured memory

The updated example passed two live releases on 2026-11-04 in which the second release changed asset
names. All 36 old asset URLs returned HTTP 200 with exact bytes and content types from the new
origin, and the already-open signed-in page saved a record without reloading while an independent
authenticated request read it back. Because this fixture has a single page, test lazy-loaded client
routes separately if your app uses them.

The final production memory check on 2026-11-04 ran one web worker and one jobs process on the same
Debian 13 x86-64 server with 1,546 records in the database. RSS is resident process memory across
master and worker processes combined:

| Process group | Warm idle RSS, MiB | Observed load peak RSS, MiB |
| --- | ---: | ---: |
| Web | 144.4 | 219.5 |
| Jobs | 86.6 | 86.6 |

The sampler read each process group every 100 ms for about 18 seconds after stopping the failover
workload and browser polling, running four read clients alongside one client queuing twelve reports
and uploading two files at the 8 MiB limit through transaction-mode PgBouncer with the connection
limits above.

For a conservative RAM planning model, budget 657.0 MiB per app (two peak web generations plus one
jobs generation, with 25% growth headroom). Reserving 1 GiB for shared services and keeping 10% of
server RAM free gives roughly 4 apps on 4 GiB or 20 on 16 GiB. These are RAM-only projections at the
tested worker and thread counts, not load-tested capacity limits - CPU, data growth, and
PostgreSQL/PgBouncer limits may cap you sooner. Because RSS can double-count shared pages, the model
errs on the conservative side. Don't substitute the Stack's CPU-count default for the explicit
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
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
