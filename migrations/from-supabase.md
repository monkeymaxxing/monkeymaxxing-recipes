---
id: from-supabase
title: Move from Supabase to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves a Supabase app and replaces its login, storage, and other hosted services, not only its database.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Supabase to your own system

## Variances and guidance needs

Moving off Supabase means replacing its managed services alongside your Postgres tables. This guide moves a hand-written React portal with email/password accounts, owned records, private documents, queued reports, and a scheduled task onto the Monkeymaxxing Stack's app processes, Postgres, and private S3-compatible storage.

- **Passwords carried over for confirmed email accounts:** both original bcrypt hashes worked in the destination without a password reset.
- **Sessions don't carry over:** existing Supabase sessions aren't portable into this API, so users sign in again with their existing passwords.
- **Logout works immediately across processes:** Supabase logout revokes refresh tokens while already-issued access tokens can stay valid until they expire (confirmed against the source). The destination stores sessions in Postgres, so logging out on one process revokes access on every other process right away.
- **Row Level Security moves to server code:** RLS policies become explicit authorization checks in the API - copying the policy SQL alone won't protect a new backend.
- **Storage metadata isn't object data:** every private file must be downloaded, re-uploaded, and hash-verified separately from the database dump.
- **Edge Functions and `pg_cron` become app code and workers:** the Edge Function moves to a server route backed by a transaction-based report worker, and the known `pg_cron` minute marker becomes a worker task. Any other SQL commands, cron expressions, or time zones need explicit mapping.
- **Disabling `pg_cron` jobs:** native SQL permissions blocked direct updates to `cron.job`, so disable the source job with `cron.alter_job` instead.
- **PostgREST schema cache lag:** after the additive schema migration, PostgREST briefly returned `PGRST204` until the schema cache was reloaded.
- **Out-of-scope auth features:** email verification, recovery email, OAuth, SSO, anonymous users, and MFA need their own auth design before a production move.

The example refuses unsupported account states, unknown application columns, unmapped schedules, and active source cron jobs so it can't lose security rules or drop data without failing. Extend the mapping whenever a real app uses more features. See the [example](from-supabase/README.md) and [design](from-supabase/design.md) for the exact implementation.

## What has been proved

The source ran on a free Nano project with PostgreSQL 17.11, Supabase Auth, RLS, private Storage, an Edge Function, and `pg_cron`, called directly by a separately hosted, hand-written Vite/React frontend (no platform AI generated the app). Both fixture users registered through the normal Auth API and created rows, files, and jobs through the normal endpoints. A second deployment added `records.description` with an empty default and populated the fixture descriptions through the API.

The standalone rehearsal runs against PostgreSQL 17 and a local S3-compatible service; the [test record](from-supabase/test-record.md) documents measured results and limits. A local rehearsal doesn't prove a production Stack deployment, database primary switchover, real R2 permissions, or operational alerts.

## Inventory before exporting

Before exporting, record the frontend URL, project reference, region, framework versions, and dependency lockfile, and inspect the app's actual service calls. List every database schema, RLS policy, SQL function, Edge Function, and scheduled command. Audit Auth account methods, identity providers, verification status, bans, MFA, and any password verifier the destination can't read; never merge identities by email, and preserve the source issuer and subject alongside the destination user UUID. Inventory private and public buckets, object keys, names, sizes, hashes, and orphaned objects, and check for Realtime subscriptions, webhooks, database extensions, secrets, and external services before settling on a migration design. The bundled exporter only covers this example's named schemas, bucket, and function, so expand the inventory for another app.

Write a source facts manifest before conversion covering:

- User UUIDs and owner mappings for every record, document, and report.
- Exact file keys, byte lengths, and SHA-256 hashes.
- Pending and completed jobs, including outputs and timestamps.
- Schedules, time zones, last execution, and intended next execution.
- Applied migrations, code hashes, lockfiles, and configuration variable names.

Keep password hashes, identity exports, and archives private (`umask 077` for files, mode `700` for directories), and never print passwords, admin keys, database URLs containing passwords, or auth export rows.

## Export as the customer

Use the customer's existing Management API token, database password, and Storage administrator key - a free project doesn't need a paid export add-on for these SQL and Storage routes. Match your PostgreSQL client tools to the source major version, since a PostgreSQL 15 client can't dump a PostgreSQL 17 server. Connect over TLS through the dashboard's Session pooler on port `5432` when direct IPv6 isn't available; the [Supabase backup guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore) covers the connection routes. Keep the service-role key strictly server-side for export and never bundle it into a frontend build.

Export code from the customer's source repository along with its lockfile and SQL migrations - downloaded frontend JavaScript isn't complete source code. For the bundled manual source, the authored source tree supplied the full archive. For a Git project, check tracked files for secrets before archiving:

```sh
git archive --format=tar.gz --output=/secure/source-code.tar.gz HEAD
```

Stop all other writers, webhooks, service-role clients, and queue producers before taking the final snapshot. The example exporter revokes authenticated table writes and report RPC execution, then disables the named cron job, but those revocations don't stop arbitrary admin clients or unknown functions - stop those separately, and make sure only one side processes pending reports during cutover.

Create a private env file outside the source tree with these export variables:

| Name | Value |
| --- | --- |
| `SUPABASE_PROJECT_REF` | The customer's project reference |
| `SUPABASE_ACCESS_TOKEN` | Existing Management API token |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only Storage export key |
| `PGHOST` | Dashboard's session-pooler host |
| `PGPORT` | `5432` |
| `PGUSER` | Dashboard's pooler database user |
| `PGDATABASE` | `postgres` |
| `PGPASSWORD` | Existing database password |
| `PGSSLMODE` | `require` |
| `PGCONNECT_TIMEOUT` | `15` |
| `SOURCE_CODE_ARCHIVE` | Reviewed source archive path |
| `EXPORT_DIR` | A new private export directory |
| `FREEZE_SOURCE_FOR_EXPORT` | `true`, only after the final freeze is approved |

Run the exporter from the example directory, with those values already exported in the shell:

```sh
umask 077
. /secure/supabase-export.env
python3 export-source.py
```

If a later export step fails, the exporter leaves the source frozen so you can fix the issue before touching traffic or workers. The exporter produces a repeatable-read JSON snapshot, a native custom-format database archive, Storage object bytes, the Edge Function body, the code archive, and a SHA-256 manifest. The JSON snapshot captures users and bcrypt hashes, identities, MFA inventory, app rows, bucket metadata, migrations, cron definitions, and cron history, while the native archive covers the `public`, `auth`, `storage`, `cron`, and `supabase_migrations` schemas. Roles and grants aren't reapplied to the destination (keep a separate role inventory if another design needs them), and the native dump is for inspection and recovery rather than something to restore blindly into an independent app database.

Compare every exported value against the source facts manifest and verify that the listed storage objects match document metadata. Any extra or missing object, changed owner, unsupported column, or unreadable password verifier blocks import until the mapping is fixed. Keep secrets and the fixture password outside the code archive; the synthetic rehearsal reads its original password from a private file.

## Build the independent app

Install the example with Node.js 24, run `npm ci` and `npm run build`, and copy [environment.example](from-supabase/environment.example) to a private runtime settings file. Supply the Stack's full multi-host `DATABASE_URL` so the bundled driver helper can pick the primary for each new connection. Create a private S3-compatible bucket with least-privilege permissions for the app, set `PUBLIC_ORIGIN` to the browser-facing HTTPS origin (mutations from any other origin are rejected), and leave `RUN_REPORT_JOBS=false` and `RUN_SCHEDULE=false` during preparation:

```sh
node --env-file=/secure/portal.env operations.mjs migrate
node --env-file=/secure/portal.env operations.mjs import
node --env-file=/secure/portal.env web.mjs
```

The importer expects an empty destination and refuses to overwrite mismatched objects rather than clobbering different bytes. Retrying after a database rollback can reuse already-uploaded matching objects, but a completed import can't be rerun over populated tables. Import preserves stable UUIDs, bcrypt verifiers, owner mappings, descriptions, file references, completed outputs, and pending jobs, while leaving Supabase tokens behind in favor of new destination database sessions (see the [Supabase signout guide](https://supabase.com/docs/guides/auth/signout) for how native logout scopes and refresh tokens behave).

Run the synthetic rehearsal against a dedicated Linux database and bucket before touching production, then run a clean replay into another empty database and distinct bucket using only the export, the original fixture password, and the guide (the README lists every setting and command). For local or staging test data, `seed-test-data` accepts only `APP_ENV=development` or `APP_ENV=staging` and refuses any database containing accounts outside its fixed fixture or generated test names.

## Prepare the Stack deployment

Build the included `Containerfile` and deploy it through your normal Stack release procedure, using `node web.mjs` for web, `node operations.mjs migrate` for migrations, `node operations.mjs jobs` for workers, and `/healthz` as the database-backed health route. The Node cluster scales via `WEB_CONCURRENCY` with workers sharing `PORT`; point web and worker processes at the same imported database and private bucket, and keep `node operations.mjs seed-test-data` on a separate local or staging database and bucket.

Before switching production traffic, verify sign-in with existing passwords, ownership refusals, file hashes, and report outputs through the real route. Test a database primary switchover while app and worker processes keep running, recording errors and the time until a new write succeeds; never auto-retry a mutation whose commit status is uncertain without checking the stored records first. Also verify real R2 bucket permissions, backup schedules, restores, and alerts - local S3 mocks don't prove those controls.

## Cut over and recover

After any rehearsal, repeat the approved write freeze and final export, reimport into a fresh destination, compare manifests, and keep destination workers paused. Switch traffic only after the final data check passes, confirm logins, owned files, and a fresh write through the public route, and then turn on report jobs and the scheduled task on the destination while keeping the source disabled. Record the cutover time and track new destination writes.

Before destination writes begin, rolling back means restoring source privileges, re-enabling the source cron job, and routing traffic back. For this example, an authorized database administrator can run:

```sql
begin;
grant insert,update,delete on public.records,public.documents to authenticated;
grant execute on function public.queue_report(),public.process_report() to authenticated;
select cron.alter_job((select jobid from cron.job where jobname='portal-minute-marker'), active:=true);
commit;
```

Stop destination workers before rolling back so both queues never run at once. Once destination writes have started, routing back alone would lose them - reconcile data or restore a chosen recovery point first. Backups must cover both database rows and uploaded file bytes, verified by restoring into a fresh database and bucket before serving traffic. Delete the source project and frontend only after verification and your agreed retention window pass (the synthetic phase-1 fixture is removed after replay as required).

## Free-plan boundaries

At verification time, Supabase's free plan included two active projects, 500 MB of database storage, 1 GB of file storage, 50,000 monthly active users, 5 GB of egress plus a separate 5 GB cached egress allowance, and automatic pausing after one week of inactivity (see [Supabase pricing](https://supabase.com/pricing) for current limits). The account's captured entitlements also capped uploads at 50 MiB, functions at 100, and function bundles at 20 MB, without free daily backup downloads, point-in-time recovery, dedicated IPv4, custom domains, or higher observability. Because this export uses SQL and authenticated file downloads directly, none of those paid add-ons was needed. Netlify hosted only static frontend files here, under its own [credit-based limits](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/), with no paid plan, add-on, trial, or payment step started.

## Fill a laptop or staging with test data

After setting up your local database and bucket, run migrations, supply `FIXTURE_PASSWORD`, and run:

```sh
APP_ENV=development npm run seed-test-data
```

For staging, pass `APP_ENV=staging`. Running `npm run seed-test-data -- --accounts 200000` creates enough rows to surface slow queries (the count includes the two fixed accounts). Reruns preserve existing fixture and generated accounts, adding only missing accounts and owned records when you raise the count and removing nothing when you lower it; the account guard rejects any database holding unrelated accounts before making changes or uploading files.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
