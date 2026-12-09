---
id: from-dokku
title: Move from Dokku to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves a Dokku app with its workers, uploads, and scheduled jobs. The database moves last.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Dokku to your own system

## Variances and guidance needs

Move your Dokku app, workers, uploads, and scheduled jobs first while leaving
PostgreSQL on the Dokku host until the new destination is working. Use
[Move a database into the Stack][database-move] for the temporary WireGuard
link, logical replication, and final database switch, and follow the
[shared container procedure](from-any-container-platform.md) for destination
inventory, traffic routing, and operational checks.

| Dokku source behavior | Migration guidance and example scope |
| --- | --- |
| Global and app config live on the host | Export both scopes (app values override global values) and store runtime secrets outside Git. |
| The PostgreSQL plugin owns a Docker service | Record the plugin and database versions, every database, extensions, roles, and links, and keep a native plugin dump. |
| Docker-local scheduler | Stop web and worker processes and put cron into maintenance separately; other Dokku schedulers need their own verification. |
| A private host directory mounts at `/uploads` | Copy all files into private object storage under the same keys, and switch the app's storage layer before removing the mount. |
| `app.json` schedules a one-shot command | Replace the Dokku cron task with a single MMX-managed systemd timer, while keeping the worker under `jobs_command`. |
| Heroku-style web and worker commands | Reuse the [Heroku mapping](from-heroku.md). This example declares migrations in `app.json` as Dokku predeploy work. |
| Plugin database stays online during the app move | Expose it only on the WireGuard address and use the Stack's `database_moving_in` setting and database-move playbooks. |
| Plugin login can default to `postgres` | The Stack expects an app login matching `database_name`, so create that role and transfer grants before moving execution. |

## What the example proves

The [example](from-dokku/README.md) keeps the Heroku portal's seven-table
PostgreSQL schema, with application-owned bcrypt password hashes, UUIDs, private
files, and PostgreSQL tables for queue state and schedule receipts. On Dokku, it
runs from a Dockerfile, `Procfile`, PostgreSQL plugin service, private host
mount, and `app.json` cron; on the destination, the same app switches to
S3-compatible storage and a separate report worker.

See the [test record](from-dokku/test_record.md) for exact versions, measured
results, and untested branches. Standalone tests don't cover a full Stack
deployment, live traffic cutover, real bucket authorization, or backup
recovery.

## Collect the source facts

Run these commands as an authorized administrator on the Dokku host, keeping all
output outside your Git repository. Substitute your real app name for `portal`
and your database service name for `portal-db`:

```sh
umask 077
export PRIVATE_DIR="$HOME/dokku-private"
mkdir -p "$PRIVATE_DIR"
dokku version > "$PRIVATE_DIR/dokku-version.txt"
dokku plugin:list > "$PRIVATE_DIR/plugins.txt"
dokku config:export --global > "$PRIVATE_DIR/global.env"
dokku config:export portal > "$PRIVATE_DIR/app.env"
dokku config:keys portal --merged > "$PRIVATE_DIR/config-names.txt"
dokku scheduler:report portal > "$PRIVATE_DIR/scheduler.txt"
dokku ps:report portal > "$PRIVATE_DIR/processes.txt"
dokku storage:report portal > "$PRIVATE_DIR/storage.txt"
dokku cron:list portal --format json > "$PRIVATE_DIR/cron.json"
dokku cron:report portal > "$PRIVATE_DIR/cron-settings.txt"
dokku domains:report portal > "$PRIVATE_DIR/domains.txt"
dokku ports:report portal > "$PRIVATE_DIR/ports.txt"
dokku postgres:list > "$PRIVATE_DIR/postgres-services.txt"
dokku postgres:info portal-db > "$PRIVATE_DIR/postgres-service.txt"
dokku postgres:links portal-db > "$PRIVATE_DIR/postgres-links.txt"
```

Both `postgres:info` and the config exports can contain secrets, so don't print
these files. Because Dokku loads global values before app values, preserve
values like session-signing keys, encryption keys, and runtime-only secrets and
load the ones you need into the systems repository's vault through its normal
secret-input procedure. Leave Dokku build credentials, plugin hostnames, and
`UPLOAD_DIR` behind when configuring the destination.

Also record the app's Git revision, image digest, Dockerfile or buildpack
inputs, `Procfile`, `app.json`, and migration ledger, along with live process
counts and every service or additional database linked to Postgres. Check for
host systemd timers, crontabs, plugin schedules, push hooks, and external
writers beyond `app.json`, and note the host timezone, concurrency and
missed-run policies, domains, proxy behavior, and TLS setup. In this example,
cron runs daily at midnight UTC with overlap forbidden and no catch-up after
downtime.

Dokku's [backup guide](https://dokku.com/docs/advanced-usage/backup-recovery/)
splits host configuration, code, datastores, and mounts. Never rely on a raw
filesystem archive of the database directory as a consistent PostgreSQL export.

## Freeze source execution and export

You can run a read-only rehearsal to gather inventory and copy files without
taking over production traffic. For the real app move, set up the destination
route first and pause every writer on Dokku before running the final file copy,
leaving PostgreSQL online for destination traffic and later replication.

For this Docker-local fixture:

```sh
dokku cron:set portal maintenance true
dokku ps:scale portal web=0 worker=0
dokku cron:report portal > "$PRIVATE_DIR/stopped-cron.txt"
dokku ps:report portal > "$PRIVATE_DIR/stopped-processes.txt"
```

Check for running one-off containers as well: putting cron in maintenance stops
new launches, not tasks already in flight. Drain or stop those tasks and disable
any outside deploy triggers that could restart Dokku processes before handing
off execution. Keep the Dokku PostgreSQL service running while web, worker,
and cron stay stopped.

Take a native database dump for recovery and compatibility checks:

```sh
dokku postgres:export portal-db > "$PRIVATE_DIR/plugin-postgres.dump"
```

By default, `dokku postgres:export` dumps only the service's default database,
so export any extra app databases explicitly. Remember that a plugin dump proves
neither logical replication nor uploaded file bytes; when inspecting or
restoring it, use a Postgres client at least as new as the source server.

Next, run the upload exporter using the source database URL and the private
mount path. First install the example's pinned dependencies with
`npm ci --prefix app --ignore-scripts --no-audit --no-fund`, set `EXAMPLE_DIR`
to your copied `from-dokku` directory, and run:

```sh
cd "$EXAMPLE_DIR"
. "$PRIVATE_DIR/global.env"
. "$PRIVATE_DIR/app.env"
# The Dokku service hostname resolves inside app containers, not on this host.
export SOURCE_DATABASE_HOST="$(dokku postgres:info portal-db --internal-ip)"
DATABASE_URL="$(node --input-type=module -e 'const url=new URL(process.env.DATABASE_URL); url.hostname=process.env.SOURCE_DATABASE_HOST; process.stdout.write(url.toString())')"
export DATABASE_URL
export UPLOAD_DIR=/var/lib/dokku/data/storage/portal
export EXPORT_DIR="$PRIVATE_DIR/upload-export"
node scripts/transfer-uploads.mjs export
export SNAPSHOT_FILE="$PRIVATE_DIR/source-rows.json"
node scripts/snapshot-database.mjs > "$PRIVATE_DIR/source-row-checks.json"
```

Only source trusted exports produced on the authorized Dokku host. The exporter
verifies every document reference, byte length, and SHA-256 hash against the
mount, and also records unreferenced regular files in the manifest (investigate
symlinks or special files separately). Because the export contains private rows
and file bytes, transfer it over an authenticated encrypted connection.

## Restore on Linux while keeping the old database

Follow the shared container procedure for the app image, settings, private
bucket, health checks, and execution ownership. From `app/`, this example runs
`node web.mjs` for web, `node migrate.mjs` for migrations, and `node jobs.mjs`
for `jobs_command`. Keep schema migrations paused while copying the database as
required by the [Stack procedure][database-move], don't run the Heroku clock
alongside the external systemd timer below, and remove `UPLOAD_DIR` on the
destination so the storage module switches to S3.

Create a protected `DESTINATION_STORAGE_CONFIG_FILE` containing the S3 SDK
settings and `bucket`, then import the uploaded files:

```sh
export EXPORT_DIR="$PRIVATE_DIR/upload-export"
export DESTINATION_STORAGE_CONFIG_FILE="$PRIVATE_DIR/destination-storage.json"
node scripts/transfer-uploads.mjs import
```

That JSON file expects `endpoint`, `region`, `forcePathStyle`, `bucket`, plus
`credentials.accessKeyId` and `credentials.secretAccessKey`. Point it at a fresh
bucket or empty prefix: the importer refuses to overwrite existing keys and
downloads every object back to verify its bytes. Document metadata stays in the
Dokku PostgreSQL database for now.

### Reach and prepare the Dokku database

Follow [Prepare the old server][database-move] for WireGuard, PostgreSQL
settings, credentials, and source grants. Keep the Dokku host out of the Stack's
managed `nodes` and `database_servers` groups, and configure `database_moving_in`
in `inventories/servers.yml` with the Dokku host's address and key as that
procedure describes.

Because Dokku runs PostgreSQL inside a container, open its administrator session
with:

```sh
dokku postgres:connect portal-db
```

Use that session to create the procedure's source roles and publication against
your actual database name, and apply the PostgreSQL configuration changes with
`ALTER SYSTEM`:

```sql
ALTER SYSTEM SET wal_level = 'logical';
ALTER SYSTEM SET wal_sender_timeout = '4s';
ALTER SYSTEM SET listen_addresses = '*';
```

Leave `listen_addresses = '*'` so PostgreSQL listens on the container's private
Docker interfaces; the host's WireGuard address doesn't exist inside the
container, so restrict access at the published host port instead. Find the
persistent data directory with `dokku postgres:info portal-db --data-dir` (or
check `SHOW hba_file` inside Postgres if your image layout differs) and add the
procedure's `pg_hba.conf` rules above any broader matching rules, substituting
your real app role and database names. Verify that your replication slot and WAL
sender limits match the procedure, then restart the container with
`dokku postgres:restart portal-db` instead of a host systemd unit - ideally
before destination traffic starts hitting the old database.

In this fixture, `portal-db` creates database `portal_db` and initially links
the `postgres` superuser. Set the Stack app's `database_name` to `portal_db`,
create a matching non-administrator login on the source, and transfer only the
app's objects to it:

```sql
CREATE ROLE portal_db LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER DATABASE portal_db OWNER TO portal_db;
ALTER SCHEMA public OWNER TO portal_db;
ALTER TABLE public.users OWNER TO portal_db;
ALTER TABLE public.sessions OWNER TO portal_db;
ALTER TABLE public.records OWNER TO portal_db;
ALTER TABLE public.documents OWNER TO portal_db;
ALTER TABLE public.report_jobs OWNER TO portal_db;
ALTER TABLE public.schedule_runs OWNER TO portal_db;
ALTER TABLE public.schema_migrations OWNER TO portal_db;
```

If a matching non-admin app login already exists, reuse it; for a different app,
inventory its actual object owners and grants instead of copying this fixture's
table list. Follow the database-move procedure's app-password and role setup
with `portal_db` in place of its `shop` example, keep the plugin's administrator
credential separate in the source-administrator vault key, and never run the
Stack app as `postgres`.

Because the tested plugin's ambassador mode couldn't publish a listener from the
internal app network, switch the database service to direct exposure mode and
bind it to the WireGuard IP:

```sh
dokku postgres:set portal-db expose-mode direct
dokku postgres:expose portal-db 10.20.11.1:5432 --force
```

Substitute your actual `database_moving_in.wireguard_address` for `10.20.11.1`.
If the service is already exposed, apply the new mode with
`dokku postgres:reexpose portal-db --force` (note that changing exposure mode
recreates the database container). Apply equivalent firewall restrictions to
Docker-published traffic and confirm PostgreSQL refuses connections on the
public IP.

Point `database_moving_in` straight at the exposed Dokku PostgreSQL port
(confirm it with `dokku postgres:info portal-db --exposed-ports`), never at
PgBouncer or another pooler in front of it - an intervening pooler defeats the
read-only fence and can lose writes. The old Dokku app can keep its own pooler
until the switch, and you can add
[the Stack's PgBouncer](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/add_pgbouncer.md)
after the move is done.

### Fence the plugin database

During the switch, the Stack fences each moving database over the administrator
connection with `ALTER DATABASE` and terminates the listed app sessions - no
Dokku process restart is used to apply the fence. Keep the plugin's original
data mount until acceptance because it holds those database defaults, and check
plugin options and role or database overrides for anything that forces writable
defaults as required by the [switch procedure][database-move]. Keep source web,
worker, cron, one-off tasks, and deploy triggers stopped after moving the app so
no outside writer can bypass the read-only default.

Because the fence changes defaults only on the listed databases, check
`dokku postgres:links portal-db` and every writer to those databases before
setting your migration boundary - every writer sharing a moving database must
move together. A separate Dokku PostgreSQL service is its own cluster and
needs a separate move plan.

Complete [Prepare the Stack and move the app][database-move], then test real
customer actions against the old database. The Stack generates old-first
connection URLs and keeps the new Stack app roles read-only until cutover. Copy
the [current Node database helper][node-helper] into the app and rebuild the
image before this stage; the example includes it unchanged so connection
selection checks whether each login can write.

## Verify accounts and execution

While PostgreSQL is still on the Dokku host, test real customer flows on the
destination: verify existing passwords, account and record UUIDs, private file
downloads, and guessed-ID refusals. Create, edit, and delete a record, upload
and download a new file, enqueue a report and check its owner-specific output,
and confirm pending source reports complete once under destination workers.

Next, copy [the schedule playbook](from-dokku/systems-repository/playbooks/portal_schedule.yml)
into your systems repository, add `portal_schedule_server` pointing to exactly
one server that runs `portal-jobs`, and set `vars.portal_archive_calendar` to
`"*-*-* 00:00:00 UTC"` in project settings. Run `mmx run portal_schedule` only
after the Dokku cron is stopped and destination job ownership is in place.

MMX's `systemd_scheduled_job` creates `portal-archive-completed-reports.service`
and its timer, which runs `podman exec portal-jobs node schedule.mjs` inside the
live release. Systemd prevents overlapping runs locally, the task's database
occurrence key prevents duplicate daily work, and
`run_missed_job_after_downtime: false` matches the Dokku cron's missed-run
behavior.

Verify the next scheduled trigger and a manual run on the designated server:

```sh
systemctl list-timers portal-archive-completed-reports.timer
systemctl start portal-archive-completed-reports.service
journalctl -u portal-archive-completed-reports.service
```

Confirm a single `schedule_runs` receipt appears for that UTC date and stays
unchanged after a second manual run and a timer restart. If you later move the
schedule to another server, stop and disable the old timer before enabling the
replacement. The shared container guide documents this scheduling pattern for
the other migration guides too.

## Move the database last

Follow [Move a database into the Stack][database-move] - using its
[copy_the_database_moving_in playbook][database-copy] and
[switch_to_the_database_moving_in playbook][database-switch] - for copying,
switching, failure recovery, cleanup, and backup checks. Don't import the
plugin dump beforehand because the copy playbook requires an empty database, and
keep schema migrations paused while logical replication runs.

Leave customer traffic, the destination worker, and the timer running during the
switch. The Stack fences old sessions and lets the updated driver reconnect over
unchanged URLs without restarting app containers. Track acknowledged customer
writes and recovery time using the procedure's HTTP writer checks; don't use the
earlier standalone test's stop-and-restart sequence on the Stack.

Because this fixture uses UUID keys with no sequences or large objects, rely on
the Stack procedure to transfer those if your own app has them. Inventory
extensions, owners, grants, and every application database rather than assuming
only these seven tables, and follow the procedure's data limits and recovery
steps if copying or switching fails.

Before your next `every_server` run, remove the completed `database_moving_in`
block as instructed, and finish the replica, backup, slot-cleanup, and
old-system-off checks before retiring Dokku. Once the Stack starts accepting
writes, never reopen the old database automatically - going back requires manual
reconciliation.

## Retire the source

After acceptance and your agreed retention window, remove the old Dokku apps,
plugin databases, mounts, cron entries, and deploy credentials using your
recorded inventory (checking for links from other apps before removing any
plugin database or global config). Follow the [Stack procedure][database-move]
to remove the temporary WireGuard peer and old URL address, then drop the
temporary database port with `dokku postgres:unexpose portal-db`. Keep protected
exports according to your data policy, and enroll the new Stack app in backups,
restore drills, and alerts using the Stack checklist.

## Evidence

See the [test record](from-dokku/test_record.md) for measured Dokku source and
standalone results, and Dokku's
[environment guide](https://dokku.com/docs/configuration/environment-variables/),
[cron guide](https://dokku.com/docs/processes/scheduled-cron-tasks/), and
[PostgreSQL plugin](https://github.com/dokku/dokku-postgres) for source command
details and scope boundaries.

[database-move]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_a_database_into_the_stack.md
[database-copy]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/playbooks/copy_the_database_moving_in.yml
[database-switch]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/playbooks/switch_to_the_database_moving_in.yml
[node-helper]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/files_for_your_app/node/pg_with_multiple_database_servers.mjs

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
