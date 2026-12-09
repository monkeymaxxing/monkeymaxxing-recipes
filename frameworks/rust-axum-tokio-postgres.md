---
id: rust-axum-tokio-postgres
title: Run Rust with Axum and tokio-postgres
category: frameworks
applies_to: [multi-server, one-server]
summary: Gets a Rust app ready to deploy. The app finds the writable database server itself.
author: monkeymaxxing
vetted_on: 2026-11-25
vetted_against:
  multi-server: v0.1.0
vetted_method: live-checkpoint
---

# Run Rust with Axum and tokio-postgres

This guide shows how to deploy a Rust app built with Axum and tokio-postgres on the Monkeymaxxing Stack, following its database and deployment rules. The example app is a customer portal that handles accounts, private records, document uploads, and background reports, and you can copy its [working files](rust-axum-tokio-postgres/README.md) straight into your own app repository.

Local checks, isolated Linux integration tests, and native database reconnection passed before packaging; the [test record](rust-axum-tokio-postgres/test-record.md) lists the exact versions and limits. Initial Stack admission, real R2 fixture creation, and public HTTPS sign-in and record writes also passed, while browser checks, full uploads and downloads, PgBouncer, and Stack recovery still require separate proof.

## Start with the app copy

Copy all of `frameworks/rust-axum-tokio-postgres/` into your app repository, keeping `migrations/` inside it because the compiler embeds those SQL files into the binary. Use Rust 1.99.1 with the committed dependency lockfiles, then run these checks from the copied directory:

```sh
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
cargo fmt --check
cargo build --locked
```

These unit tests don't need any external services. If your shell leaves `TMPDIR` unset, set it to a writable temporary directory first. Run the [service checks](rust-axum-tokio-postgres/testing.md) on an isolated integration host with dedicated test resources, because they create synthetic accounts and files.

## Supply settings

Provide all configuration through protected process environment settings or the Stack's vault. Do not put credentials in source files, shell history, command arguments, or reports. The app expects the buckets and credentials to exist already and won't create them.

| Variable | Required value |
| --- | --- |
| `DATABASE_URL` | Stack-generated multi-host writer URL, including `target_session_attrs=read-write&connect_timeout=3` |
| `APP_ORIGIN` | Exact HTTPS origin without a trailing slash, such as `https://rust-portal.example.com` |
| `PORT` | Web port selected by the Stack from the app's two configured ports |
| `WEB_CONCURRENCY` | Positive CPU count supplied by the Stack to web containers |
| `R2_ENDPOINT` | S3 endpoint, such as `https://example-account-id.r2.cloudflarestorage.com` |
| `R2_BUCKET` | Existing private bucket for the selected app and environment |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Credentials restricted to the selected bucket |
| `APP_ENV` | `development` or `staging` when running the synthetic seed |
| `FIXTURE_PASSWORD` | Runtime-only seed and check password, 12 to 72 bytes |

Run `customer_portal migrate` before starting the web and job processes, then use `customer_portal web` for HTTP traffic and `customer_portal jobs` for background reports. Only the web and seed commands require object-storage settings.

To load test data into a development or staging database and bucket, set `APP_ENV=staging`, pass `FIXTURE_PASSWORD` through the protected environment, and run `customer_portal seed-test-data` twice before workers start. Running it twice verifies idempotency and should leave two accounts, records, documents, and pending reports. Check the [fixture table](rust-axum-tokio-postgres/README.md#synthetic-staging-fixture) for exact seed values, and use `testing.md` in the example directory for ownership and hash checks.

Next, open the configured HTTPS origin and walk through registering, editing a record, uploading and downloading a document, requesting a report, and logging out. Browser cookies require HTTPS, and every POST request must send the exact `APP_ORIGIN` in its `Origin` header. Uploads are capped at 5 MiB to bound memory per request. This example omits email verification, password recovery, and account administration. All responses send `Cache-Control: no-store`, and the app needs no separate static assets - the container image includes an empty `/app/assets` directory just to satisfy the Stack's asset-copy step.

## Database reconnection

tokio-postgres accepts the Stack's multi-host URL unchanged. The `database_config` function in `src/main.rs` enables TCP keepalive with a 30-second idle period, and the bb8 pool validates connections and opens replacements through tokio-postgres with a five-second checkout deadline. `PGOPTIONS` is copied explicitly into the driver configuration so migration lock timeouts reach Postgres. Tokio uses `WEB_CONCURRENCY` to size its runtime threads, and bcrypt hashing runs inside `spawn_blocking` so it doesn't block the async runtime.

The portal sends all HTTP reads to the primary because sessions and immediate CRUD responses need to see recent writes. `DATABASE_READ_URL` is used only by the explicit replica report command below, since tokio-postgres doesn't support `prefer-standby`. Because the driver handles host selection natively, the app doesn't need a Node.js helper or extra primary-selection service; see the [driver guide](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/files_for_your_app/database_driver_finds_the_primary.md#rust) for the native settings.

`/healthz` requires a working database with migration 0002 applied and times out after two seconds, while ordinary database requests have a twelve-second deadline. Each process defaults to at most eight database connections, so remember to count both web and job pools across all app servers when checking PostgreSQL connection capacity. If a mutation fails, the app returns an error without replaying it, because a lost reply doesn't tell you whether the write committed. Reconcile the stored state before resubmitting an uncertain mutation.

The report worker polls Postgres and claims jobs with `FOR UPDATE SKIP LOCKED`, committing the report output and completion state in the same transaction. If a worker is interrupted mid-job, the transaction rolls back and leaves the report available for another worker. Because the worker needs neither `LISTEN` nor session-level advisory locks, `jobs_connect_directly_to_postgres` stays `false`. The live PgBouncer check results are recorded below.

## Prepare an additional app on a running Stack

The steps below prepare this app for deployment alongside existing apps on a running Stack. Review every edited systems file before running server commands, and keep existing app entries, image tags, host names, secrets, and production data intact. Check the running system's Stack version before applying these settings. This example uses `customer_portal_rust` as both the app key and database name, and picks `[8005, 8006]` from the 8001-8099 range - substitute any two unused ports if those are taken.

### Build and publish the image

On your Linux build host, run these commands from the copied app directory at a reviewed commit:

```sh
release=$(git rev-parse HEAD)
podman build --platform linux/amd64 --build-arg RELEASE="$release" \
  --tag "ghcr.io/example/customer_portal_rust:$release" .
podman push "ghcr.io/example/customer_portal_rust:$release"
podman manifest inspect "ghcr.io/example/customer_portal_rust:$release"
```

Replace `ghcr.io/example/customer_portal_rust` with your own registry path before running those commands, and adjust `--platform` if your servers aren't Linux amd64. Record the app commit, image digest, compiler versions, and dependency lockfile hashes. The image uses distroless cc Debian 13 (providing glibc, libgcc, and CA certificates) and runs as a non-root user with a default command of `customer_portal web` and no entrypoint, so you can run migrations, jobs, and staging seeds from the same image simply by overriding the command.

### Edit the systems repository

In `mmx_project_settings.yml`, merge this entry under the existing `vars.apps`:

```yaml
vars:
  apps:
    customer_portal_rust:
      image: ghcr.io/example/customer_portal_rust
      web_ports: [8005, 8006]
      health_url_path: /healthz
      migration_command: customer_portal migrate
      jobs_command: customer_portal jobs
      jobs_connect_directly_to_postgres: false
      asset_directory: /app/assets
      database_name: customer_portal_rust
      database_connections_per_worker_process: 2
      env:
        APP_ORIGIN: https://rust-portal.example.com
        DATABASE_POOL_MAX_CONNECTIONS: "2"
        R2_ENDPOINT: https://example-account-id.r2.cloudflarestorage.com
      staging_env:
        APP_ORIGIN: https://staging.rust-portal.example.com
      secrets_from_vault:
        R2_ACCESS_KEY_ID:
          where_the_value_comes_from: generated_by_the_setup
        R2_SECRET_ACCESS_KEY:
          where_the_value_comes_from: generated_by_the_setup
      production_uploads_r2_bucket: example-customer-portal-rust-production
      production_uploads_r2_key_variables:
        access_key_id: R2_ACCESS_KEY_ID
        secret_access_key: R2_SECRET_ACCESS_KEY
      restore_drill_check_queries:
        - name: the_migrations_came_back
          sql: select count(*) = 2 from schema_migrations where version in ('0001_portal.sql', '0002_record_descriptions.sql')
```

Leave `writable_temporary_directories` out because the app writes only to `/tmp`, which is always writable. Create separate production and staging buckets using the Stack's [account setup in chapter 4 (set up your accounts and lock your key server)](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/04_set_up_your_accounts_and_lock_your_key_server.md). Also leave `R2_BUCKET` out of `env` and `staging_env`: the Stack populates it automatically from `production_uploads_r2_bucket` (and `staging_uploads_r2_bucket` on `staging01`), and `every_server` rejects configs that set `R2_BUCKET` manually. Extend your existing uploads-backup read credential to include the new production bucket - or configure the uploads-backup bucket and credentials first if backups were disabled - and set `vars.backups.uploads_backup_runs_on: [util_server]` once they're ready. See the [uploads recovery procedure](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/restore_an_uploaded_file.md) for how object versions are restored separately from Postgres.

The setup command (`set-up-outside-services`) generates these vault keys automatically, so nobody adds them by hand:

| Production key | Staging key | Content |
| --- | --- | --- |
| `customer_portal_rust_database_password` | `staging_customer_portal_rust_database_password` | A generated database password for each environment |
| `customer_portal_rust_R2_ACCESS_KEY_ID` | `staging_customer_portal_rust_R2_ACCESS_KEY_ID` | Access key ID of the bucket-scoped R2 key |
| `customer_portal_rust_R2_SECRET_ACCESS_KEY` | `staging_customer_portal_rust_R2_SECRET_ACCESS_KEY` | Secret of the bucket-scoped R2 key |

In `playbooks/every_server.yml`, add these lines under `app_secrets` for production's `app_server` and `jobs_server` roles:

```yaml
customer_portal_rust_database_password: "{{ .secrets.customer_portal_rust_database_password }}"
customer_portal_rust_R2_ACCESS_KEY_ID: "{{ .secrets.customer_portal_rust_R2_ACCESS_KEY_ID }}"
customer_portal_rust_R2_SECRET_ACCESS_KEY: "{{ .secrets.customer_portal_rust_R2_SECRET_ACCESS_KEY }}"
```

For `app_server_on_staging01`, keep the same left-hand names and point the right-hand side at the `staging_` vault keys:

```yaml
customer_portal_rust_database_password: "{{ .secrets.staging_customer_portal_rust_database_password }}"
customer_portal_rust_R2_ACCESS_KEY_ID: "{{ .secrets.staging_customer_portal_rust_R2_ACCESS_KEY_ID }}"
customer_portal_rust_R2_SECRET_ACCESS_KEY: "{{ .secrets.staging_customer_portal_rust_R2_SECRET_ACCESS_KEY }}"
```

`env:` holds production's plain settings. If you run `staging01`, `staging_env:` gives staging its own `APP_ORIGIN` (as shown above) and `staging_uploads_r2_bucket` gives it its own bucket; `every_server` refuses to configure `staging01` without both.

Next, extend each `database_server` role's `database_passwords` mapping in `playbooks/every_server.yml`:

```yaml
# Production mapping:
customer_portal_rust: "{{ .secrets.customer_portal_rust_database_password }}"
# Staging mapping, in its separate role call:
customer_portal_rust: "{{ .secrets.staging_customer_portal_rust_database_password }}"
```

In `playbooks/end_connections_that_use_an_old_database_password.yml`, add the app to both the production and staging `database_passwords` inputs and outputs, using the production vault key for production and the `staging_` key for staging. The rotation procedure relies on those mappings to validate the app's password later. Do not edit role implementations or database URLs.

In `inventories/servers.yml`, merge these entries under the existing `vars` maps:

```yaml
vars:
  deployed_image_tags:
    production:
      customer_portal_rust: REPLACE_WITH_FULL_REVIEWED_APP_COMMIT
    staging:
      customer_portal_rust: REPLACE_WITH_FULL_REVIEWED_APP_COMMIT
  public_host_names:
    production:
      customer_portal_rust: rust-portal.example.com
    staging:
      customer_portal_rust: staging.rust-portal.example.com
```

Use the published app commit as each image tag, leave unrelated apps' tags untouched, and make sure the Stack's existing registry credential can pull the image.

### Prepare Cloudflare routing

The Stack uses locally managed tunnels and renders tunnel routes from your inventory host names during `every_server`, so an additional app needs no new tunnel or tunnel token. Leave `roles/tunnel_connector_and_caddy/files/cloudflared_config.yml` unchanged. Each rendered route forwards requests to `http://localhost:80` while preserving the `Host` header, where Caddy routes traffic to the right app by host name; do not send requests directly to a container port.

Before adding DNS records, confirm that `rust-portal.example.com` has no conflicting record. Create a proxied CNAME for `rust-portal.example.com` pointing to the existing production tunnel's `TUNNEL_ID.cfargotunnel.com`, and if you run staging, create a matching CNAME for `staging.rust-portal.example.com` pointing to staging's tunnel ID. Put a self-hosted Access application in front of the staging host using your existing company policy and staging service token, and verify that your existing cache rule covers the new hosts and respects the app's `Cache-Control` headers. See the [tunnel and Access instructions in chapter 5 (put your site behind Cloudflare and lock your private pages)](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/05_put_your_site_behind_cloudflare_and_lock_your_private_pages.md) for the full routing and cache policy.

### Review the future server run

Run `mmx validate` in the edited systems repository, then review, commit (including the encrypted vault), and push your changes through the team's normal workflow. The app repository and systems repository move in separate commits, and pushing changes no server by itself.

Adding an entry under `vars.apps` makes the app available in every configured environment, so the initial configuration run can start both staging and production. Get approval for that scope before running `every_server`. From the systems repository, the deployment agent runs:

```sh
./server_management_scripts/run_mmx_on_util01 run every_server
```

Check MMX's output before moving on. First-start configuration runs migrations before starting the new app, after which you should verify `/healthz` and the deployed release on every app server. Run the first restore drill with only `the_migrations_came_back` for this app, and add the data queries from the example's `testing.md` once real data exists. For later releases, follow [Deploy and roll back](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/deploy_and_roll_back_an_app_release.md), which deploys and verifies staging before releasing to production (pausing for human approval when `production_releases_wait_for_a_persons_approval` is true). Rolling back switches to the previous image tag while leaving additive migrations applied.

## Verify the running app

Follow the example's [service checks](rust-axum-tokio-postgres/testing.md) and run `check_portal.py` from a host that can reach two private web instances. Because key servers can reach production only over SSH, run this from an assigned integration host with application-network access, passing `FIXTURE_PASSWORD` through the environment:

```sh
python3 check_portal.py \
  --server-a http://app001:8005 \
  --server-b http://app002:8005 \
  --origin https://rust-portal.example.com
```

Use each app server's actual live port, since a later deploy can switch the app to its second configured port. The script prints only a success message or a failed assertion, and leaves synthetic data behind for restore inspection. Next, repeat the account, record, file, report, and logout flow in a browser over public HTTPS, confirming that sessions work across app servers and that logging out revokes the cookie on the other server.

Keep web and worker processes running while you run `switch_database_primary` to the replica and back, recording process identities, unique write titles, HTTP outcomes, and how long it takes for a fresh write to succeed. Check sessions, ownership, and queued reports after each switch, and never treat the Node switchover helper as proof for a Go or Rust app. After enabling transaction-mode PgBouncer, repeat the HTTP, job, and switchover checks. Record real R2 authorization and exact downloaded bytes separately from S3Mock results, and prove database backup recovery and uploaded-file recovery separately before claiming Stack recovery.

## Set the database connection budget

`DATABASE_POOL_MAX_CONNECTIONS` sets the maximum pool size per process (defaulting to 8 in the example). Set `DATABASE_POOL_MAX_CONNECTIONS: "2"` under `env` and `database_connections_per_worker_process: 2` in the Stack app entry as shown above. Because the Stack passes the same `env` to web, jobs, and migration containers, the job container also gets a two-connection limit. For standalone runs, pass the variable through the process environment rather than `env`, since distroless images don't include an `env` executable. Set `WEB_CONCURRENCY=1` to keep a single web worker, as each extra worker process opens its own pool.

With the default 8-connection web and jobs pools across four servers, the app can open up to 64 connections in steady state and up to 96 during a rolling release when old and new web processes overlap. On a single app server with a web limit of two and a jobs limit of two, steady use stays at or below four connections, rising to six during a release overlap. Add other apps, migrations, and system connections before comparing with your PostgreSQL capacity, and remember that these numbers are connection allowances rather than measured request throughput.

## Production admission check

A Stack deployment passed public health checks, fixture sign-in, record creation, and reading the saved record back. That run used one app server with a two-connection web allowance and a one-connection jobs allowance, connecting web and jobs through direct multi-host PostgreSQL URLs, and completed both synthetic seed passes against real private R2 storage. This admission check doesn't cover database switchover, silent-primary loss, replica reads, PgBouncer, browser release overlap, or memory sizing.

## Replica aggregate and database disruptions

Run the administrative report command inside the app container with the Stack's environment file:

```sh
replica_report
```

Because tokio-postgres doesn't support `prefer-standby`, the small selector in `examples/replica_report.rs` probes each host in the URL, keeps a standby connection when available, and falls back to a reachable primary. The command prints `connection_purpose`, `database_server_address`, `is_replica`, and `record_count`, using `DATABASE_READ_URL` for the `read` connection and `DATABASE_URL` for the `write` connection (which only reports the primary's role and count without changing data). A stale aggregate can safely read from a replica, while account sessions, job reservations, and reads after a write must stay on the primary. Because this aggregate spans all accounts, treat the command as administrative and never expose it as an unauthenticated HTTP endpoint.

PgBouncer tracks named prepared statements with `max_prepared_statements = 200`, so this example needed no prepared-statement changes.

During the shared two-server test on 2026-11-04 (running authenticated writes and reads every second and queueing jobs every five seconds), planned switches to the second server and back recovered without restarting the web or job container. A silent database traffic drop promoted the standby in 29.64 seconds, and ten of the tested examples recovered automatically while the old primary stayed isolated (only Laravel needed a separate connection-timeout fix). When the isolated database returned, the failover keeper safely rejoined it as a replica without a manual Postgres restart. Note that the system procedure covers permanent replacement but doesn't yet define an explicit procedure for a temporarily isolated node returning.

## Real R2 upload checks

The production check on 2026-11-04 uploaded both a 4,097-byte binary file and a 5 MiB binary file to real Cloudflare R2, and both authenticated downloads matched the original bytes and SHA-256 checksums. The larger upload matched this example's 5 MiB limit (which bounds buffered request memory) rather than testing a 20 MiB upload.

This example uses the `rust-s3` client with standard PutObject behavior rather than the AWS Rust SDK; keep the account-specific `R2_ENDPOINT`, region `auto`, and path-style addressing in `src/storage.rs`. Private downloads are proxied through the authenticated `/documents/{id}` route with no presigned-download route. These results apply to the pinned client and settings, not to every checksum algorithm or an untested SDK upgrade.

The completed live check also passed replica reporting both directly and through PgBouncer, confirming that the replica aggregate reached the standby while the writer connection reached the primary. Authenticated writes, reads, and background jobs kept working through PgBouncer after switches in both directions, and no web or job container restarted during failover. All eleven tested examples recovered while the dropped primary remained isolated. Note that the recovery timings include proxy health checks and client queues rather than driver reconnect time alone, and the procedure's follow-up connection reading one day later is still pending.

## Browser release overlap and measured memory

Because this example has no external JavaScript or CSS, a form rendered before a live release still saved its record after the release rolled out, an independent request read that record back, and normal form navigation reloaded the document. The fixture has only one application page, so these in-page checks don't cover lazy navigation to another client route; test those routes separately if your app uses them.

The final production memory check on 2026-11-04 ran one web worker and one jobs process on the same Debian 13 x86-64 server with 1,558 records in the database. RSS (resident set size) measures resident process memory across both master and worker processes. The warm-idle and observed-load peaks were:

| Process group | Warm idle RSS, MiB | Observed load peak RSS, MiB |
| --- | ---: | ---: |
| Web | 8.8 | 22.7 |
| Jobs | 5.7 | 5.7 |

The sampler read each process group every 100 ms for about 18 seconds under a short burst of four read clients plus one client queueing twelve reports and uploading two files at the application limit, after stopping the database-disruption workload and test-browser polling. All measured processes ran on the same app server with transaction-mode PgBouncer and the explicit connection limits above.

For conservative RAM planning, reserve 63.7 MiB per app - enough for two overlapping peak web generations, one jobs generation, and 25% headroom. Setting aside 1 GiB for shared services and keeping 10% of server RAM free leaves room for about 41 apps like this on a 4 GiB server, or 215 on a 16 GiB server. Those are RAM-only projections at these explicit worker and thread settings, not load-tested app counts: CPU, data growth, and PostgreSQL or PgBouncer capacity can tighten the limit earlier. Because RSS can double-count shared memory pages, this estimate is conservative, but do not substitute the Stack's CPU-count default for the explicit worker count measured here.

To generate laptop test data, run migrations against your local PostgreSQL database and local bucket, then run:

```sh
APP_ENV=development customer_portal seed-test-data
```

By default, `seed-test-data` creates two accounts. Passing `customer_portal seed-test-data --accounts 200000` creates enough synthetic rows to surface slow queries, adding accounts and owned records without extra documents or reports. Keep production data on production servers, and add any missing data shapes to the seed or a test instead.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
