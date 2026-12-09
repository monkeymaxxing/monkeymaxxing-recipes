---
id: nextjs-prisma-pg
title: Run Next.js with PostgreSQL
category: frameworks
applies_to: [multi-server, one-server]
summary: Gets a Next.js app ready to deploy as a standalone Node server. The last release's frontend files stay available, so open pages keep working during a deploy.
author: monkeymaxxing
vetted_on: 2026-11-25
vetted_against:
  multi-server: v0.1.0
vetted_method: live-checkpoint
---

# Run Next.js with PostgreSQL

This guide walks through adding a private customer portal built with Next.js,
PostgreSQL, and private S3-compatible uploads alongside the apps already running
on your Stack. Your existing apps keep their databases, ports, buckets, and
image tags untouched.

The [copyable app](nextjs-prisma-pg/) includes working source files, tests, a
Containerfile, and staging fixtures. See the [test record](nextjs-prisma-pg/testing.md)
for what passed in isolated tests versus what still needs verification on a live
Stack.

## What changes from Vercel hosting

The Stack runs persistent Node.js containers behind HTTPS, so route handlers use
`runtime = 'nodejs'`. Vercel functions, Edge bindings, cron configuration, Blob
storage, and managed database credentials don't carry over when you export
frontend code. Before migrating an existing app, list every service it depends
on and plan to move data, permissions, schedules, and background jobs
separately, keeping only one active job queue during cutover.

The app builds with `output: 'standalone'`, which tells Next.js to produce a
compact runtime directory. Because Next.js tracing leaves out static assets and
CLI scripts, the packaging script copies them in explicitly. See the
[Next.js output documentation](https://nextjs.org/docs/app/api-reference/config/next-config-js/output)
for the standalone layout.

The Stack passes Node a single multi-host `DATABASE_URL`, which plain `pg`
doesn't know how to parse. To handle primary discovery, this app copies the
Stack's `pg_with_multiple_database_servers.mjs` helper unchanged and routes
every connection pool through it. You can use Prisma instead, though this
example sticks with `pg` to keep connection-level discovery explicit.

`WEB_CONCURRENCY` controls how many Node workers `scripts/web.mjs` forks, with
four database connections per worker by default. On shutdown, Next.js drains
active requests and exits with signal code 143 or 130, which the launcher
translates into a clean exit 0.

Private API responses bypass caches, and the static home page contains no
private data. Sessions live in PostgreSQL rather than process memory, so
requests can land on any app server without losing login state.

This example doesn't use Server Actions, ISR, the image optimizer, or private
RSC pages; if your app does, run separate multi-instance checks for them. Keep
two Stack constraints in mind as well: the multi-host helper accepts only
`target_session_attrs` and `connect_timeout` in `DATABASE_URL` (rejecting extra
parameters like `sslmode` with an error, which matches the URL format the Stack
generates), and the app writes nothing outside `/tmp`, so it needs no
`writable_temporary_directories` entry under the Stack's read-only container
filesystem. Run the same image on every app server, follow the
[Next.js self-hosting guide](https://nextjs.org/docs/app/guides/self-hosting)
for shared caches, action encryption keys, and version skew where those apply,
and never put secrets in `NEXT_PUBLIC_` variables since Next.js embeds them at
build time.

## Prepare the app

Copy `frameworks/nextjs-prisma-pg/` into your own app repository, then run these
commands from the copied app directory using Node 24 on a Linux build or
integration host:

```sh
export npm_config_cache="${TMPDIR:-/tmp}/nextjs-portal-npm"
export NEXT_TELEMETRY_DISABLED=1
npm ci
npm test
npm run build
```

The build needs no database, bucket credentials, or app secrets. Keep the
lockfile, and build on the target CPU architecture before publishing an image.

Supply runtime settings through your protected process environment or secret store:

| Variable | Value or purpose |
| --- | --- |
| `DATABASE_URL` | `postgresql://nextjs_portal:PASSWORD@db01:5432,db02:5432/nextjs_portal?target_session_attrs=read-write&connect_timeout=3` |
| `APP_ORIGIN` | Exact HTTPS origin, such as `https://portal.example.com`, without a trailing slash |
| `PORT` | Assigned web port, such as `8005` |
| `WEB_CONCURRENCY` | Positive Node worker count, supplied by the Stack |
| `R2_ENDPOINT` | `https://ACCOUNT_ID.r2.cloudflarestorage.com` |
| `R2_BUCKET` | Existing private bucket assigned to this app and environment |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Credentials restricted to that bucket |
| `APP_ENV` | `development` or `staging` when running the synthetic seed |
| `FIXTURE_PASSWORD` | Runtime seed and check password, 12 to 72 bytes |

HTTP reads go to the primary so session and record reads immediately see recent
writes, while the administrative replica report uses `DATABASE_READ_URL`. You
can set `BIND_ADDRESS` to pick a listener address (default `0.0.0.0`); the Stack
firewall keeps web ports private.

Run migrations before starting the web and job processes:

```sh
npm run migrate
npm run web
```

In a separate terminal with the same environment, start the job worker:

```sh
npm run jobs
```

Open the HTTPS origin to register an account, save a record, upload a file, and
request a report, then click **Refresh reports** to read the completed output.
Because login cookies carry the `Secure` attribute, a browser on plain HTTP
won't keep them; the API tests send cookies explicitly to private HTTP ports.

## Prove the isolated services

Start with a new, empty PostgreSQL 17 database and an existing private test
bucket, using synthetic data only. Export the settings above (including
`APP_ENV=staging`) and pick two unused ports for `TEST_WEB_PORTS`, such as
`8031,8032`:

```sh
export TEST_WEB_PORTS=8031,8032
node tests/services.mjs
```

This check runs against your `npm run build` output, starts two clustered web
processes alongside its own workers, and leaves the synthetic data in place for
restore inspection. Never point it at an existing customer database: it expects
no `accounts` table yet and intentionally tests migration 0002 against the
earlier title-only schema.

To simulate a database reconnection, set `TEST_DATABASE_RESTART_ARGV` to a JSON
command array before running the check. Inside an assigned Debian test guest:

```sh
export TEST_DATABASE_RESTART_ARGV='["pg_ctlcluster","17","main","restart"]'
node tests/services.mjs
```

Run that restart test only where you own the database service and every app
using it. The command needs permission to manage PostgreSQL (such as `root`
inside your test guest), so don't grant server privileges to the app's database
role. Keep in mind that restarting Postgres isn't the same as promoting a
standby, so the live primary switch remains a separate check. On success, the
script prints named passes and `SERVICE_RESULTS` without leaking passwords or
cookies; any assertion failure exits nonzero and stops all child processes.

## Build the image

The container runs as the unprivileged `node` user on a pinned Node 24 base and
packages the standalone build output. Build from your reviewed commit:

```sh
podman build --build-arg RELEASE="$(git rev-parse HEAD)" \
  --tag ghcr.io/example/nextjs-portal:"$(git rev-parse HEAD)" .
```

The default command is `node scripts/web.mjs`, with no entrypoint blocking
overrides, so the Stack can run `node scripts/manage.mjs migrate`,
`node scripts/manage.mjs jobs`, and `node scripts/manage.mjs seed-test-data`
against the same image.

Push the reviewed image to your registry and verify its digest before changing
any running server. A local build changes nothing on the fleet.

## Prepare another app on a running Stack

The coding agent makes these changes in your systems repository. Start by
listing existing apps, used ports, databases, bucket ownership, and image tags,
then pick an unused app name, two ports, a database name, and separate staging
and production buckets. The example below uses `nextjs_portal` and ports
8005/8006 - change any value that collides with an existing app.

Add this entry under `vars.apps` in `mmx_project_settings.yml`:

```yaml
nextjs_portal:
  image: ghcr.io/example/nextjs-portal
  web_ports: [8005, 8006]
  health_url_path: /healthz
  migration_command: node scripts/manage.mjs migrate
  jobs_command: node scripts/manage.mjs jobs
  jobs_connect_directly_to_postgres: false
  asset_directory: /app/.next/static
  database_name: nextjs_portal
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
  production_uploads_r2_bucket: example-nextjs-portal-production
  production_uploads_r2_key_variables:
    access_key_id: R2_ACCESS_KEY_ID
    secret_access_key: R2_SECRET_ACCESS_KEY
  restore_drill_check_queries:
    - name: the_migrations_came_back
      sql: select count(*) = 2 from schema_migrations where version in ('0001_portal.sql', '0002_record_descriptions.sql')
```

Keep `asset_directory` set to `/app/.next/static`. The Stack mounts both the
current and previous release's assets there so open browser pages can still
fetch their JavaScript bundles across a release switch. Never point this setting
at an empty directory.

Provision private buckets through your existing account procedure. Running
`set-up-outside-services` creates the vault keys
`nextjs_portal_database_password` and `nextjs_portal_<VARIABLE>` for every entry
in `secrets_from_vault` (plus `staging_` copies when `staging01` exists), so
nobody adds them by hand. Keep secret values out of Git, and leave `R2_BUCKET`
out of `env`: the Stack populates it from `production_uploads_r2_bucket` (or
`staging_uploads_r2_bucket` on `staging01`), and `every_server` refuses
`R2_BUCKET` in `env` or `staging_env`.

In `playbooks/every_server.yml`, keep all existing entries and add the database
password to production's database role input:

```yaml
database_passwords:
  nextjs_portal: "{{ .secrets.nextjs_portal_database_password }}"
```

Add the staging equivalent to staging's database role input:

```yaml
database_passwords:
  nextjs_portal: "{{ .secrets.staging_nextjs_portal_database_password }}"
```

Extend `app_secrets` for production's `app_server` and `jobs_server` role calls:

```yaml
nextjs_portal_database_password: "{{ .secrets.nextjs_portal_database_password }}"
nextjs_portal_R2_ACCESS_KEY_ID: "{{ .secrets.nextjs_portal_R2_ACCESS_KEY_ID }}"
nextjs_portal_R2_SECRET_ACCESS_KEY: "{{ .secrets.nextjs_portal_R2_SECRET_ACCESS_KEY }}"
```

For staging's `app_server`, retain the left names and use these staging values:

```yaml
nextjs_portal_database_password: "{{ .secrets.staging_nextjs_portal_database_password }}"
nextjs_portal_R2_ACCESS_KEY_ID: "{{ .secrets.staging_nextjs_portal_R2_ACCESS_KEY_ID }}"
nextjs_portal_R2_SECRET_ACCESS_KEY: "{{ .secrets.staging_nextjs_portal_R2_SECRET_ACCESS_KEY }}"
```

`env:` holds production's plain settings. When `staging01` is configured,
`staging_env:` gives staging its own origin (as above) and
`staging_uploads_r2_bucket` gives it its own bucket; `every_server` rejects
`staging01` if either is missing.

In `inventories/servers.yml`, add a `nextjs_portal` entry to
`deployed_image_tags.staging`, `deployed_image_tags.production`,
`public_host_names.staging`, and `public_host_names.production`, using the
reviewed image's full commit tag and distinct public host names. Follow your
initial setup's account steps to add tunnel routing and Cloudflare Access
protection for staging while leaving existing app routes intact.

Run `mmx validate` in the systems repository, then review the diff and checklist
updates with the person before applying anything. Run the existing
`every_server` procedure to create the database, settings, and containers, and
check MMX's output before moving on.

Follow `operating_guides/deploy_and_roll_back_an_app_release.md` for
staging, production releases (including the approval setting), and rollbacks.
The standard deploy command is:

```sh
./server_management_scripts/run_mmx_on_util01 run deploy --var environment_name=staging
```

That command deploys every configured release in the selected environment, so
check every app's requested tag first to make sure another app doesn't have an
unapproved pending tag waiting to go out.

## Seed and verify staging

On the staging server only, run the seed inside the tested image with staging's
settings and secrets files. Pass `FIXTURE_PASSWORD` through the protected
process environment, and replace `REVIEWED_COMMIT` with the deployed tag:

```sh
podman run --rm --network host \
  --env-file /etc/nextjs_portal/nextjs_portal_settings.env \
  --env-file /etc/nextjs_portal/nextjs_portal.env \
  --env APP_ENV=staging --env FIXTURE_PASSWORD \
  ghcr.io/example/nextjs-portal:REVIEWED_COMMIT \
  node scripts/manage.mjs seed-test-data
```

Run the seed twice to confirm idempotency; you should see two fixture accounts,
records, documents, and jobs. Because workers may finish the fixture jobs before
you inspect them, expect `record_count=1` followed by LF before adding more
records. Never run staging seeds against production.

Verify shared sessions across two app servers using their private addresses:

```sh
python3 tests/check_portal.py \
  --server-a http://app001:8005 --server-b http://app002:8005 \
  --origin https://portal.example.com
```

Run this from a host that can reach those private addresses, with
`FIXTURE_PASSWORD` in the environment; the check prints no cookies or passwords.
Then walk through login, record editing, file upload and download, report
generation, and logout in a browser over public HTTPS, verifying keyboard
navigation and clear field labels along the way.

## Switch, restore, and roll back

Leave the web and job processes running while you run `switch_database_primary`.
Follow `operating_guides/test_a_nodejs_app_during_a_database_switchover.md`
for the driver check, and exercise HTTP sessions, unique writes, file downloads,
and background jobs during switches in both directions. Record any failed
requests and how long it takes for the next write to succeed. Never blindly
retry a failed mutation - inspect the saved data first, because a commit can
succeed even if the response is lost.

When transaction-mode PgBouncer is enabled, repeat the HTTP, job, and switch
checks through it. The job queue holds row locks inside a single transaction and
needs no session lock, while the migration command connects directly through the
Stack's migration helper.

Before any app data exists, the first restore drill checks only
`the_migrations_came_back`. After seeding, expand the drill to verify accounts,
ownership, documents, and job output: save a manifest of row values, session
hashes, pending jobs, completed output, and object hashes before the backup,
then compare the restored database against it. Because a Postgres restore can't
recover S3 objects, restore the uploaded bytes to an isolated bucket and
download every fixture to verify them separately.

Rolling back an image keeps any additive migrations in place, so the old
title-only SQL queries must still work after migration 0002. Use the Stack's
normal rollback procedure and verify the actual running release on every app
server rather than trusting inventory tags alone.

## Set the database connection budget

`DATABASE_POOL_MAX_CONNECTIONS` caps the pool size per process (default 4). In
the Stack app entry above, set `DATABASE_POOL_MAX_CONNECTIONS: "2"` under `env`
and `database_connections_per_worker_process: 2`. Because the Stack passes the
same `env` to web, jobs, and migration containers, the job container also uses a
two-connection cap. For standalone runs, pass the variable through the process
environment, and set `WEB_CONCURRENCY=1` if you want a single web worker (each
extra worker opens its own pool).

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

After a real release, an open page from the previous build saved a record
without reloading, and an independent request read it back. Direct origin checks
also confirmed that old JS and CSS URLs still served matching bytes and content
types. Because this fixture has only one page, its in-page checks don't cover
lazy navigation to another client route - test those separately if your app uses
them.

The final production memory check on 2026-11-04 ran one web worker and one jobs
process on the same Debian 13 x86-64 server with 1,536 records in the database.
RSS (resident process memory) includes master and worker processes:

| Process group | Warm idle RSS, MiB | Observed load peak RSS, MiB |
| --- | ---: | ---: |
| Web | 159.5 | 256.3 |
| Jobs | 85.0 | 85.1 |

The sampler polled each process group every 100 ms for about 18 seconds while
four read clients and one client queuing twelve reports and uploading two
max-size files drove load (with disruption tests and browser polling turned
off). All processes shared one app server behind transaction-mode PgBouncer with
the connection limits above.

For a conservative RAM budget, reserve 747.0 MiB per app - covering two peak web
generations during a deploy plus one jobs process and 25% headroom. Setting
aside 1 GiB for shared services and keeping 10% of server RAM free fits roughly
3 apps like this in 4 GiB or 18 in 16 GiB. Treat these as RAM-only estimates at
these exact worker settings, not load-tested limits: CPU, data growth, and
PostgreSQL or PgBouncer capacity can tighten the ceiling, though RSS can also
double-count shared pages. Don't swap in the Stack's default CPU-count worker
setting without recalculating.

For laptop test data, run migrations against your local PostgreSQL database and
local bucket, then seed:

```sh
APP_ENV=development npm run seed-test-data
```

To generate enough synthetic rows to surface slow queries, pass a larger count
such as `npm run seed-test-data -- --accounts 200000`. The default is two
accounts; larger runs add accounts and owned records without extra documents or
reports. Keep production data on production servers, and add any missing data
shapes to the seed or tests instead.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
