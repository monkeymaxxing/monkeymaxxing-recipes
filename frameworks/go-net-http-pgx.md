---
id: go-net-http-pgx
title: Run Go with net/http and pgx
category: frameworks
applies_to: [multi-server, one-server]
summary: Gets a Go app ready to deploy. pgx reads the database address list as it is and finds the writable database server itself.
author: monkeymaxxing
vetted_on: 2026-11-25
vetted_against:
  multi-server: v0.1.0
vetted_method: live-checkpoint
---

# Run Go with net/http and pgx

This guide shows how a Go app built with `net/http` and `pgx` fits the Stack's database and deployment rules. The example customer portal covers accounts, private records, document uploads, and background reports, and you can copy its [working files](go-net-http-pgx/README.md) straight into your app repository.

Local checks, isolated Linux integration tests, and native database reconnection all passed before packaging; the [test record](go-net-http-pgx/test-record.md) lists versions and limits. Stack admission, real R2 fixture creation, and public HTTPS sign-in and record writes also passed, while browser checks, full upload/download flows, PgBouncer, and Stack recovery still need separate proof.

## Start with the app copy

Copy all of `frameworks/go-net-http-pgx/` into your app repository, keeping `migrations/` inside the copy because the compiler embeds the SQL files into the binary. Using Go 1.27.4 and the committed lockfiles, run from the copied directory:

```sh
go test ./...
go vet ./...
go build -o "$TMPDIR/customer_portal_go" .
```

These unit tests need no external services; set `TMPDIR` to a writable directory if your shell leaves it unset. Run the [service checks](go-net-http-pgx/testing.md) on an isolated integration host using dedicated test resources, since they create synthetic accounts and files.

## Supply settings

Supply credentials through a protected process environment or the Stack's vault - never in source files, shell history, command arguments, or reports. The app expects the bucket and credentials to exist already and doesn't create them.

| Variable | Required value |
| --- | --- |
| `DATABASE_URL` | Stack-generated multi-host writer URL, including `target_session_attrs=read-write&connect_timeout=3` |
| `APP_ORIGIN` | Exact HTTPS origin without a trailing slash, such as `https://go-portal.example.com` |
| `PORT` | Web port selected by the Stack from the app's two ports |
| `WEB_CONCURRENCY` | Positive CPU count supplied by the Stack to web containers |
| `R2_ENDPOINT` | S3 endpoint, such as `https://example-account-id.r2.cloudflarestorage.com` |
| `R2_BUCKET` | Existing private bucket for the selected app and environment |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Credentials restricted to the selected bucket |
| `APP_ENV` | `development` or `staging` when running the synthetic seed |
| `FIXTURE_PASSWORD` | Runtime-only seed/check password, 12 to 72 bytes |

Run `customer_portal migrate` before starting the web (`customer_portal web`) and report worker (`customer_portal jobs`) processes. Only the `web` and `seed-test-data` commands need object-storage settings. To load synthetic staging data, set `APP_ENV=staging` and pass `FIXTURE_PASSWORD` through the protected environment, then run `customer_portal seed-test-data` twice before workers start against a development or staging database and bucket. You should end up with two accounts, two records, two documents, and two pending reports. The [fixture table](go-net-http-pgx/README.md#synthetic-staging-fixture) lists the exact seed values, and `testing.md` covers ownership and hash checks.

Open the configured HTTPS origin to register, edit a record, upload and download a document, request a report, and log out. Browser cookies require HTTPS, and every `POST` must send the exact `APP_ORIGIN` in its `Origin` header. Uploads are capped at 5 MiB to bound memory per request. The example omits email verification, password recovery, and account administration. All responses send `Cache-Control: no-store`, and because no separate static assets are needed, the image ships an empty `/app/assets` directory to satisfy the Stack's asset-copy step.

## Database reconnection

`pgx` accepts the Stack's multi-host URL unchanged. In `main.go`, `databaseConfig` enables TCP keepalive using the host's timing, and `pgxpool` replaces broken connections by trying the listed hosts until it finds a writable server. Go applies `WEB_CONCURRENCY` to `GOMAXPROCS` and handles concurrent requests in goroutines.

HTTP reads stay on the primary so sessions and immediate CRUD responses see recent writes; only the explicit replica report command below uses `DATABASE_READ_URL`. Although `pgx` supports preferred-standby selection, the portal doesn't route HTTP reads to replicas. Because `pgx` handles primary discovery natively, no Node.js helper or extra routing service is needed - the [driver guide](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/files_for_your_app/database_driver_finds_the_primary.md#go) explains the native settings.

`/healthz` checks for a working database and migration `0002` within 2 seconds, ordinary database requests have a 12-second deadline, and each process defaults to at most 8 database connections. Count both web and job pools across every app server when sizing database capacity. Failed mutations return an error without retrying because a write can commit even when its reply is lost; reconcile the stored state before resubmitting.

The report worker polls Postgres and locks one job at a time with `FOR UPDATE SKIP LOCKED`, committing report output and completion inside the same transaction so an interrupted run leaves the job available for another worker. Because the worker needs neither `LISTEN` nor session-level advisory locks, `jobs_connect_directly_to_postgres` stays `false`. The live PgBouncer check is recorded below.

## Prepare an additional app on a running Stack

The steps below prepare a deployment. Review all changed systems files before running server commands, preserve existing app entries, image tags, host names, secrets, and production data, and check the running system's Stack version first. This example uses `customer_portal_go` as the app key and database name and reserves unused ports `[8003, 8004]` from the 8001-8099 range.

### Build and publish the image

From the copied app directory on your Linux build host, at a reviewed commit, run:

```sh
release=$(git rev-parse HEAD)
podman build --platform linux/amd64 --build-arg RELEASE="$release" \
  --tag "ghcr.io/example/customer_portal_go:$release" .
podman push "ghcr.io/example/customer_portal_go:$release"
podman manifest inspect "ghcr.io/example/customer_portal_go:$release"
```

Replace `ghcr.io/example/customer_portal_go` with your registry path before running those commands, and adjust `--platform` if your servers aren't Linux `amd64`. Record the app commit, image digest, compiler version, and dependency lockfile hashes. The recipe builds a static binary on distroless static Debian 13 running as non-root with `customer_portal web` as its default command and no entrypoint, so the same image runs migrations, jobs, and staging seeds simply by overriding the command.

### Edit the systems repository

In `mmx_project_settings.yml`, merge this entry under the existing `vars.apps`:

```yaml
vars:
  apps:
    customer_portal_go:
      image: ghcr.io/example/customer_portal_go
      web_ports: [8003, 8004]
      health_url_path: /healthz
      migration_command: customer_portal migrate
      jobs_command: customer_portal jobs
      jobs_connect_directly_to_postgres: false
      asset_directory: /app/assets
      database_name: customer_portal_go
      database_connections_per_worker_process: 2
      env:
        DATABASE_POOL_MAX_CONNECTIONS: "2"
        APP_ORIGIN: https://go-portal.example.com
        R2_ENDPOINT: https://example-account-id.r2.cloudflarestorage.com
      staging_env:
        APP_ORIGIN: https://staging.go-portal.example.com
      secrets_from_vault:
        R2_ACCESS_KEY_ID:
          where_the_value_comes_from: generated_by_the_setup
        R2_SECRET_ACCESS_KEY:
          where_the_value_comes_from: generated_by_the_setup
      production_uploads_r2_bucket: example-customer-portal-go-production
      production_uploads_r2_key_variables:
        access_key_id: R2_ACCESS_KEY_ID
        secret_access_key: R2_SECRET_ACCESS_KEY
      restore_drill_check_queries:
        - name: the_migrations_came_back
          sql: select count(*) = 2 from schema_migrations where version in ('0001_portal.sql', '0002_record_descriptions.sql')
```

Create separate production and staging buckets using the Stack's [account setup in chapter 4 (set up your accounts and lock your key server)](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/04_set_up_your_accounts_and_lock_your_key_server.md). Leave `R2_BUCKET` out of `env`: the Stack populates it from `production_uploads_r2_bucket` (and from `staging_uploads_r2_bucket` on `staging01`), and `every_server` refuses `R2_BUCKET` in `env` or `staging_env`. Extend the existing uploads-backup read credential to include the production bucket; if uploads backups were disabled, configure the backup bucket and credentials first and set `vars.backups.uploads_backup_runs_on: [util_server]`. The [uploads recovery procedure](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/restore_an_uploaded_file.md) explains how object versions are restored separately from Postgres.

`set-up-outside-services` creates these vault keys automatically - don't add them by hand:

| Production key | Staging key | Content |
| --- | --- | --- |
| `customer_portal_go_database_password` | `staging_customer_portal_go_database_password` | A generated database password for each environment |
| `customer_portal_go_R2_ACCESS_KEY_ID` | `staging_customer_portal_go_R2_ACCESS_KEY_ID` | Access key ID of the bucket-scoped R2 key |
| `customer_portal_go_R2_SECRET_ACCESS_KEY` | `staging_customer_portal_go_R2_SECRET_ACCESS_KEY` | Secret of the bucket-scoped R2 key |

In `playbooks/every_server.yml`, extend production's `app_server` and `jobs_server` role inputs under `app_secrets`:

```yaml
customer_portal_go_database_password: "{{ .secrets.customer_portal_go_database_password }}"
customer_portal_go_R2_ACCESS_KEY_ID: "{{ .secrets.customer_portal_go_R2_ACCESS_KEY_ID }}"
customer_portal_go_R2_SECRET_ACCESS_KEY: "{{ .secrets.customer_portal_go_R2_SECRET_ACCESS_KEY }}"
```

For `app_server_on_staging01`, keep the left-hand names and use `staging_` vault keys on the right.
For example:

```yaml
customer_portal_go_database_password: "{{ .secrets.staging_customer_portal_go_database_password }}"
customer_portal_go_R2_ACCESS_KEY_ID: "{{ .secrets.staging_customer_portal_go_R2_ACCESS_KEY_ID }}"
customer_portal_go_R2_SECRET_ACCESS_KEY: "{{ .secrets.staging_customer_portal_go_R2_SECRET_ACCESS_KEY }}"
```

`env:` holds production's plain settings. With staging01, `staging_env:` gives staging its own address, as above, and `staging_uploads_r2_bucket` its own bucket; `every_server` refuses staging01 without them.

Also extend each `database_server` role's `database_passwords` mapping in `playbooks/every_server.yml`:

```yaml
# Production mapping:
customer_portal_go: "{{ .secrets.customer_portal_go_database_password }}"
# Staging mapping, in its separate role call:
customer_portal_go: "{{ .secrets.staging_customer_portal_go_database_password }}"
```

In `playbooks/end_connections_that_use_an_old_database_password.yml`, add `customer_portal_go` to both the production and staging `database_passwords` inputs and outputs (using the production vault key for production and the `staging_` key for staging) so password rotation can validate the app's password later. Leave role implementations and database URLs unchanged.

In `inventories/servers.yml`, merge these entries under the existing `vars` maps:

```yaml
vars:
  deployed_image_tags:
    production:
      customer_portal_go: REPLACE_WITH_FULL_REVIEWED_APP_COMMIT
    staging:
      customer_portal_go: REPLACE_WITH_FULL_REVIEWED_APP_COMMIT
  public_host_names:
    production:
      customer_portal_go: go-portal.example.com
    staging:
      customer_portal_go: staging.go-portal.example.com
```

Use the published app commit as each image tag, keep unrelated apps' tags unchanged, and make sure the Stack's existing registry credential can pull the image.

### Prepare Cloudflare routing

The Stack uses locally managed tunnels and renders tunnel routes from inventory host names during `every_server`, so an additional app needs no new tunnel or tunnel token. Leave `roles/tunnel_connector_and_caddy/files/cloudflared_config.yml` unchanged. Each rendered route forwards to `http://localhost:80`, where Caddy routes by the preserved `Host` header - don't send traffic straight to a container port.

Confirm that `go-portal.example.com` has no conflicting DNS record, then create a proxied CNAME pointing to the existing production tunnel's `TUNNEL_ID.cfargotunnel.com` (and do the same for `staging.go-portal.example.com` using staging's tunnel ID). Add a self-hosted Access application for the staging host using your existing company policy and staging service token, and check that your cache rule covers the new hosts and honors the app's `Cache-Control` headers. The [tunnel and Access instructions in chapter 5 (put your site behind Cloudflare and lock your private pages)](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/05_put_your_site_behind_cloudflare_and_lock_your_private_pages.md) cover the routing and cache policy.

### Review the future server run

Run `mmx validate` in the edited systems repository, review and commit your changes (including the encrypted vault), and push through your normal workflow. App and systems commits live in separate repositories, and pushing alone changes no servers.

Adding an entry under `vars.apps` exposes the app in every configured environment, so the initial `every_server` run can start production as well as staging. Get approval for that scope before running `every_server`:

```sh
./server_management_scripts/run_mmx_on_util01 run every_server
```

Read MMX's output before continuing; the first run applies migrations before starting the new app. Verify `/healthz` and the running release on every app server, and run the first restore drill with only `the_migrations_came_back` for this app before adding the data queries from `testing.md` once data exists. For later releases, follow [Deploy and roll back](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/deploy_and_roll_back_an_app_release.md), which deploys and verifies staging before releasing to production (waiting for human approval when `production_releases_wait_for_a_persons_approval` is true). Rollback switches back to the previous image tag while leaving additive migrations in place.

## Verify the running app

Follow the example's [service checks](go-net-http-pgx/testing.md). Run `check_portal.py` from an assigned integration host with application-network access to two private web instances (key servers can reach production SSH only), supplying `FIXTURE_PASSWORD` through the environment:

```sh
python3 check_portal.py \
  --server-a http://app001:8003 \
  --server-b http://app002:8003 \
  --origin https://go-portal.example.com
```

Point each flag at that server's active port, since a later deploy can switch to the second configured port. The script prints only success or a failed assertion and leaves synthetic data behind for restore inspection. Repeat the account, record, file, report, and logout flow in a browser over public HTTPS, confirming that sessions work across app servers and that logging out revokes the cookie on the other server.

Keep web and worker processes running during `switch_database_primary` in both directions. Record process IDs, unique write titles, HTTP outcomes, and the time until a fresh write succeeds, then check sessions, ownership, and queued reports after each switch. Don't treat the Node switchover helper as proof for a Go or Rust app. After enabling transaction-mode PgBouncer, repeat the HTTP, job, and switchover checks. Record real R2 authorization and downloaded bytes separately from S3Mock results, and prove database recovery and uploaded-file recovery separately before claiming full Stack recovery.

## Set the database connection budget

`DATABASE_POOL_MAX_CONNECTIONS` sets the maximum pool size per process (defaulting to 8 in this example). Set `DATABASE_POOL_MAX_CONNECTIONS: "2"` under `env` and `database_connections_per_worker_process: 2` in the Stack app entry as shown above. Because the Stack passes the same `env` to web, jobs, and migration containers, the job container also gets a 2-connection pool. For standalone runs, pass the value through the process environment, and set `WEB_CONCURRENCY=1` if you want one web worker (each additional process opens its own pool).

On four servers, the default 8-connection web and jobs pools allow 64 connections total, and a rolling release can push that to 96 while old and new web processes overlap. With one app server, a web allowance of 2, and a jobs allowance of 2, steady use is at most 4 connections and a rolling release allows 6. Add other apps, migrations, and system connections before comparing with PostgreSQL's capacity. These figures are connection allowances, not measured request throughput.

## Production admission check

A Stack deployment passed public health, fixture sign-in, record creation, and reading the saved record. It ran on one app server with a web allowance of 2 PostgreSQL connections and a jobs allowance of 1, using direct multi-host PostgreSQL URLs, and both synthetic seed passes completed against real private R2 storage. This check doesn't prove database switchover, silent-primary loss, replica reads, PgBouncer, browser release overlap, or memory sizing.

## Replica aggregate and database disruptions

Run the administrative report command inside the app container with the Stack's environment file:

```sh
replica_report
```

`pgx` accepts the Stack's multi-host URL and `target_session_attrs=prefer-standby` directly. The command prints `connection_purpose`, `database_server_address`, `is_replica`, and `record_count`: the `read` connection uses `DATABASE_READ_URL`, and the `write` connection uses `DATABASE_URL` to report the primary's role and count without changing data. A stale aggregate can safely read from a replica, while account sessions, job reservations, and read-after-write flows stay on the primary. Because the aggregate spans all accounts, treat this command as administrative only and never expose it as an unauthenticated HTTP endpoint.

PgBouncer tracks named prepared statements with `max_prepared_statements = 200`, so this example needed no prepared-statement changes.

The shared two-server test on 2026-11-04 ran authenticated writes and reads every second alongside queued jobs every five seconds. Planned switches to the second server and back recovered without restarting the web or job container. Under a silent database traffic drop, the standby was promoted in 29.64 seconds; ten of the eleven framework examples recovered automatically while the old primary stayed isolated (Laravel needed a connection-timeout fix). The failover keeper then rejoined the returning database as a replica without a manual Postgres restart, though the system procedure covers permanent replacement rather than a temporary-isolation return.

## Real R2 upload checks

The production check on 2026-11-04 uploaded a 4,097-byte binary file and a 5 MiB binary file to real Cloudflare R2, and both authenticated downloads matched the original bytes and SHA-256 checksums. The larger file hit this example's 5 MiB limit (which bounds buffered request memory) rather than testing a 20 MiB upload.

The tested client was `aws-sdk-go-v2/service/s3`. Keep the account-specific `R2_ENDPOINT`, region `auto`, path-style addressing, `RequestChecksumCalculationWhenRequired`, and `ResponseChecksumValidationWhenRequired` in `storage.go`. The app proxies private downloads through its authenticated `/documents/{id}` route and has no presigned-download route. These results apply to the pinned client and settings, not every checksum algorithm or an untested SDK upgrade.

The completed live check passed replica reporting both directly and through PgBouncer, routing the replica aggregate to the standby and the writer connection to the primary. Authenticated writes, reads, and background jobs continued through PgBouncer after switches in both directions without restarting any web or job container, and all eleven framework examples recovered while the isolated primary stayed unreachable. Recovery measurements include proxy health checks and client queues rather than driver reconnect time alone. The procedure's next-day connection check remains pending.

## Browser release overlap and measured memory

This example uses no external JavaScript or CSS. A form rendered before the real release still saved a record afterward, an independent request read it back, and normal form navigation reloaded the page. Because this fixture has a single application page, its in-page actions don't cover lazy navigation to another client route; test those routes separately if your app uses them.

The final production memory check on 2026-11-04 ran one web worker and one jobs process on the same Debian 13 x86-64 server with 1,553 records loaded. RSS is resident process memory and includes both master and worker processes:

| Process group | Warm idle RSS, MiB | Observed load peak RSS, MiB |
| --- | ---: | ---: |
| Web | 20.5 | 35.7 |
| Jobs | 19.1 | 19.1 |

The sampler read each process group every 100 ms for about 18 seconds while four read clients and one client queuing 12 reports and uploading two 5 MiB files ran against the app. The database-disruption workload and test-browser polling were stopped beforehand, and all measured processes ran on the same app server through transaction-mode PgBouncer with the connection limits above.

For a conservative RAM planning model, reserve 113.1 MiB per app - enough for two overlapping peak web generations and one jobs generation, plus 25% growth room. Reserving 1 GiB for shared services and keeping 10% of server RAM free yields 23 such apps in 4 GiB or 121 in 16 GiB. These are RAM-only projections at the measured worker count, not load-tested app counts: CPU, data growth, and PostgreSQL or PgBouncer capacity can tighten the limit. Because RSS can double-count shared pages, the model is conservative; don't swap in the Stack's CPU-count default for the explicit worker count measured here.

For laptop test data, migrate against your local PostgreSQL database and local bucket, then run:

```sh
APP_ENV=development customer_portal seed-test-data
```

Passing `--accounts 200000` (`customer_portal seed-test-data --accounts 200000`) generates enough invented rows to surface slow queries; the default is 2 accounts, and larger totals add accounts and owned records without extra documents or reports. Production data stays on production servers - add any missing data shape to the seed or a test instead.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
