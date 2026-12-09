---
id: from-render
title: Move from Render to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves a Render app, with its database and stored files, after a practice run.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Render to your own system

## Variances and guidance needs

This guide walks through a rehearsal move of a Render customer portal onto
PostgreSQL 17 and S3-compatible object storage (any storage service speaking
the Amazon S3 API). The [working example](from-render/) keeps accounts, existing
passwords, ownership, documents, reports, and schedule state intact. The source
was hand-written Node.js/Express code in a private Git repository; the
destination pins AWS SDK 3.1161.0 because the older source SDK tree had a
critical dependency advisory, while the code archive keeps the original lockfile
for comparison.

Accounts in the tested app lived in Render Postgres with bcrypt password hashes
(which verify logins without storing plaintext passwords), so returning users
keep their hashes and stable IDs. If your app uses Auth0, Clerk, or another
external identity provider, follow that provider's own export and linking
checks: preserve verified issuer, subject, and app-user mappings, and never link
accounts by email alone. Keeping an external identity service means a partial
exit, and if password hashes aren't exportable you'll need a tested
reauthentication or password-reset flow.

Uploaded files in the tested app lived on a **Render persistent disk** outside
PostgreSQL. Because a Render disk attaches to a single service instance, it
blocks zero-downtime deploys and can't be mounted by cron services (see Render's
[disk limitations](https://render.com/docs/disks)). The destination moves those
object keys into a private S3-compatible bucket - a database restore alone won't
bring back uploaded file bytes.

On Render, a background worker polled a PostgreSQL queue and a cron service ran
`node app.mjs schedule` at `0 3 * * *` UTC. On the destination, a single jobs
process polls that same queue and checks the daily task after 03:00 UTC. Keep
pending and completed jobs, outputs, schedule definitions, and occurrence
records, and make sure only one platform runs jobs during cutover so reports
aren't executed twice.

The source app needed a paid Render web instance to attach a persistent disk,
while Postgres ran on the free tier. Render
[cron billing](https://render.com/docs/cronjobs#compute-plans-and-billing)
carries a $1 monthly minimum per cron service, and web and worker compute are
billed per second (see Render's [pricing page](https://render.com/pricing)). No
code export fee or AI credit was needed - still, get the person's cost approval
before enabling any paid service or prepayment.

Free Render web instances spin down when idle and offer neither persistent disks
nor SSH access, and free Render Postgres databases expire after 30 days with no
managed backups (though you can still run `pg_dump`). Review Render's
[free-service limits](https://render.com/docs/free) before picking an export
method.

## What phase 1 proves

Phase 1 exports the Render app and restores it into an isolated rehearsal
environment without switching public traffic or deploying a full Stack. You can
delete a synthetic Render source once the rehearsal passes; for a real customer
app, keep the source intact until the final cutover passes. See the
[test record](from-render/test_record.md) for what was verified versus what
remains to check in production.

The person identifies the populated source environment and approves the pause
window, while the coding agent inventories services, exports code and state,
restores an isolated destination, and verifies logins and exact file bytes. For
a live production app, agree upfront when writes will resume and what happens if
the rehearsal fails before pausing anything.

## Inventory the source

Record the Git revision, lockfile, runtime versions, app URL, service IDs,
database, disk mount path, and environment settings, along with service config,
cron expressions, commands, regions, secret variable **names**, custom domains,
and external integrations. Store actual secret values in a separate protected
env file, never print credentials or commit database dumps, and confirm the
database and disk belong strictly to the app you're moving.

Also record user IDs, password-hash format, identities, sessions, record owners,
document keys, byte lengths, SHA-256 checksums, and job states and outputs so
you can verify the restored copy independently.

Export the source code from your Git host at the recorded commit, including the
lockfile and migrations (for example, via `gh api` if you use GitHub CLI). Keep
in mind that a code archive leaves out database rows, uploaded files, platform
schedules, and environment variable values.

## Freeze the source and export database plus disk

Pause report workers and scheduled runs first, block app mutations with the
app's maintenance switch, log out any verification sessions, and turn on
Render's native maintenance mode to block all source HTTP traffic during the
final snapshot (including registrations and session changes that an app-only
mutation switch might miss). Suspend the Render background worker and cron
service before starting any destination executor, while leaving Postgres and the
disk-backed web instance running for the export's SSH session.

Connect using the service's **Connect -> SSH** address (adding an existing
public SSH key in Account Settings if needed) and verify the host fingerprint
against Render's [published regional fingerprints](https://render.com/docs/ssh#renders-public-key-fingerprints).
Don't use an ephemeral shell or one-off job to export files, because those
instances can't mount the service's attached disk.

Copy `scripts/export_render.mjs` from the example to the running source project
root as `migration_export.mjs`, then run it from that directory so it can load
the source app's installed `pg` dependency:

```sh
umask 077
export EXPORT_DIR=/tmp/portal-migration-export
export UPLOADS_DIR=/var/data/uploads
node migration_export.mjs
```

This example mounts its disk at `/var/data` - swap in your app's actual upload
directory if it differs. The command refuses to write into an existing export
directory, so pick a fresh directory after investigating any partial failure.
Expected output starts with `EXPORT_COMPLETE`.

The script holds a single repeatable-read database snapshot for both `pg_dump`
and the row audit, copies every document off disk while checking its recorded
byte length and SHA-256, and writes `database.dump`, `tables.json`,
`objects.json`, `export_manifest.json`, and `objects/`. Because password hashes
and session rows live inside the export, keep directories mode `700` and files
mode `600`, download the whole folder over SSH or SCP, and keep it out of Git.

Make sure your `pg_dump` supports the source PostgreSQL version. The tested
Render runtime shipped PostgreSQL 18.6 client tools against a PostgreSQL 17
server, and the custom-format archive restored fine with PostgreSQL 17 client
tools in the rehearsal; verify your actual tool versions for another app (see
Render's [database export guide](https://render.com/docs/postgresql-backups)).

## Restore into isolated PostgreSQL 17 and S3

Create a fresh, empty PostgreSQL 17 database and a dedicated private
S3-compatible bucket (the rehearsal uses a local S3 test service, so real R2
bucket authorization remains a separate production check). Install Node.js 24
and `pg_restore` on your isolated Linux host, then copy over both the example
app and the protected export.

Copy `environment.example` to a protected env file outside Git and fill in your
isolated database, endpoint, bucket, and credentials. `RESTORE_DATABASE_URL`
points to a single primary for the restore, while `DATABASE_URL` can list the
Stack's database servers for app traffic. The Stack runs database traffic over
its private network; if you restore over an external endpoint, keep TLS
verification enabled.

Set `EXPORT_DIR` to the downloaded export directory and `FILE_STORAGE=s3`, then
set `RESTORE_CONFIRM=isolated-destination` once you've verified both targets.
From the destination app directory:

```sh
npm ci --ignore-scripts
node scripts/verify_export.mjs
node scripts/restore_database.mjs
node scripts/import_objects.mjs
node app.mjs migrate
```

The restore refuses any database that already has user tables (discard the
isolated database if a restore fails halfway). The object importer verifies
bytes before and after upload - reruns accept identical objects but refuse to
overwrite differing bytes - and `node app.mjs migrate` validates already-applied
checksums without re-running source migrations. Verify every restored row and
object before unpausing destination work.

## Verify returning users and work

For the synthetic fixture, load `FIXTURE_PASSWORD` from your protected password
file without printing it, set `REHEARSAL_CONFIRM=disposable-destination`, and
run:

```sh
node --test tests/rehearsal.test.mjs
```

The suite first checks every exported table (password hashes, sessions, schedule
rows, and migrations) against the export, then tests live behavior against the
isolated destination:

- Existing passwords and stable user IDs across two web processes, each with multiple Node workers.
- Owned records, description values, other-owner refusals, private downloads, new uploads, CRUD, and logout revocation.
- Pending reports, concurrent claims, an interrupted claim, owner-only output, and the real jobs command.
- A new daily schedule occurrence, duplicate-call refusal, and session survival after app restart.

Never run this synthetic test suite against production data - it creates an
invented account and mutates job and schedule state. For a real app, run
equivalent checks with agreed safe accounts against a fresh isolated copy.

Once data checks pass, start the destination web and jobs processes with
`node app.mjs web` and `node app.mjs jobs`, using `/healthz` for readiness and
setting `PORT` and `WEB_CONCURRENCY` through the runtime. Have an admin unpause
maintenance, workers, and the scheduler only after Render's worker and cron
service are stopped. The scheduler checks today's UTC run after 03:00 and
doesn't replay earlier missed days.

## Later cutover and cleanup

Before a real cutover, verify destination TLS, domain routing, real bucket
authorization, database primary switching, backups, and restore drills. Keep
source writes and executors paused through the final export and traffic switch,
and log both the last accepted source write and the first accepted destination
write - once the destination takes writes, rolling back to Render requires
reconciling those new writes first.

After a synthetic rehearsal passes, delete only the Render services created for
the exercise, removing the attached disk and source database only once verified
exports exist and confirming they're gone in fresh service listings. For a real
app, keep the source through the agreed recovery window and get approval before
final deletion.

## Fill a laptop or staging with test data

Use this command to populate a laptop database or staging environment with
synthetic test data. After setting up your local database and bucket, run
migrations, start the app, export `APP_URL` and `FIXTURE_PASSWORD`, and run:

```sh
APP_ENV=development npm run seed-test-data
```

For staging, use `APP_ENV=staging` with its own database and bucket. Pass a
larger count such as `npm run seed-test-data -- --accounts 200000` to generate
enough rows to surface slow queries: the count includes the two fixed accounts,
and extra accounts are bulk-inserted through `DATABASE_URL` with one record each
and no files or report jobs. Reruns fill in missing rows, and passing a smaller
count doesn't delete anything.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
