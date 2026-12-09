---
id: tanstack-start-pg
title: Run TanStack Start with PostgreSQL
category: frameworks
applies_to: [multi-server, one-server]
summary: Gets a TanStack Start app ready to deploy as a long-running Nitro Node server.
author: monkeymaxxing
vetted_on: 2026-11-25
vetted_against:
  multi-server: v0.1.0
vetted_method: live-checkpoint
---

# Run TanStack Start with PostgreSQL

This guide adds a private customer portal as an additional app on an existing Stack system, using TanStack Start, PostgreSQL, and private S3-compatible uploads. Existing apps keep their databases, ports, buckets, and image tags untouched.

The [copyable app](tanstack-start-pg/) includes working source files, tests, a Containerfile, and staging data. The [test record](tanstack-start-pg/testing.md) separates what has been proved in isolated checks from what still needs a live Stack run.

## Variances and guidance needs

A server function lets browser code call a server-side function directly, while a server route is an ordinary HTTP endpoint. Nitro compiles the framework build into a running server, and its preset picks the server runtime. Cluster IPC is the channel Node's worker processes use to talk to each other.

- `pg` doesn't parse the Stack's multi-host URL on its own, so every pool uses the unchanged Stack helper to pick the writable primary when opening a connection. HTTP reads also stay on the primary so sessions and newly saved records are immediately consistent.
- TanStack Start server functions run inside the persistent Node server. Record reads and writes use real server functions, HTTP routes share the same operation handler for validation and ownership checks, and uploads and downloads use server routes.
- The build uses Nitro's explicit `node_server` preset. The launcher reads `WEB_CONCURRENCY`, and its shutdown hook closes the database pool and disconnects cluster IPC only after in-flight HTTP requests drain (disconnecting IPC immediately on the signal can cut off an active response). `server.ts` sets `node.exclusive=false` so clustered workers can share the listening port.
- Nitro bundles web code, but CLI-only migration, seed, and job scripts have to be copied into the image explicitly, along with the unchanged database helper and production dependencies.
- TanStack Start is pinned to the current stable npm release checked for this example, while the Nitro adapter is pinned to its npm `latest` release, `3.0.261103-rc` (a release candidate). Keep the lockfile and retest before upgrading either package.
- Private pages and API responses must never be cached for another user. Sessions live in PostgreSQL, and the initial HTML contains no private account data. Default TanStack middleware protects server functions against cross-site request forgery (CSRF, where a signed-in browser sends a request from another site), and the operation handler also verifies `APP_ORIGIN` on every mutation.
- Buffered uploads are capped at 8 MiB to bound memory per request. This example leaves out email verification, account recovery, and abuse controls, so add ingress login rate limits before opening it to the public.
- A dropped database acknowledgement can still follow a committed write. Requests are never retried automatically, so inspect saved data before resubmitting.

## What changes from Vercel or Netlify hosting

Swap out the hosting adapter for the explicit Node server setup in `vite.config.ts`, and drop the Netlify Vite plugin, Edge entry points, and provider build-output settings when porting an app. Keep ordinary server functions - the Start build emits those endpoints for the Node server directly. Run the same built image on every app server. Because an open browser tab from an earlier release can call a server function that a new deploy removed, test an open browser across a release switch and give users a clean reload path; retaining old static assets alone won't keep removed function IDs alive.

Before moving an existing app, inventory its provider services: authentication, database, Blob or other storage, scheduled functions, background jobs, image optimization, redirect rules, and Edge bindings. Exporting code doesn't export any of those, so move data, permissions, schedules, and secrets separately, and make sure only one job queue runs during cutover. Replace provider-specific image URLs or optimizers with your own image service or plain stored images, and either move Edge-only code onto Node or keep and document the outside service. This fixture doesn't use Edge functions, an image optimizer, a shared HTML cache, or ISR - if your app does, test those across multiple servers separately. Never put a secret in a `VITE_` variable, because Vite embeds public variables in browser bundles.

See the [TanStack hosting guide](https://tanstack.com/start/latest/docs/framework/react/guide/hosting), [server function guide](https://tanstack.com/start/latest/docs/framework/react/guide/server-functions), and [Nitro Node server guide](https://nitro.build/deploy/runtimes/node) for framework boundaries. The executable config in this example is pinned and tested; upstream docs may cover a newer release.

## Prepare the app

Copy `frameworks/tanstack-start-pg/` into your app repository. Use Node 24 on a Linux build or integration host, and run these commands from the copied app directory:

```sh
export npm_config_cache="${TMPDIR:-/tmp}/tanstack-portal-npm"
npm ci
npm test
npm run build
npm run typecheck
```

The build needs no database, bucket credentials, or app secrets. Keep the lockfile, and build on the target CPU architecture before publishing an image.

Provide these settings through your protected process environment or secret store:

| Variable | Value or purpose |
| --- | --- |
| `DATABASE_URL` | `postgresql://tanstack_portal:PASSWORD@db01:5432,db02:5432/tanstack_portal?target_session_attrs=read-write&connect_timeout=3` |
| `APP_ORIGIN` | Exact HTTPS origin, such as `https://portal.example.com`, without a trailing slash |
| `PORT` | The assigned web port, such as `8011` |
| `WEB_CONCURRENCY` | Positive Node worker count, supplied by the Stack |
| `R2_ENDPOINT` | `https://ACCOUNT_ID.r2.cloudflarestorage.com` |
| `R2_BUCKET` | Existing private bucket assigned to this app and environment |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Credentials restricted to that bucket |
| `APP_ENV` | `development` or `staging` when running the synthetic seed |
| `FIXTURE_PASSWORD` | Runtime seed/check password of 12 to 72 bytes |

HTTP reads stay on the primary so session and record reads see recent writes immediately, while the administrative replica report uses `DATABASE_READ_URL`. `HOST` optionally sets the bind address (defaulting to all interfaces; the Stack firewall keeps web ports private). Each Node worker opens up to four database connections, so count every worker plus the overlapping old release when sizing database capacity.

Run migrations before starting the web and job processes:

```sh
npm run migrate
npm start
```

In a separate terminal with the same environment, start the job worker:

```sh
npm run jobs
```

Open the HTTPS origin to register an account, save a record, upload a file, and request a report, then click **Refresh reports** to view completed output. Use HTTPS for browser sessions - remote HTTP won't keep the `Secure` login cookie (though some browsers allow `Secure` cookies on loopback for local testing). The API tests send cookies explicitly to private HTTP ports.

## Prove the isolated services

Use a fresh, empty PostgreSQL 17 database and a separate private test bucket with synthetic data only. Set the variables from the table above (including `APP_ENV=staging`) and pick two unused ports in `TEST_WEB_PORTS` (such as `8041,8042`):

```sh
export TEST_WEB_PORTS=8041,8042
node tests/services.mjs
```

This suite requires a completed `npm run build`. It starts two clustered web processes along with its own job workers, exercises migration `0002` against the title-only schema (so there must be no existing `accounts` table), and leaves synthetic rows behind for restore inspection. Never point it at a customer database.

To test database reconnection, set `TEST_DATABASE_RESTART_ARGV` to a JSON command array before running the suite - for example, on a Debian test VM:

```sh
export TEST_DATABASE_RESTART_ARGV='["pg_ctlcluster","17","main","restart"]'
node tests/services.mjs
```

Only run this where you own the database service and every app using it. Restarting PostgreSQL also requires host-level privileges (such as `root` inside your test VM) - don't grant server privileges to the app's database role. A restart isn't a primary promotion, so live failover still needs its own test. The script prints named passes and `SERVICE_RESULTS` without leaking passwords or cookies; on any assertion failure it exits nonzero and stops its child processes.

## Build the image

The image builds on a pinned Node 24 base, runs as the unprivileged `node` user, and packages the Nitro output, production dependencies, CLI modules, and migrations. Pass your reviewed commit SHA:

```sh
podman build --build-arg RELEASE="$(git rev-parse HEAD)" \
  --tag ghcr.io/example/tanstack-portal:"$(git rev-parse HEAD)" .
```

The default command is `node scripts/web.mjs`, with no entrypoint blocking command overrides, so the Stack can run `node scripts/manage.mjs migrate`, `node scripts/manage.mjs jobs`, and `node scripts/manage.mjs seed-test-data` directly.

Publish the reviewed image to your registry and verify its digest before touching any running server; building locally doesn't change any server.

## Prepare another app on a running Stack

Your coding agent runs this setup in your systems repository. Inventory existing apps, ports, databases, buckets, and image tags first, then pick an unused app name, two ports, a database, and separate staging and production buckets (this example uses `tanstack_portal` and ports 8011 and 8012 - change anything that collides).

Add this entry under `vars.apps` in `mmx_project_settings.yml`:

```yaml
tanstack_portal:
  image: ghcr.io/example/tanstack-portal
  web_ports: [8011, 8012]
  health_url_path: /healthz
  migration_command: node scripts/manage.mjs migrate
  jobs_command: env DATABASE_POOL_MAX_CONNECTIONS=1 node scripts/manage.mjs jobs
  jobs_connect_directly_to_postgres: false
  asset_directory: /app/.output/public
  # No writable_temporary_directories: the app writes nothing to its own disk.
  database_name: tanstack_portal
  database_connections_per_worker_process: 2
  env:
    APP_ORIGIN: https://portal.example.com
    DATABASE_POOL_MAX_CONNECTIONS: "2"
    R2_ENDPOINT: https://ACCOUNT_ID.r2.cloudflarestorage.com
  staging_env:
    APP_ORIGIN: https://staging.portal.example.com
  secrets_from_vault:
    R2_ACCESS_KEY_ID:
      where_the_value_comes_from: generated_by_the_setup
    R2_SECRET_ACCESS_KEY:
      where_the_value_comes_from: generated_by_the_setup
  production_uploads_r2_bucket: example-tanstack-portal-production
  production_uploads_r2_key_variables:
    access_key_id: R2_ACCESS_KEY_ID
    secret_access_key: R2_SECRET_ACCESS_KEY
  restore_drill_check_queries:
    - name: the_migrations_came_back
      sql: select count(*) = 2 from schema_migrations where version in ('0001_portal.sql', '0002_record_descriptions.sql')
```

Keep `asset_directory` set to `/app/.output/public` (never empty) so the Stack retains files from both the current and previous releases. The Nitro plugin in `server/plugins/retained-assets.ts` serves `/assets/` ahead of Nitro's compiled handler, and `lib/retained-assets.mjs` reads mounted files on each request rather than relying on a build-time manifest. It accepts `GET` and `HEAD`, detects content types using the locked `mime-types` dependency, and rejects dot segments, hidden paths, and symlinks escaping the directory. Keep that plugin registered in `vite.config.ts` and copy the complete example. Content-hashed JavaScript and CSS files are cached for a year because their bytes never change for a given filename, while private pages and API responses are never cached.

In a live overlap test across two releases with changed asset names, all 3 old asset URLs returned HTTP 200 with exact SHA-256 matches and correct content types directly from the new origin (bypassing Cloudflare, since cached public responses alone don't prove retained files are served). The signed-in page from the old release saved a record without reloading, and an independent authenticated request read it back.

Create private staging and production buckets using your normal account procedure. `set-up-outside-services` generates the vault keys `tanstack_portal_database_password` and `tanstack_portal_<VARIABLE>` for each entry under `secrets_from_vault`, plus `staging_` copies when `staging01` exists - nobody adds them by hand, and secret values never go into Git. Leave `R2_BUCKET` out of `env`: the Stack sets it from `production_uploads_r2_bucket` (and `staging_uploads_r2_bucket` on `staging01`), and `every_server` rejects `R2_BUCKET` in `env` or `staging_env`.

In `playbooks/every_server.yml`, keep existing entries intact and add the database password to production's database role input:

```yaml
database_passwords:
  tanstack_portal: "{{ .secrets.tanstack_portal_database_password }}"
```

Add the staging equivalent to staging's database role input:

```yaml
database_passwords:
  tanstack_portal: "{{ .secrets.staging_tanstack_portal_database_password }}"
```

Extend `app_secrets` for production's `app_server` and `jobs_server` role calls:

```yaml
tanstack_portal_database_password: "{{ .secrets.tanstack_portal_database_password }}"
tanstack_portal_R2_ACCESS_KEY_ID: "{{ .secrets.tanstack_portal_R2_ACCESS_KEY_ID }}"
tanstack_portal_R2_SECRET_ACCESS_KEY: "{{ .secrets.tanstack_portal_R2_SECRET_ACCESS_KEY }}"
```

For staging's `app_server`, retain the left names and use these staging values:

```yaml
tanstack_portal_database_password: "{{ .secrets.staging_tanstack_portal_database_password }}"
tanstack_portal_R2_ACCESS_KEY_ID: "{{ .secrets.staging_tanstack_portal_R2_ACCESS_KEY_ID }}"
tanstack_portal_R2_SECRET_ACCESS_KEY: "{{ .secrets.staging_tanstack_portal_R2_SECRET_ACCESS_KEY }}"
```

`env:` holds production's non-secret settings; when `staging01` exists, `staging_env:` gives staging its own address and `staging_uploads_r2_bucket` gives it its own bucket (`every_server` fails for `staging01` without them).

In `inventories/servers.yml`, add a `tanstack_portal` entry to `deployed_image_tags.staging`, `deployed_image_tags.production`, `public_host_names.staging`, and `public_host_names.production`, using the reviewed image's full commit tag and distinct public host names. Follow your initial setup's account steps to add tunnel routing and Cloudflare Access protection for staging while keeping existing app routes intact.

Run `mmx validate` in the systems repository and review the changes and checklist entries before applying. Run the normal `every_server` procedure to create the new database, settings, and containers, and read MMX's output before moving on.

Follow `operating_guides/deploy_and_roll_back_an_app_release.md` for staging, production releases (including the approval setting), and rollbacks. The standard deploy command is:

```sh
./server_management_scripts/run_mmx_on_util01 run deploy --var environment_name=staging
```

That command deploys every configured app release in the selected environment, so check every app's tag first - don't accidentally ship another app's unapproved pending tag.

## Seed and verify staging

On staging only, run the seed in the tested image with staging's settings and secrets files, passing `FIXTURE_PASSWORD` through the protected process environment (replace `REVIEWED_COMMIT` with the deployed tag):

```sh
podman run --rm --network host \
  --env-file /etc/tanstack_portal/tanstack_portal_settings.env \
  --env-file /etc/tanstack_portal/tanstack_portal.env \
  --env APP_ENV=staging --env FIXTURE_PASSWORD \
  ghcr.io/example/tanstack-portal:REVIEWED_COMMIT \
  node scripts/manage.mjs seed-test-data
```

Run the seed twice and expect two fixture accounts, records, documents, and jobs. Workers may finish the fixture jobs before you inspect them, yielding `record_count=1` plus LF before you add further records. Never run staging seeds against production.

Verify shared sessions across two app servers using their private addresses:

```sh
python3 tests/check_portal.py \
  --server-a http://app001:8011 --server-b http://app002:8011 \
  --origin https://portal.example.com
```

Run this from a machine that can reach those private addresses, with `FIXTURE_PASSWORD` set in the environment; the script prints no cookies or passwords. Then repeat login, record editing, upload, download, report generation, and logout in a browser over public HTTPS, checking keyboard navigation and clear field labels.

## Switch, restore, and roll back

Keep web and job processes running during `switch_database_primary`. Follow `operating_guides/test_a_nodejs_app_during_a_database_switchover.md` for the driver check, and also exercise HTTP sessions, unique writes, file downloads, and background jobs across switches in both directions. Record failed requests and how long it takes until the next write succeeds. Never blindly resubmit a failed mutation - inspect saved data first to resolve uncertain results.

Repeat HTTP, job, and switch checks through transaction-mode PgBouncer when enabled. The job queue holds row locks inside a single transaction and uses no session lock, while migrations connect directly through the Stack's migration helper.

The first restore drill checks only `the_migrations_came_back` before app data exists. Once seeded, add checks for accounts, ownership, documents, and job output: save a manifest of row values, session hashes, pending jobs, completed output, and object checksums before backup, then compare the restored database against it. Restore object bytes into an isolated bucket and download every fixture to verify exact bytes, since a Postgres restore doesn't recover S3 objects.

An image rollback leaves additive migrations in place, so the title-only SQL shape must still work after migration `0002`. Use the Stack's normal rollback procedure and verify the actual running image on every app server rather than trusting inventory tags alone.

## Set the database connection budget

`DATABASE_POOL_MAX_CONNECTIONS` sets the maximum pool size per process (the example defaults to 4). Because the Stack passes the same `env` to web, jobs, and migration containers, set `DATABASE_POOL_MAX_CONNECTIONS: "2"` under `env` for web and migrations, and override it to 1 for the job container via `jobs_command: env DATABASE_POOL_MAX_CONNECTIONS=1 node scripts/manage.mjs jobs` (the Debian-based image includes `env`). For standalone runs, set the variable in the process environment. Set `WEB_CONCURRENCY=1` to run a single web worker, since each extra process opens its own pool.

On four 8-CPU servers, the default web concurrency and connection settings allow up to 144 connections including jobs, rising to 272 during a rolling deploy while old and new web processes overlap. With one app server, a web ceiling of 2, and a jobs ceiling of 1, steady use is at most 3 connections, rising to 5 during a rolling deploy. Add other apps, migrations, and system connections before comparing against PostgreSQL's connection limit. These numbers are connection ceilings, not measured request throughput.

## Production admission check

A Stack deployment passed public health, fixture sign-in, record creation, and reading back the saved record on one app server with a web ceiling of 2 PostgreSQL connections and a jobs ceiling of 1. Web and jobs used direct multi-host PostgreSQL URLs, and both synthetic seed passes succeeded against real private R2 storage. That admission check doesn't prove database switchover, silent-primary loss, replica reads, PgBouncer, browser release overlap, or memory sizing.

## Replica aggregate and database disruptions

Run the administrative report command inside the app container using the Stack's environment file:

```sh
node scripts/replica_report.mjs
```

The Stack's multi-host helper implements `prefer-standby`, since node-postgres doesn't support multi-host routing on its own. The command prints `connection_purpose`, `database_server_address`, `is_replica`, and `record_count`: the `read` connection uses `DATABASE_READ_URL`, while the `write` connection uses `DATABASE_URL` to report the primary's role and count without modifying data. Stale aggregates can safely read from the replica, while sessions, job reservations, and read-after-write flows stay on the primary. Because this aggregate spans all accounts, keep it administrative and never expose it as an unauthenticated HTTP endpoint.

Remove `statement_timeout` and `idle_in_transaction_session_timeout` from node-postgres startup options, and set statement and lock timeouts with `SET LOCAL` after `BEGIN` instead. Keep `query_timeout` to bound the client-side request.

In the shared two-server test on 2026-11-04, authenticated writes and reads ran every second with queued jobs every five seconds. Planned switches to the second database server and back recovered without restarting this example's web or job container. Under a silent database traffic drop, the standby promoted in 29.64 seconds. In the initial silent-loss run across the framework examples, ten recovered automatically while the old primary stayed isolated (Laravel needed a separate connection-timeout fix). When the isolated database came back, the failover keeper rejoined it as a replica without a manual Postgres restart. Note that the Stack procedure covers permanent replacement but doesn't yet have an explicit temporary-isolation return procedure.

## Real R2 upload checks

The production check on 2026-11-04 uploaded a 4,097-byte binary file and an 8 MiB binary file to real Cloudflare R2, and both authenticated downloads matched the original bytes and SHA-256 checksums. The larger file hit this example's 8 MiB cap (chosen to bound buffered request memory), so it didn't test a 20 MiB upload.

The test used `@aws-sdk/client-s3` 3.1161.0. Keep the account-specific `R2_ENDPOINT`, region `auto`, and path-style addressing in `lib/storage.mjs`. The pinned client worked with its default checksum settings and needed no checksum-calculation override. The example proxies private downloads through its authenticated `/documents/{id}` route rather than presigned URLs. These results apply to the pinned client and settings, not every checksum algorithm or an untested SDK upgrade.

The completed live check passed replica reporting both directly and through PgBouncer - the replica aggregate hit the standby while the writer connection hit the primary. Authenticated writes, reads, and background jobs kept working through PgBouncer after switches in both directions, with no web or job container restarts during the successful failover checks, and all eleven framework examples recovered while the unreachable primary remained isolated. Recovery times include proxy health checks and client queues rather than driver reconnect time alone. The 24-hour follow-up connection reading from the procedure is still pending.

## Browser release overlap and measured memory

The fixed example passed two live releases on 2026-11-04 where the second release changed asset names. All 3 old asset URLs returned HTTP 200 with the original bytes and correct content types directly from the new origin. The signed-in page from the old release saved a record without reloading, and an independent authenticated request read it back. Because this fixture only has one page, its in-page actions don't cover lazy navigation to another client route - test those separately if your app uses them.

The final production memory check on 2026-11-04 ran one web worker and one jobs process on the same Debian 13 x86-64 server with 1,533 records in the database. RSS (resident process memory) includes master and worker processes:

| Process group | Warm idle RSS, MiB | Observed load peak RSS, MiB |
| --- | ---: | ---: |
| Web | 137.7 | 245.6 |
| Jobs | 86.7 | 86.7 |

The sampler polled each process group every 100 ms for about 18 seconds under a short load of four read clients plus one client queuing twelve reports and uploading two 8 MiB files (with database-disruption traffic and test-browser polling stopped first). All measured processes ran on the same app server through transaction-mode PgBouncer with the connection limits above.

For conservative RAM planning, reserve 722.4 MiB per app - two peak web generations plus one jobs generation, with 25% headroom. Setting aside 1 GiB for shared services and leaving 10% of server RAM free fits 3 such apps in 4 GiB or 18 in 16 GiB. Those are RAM-only estimates for the measured worker counts, not load-tested app ceilings; CPU, data growth, and PostgreSQL or PgBouncer capacity can tighten the limit first. Because RSS can double-count shared pages, the model errs on the safe side - don't swap in the Stack's CPU-count default for the explicit worker count measured here.

For laptop test data, run migrations against your local PostgreSQL database and local bucket, then run:

```sh
APP_ENV=development node scripts/manage.mjs seed-test-data
```

`node scripts/manage.mjs seed-test-data --accounts 200000` generates enough synthetic rows to surface slow queries. The default is two accounts; larger counts add accounts and owned records without extra documents or reports. Keep production data on production servers, and add any missing data shape to the seed or a test instead.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
