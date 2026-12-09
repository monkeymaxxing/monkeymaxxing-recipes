---
id: from-fly
title: Move from Fly.io to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves an app from Fly.io, exporting its database, stored files, secrets, and Machine settings one by one.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Fly.io to your own system

## Variances and guidance needs

Leaving Fly.io means exporting five pieces separately: the app code, PostgreSQL data, stored object
bytes, secrets, and Machine execution settings. A Docker image or Git repository doesn't contain
database rows or Tigris document bytes.

The [example portal](from-fly/README.md) keeps the source schema, UUIDs, bcrypt password hashes,
and private object keys intact. Because it uses application-owned authentication, a Fly app using
Clerk, Auth0, or another external identity provider needs its own export check; keeping an external
identity provider isn't a full exit from that provider.

The tested source ran unmanaged PostgreSQL 18.6, and the example's simple schema restored into
PostgreSQL 17.11 with no SQL changes. That doesn't mean arbitrary PostgreSQL 18 extensions, types,
or queries will work on PostgreSQL 17, so inspect your source version and extensions before picking
a destination version.

Fly Managed Postgres is a different service from an unmanaged Postgres app running on Machines and
Volumes. Fly's [published pricing](https://docs.fly.io/about/pricing) lists a $38/month Managed
Postgres Basic plan plus storage; the fixture used an unmanaged database to avoid that base cost,
which puts operations, upgrades, and disaster recovery on the team.

Running `fly storage create --yes` also accepts the Tigris service terms and privacy policy. Review
those terms before provisioning a bucket, and don't pass automatic confirmation when acceptance
requires a person's sign-off.

## What the example proves

The source app was written by hand and deployed through `flyctl` from a `Dockerfile`, with separate
web and worker process groups, a private Tigris bucket, and a native hourly scheduled Machine. The
first deploy created the schema, and the second added `records.description` with an empty default
while keeping existing rows intact.

Two synthetic users registered through the running app, created records, uploaded exact documents,
and queued reports. Source checks verified login, owned lists, guessed-ID refusals, CRUD, downloaded
bytes, and logout, leaving one `PENDING` report per user for the final export. The scheduled Machine
also completed an hourly session cleanup before migration prep began.

The destination rehearsal restored every database row and imported both objects through an S3 API.
Returning users logged in with their existing passwords and unchanged user IDs, two independent web
processes shared sessions and logout revocation, and worker checks covered interrupted transactions,
concurrent claims, and owner-specific report output.

The [test record](from-fly/test_record.md) lists the exact versions, checks, and remaining gaps.
This rehearsal doesn't prove a live production traffic cutover, real R2 permissions, Stack backups,
or a primary failover between real database servers.

## Inventory the source

Before editing or stopping the app, save an inventory of what Fly currently runs in a protected
directory outside Git.

| Part | Record | Export |
| --- | --- | --- |
| App | Framework, runtime, dependency lockfile, Dockerfile, release image and source revision | Git archive or native filesystem archive |
| Database | Managed or unmanaged service, version, extensions, database and role names | Consistent `pg_dump` plus a row audit |
| Authentication | Provider, user IDs, password algorithm, sessions and reset policy | Supported identity export or application tables |
| Private files | Bucket, object keys, lengths, hashes and owner links | Downloaded object bytes and manifest |
| Jobs | Queue, IDs, owners, states, outputs and active workers | Database snapshot and worker configuration |
| Schedule | Machine ID, command, image, interval and completed occurrences | Machine configuration plus database ledger |
| Configuration | Variable names and destination replacements | Protected secret transfer or replacement |
| Networking | App hostnames, private database addresses and public traffic entry | Destination DNS and routing plan |

Run `fly apps list`, `fly machine list -a YOUR_APP --json`, and
`fly volumes list -a YOUR_DATABASE_APP --json`. Save the deployment configuration and original
scheduled Machine configuration before turning anything off: save the initial app listing as
`source-machines-before-freeze.json` and the database Volume listing as
`source-database-volumes.json`. After disabling source schedules, save a fresh app listing as
`source-machines-paused.json`. Because Fly process groups run in separate Machines - and a scheduled
Machine started with `fly machine run` can live outside `fly deploy` - don't assume `fly.toml` lists
every Machine or scheduled task.

Tigris exposes an S3 API for object access, while Fly app secrets can't be exported back out in
plaintext. As the [Tigris integration guide](https://docs.fly.io/tigris) notes, bucket creation
prints access credentials only once: save newly issued keys securely, or issue replacement keys from
the Tigris console if the originals are gone. Never commit tokens, exports, password hashes, or
destination credentials.

## Freeze and export

Rehearse the full export and restore on disposable destination resources first. For the real export,
stop all writes and make sure background work runs in only one location. In this portal, set
`controls.maintenance=true` and `controls.jobs_paused=true` through an authenticated administrative
database connection; maintenance mode also blocks new registrations and logins.

Stop the source worker Machines, disable each Machine schedule, and then stop the scheduled Machines.
A stopped Machine with an active schedule can start again on its next interval, so re-read the
Machine config until the schedule is gone. Keep the original interval and command in your inventory
for the destination scheduler, and wait for in-flight requests and job transactions to finish before
taking the final snapshot.

For this portal, adapt [scripts/export-source.mjs](from-fly/scripts/export-source.mjs) to match the
deployed file layout (it imports the app's database and storage modules). Upload it with
`fly ssh sftp put` and run it via
`fly ssh console -a YOUR_APP -g web -C 'node /app/scripts/export-source.mjs'`. The source container
needs a PostgreSQL client matching the source database version plus `tar`.

The helper refuses to run until maintenance and job pause are both enabled. It holds a
repeatable-read transaction open so `pg_dump` and the table audit read the exact same snapshot,
downloads objects separately so verification can check SHA-256 hashes against database metadata, and
packs deployed application files without `node_modules` or Fly secret values.

After downloading and extracting the export, place the three native inventory JSON files beside
`manifest.json` and generate the separate execution-inventory checksums from the example directory:

```sh
node scripts/checksum-native-config.mjs /secure/exports
```

This verifies that every originally scheduled Machine is now stopped with no schedule and writes
`native-configuration-manifest.json` while leaving the original source manifest untouched. The
verifier requires both manifests so Machine schedules can't disappear without being caught.

Set private permissions before downloading the archive:

```sh
umask 077
mkdir -p exports
fly ssh sftp get /tmp/fly-export.tar.gz exports/source-export.tar.gz -a YOUR_APP -g web
```

Check the downloaded archive's SHA-256 against the helper's recorded hash, inspect its member paths,
and extract only a verified archive into a mode-700 directory. Keep `database.dump`,
`table-audit.json`, `manifest.json`, `code.tar.gz`, and `objects/` together, and protect the audit
and dump like database backups because they contain password hashes.

These native exports didn't require a Fly plan upgrade, though Machines, Volumes, and network
transfer remain metered - check your current allowances and prices before running a rehearsal.
Tigris also has separate storage and request allowances, and Fly can bill outbound transfer even
when Tigris doesn't charge egress.

## Restore on Linux

Create a dedicated PostgreSQL database and role, plus a private destination bucket with fresh
credentials. Match the Stack's configured PostgreSQL version (and check compatibility first if your
source is on a newer major version), and keep all destination web processes, workers, and schedules
stopped while you restore.

Build the customer-copy app from the example directory:

```sh
podman build -t customer-portal -f Containerfile .
```

Copy `environment.example` to a protected file outside the build context and fill in the destination
database URL, bucket, endpoint, access credentials, and runtime settings. Keep `COOKIE_SECURE=true`
behind production HTTPS; only set `COOKIE_SECURE=false` for an isolated HTTP rehearsal.

Use a PostgreSQL client compatible with the dump format. Export `PGHOST`, `PGPORT`, `PGUSER`, and
`PGDATABASE` for the destination primary, and load `PGPASSWORD` from your secret store without
printing it or passing a credential-bearing URL on the command line:

```sh
pg_restore --no-owner --no-acl --exit-on-error --dbname=portal exports/database.dump
```

Here `portal` is the dedicated empty database, and the PostgreSQL environment variables supply the
connection settings. If PostgreSQL rejects a source feature, stop and investigate compatibility -
never ignore restore errors.

Verify the export and compare restored rows before any destination login or worker touches the database:

```sh
podman run --rm --user 0 --network host \
  --env-file /secure/portal.env -v /secure/exports:/export:ro \
  customer-portal node scripts/verify-export.mjs
podman run --rm --user 0 --network host \
  --env-file /secure/portal.env -v /secure/exports:/export:ro \
  customer-portal node scripts/compare-database.mjs
podman run --rm --user 0 --network host \
  --env-file /secure/portal.env -v /secure/exports:/export:ro \
  customer-portal node scripts/import-objects.mjs
```

These one-shot tools run as user 0 so they can read mode-600 exports from the host-mounted
directory, while the production app image runs as `node`. The importer preserves object keys and
downloads every imported object to verify its hash. An S3-compatible test server proves API and byte
behavior, but you still need to check real destination bucket permissions separately.

Run `node database.mjs` in the app image to validate and apply ordered migrations. Copied migrations
must match the source ledger checksums, so don't rewrite an already-applied migration. The example
uses the Stack's unchanged PostgreSQL helper for multi-host URLs: new connections pick a writable
primary, and failed HTTP mutations are never replayed automatically.

## Verify accounts and execution

Once the row comparison passes, clear destination maintenance for the disposable rehearsal, but keep
workers paused until accounts, ownership checks, and document downloads pass. Test both users across
two independent web processes to confirm logout revokes sessions everywhere, and try guessed record,
document, and report IDs as the wrong user. Supply the fixture password through a protected runtime
variable, never a committed value.

Run the example's [testing instructions](from-fly/testing.md). Because the tests write to the
database, run them only against a disposable restore and use a fresh restore for the final cutover.

The jobs command is `node jobs.mjs` (`--once` runs one report and exits). Workers use
`FOR UPDATE SKIP LOCKED`, committing the record count, report output, and completion in a single
transaction so a killed worker leaves the job pending. Clear `controls.jobs_paused` only once the
destination owns job execution.

The scheduled command is `node schedule.mjs`, run hourly through your destination scheduler. An
occurrence ledger prevents duplicate runs for the same UTC hour. Fly's hourly schedule runs on an
interval rather than an exact wall-clock cron, and you must disable it before starting the
destination schedule.

## Cutover, rollback, and cleanup

Before routing production traffic to the destination, confirm the final source freeze, fresh export,
object hashes, and exact restore. Install new destination secrets, configure HTTPS routing, and
verify writes, sessions, and private downloads over the public hostname. Start destination workers
and schedules only after source execution is off, keeping both completed report output and pending
jobs intact.

Before the destination accepts writes, you can roll back by pointing traffic back to the frozen
source and deliberately re-enabling source execution. Once the destination accepts writes, source
data is stale and must be reconciled before any rollback that would drop data. Do not leave both
queues or schedules running as a rollback shortcut.

After sign-off, delete only the resources in your inventory: the source web app, worker Machines,
scheduled Machines, database app, database Volumes, and unused network resources. Delete source
Tigris objects and buckets separately and confirm with a fresh bucket listing. If you used Managed
Postgres, delete it separately too - deleting the web app doesn't remove it. Re-list apps, Machines,
Volumes, and buckets to confirm nothing remains, then revoke any temporary tokens.

## Fill a laptop or staging with test data

This command populates a local laptop database or staging environment with invented test data. After
setting up the local database and bucket, run migrations, start the app, set `APP_URL`, and supply
`FIXTURE_PASSWORD`:

```sh
APP_ENV=development npm run seed-test-data
```

For staging, use `APP_ENV=staging` with its own database and bucket.
`npm run seed-test-data -- --accounts 200000` makes enough rows to show slow queries.
The count includes the two fixed accounts. Extra accounts use bulk SQL through
`DATABASE_URL`; they get one record each and no files or report jobs.
Reruns add missing rows, and a smaller count removes nothing.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
