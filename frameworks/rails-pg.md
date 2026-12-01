---
id: rails-pg
title: Run Rails with PostgreSQL
category: frameworks
applies_to: [stack, solo]
summary: Gets a Rails app ready to deploy, with Puma as the web server and Propshaft for assets.
author: monkeymaxxing
vetted_on: 2026-11-25
vetted_against:
  stack: v0.7.1
vetted_method: live-checkpoint
---

# Run Rails with PostgreSQL

## Variances and guidance needs

Ruby's `pg` driver handles the Stack's multi-host `DATABASE_URL` directly, but
Rails' generic URL parser rejects connection strings with more than one host.
To work around that without changing the Stack URL outside the app,
`config/application.rb` consumes `DATABASE_URL` before Active Record loads,
and `config/database.yml` passes it to libpq's own parser so every host, port,
and driver option stays intact.

Puma starts `WEB_CONCURRENCY` worker processes, and each worker defaults to
four threads and a four-connection database pool. Budget PostgreSQL connections
across every app server, worker process, job process (the job command runs one
worker per process), and overlapping release. On `SIGTERM`, Puma drains
in-flight requests and disables its default signal exception so containers exit
cleanly. All HTTP reads stay on the primary for immediate session and record
consistency; `DATABASE_READ_URL` is used only by the explicit replica report
command below.

Rails migrations run through `bin/portal migrate` before web and job containers
start. Rails tracks applied versions in its migration table to avoid running
them twice, and serializes concurrent runners with a session advisory lock,
which needs a direct PostgreSQL connection rather than transaction pooling. The
Stack already gives the migration container a direct connection. Background
jobs use transaction row locks with `SKIP LOCKED`, so they don't need a
dedicated session.

Propshaft compiles fingerprinted CSS into `/app/public/assets`. Set the Stack's
`asset_directory` to that exact path so the Stack keeps the previous release's
files mounted and open browser pages don't lose their stylesheets during a
deploy. Build assets during the image build rather than when starting web
containers.

When the database fails, the app returns a visible HTTP 503 and discards stale
connections. It never replays HTTP mutations automatically, because a failed
reply can still follow a committed write - inspect saved records before
resubmitting a failed write. Subsequent requests open a fresh connection and
let libpq pick the writable server again.

This guide prepares an additional app on a running Stack system. Live
deployment, real R2 permissions, PgBouncer, and Stack backup recovery need
separate verification; the [test record](rails-pg/testing.md) lists what has
been measured and what remains out of scope.

## Copy and build

Copy [the app directory](rails-pg/) into your app repository. On a Linux build
host with Ruby 3.3 or newer, a C compiler, libpq development files, and libyaml
development files, install the gems from the supplied `Gemfile.lock` from the
copied app directory:

```sh
export BUNDLE_PATH="${TMPDIR:-/tmp}/rails-portal-bundle"
bundle install
```

Keep credentials in your secret store or protected process environment - never
commit them or store shared credentials in the copied repository.

| Variable | Required value |
| --- | --- |
| `DATABASE_URL` | `postgresql://rails_portal:PASSWORD@db01:5432,db02:5432/rails_portal?target_session_attrs=read-write&connect_timeout=3` |
| `RAILS_ENV` | `production`, including staging containers |
| `APP_ORIGIN` | Exact HTTPS origin, such as `https://portal.example.com`, without a trailing slash |
| `SECRET_KEY_BASE` | A randomly generated Rails secret, shared by all containers of this app and environment |
| `PORT` | Assigned listener port, such as `8007` |
| `WEB_CONCURRENCY` | Positive number of Puma worker processes |
| `R2_ENDPOINT` | `https://ACCOUNT_ID.r2.cloudflarestorage.com` |
| `R2_BUCKET` | Private bucket assigned to this app and environment |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Credentials restricted to the assigned bucket |
| `APP_ENV` | `development` or `staging` for synthetic seeding |
| `FIXTURE_PASSWORD` | Runtime seed/check password, 12 to 72 bytes |

Generate `SECRET_KEY_BASE` with
`bundle exec ruby -rsecurerandom -e 'print SecureRandom.hex(64)'` and send it
straight to your secret store; never put the value in a report. Rails assumes
public HTTPS because the Stack terminates TLS upstream, and browsers require
HTTPS for the `Secure` session cookie (direct private HTTP tests send the
cookie explicitly). Every mutation also requires an `Origin` header matching
`APP_ORIGIN` exactly.

Compile assets, run migrations once, and start the web process:

```sh
export RAILS_ENV=production
bundle exec rake assets:precompile
bin/portal migrate
bin/portal web
```

In another terminal with the same protected environment, run `bin/portal jobs`.
Open the HTTPS origin to register, manage records, upload private files, and
request reports, then click **Refresh data and reports** to read completed
output. The `/healthz` endpoint verifies a live database connection.

The image build precompiles assets with a build-only key and no database
credentials:

```sh
podman build --tag ghcr.io/example/rails-portal:REVIEWED_COMMIT .
```

Replace `REVIEWED_COMMIT` with the full reviewed app commit. The image runs as
UID 1000 and defaults to `bin/portal web`, with no entrypoint so Stack
migration and job commands can override the command directly. Because the Stack
runs the container with a read-only file system and the image sets `HOME=/tmp`
(the writable memory-backed directory), Bundler won't warn about an unwritable
home directory and the app needs no `writable_temporary_directories` entry.
Publish the reviewed image and verify its registry digest before changing
server settings.

## Prove isolated services

Use an empty PostgreSQL 17 database (owned by the app's database role, along
with its tables) and a separate private test bucket. The test runner needs
Python 3 with psycopg 3 (`python3-psycopg` on Debian). Keep production data
and customer credentials out of this test.

Supply the settings above - including `APP_ENV=staging` and
`RAILS_ENV=production` - and pick two unused ports:

```sh
export TEST_WEB_PORTS=8041,8042
python3 tests/services.py
```

The runner applies migration 1, inserts title-only rows, and applies migration
2. It then seeds twice, starts two web processes, and runs two report workers
to verify shared sessions, logout revocation, ownership checks, CRUD, exact
document bytes, interrupted jobs, and graceful web and job shutdown. Synthetic
rows stay in the database for restore inspection, and child logs go under
`${TEST_LOG_DIR:-/tmp}` with no passwords or cookies.

You can pass an optional promotion command through `TEST_PROMOTE_ARGV` (a JSON
command array), but only in an isolated environment where you own every
dependent service. That command must stop the old primary and promote a
synchronized standby without changing the host list; the runner then checks the
surviving web process and existing session. A simple restart doesn't prove
primary selection.

## Synthetic staging data

Run `bin/portal seed-test-data` twice before starting workers. Seeding requires
`APP_ENV=development` or `APP_ENV=staging` along with a runtime
`FIXTURE_PASSWORD`, and rerunning it preserves saved passwords, records,
documents, and jobs.

| Account | Record title | Description | Document | Exact UTF-8 bytes |
| --- | --- | --- | --- | --- |
| `barbara@example.com` | Barbara invoice | First synthetic record | `barbara-note.txt` | `Barbara synthetic document` plus LF |
| `michael@example.com` | Michael invoice | Second synthetic record | `michael-note.txt` | `Michael synthetic document` plus LF |

Each account starts with one record, one document, and one pending report;
completed reports contain `record_count=1` plus LF before later CRUD checks add
more records. Sessions are random tokens, and PostgreSQL stores only their
hashes and expiry times, so logging out deletes the session row across every
app server.

Uploads are private and capped at 8 MiB to bound memory and transfer time.
PostgreSQL stores immutable object keys and SHA-256 checksums. Because a
metadata failure can leave an unreferenced object in storage, reconcile saved
keys before deleting anything, and never delete an object after an uncertain
database commit. This example excludes password recovery, email verification,
and abuse controls; public deployments need ingress login limits.

## Prepare an additional Stack app

The coding agent edits the team's systems repository for this section. First,
inventory existing apps, databases, buckets, ports, image tags, and host names,
then reserve unused names and ports (this example uses `rails_portal` and ports
8007 and 8008) without touching existing entries or image tags.

Add this block under `vars.apps` in `mmx_project_settings.yml`:

```yaml
rails_portal:
  image: ghcr.io/example/rails-portal
  web_ports: [8007, 8008]
  health_url_path: /healthz
  migration_command: bin/portal migrate
  jobs_command: bin/portal jobs
  jobs_connect_directly_to_postgres: false
  asset_directory: /app/public/assets
  database_name: rails_portal
  database_connections_per_worker_process: 2
  env:
    DATABASE_POOL_MAX_CONNECTIONS: "2"
    RAILS_ENV: production
    APP_ORIGIN: https://portal.example.com
    R2_ENDPOINT: https://ACCOUNT_ID.r2.cloudflarestorage.com
  staging_env:
    APP_ORIGIN: https://staging.portal.example.com
  secrets_from_vault:
    SECRET_KEY_BASE:
      where_the_value_comes_from: generated_by_the_setup
    R2_ACCESS_KEY_ID:
      where_the_value_comes_from: generated_by_the_setup
    R2_SECRET_ACCESS_KEY:
      where_the_value_comes_from: generated_by_the_setup
  production_uploads_r2_bucket: example-rails-portal-production
  production_uploads_r2_key_variables:
    access_key_id: R2_ACCESS_KEY_ID
    secret_access_key: R2_SECRET_ACCESS_KEY
  restore_drill_check_queries:
    - name: the_migrations_came_back
      sql: SELECT count(*) = 2 FROM schema_migrations WHERE version IN ('20261104000100', '20261104000200')
```

Create separate private staging and production buckets with bucket-scoped keys.
Leave `R2_BUCKET` out of `env`: the Stack populates it from
`production_uploads_r2_bucket` (and from `staging_uploads_r2_bucket` on
`staging01`), and `every_server` rejects configs that put `R2_BUCKET` in `env`
or `staging_env`. Extend the upload-backup reader's bucket scope and enable
upload backups when needed, since database backups don't include uploaded
object bytes.

Running `set-up-outside-services` creates the vault keys
`rails_portal_database_password` and `rails_portal_<VARIABLE>` for every name
in `secrets_from_vault`, plus `staging_` copies when `staging01` is configured.
Nobody adds them by hand; keep secret values out of Git.

Extend `database_passwords` in production's database role call in
`playbooks/every_server.yml`:

```yaml
database_passwords:
  rails_portal: "{{ .secrets.rails_portal_database_password }}"
```

And in staging's database role call:

```yaml
database_passwords:
  rails_portal: "{{ .secrets.staging_rails_portal_database_password }}"
```

Add these mappings to production's `app_secrets` for both the `app_server` and
`jobs_server` role calls:

```yaml
rails_portal_database_password: "{{ .secrets.rails_portal_database_password }}"
rails_portal_SECRET_KEY_BASE: "{{ .secrets.rails_portal_SECRET_KEY_BASE }}"
rails_portal_R2_ACCESS_KEY_ID: "{{ .secrets.rails_portal_R2_ACCESS_KEY_ID }}"
rails_portal_R2_SECRET_ACCESS_KEY: "{{ .secrets.rails_portal_R2_SECRET_ACCESS_KEY }}"
```

For staging's `app_server` call, keep the same left-hand names and point each
right-hand side to the matching `staging_rails_portal_` vault key. Plain
production settings live in `env:`; when `staging01` is present, `staging_env:`
gives staging its own address (as shown above) and `staging_uploads_r2_bucket`
gives it its own bucket (`every_server` refuses `staging01` without them).
Extend the app's mappings in
`playbooks/end_connections_that_use_an_old_database_password.yml` following the
existing app's pattern - the database password and all three app secrets need
rotation mappings.

In `inventories/servers.yml`, add a `rails_portal` entry to
`deployed_image_tags.staging`, `deployed_image_tags.production`,
`public_host_names.staging`, and `public_host_names.production`, using the
reviewed full commit tag and distinct HTTPS host names. Create proxied CNAME
records pointing to the existing tunnel IDs; the inventory renders locally
managed tunnel ingress to Caddy while preserving existing routes. The Stack's
[Add staging01](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/add_staging01.md)
procedure puts staging host names behind Cloudflare Access. Verify that your
cache rules cover the new host names.

Run `mmx validate` in the systems repository and review the changes before
applying `every_server` through the existing procedure. Because that initial
run can start the new app in every configured environment, read MMX's output
before continuing.

Follow `operating_procedures/deploy_and_roll_back_an_app_release.md` for later
releases:

```sh
./server_management_scripts/run_mmx_on_util01 run deploy --var environment_name=staging
```

That command deploys every configured release in the selected environment, so
check all requested app tags first. Production deploys follow the operating
procedure's approval step.

## Seed, switch, restore, and roll back

On staging only, run the tested image with staging's settings and secrets:

```sh
podman run --rm --network host \
  --env-file /etc/rails_portal/rails_portal_settings.env \
  --env-file /etc/rails_portal/rails_portal.env \
  --env APP_ENV=staging --env FIXTURE_PASSWORD \
  ghcr.io/example/rails-portal:REVIEWED_COMMIT bin/portal seed-test-data
```

Run the seed twice, supplying `FIXTURE_PASSWORD` through the protected process
environment, and verify the exact fixture values and completed reports before
running further CRUD tests. From a host with application-network access, verify
two app servers:

```sh
python3 tests/check_portal.py \
  --server-a http://app001:8007 --server-b http://app002:8007 \
  --origin https://portal.example.com
```

Repeat registration, editing, upload, download, reports, and logout in a
browser over HTTPS, checking form labels, keyboard navigation, and stylesheet
delivery. Keep web and job processes running while testing
`switch_database_primary` in each direction, and record failed requests,
process IDs, and the time until a unique new write succeeds. Verify sessions,
owned files, and jobs afterward - never blindly replay a failed mutation.
Repeat through transaction-mode PgBouncer when enabled.

The first restore drill checks only `the_migrations_came_back` before app data
exists. After seeding, save a manifest of accounts, password hashes, session
hashes, records, object keys and checksums, pending jobs, completed output, and
migration versions. Compare restored rows against that manifest, restore
objects into an isolated bucket, download every restored reference, and compare
bytes. Record recovery time, separating database recovery from whole-system
recovery.

Rollback reuses the previous image while keeping the additive description
migration. After rolling back, verify a title-only insert alongside existing
records, confirm previous-release assets still serve from the Stack's mounted
asset directory, and check the actual running image on every app server.

## Set the database connection budget

`DATABASE_POOL_MAX_CONNECTIONS` caps the pool size per process (the example
defaults to 4). Set `DATABASE_POOL_MAX_CONNECTIONS: "2"` under `env` and
`database_connections_per_worker_process: 2` in the Stack app entry as shown
above. Because the Stack gives web, jobs, and migration containers the same
`env`, the job container also gets a two-connection pool. For standalone runs,
pass the value through the process environment. Set `WEB_CONCURRENCY=1` to run
one web worker and `WEB_THREADS=2` to match the two-connection pool (Puma
defaults to four threads per worker).

On four eight-CPU servers, the default web concurrency and connection settings
allow up to 144 connections including jobs, rising to 272 during a rolling
release when old and new web processes overlap. With one app server, a web
allowance of two, and a jobs allowance of two, steady-state use stays at four
connections at most, rising to six during a rolling release. Add other apps,
migrations, and system connections before comparing against PostgreSQL
capacity. These figures are connection allowances, not measured request
throughput.

## Production admission check

A Stack deployment passed public health checks, fixture sign-in, record
creation, and reading back the saved record on one app server with a web
allowance of two PostgreSQL connections and a jobs allowance of one. Web and
jobs used direct multi-host PostgreSQL URLs, and both synthetic seed passes
completed against real private R2 storage. This check doesn't prove database
switchover, silent-primary loss, replica reads, PgBouncer, browser release
overlap, or memory sizing.

## Replica aggregate and database disruptions

Run the administrative report command inside the app container using the
Stack's environment file:

```sh
bundle exec ruby scripts/replica_report.rb
```

Active Record opens a separate connection and libpq picks the standby from the
unchanged multi-host URL. The command prints `connection_purpose`,
`database_server_address`, `is_replica`, and `record_count`. Its `read`
connection uses `DATABASE_READ_URL`, while its `write` connection uses
`DATABASE_URL` to report the primary's role and count without modifying data.
Stale aggregates can safely use the replica, whereas account sessions, job
reservations, and read-after-write queries stay on the primary. Because the
aggregate spans all accounts, treat this command as administrative and never
expose it as an unauthenticated HTTP endpoint.

Remove timeout `variables:` from `database.yml` and set timeouts with
`SET LOCAL` inside request and job transactions instead. The existing example
already sets `prepared_statements: false`.

The shared two-server test on 2026-11-04 ran authenticated writes and reads
every second with queued jobs every five seconds. Planned switches to the
second server and back recovered without restarting the web or job container. A
silent database traffic drop promoted the standby in 29.64 seconds, and ten
examples recovered automatically while the old primary stayed isolated (Laravel
required a separate connection-timeout fix). When the isolated database came
back, the failover keeper rejoined it as a replica without a manual Postgres
restart. Note that the Stack's operating procedure covers permanent server
replacement, not a temporary-isolation return.

## Real R2 upload checks

The production check on 2026-11-04 uploaded a 4,097-byte binary file and an 8
MiB binary file to real Cloudflare R2, and both authenticated downloads matched
the original bytes and SHA-256 checksums. The larger file hit this example's 8
MiB cap (which bounds buffered request memory) and didn't test a 20 MiB upload.

The tested client was `aws-sdk-s3` for Ruby. Keep the account-specific
`R2_ENDPOINT`, region `auto`, and path-style addressing in
`lib/object_storage.rb`. The pinned client passed with its default checksum
settings and needed no checksum-calculation override. Because the example
proxies private downloads through its authenticated `/documents/{id}` route, it
has no presigned-download route. These results apply to the pinned client and
settings - not every checksum algorithm or an untested SDK upgrade.

The completed live check also passed replica reporting both directly and
through PgBouncer, with the replica aggregate hitting the standby and the
writer hitting the primary. Authenticated writes, reads, and background jobs
passed through PgBouncer after switches in both directions, with no web or job
container restarts during the failover checks. All eleven examples recovered
while the unresponsive primary stayed isolated. Recovery measurements include
proxy health checks and client queues, not just driver reconnect time. The
procedure's day-after connection reading remains pending.

## Browser release overlap and measured memory

After a real release, the old browser page saved a record without reloading and
an independent request read it back. Direct checks against the new origin for
old JS and CSS URLs also returned matching bytes and content types. Because the
fixture has a single page, those checks don't cover lazy navigation to another
client route - test those separately if your app uses them.

The final production memory check on 2026-11-04 ran one web worker (Puma with
two threads) and one jobs process on the same Debian 13 x86-64 server, with
1,535 records in the database. RSS (resident process memory) includes master
and worker processes; the warm-idle and observed-load peaks were:

| Process group | Warm idle RSS, MiB | Observed load peak RSS, MiB |
| --- | ---: | ---: |
| Web | 198.1 | 297.2 |
| Jobs | 104.7 | 104.9 |

The sampler read each process group every 100 ms for about 18 seconds under a
short load of four read clients plus one client queuing twelve reports and
uploading two files at the 8 MiB limit (with database-disruption traffic and
test-browser polling stopped first). All measured processes ran on the same app
server behind transaction-mode PgBouncer with the explicit connection limits
above.

For a conservative RAM planning model, budget 874.2 MiB per app for two peak
web generations and one jobs generation, including 25% headroom. Setting aside
1 GiB for shared services and keeping 10% of server RAM free yields 3 such apps
in 4 GiB or 15 in 16 GiB. These are RAM-only projections at the measured worker
and thread settings, not load-tested limits - CPU, data growth, and
PostgreSQL/PgBouncer capacity can tighten the ceiling, and RSS can double-count
shared pages. Do not swap in the Stack's CPU-count default for the explicit
worker count measured here.

Use a distinct filename for each upload in this fixture. Reusing an
account/filename pair violates the document uniqueness constraint, which the
example currently surfaces as HTTP 503. The first load run hit that constraint
and a corrected run with unique filenames passed, though the misleading 503
response remains a known application bug.

For laptop test data, run migrations against your local PostgreSQL database and
local bucket, then seed:

```sh
APP_ENV=development bin/portal seed-test-data
```

Passing `--accounts 200000` (`bin/portal seed-test-data --accounts 200000`)
generates enough invented rows to expose slow queries. The default is two
accounts; larger counts add accounts and owned records without extra documents
or reports. Keep production data on production servers, and add any missing
data shapes to the seed or tests instead.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack or Solo release and are outside core support.
