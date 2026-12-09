---
id: nuxt-pg
title: Run Nuxt with PostgreSQL
category: frameworks
applies_to: [multi-server, one-server]
summary: Gets a Nuxt app ready to deploy on the Nitro Node server. The last release's frontend files stay available, so open pages keep working during a deploy.
author: monkeymaxxing
vetted_on: 2026-11-25
vetted_against:
  multi-server: v0.1.0
vetted_method: live-checkpoint
---

# Run Nuxt with PostgreSQL

## Variances and guidance needs

This portal runs Nuxt 4.6.4 on Nitro 2.13.6's `node-server` preset with Node
24, adding PostgreSQL accounts, sessions, migrations, and report jobs on top of
`pg`, `bcrypt`, the AWS S3 SDK, and Node `cluster`. The example ships with
exact pinned dependencies and a copy of the Stack's database helper.

Plain `pg` doesn't parse the Stack's multi-host `DATABASE_URL` or locate the
writable primary, so every connection goes through the unchanged
`lib/pg_with_multiple_database_servers.mjs` helper. It picks the right server
when opening a connection (never per query), and you should never pass
`DATABASE_URL` directly to `pg` or hardcode a primary host. HTTP reads stay on
the primary so sessions and recent writes are visible immediately, while
`DATABASE_READ_URL` is used only by the explicit replica report command below.
No Stack URL or database architecture changes are needed.

Each cluster worker defaults to a pool of four connections, with
`WEB_CONCURRENCY` setting the worker count. Budget connections across every app
server, both overlapping releases during a deploy, and separate job processes.
The helper catches idle and held connection errors without crashing Node: failed
transactions drop their connection, and later requests reconnect to the current
primary. The app never auto-retries failed HTTP mutations because a commit can
succeed even if the response is lost - inspect saved records before
resubmitting. Queries enforce a five-second server deadline and an eight-second
client deadline (with an eight-second pool checkout deadline), while host TCP
keepalives govern silent network drops.

Ordered SQL migrations and their ledger commit together under a transaction
advisory lock. Migration 2 adds `records.description` with an empty default so
older title-only inserts keep working during rollbacks. The report queue holds a
`FOR UPDATE SKIP LOCKED` row lock until output is written and marked complete,
so a killed transaction leaves its report pending with no external broker or
dedicated session needed.

Node `cluster` manages the web workers. On `SIGTERM`, workers stop accepting
new requests and drain in-flight work for up to 25 seconds before forced exit,
while job workers finish their current transaction. Running `npm run build`
writes standalone Nitro output to `.output/server`, and the image keeps
`.output/public` (including fingerprinted frontend assets and the portal
stylesheet). Keep `asset_directory: /app/.output/public` so the Stack retains
the previous release's files across deploys. The Nitro request plugin in
`server/plugins/retained-assets.ts` serves `/_nuxt/` and `/assets/` ahead of
Nitro's compiled asset handler, using `lib/retained-assets.mjs` to read mounted
files directly on each request instead of checking a build-time manifest. The
retained-assets handler accepts `GET` and `HEAD`, detects content types (keep
the locked
`mime-types` dependency when copying the example), and blocks dot segments,
hidden paths, and escaping symlinks. Content-hashed JavaScript and CSS files are
cached for a year because their bytes never change for a given filename, pages
and API responses are never cached, and the mutable `/_nuxt/builds/latest.json`
pointer keeps Nitro's one-second cache policy. In a live release that changed
asset names, direct origin checks (bypassing Cloudflare) confirmed all 7 old
asset URLs still returned exact bytes and content types; mutable build metadata
like `/_nuxt/builds/latest.json` sits outside that content-hashed comparison.

Sessions store SHA-256 hashes of random cookie tokens in PostgreSQL, so no
signing secret is needed. Every mutation requires an `Origin` header matching
the configured origin, `Secure` cookies require public HTTPS, and the API and
home page both return `Cache-Control: no-store`. Password recovery, email
verification, and public abuse controls are left out of this example.

See the [test record](nuxt-pg/testing.md) for what passed in isolated tests
versus what still needs verification on a live Stack.

## Copy and build

Copy [the app directory](nuxt-pg/) into your app repository, then run these
commands from the copied app directory using Node 24 on a Linux build host:

```sh
export npm_config_cache="${TMPDIR:-/tmp}/nuxt-portal-npm"
npm ci --no-audit --no-fund
npm run check
npm run build
npm ls pg
npm ls pg-native
```

`npm ls pg` must show a single copy of `pg` 8, and `npm ls pg-native` must show
an empty tree (exiting with status 1 when absent, which is expected). Don't
install `pg-native` or another database driver.

Keep credentials in your secret store or protected process environment, and
never commit secrets or shared credentials into the copied repository.

| Variable | Required value |
| --- | --- |
| `DATABASE_URL` | `postgresql://nuxt_portal:PASSWORD@db01:5432,db02:5432/nuxt_portal?target_session_attrs=read-write&connect_timeout=3` |
| `APP_ORIGIN` | Exact HTTPS origin, such as `https://portal.example.com`, without a trailing slash |
| `PORT` | Assigned listener port, such as `8019` |
| `WEB_CONCURRENCY` | Positive number of Node cluster worker processes |
| `R2_ENDPOINT` | `https://ACCOUNT_ID.r2.cloudflarestorage.com` |
| `R2_BUCKET` | Private bucket assigned to this app and environment |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Credentials restricted to the assigned bucket |
| `APP_ENV` | `development` or `staging` for synthetic seeding |
| `FIXTURE_PASSWORD` | Runtime seed and check password, 12 to 72 bytes |

Browsers require HTTPS to store the `Secure` session cookie (direct private
HTTP tests send the cookie explicitly), and all mutations require an `Origin`
header matching `APP_ORIGIN`.

Run migrations once, then start the web server:

```sh
bin/portal migrate
bin/portal web
```

In a separate terminal with the same environment, run `bin/portal jobs`. Open
the HTTPS origin to register, manage records, upload private files, and request
reports, then click **Refresh data and reports** to view completed output. The
`/healthz` endpoint verifies a live database connection.

Build the container image without database credentials:

```sh
podman build --tag ghcr.io/example/nuxt-portal:REVIEWED_COMMIT .
```

Replace `REVIEWED_COMMIT` with the full reviewed commit SHA. The image runs as
UID 1000 and defaults to `bin/portal web`, with no entrypoint blocking command
overrides, so Stack migration and job commands replace it directly. Push the
reviewed image and verify its registry digest before changing any server
settings.

## Prove isolated services

Start with an empty PostgreSQL 17 database (owned by the app's database role)
and a separate private test bucket. The test runner needs Python 3 with
`psycopg` 3 (on Debian, install `python3-venv` first), while Node runs the app
processes themselves. Set up a dedicated test virtual environment:

```sh
python3 -m venv "${TMPDIR:-/tmp}/nuxt-tests-venv"
. "${TMPDIR:-/tmp}/nuxt-tests-venv/bin/activate"
export PIP_CACHE_DIR="${TMPDIR:-/tmp}/nuxt-tests-pip"
python -m pip install 'psycopg[binary]==3.3.7'
```
Never point this test at production data or customer credentials. Export the
settings above (including `APP_ENV=staging`) and pick two unused ports:

```sh
export TEST_WEB_PORTS=8073,8074
python tests/services.py
```

The runner applies migration 1, inserts title-only rows, and runs concurrent
migration commands for migration 2. It then seeds twice, starts two web
processes and two report workers, and checks shared sessions, logout
revocation, record ownership, CRUD, exact document bytes, interrupted jobs, and
graceful shutdown. Synthetic rows stay in place for restore inspection, and
child logs go to `${TEST_LOG_DIR:-/tmp}` without passwords or cookies.

To test primary promotion as well, set `TEST_PROMOTE_ARGV` to a JSON command
array - only in an isolated environment where you own every dependent service.
That command must stop the old primary and promote an existing synchronized
standby while keeping the host list unchanged; the runner then verifies that
the surviving web process and existing session keep working. A plain restart
doesn't prove primary selection.

## Synthetic staging data

Run `bin/portal seed-test-data` twice before starting workers, with
`APP_ENV=development` or `APP_ENV=staging` and `FIXTURE_PASSWORD` in the
environment. Reruns preserve existing passwords, records, documents, and jobs.

| Account | Record title | Description | Document | Exact UTF-8 bytes |
| --- | --- | --- | --- | --- |
| `barbara@example.com` | Barbara invoice | First synthetic record | `barbara-note.txt` | `Barbara synthetic document` plus LF |
| `michael@example.com` | Michael invoice | Second synthetic record | `michael-note.txt` | `Michael synthetic document` plus LF |

Each account starts with one record, one document, and one pending report that
produces `record_count=1` followed by LF before later CRUD checks add more
records. Sessions store hashed random tokens in PostgreSQL, accounts store
bcrypt password hashes, and logging out deletes the database session across all
app servers.

To bound memory and parsing work, private uploads are capped at 8 MiB,
URL-encoded forms at 64 KiB, and multipart requests at one file plus 64 KiB of
envelope overhead. Passwords accept 12 to 72 UTF-8 bytes because bcrypt uses at
most 72 bytes. The database stores immutable object keys and SHA-256 checksums:
if a metadata write fails, it can leave an unreferenced object behind, so
reconcile saved keys before deleting anything and never delete an object after
an uncertain commit. Because this example omits password recovery, email
verification, and abuse controls, add ingress login rate limits before exposing
it publicly.

## Prepare an additional Stack app

The coding agent makes these edits in your team's systems repository. Start by
listing existing apps, databases, buckets, ports, image tags, and host names,
then reserve unused names and ports (this example uses `nuxt_portal` and ports
8019/8020) while leaving every existing app entry and tag untouched.

Add this entry under `vars.apps` in `mmx_project_settings.yml`:

```yaml
nuxt_portal:
  image: ghcr.io/example/nuxt-portal
  web_ports: [8019, 8020]
  health_url_path: /healthz
  migration_command: bin/portal migrate
  jobs_command: bin/portal jobs
  jobs_connect_directly_to_postgres: false
  asset_directory: /app/.output/public
  database_name: nuxt_portal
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
  production_uploads_r2_bucket: example-nuxt-portal-production
  production_uploads_r2_key_variables:
    access_key_id: R2_ACCESS_KEY_ID
    secret_access_key: R2_SECRET_ACCESS_KEY
  restore_drill_check_queries:
    - name: the_migrations_came_back
      sql: SELECT count(*) = 2 FROM schema_migrations WHERE version IN ('0001_portal.sql', '0002_record_descriptions.sql')
```

Create separate private staging and production buckets with scoped keys. Leave
`R2_BUCKET` out of `env`: the Stack populates it from
`production_uploads_r2_bucket` (or `staging_uploads_r2_bucket` on `staging01`),
and `every_server` rejects `R2_BUCKET` in `env` or `staging_env`. Expand the
upload-backup reader's bucket scope and enable uploads backups where needed,
since database backups don't include uploaded object bytes.

Running `set-up-outside-services` creates the vault keys
`nuxt_portal_database_password` and `nuxt_portal_<VARIABLE>` for every name in
`secrets_from_vault` (plus `staging_` copies when `staging01` exists), so
nobody adds them by hand. Keep secret values out of Git.

Add the database password to production's database role call in `playbooks/every_server.yml`:

```yaml
database_passwords:
  nuxt_portal: "{{ .secrets.nuxt_portal_database_password }}"
```

Extend staging's database role call:

```yaml
database_passwords:
  nuxt_portal: "{{ .secrets.staging_nuxt_portal_database_password }}"
```

Add these mappings to production's `app_secrets` for `app_server` and `jobs_server` role calls:

```yaml
nuxt_portal_database_password: "{{ .secrets.nuxt_portal_database_password }}"
nuxt_portal_R2_ACCESS_KEY_ID: "{{ .secrets.nuxt_portal_R2_ACCESS_KEY_ID }}"
nuxt_portal_R2_SECRET_ACCESS_KEY: "{{ .secrets.nuxt_portal_R2_SECRET_ACCESS_KEY }}"
```

For staging's `app_server` call, keep the same left-hand names above and point
each right-hand side to the matching `staging_nuxt_portal_` vault key. `env:`
holds production's plain settings; with `staging01`, `staging_env:` gives
staging its own origin (as above) and `staging_uploads_r2_bucket` gives it its
own bucket (`every_server` rejects `staging01` without both). Also add the app's
rotation mappings to `playbooks/end_connections_that_use_an_old_database_password.yml`
following the existing app's pattern, covering both the database password and
app secrets.

In `inventories/servers.yml`, add a `nuxt_portal` entry to
`deployed_image_tags.staging`, `deployed_image_tags.production`,
`public_host_names.staging`, and `public_host_names.production`, using the
reviewed full commit tag and distinct HTTPS host names. Create proxied CNAME
records pointing to the existing tunnel IDs (the inventory renders locally
managed tunnel ingress to Caddy while keeping existing routes intact). Follow
the Stack's [Add staging01](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/add_staging01.md)
procedure to put staging host names behind Cloudflare Access, and confirm your
cache rules cover the new host names.

Run `mmx validate` in the systems repository and review the diff before
applying `every_server` through the existing procedure. Because the initial run
can start the new app in every configured environment, check MMX's output before
moving on.

Follow `operating_guides/deploy_and_roll_back_an_app_release.md` for later releases:

```sh
./server_management_scripts/run_mmx_on_util01 run deploy --var environment_name=staging
```

Because a deploy rolls out every configured release in that environment, check
every app's requested tag first. Production deploys follow the approval step in
the operating guide.

## Seed, switch, restore, and roll back

On staging only, run the seed inside the tested image with staging's settings
and secrets:

```sh
podman run --rm --network host \
  --env-file /etc/nuxt_portal/nuxt_portal_settings.env \
  --env-file /etc/nuxt_portal/nuxt_portal.env \
  --env APP_ENV=staging --env FIXTURE_PASSWORD \
  ghcr.io/example/nuxt-portal:REVIEWED_COMMIT bin/portal seed-test-data
```

Run the seed twice with `FIXTURE_PASSWORD` supplied through the protected
process environment, and check the fixture values and completed reports before
running CRUD tests. Then verify shared sessions across two app servers from a
host on the application network:

```sh
python3 tests/check_portal.py \
  --server-a http://app001:8019 --server-b http://app002:8019 \
  --origin https://portal.example.com
```

Walk through registration, editing, file upload and download, reports, and
logout in a browser over HTTPS, checking field labels, keyboard navigation, and
stylesheet delivery. Leave web and job processes running during
`switch_database_primary` in both directions: record failed requests, process
IDs, and how long it takes until a new write succeeds, then verify sessions,
owned files, and jobs afterward without blindly replaying failed mutations.
Repeat these checks through transaction-mode PgBouncer when enabled.

Before any app data exists, the first restore drill checks only
`the_migrations_came_back`. After seeding, save a manifest of accounts,
password hashes, session rows, records, object keys and checksums, pending jobs,
completed output, and migration versions, then compare restored rows against it.
Restore uploaded objects into an isolated bucket, download every file, and
compare bytes. Record recovery times, keeping database recovery separate from
whole-system recovery.

Rolling back reuses the previous image while keeping the additive description
migration in place. Verify title-only inserts, existing records, and
previous-release asset delivery through the Stack's mounted asset directory,
and confirm the actual running image on every app server.

## Move from Vercel or Netlify

Set `nitro.preset` to `node-server` and run `nuxt build` (not static
generation) so `.output/` keeps server routes and Vue rendering. The launcher
maps `WEB_CONCURRENCY` to Node cluster workers around the standard Node preset
and sets `NITRO_PORT` from `PORT` so no provider alias overrides the Stack port.
Nitro drains HTTP connections and closes the database pool via the plugin's
`close` hook. Keep the PostgreSQL and S3 CLI dependencies, migrations, and
process scripts beside `.output/` in the container image, since Nitro's
standalone output alone doesn't include separate migration and job commands.

Before migrating, inventory every provider function, Edge binding, schedule,
image service, auth provider, storage bucket, and database. Move hosted
functions into Node server routes, run long-running work in the database job
worker, replace hosted schedules with an explicit scheduler, and migrate auth
and storage separately. Reconfigure any image service to run on Node with
durable storage before cutting ties with the provider. Never store user uploads
or cross-server sessions in local Nitro storage or process memory - an exported
frontend alone doesn't bring user accounts or uploaded files with it.

This fixture renders one Vue page and serves dynamic `no-store` H3 routes. If
your app uses route-rule caching, ISR, prerendering, server islands, or
provider image optimization, verify those separately: keep private responses out
of shared caches, and test SSR cookies and previous-release asset delivery
across two servers. See [Nuxt deployment](https://nuxt.com/docs/4.x/getting-started/deployment)
and [Nitro Node deployment](https://nitro.build/deploy/runtimes/node) for
framework details.

## Set the database connection budget

`DATABASE_POOL_MAX_CONNECTIONS` caps the pool size per process (default 4). In
the Stack app entry above, set `DATABASE_POOL_MAX_CONNECTIONS: "2"` under `env`
and `database_connections_per_worker_process: 2`. Because the Stack passes the
same `env` to web, jobs, and migration containers, the job container also uses a
two-connection cap. For standalone runs, pass the variable through the process
environment, and set `WEB_CONCURRENCY=1` to run a single web worker (each extra
process opens another pool).

On four eight-CPU servers, the default concurrency and pool settings allow up to
144 connections including jobs, and a rolling deploy can push that to 272 while
old and new web processes overlap. On a single app server with a web cap of two
and a jobs cap of two, steady-state usage stays at four connections at most,
rising to six during a rolling release overlap. Add your other apps, migrations,
and system connections before comparing against PostgreSQL's connection limit.
Remember that these numbers are connection allowances, not measured request
throughput.

## Production admission check

A Stack deployment passed public health, fixture sign-in, record creation, and
reading the saved record on one app server, with a web allowance of two
PostgreSQL connections and a jobs allowance of one. Both web and jobs used
direct multi-host PostgreSQL URLs, and both synthetic seed passes succeeded
against real private R2 storage. This admission check doesn't cover database
switchover, silent-primary loss, replica reads, PgBouncer, browser release
overlap, or memory sizing.

## Replica aggregate and database disruptions

Run the administrative report inside the app container using the Stack's
environment file:

```sh
node scripts/replica_report.mjs
```

The multi-host helper implements `prefer-standby`, which `node-postgres` doesn't
support on its own. The command prints `connection_purpose`,
`database_server_address`, `is_replica`, and `record_count`: the `read`
connection uses `DATABASE_READ_URL`, while the `write` connection uses
`DATABASE_URL` to report the primary's role and count without modifying data.
Stale aggregate reports can safely hit the replica, whereas account sessions,
job reservations, and reads right after a write stay on the primary. Because the
aggregate spans all accounts, treat this as an administrative command and never
expose it as an unauthenticated HTTP endpoint.

Drop `statement_timeout` and `idle_in_transaction_session_timeout` from
`node-postgres` startup options (PgBouncer rejects them at login). Set statement
and lock timeouts with `SET LOCAL` after `BEGIN`, and keep `query_timeout` to
bound each client request.

In the shared two-server disruption test on 2026-11-04 (authenticated reads and
writes every second, plus queued jobs every five seconds), planned switches to
the second server and back recovered without restarting either the web or job
container. A simulated silent database traffic drop promoted the standby in
29.64 seconds. In the initial silent-loss run across eleven framework examples,
ten recovered automatically while the old primary stayed isolated (only the
Laravel example needed a separate connection-timeout fix). Once connectivity
returned, the failover keeper rejoined the old primary as a replica without a
manual Postgres restart. Note that the system procedure covers permanent
replacement rather than temporary-isolation return.

## Real R2 upload checks

On 2026-11-04, the production check uploaded a 4,097-byte binary file and an
8 MiB binary file to real Cloudflare R2, and both authenticated downloads
matched the original bytes and SHA-256 checksums. The larger file hit this
example's 8 MiB upload limit (set to bound buffered request memory), so a 20 MiB
upload wasn't tested.

The check ran against `@aws-sdk/client-s3` 3.1161.0 with the account-specific
`R2_ENDPOINT`, region `auto`, and path-style addressing in `lib/storage.mjs`.
Default checksum settings worked without overrides. Private downloads are
proxied through the authenticated `/documents/{id}` route rather than presigned
URLs. These results apply to the pinned SDK and settings, not to every checksum
algorithm or an untested SDK upgrade.

The full live check also passed replica reporting both directly and through
PgBouncer, with the aggregate hitting the standby and the writer hitting the
primary. Authenticated writes, reads, and background jobs continued through
PgBouncer after switches in both directions, with no web or job container
restarts. All eleven examples recovered while the unreachable primary stayed
isolated. Keep in mind that recovery timings include proxy health checks and
client queues, not just driver reconnect time; the procedure's follow-up
connection check one day later remains pending.

## Browser release overlap and measured memory

The fixed example passed two live releases on 2026-11-04 where the second
release changed asset filenames. All 7 old asset URLs still returned HTTP 200
with matching bytes and content types from the new origin, and a signed-in page
from the previous build saved a record without reloading (verified by an
independent authenticated request). Because this fixture has only one page, its
in-page checks don't cover lazy navigation to another client route - test those
separately if your app uses them.

The final production memory check on 2026-11-04 ran one web worker and one jobs
process on the same Debian 13 x86-64 server with 1,544 records in the database.
RSS (resident process memory) includes master and worker processes:

| Process group | Warm idle RSS, MiB | Observed load peak RSS, MiB |
| --- | ---: | ---: |
| Web | 145.1 | 242.0 |
| Jobs | 86.1 | 86.4 |

The sampler polled each process group every 100 ms for about 18 seconds while
four read clients and one client queuing twelve reports and uploading two
max-size files drove load (with disruption tests and browser polling turned
off). All processes shared one app server behind transaction-mode PgBouncer with
the connection limits above.

For a conservative RAM budget, reserve 712.9 MiB per app - covering two peak web
generations during a deploy plus one jobs process and 25% headroom. Setting
aside 1 GiB for shared services and keeping 10% of server RAM free fits roughly
3 apps like this in 4 GiB or 19 in 16 GiB. Treat these as RAM-only estimates at
these exact worker settings, not load-tested limits: CPU, data growth, and
PostgreSQL or PgBouncer capacity can tighten the ceiling, though RSS can also
double-count shared pages. Don't swap in the Stack's default CPU-count worker
setting without recalculating.

For laptop test data, run migrations against your local PostgreSQL database and
local bucket, then seed:

```sh
APP_ENV=development bin/portal seed-test-data
```

To generate enough synthetic rows to surface slow queries, pass a larger count
such as `bin/portal seed-test-data --accounts 200000`. The default is two
accounts; larger runs add accounts and owned records without extra documents or
reports. Keep production data on production servers, and add any missing data
shapes to the seed or tests instead.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
