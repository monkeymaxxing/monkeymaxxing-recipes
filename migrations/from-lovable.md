---
id: from-lovable
title: Move from Lovable to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves a Lovable app. The generated pages stay, and the backend is replaced.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Lovable to your own system

Keep the generated TanStack pages, export every backend component, and rehearse
against a fresh Postgres database and private S3 bucket. This guide walks
through the customer portal in [the example](from-lovable/README.md); for
another Lovable app, inventory and convert its actual service calls first.

Read [the file and service map](from-lovable/design.md) before starting - it
documents every generated file, request path, database policy, and managed
service. Phase 1 ends once you finish the export and an independent rehearsal,
leaving your source hosting and data untouched. Deployment and production
cutover happen in a separate phase.

## What changes

The source app relies on Lovable Cloud for auth, PostgreSQL, private files, and
scheduling. The converted example replaces those managed services with Node,
Postgres, and private S3 storage.

| Part | Source | Independent destination |
| --- | --- | --- |
| Pages | TanStack Start and React | Generated pages kept, service calls rewritten |
| Auth | Managed email/password API and JWTs | Preserved bcrypt hashes and shared PostgreSQL sessions |
| Records | Browser REST requests and database RLS | Server API with authenticated owner checks |
| Private files | Managed storage policies and signed URLs | Server-checked ownership and private S3 signed URLs |
| Reports | SQL function, customer-triggered execution | Transactional PostgreSQL queue, customer trigger, and separate jobs command |
| Maintenance | Paused cron schedule | Preserved schedule metadata and explicit maintenance command |
| Database connections | Managed API | Stack's primary-discovery driver |
| Migrations | Exported Drizzle records and SQL | Separate ordered destination migrations, with source history preserved |

The converted server has no Lovable backend URL (Google-hosted fonts remain an
optional frontend dependency). Operating auth, sessions, and the server becomes
your responsibility.

## Prepare private exports

Open the target project in Lovable (you need project-management access already).
Your coding agent records the app URL, project ID, framework, lockfile hash,
and observation time privately, and stops whenever sign-in or account
verification is needed - never use paid features to bypass verification.

Create a private export directory outside Git:

```sh
umask 077
mkdir -p /path/to/private-export/code /path/to/private-export/objects
```

Substitute real absolute paths for `/path/to/private-export`. Every exported
file containing rows, identities, hashes, or config values must use mode `600`.
Note any pending source changes before exporting - for example, a requested
description column isn't part of the export until it exists in the live schema
and rows.

### Export code without paying

GitHub sync is a free export path; if GitHub asks for verification, complete it
before your agent continues.

As a free fallback, you can export directly from the Code view: expand every
folder and inventory all files (including root files scrolled below the initial
viewport), use **Copy file content** on each text file to save its exact text
at the matching relative path, and use **Download** for binary assets. If an
agent automates this in a browser, it must use a tab-local clipboard rather
than overwriting your system clipboard, and wait for each file's content to
load before copying. Individual file downloads worked on the Free tier, whereas
bulk ZIP export is a separate feature - don't assume bulk download access from
an individual download.

Keep `.env` private and inventory its variable names without printing values.
Keep the original `bun.lock` even if your destination uses npm, hash every
exported file, and record the file count so the manifest identifies the
exported snapshot if no Git commit exists yet.

Run the static inspector from the Monkeymaxxing Recipes repository root:

```sh
node migrations/from-lovable/inspect-project.mjs /path/to/private-export/code
```

Because `tanstack-start-server` needs a server runtime, a static file host
can't execute account or report server functions. Note that the inspector
doesn't prove a working build.

### Export the full database

Open **More → Database → Manage → Settings**, and under **Export project data**
select **Export data**, then **Export**, then **Start export**. Lovable saves
an archive in Cloud storage and sends its standard download email. Record the
export time and leave the source database untouched.

Next, open **More → Storage**, open the database-export bucket, and select
**File actions → Download** on the archive. In testing, that download came back
as a ZIP wrapper despite its `.backup` filename, so check the actual file
format before picking a restore command. See Lovable's
[official export instructions](https://docs.lovable.dev/features/database-backups)
for whole-database exports and storage downloads, and check export availability
and cooldowns before scheduling a final freeze.

Make sure your PostgreSQL client is new enough to read the archive: PostgreSQL
15 rejected archive version 1.16, while PostgreSQL 18's client read it cleanly.
The helper accepts either the ZIP wrapper or the extracted `.backup`, renders
SQL to memory, and reads COPY rows without executing source SQL:

```sh
python3 migrations/from-lovable/read-export.py \
  /path/to/private-export/database-download \
  /path/to/private-export/snapshot.json \
  --pg-restore /path/to/postgresql/bin/pg_restore
```

The helper creates the output file exclusively with mode `600` and refuses to
overwrite an existing output path. Don't overwrite the original archive when
rerunning a conversion.

The helper expects the matching portal tables, auth rows, storage metadata,
cron rows, and migration history. It stops if it encounters unsupported
identity providers, password formats, MFA, passkeys, or unconfirmed accounts -
design those flows explicitly before migrating such users. Keep the full
archive alongside the reduced snapshot: the snapshot omits source sessions and
provider tokens, so the archive remains your source record for managed schemas.

### Export private files

Open the private `documents` bucket and download every object, including
orphaned objects without a document row, keeping each full object key and owner
intact. Because native Storage downloads wrapped text files in ZIP archives,
unpack the real file bytes before hashing (hashing the ZIP gives the wrong
digest).

Place each file under `objects/<original object key>` - for example,
`<user UUID>/<file UUID>/barbara-note.txt`. Compare the downloaded files
against `storage.objects` and your document rows, recording each object key,
content type, byte count, SHA-256 hash, bucket privacy setting, and owner
mapping.

The synthetic fixture has two files, each 27 UTF-8 bytes including LF:

| File | Exact text before LF | SHA-256 |
| --- | --- | --- |
| `barbara-note.txt` | `Barbara synthetic document` | `05fc126dc203e0579d73a6365e130ba77d1f422d87042b362456a2885029d32a` |
| `michael-note.txt` | `Michael synthetic document` | `784483c538543c904f1232e9c939417711e771b531e3f04c3d45f6699ad65c55` |

### Export operational state

Open **More → Settings → Secrets** and record variable names only - never paste
secret values into a report, browser log, or repository. The tested project
listed `LOVABLE_CRON_SECRET` and `LOVABLE_API_KEY`; the file map separates
injected server settings, public browser values, and unused helper inputs.

Inspect **Database → Manage → Jobs** and record each schedule's name,
expression, timezone, active state, command, and last/next run times where
available. Cross-check dashboard state against `cron.job` in the database
archive (the tested maintenance job was paused at `0 3 * * *` UTC with no run
history). Save every pending and completed job along with its output and
attempt count (the tested source had two pending jobs and none completed).
Don't trigger a source report just to get completed evidence - test completed
reports on the rehearsal destination instead.

## Compare before conversion

Compare the exported data against your source inventory - row counts alone
won't catch wrong ownership or altered titles. Verify every user UUID and
email, record UUID/title/owner, document UUID/key/hash/owner, report
UUID/state/output, migration row, and schedule definition. Check file bytes
separately, since neither the database archive nor storage metadata holds the
private object bytes.

Save the comparison in a private test record, marking missing fields as missing
rather than inventing deferred descriptions or completed job output.

## Prepare the independent app

Copy `migrations/from-lovable/app/` into your destination app repository. That
directory holds the converted generated pages along with the replacement
backend. Use Node 24, an empty PostgreSQL 17 database, and a private S3-compatible bucket,
keeping all rehearsal resources isolated from production. The importer refuses
a database that already has accounts or records; reconcile any source `RUNNING`
jobs beforehand, because uncertain in-flight work can't be requeued
automatically.

Copy `settings.example.env` to a private file outside the repository and fill
in every placeholder:

| Name | Value |
| --- | --- |
| `PUBLIC_ORIGIN` | Exact browser origin, including scheme and any non-default port. Used to reject cross-site writes. |
| `HOST` | Listening address, such as the assigned private app-server address. |
| `PORT` | Assigned web port. |
| `WEB_CONCURRENCY` | Positive count of web worker processes. |
| `DATABASE_URL` | Stack primary-discovery URL, including every database server. |
| `S3_ENDPOINT` | R2-compatible S3 endpoint. |
| `S3_REGION` | `auto` for R2, or the service's region. |
| `S3_BUCKET` | Private destination bucket. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Bucket-scoped server credentials. |

Use HTTPS for any real customer origin so `Secure` cookies stay enabled; plain
HTTP is only for isolated local rehearsals. Quote shell values containing `&`,
spaces, or other special characters (the example quotes `DATABASE_URL` because
its query string contains `&`).

Load the private settings file without printing values, then install and build
from the copied app directory (keeping package caches in your temporary
directory if your environment requires it):

```sh
set -a
. /path/to/private-settings.env
set +a
npm ci
NITRO_PRESET=node-server npm run build
```

The converted app pins its dependencies in `package-lock.json` (adding `pg`,
`bcryptjs`, and an updated AWS S3 SDK that avoids the older SDK's affected XML
parser), while leaving the original source lockfile in your export. Note that
the tested source versions of
[Vite](https://github.com/advisories/GHSA-9jrq-w75r-8gcw) and
[Zod](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) have high-severity
registry advisories: production runs built Nitro and the portal doesn't import
Zod directly, and the Dockerfile strips dev dependencies after building, but
review those advisories before exposing the app publicly or enabling new code
paths, and keep Vite dev mode and the local S3 substitute private.

Because `migrate` uses a session advisory lock and transactional SQL, give it a
direct PostgreSQL connection rather than a transaction-pooling proxy. Run
migrations and import before starting workers:

```sh
npm run migrate
node operations.mjs import /path/to/private-export/snapshot.json /path/to/private-export/objects
npm start
```

The importer preserves user, record, document, and job UUIDs, verifies file
hashes before copying, and downloads each uploaded object back to confirm exact
byte equality. Imported schedules stay as metadata rather than enabling a
scheduler automatically; leave `npm run jobs` stopped during this read-only
source rehearsal.

Returning users log in with their imported bcrypt password hashes, so this
fixture needs no password reset (though old source sessions don't transfer).
The example matches the fixture's disabled email confirmation - implement email
verification, password recovery, and MFA separately before offering those
flows. The destination's second migration adds `records.description` with an
empty default so imported source rows stay intact.

## Run the complete synthetic rehearsal

The automated rehearsal expects the exact Barbara/Michael synthetic source and
the shared fixture password in a private file. Stop any web processes from the
manual import path, and point the rehearsal at a fresh empty database and
separate private bucket (never run it against a production database). The test
starts two local web servers on ports 8001 and 8002, writes new records, and
completes imported jobs.

Add these paths to your private settings file and reload it:

```sh
REHEARSAL_SNAPSHOT=/path/to/private-export/snapshot.json
REHEARSAL_OBJECT_DIR=/path/to/private-export/objects
REHEARSAL_PASSWORD_FILE=/path/to/private-fixture-password
REHEARSAL_RESULT_FILE=/path/to/private-rehearsal-result.json
```

Run the rehearsal:

```sh
npm run rehearse
```

The script applies migration 1, imports the snapshot, starts web servers on the
previous schema, and applies migration 2 while those servers are running. It
verifies preserved passwords and UUIDs, shared sessions, two-way ownership
refusals, CRUD, S3 uploads and downloads, logout, transactional jobs, and
repeated migrations. Results and versions are written to `REHEARSAL_RESULT_FILE`,
and any failing check stops the run - save logs privately and fix failures
before declaring the migration ready.

For an isolated local S3 substitute, run S3rver on the rehearsal machine by
adding these settings to your private file (replacing `REHEARSAL_S3_DIR`, then
reloading the file):

```sh
S3_ENDPOINT=http://127.0.0.1:4569
S3_REGION=us-east-1
S3_BUCKET=portal-rehearsal
S3_ACCESS_KEY_ID=S3RVER
S3_SECRET_ACCESS_KEY=S3RVER
REHEARSAL_S3_DIR=/path/to/private-s3-rehearsal
```

`S3RVER` is S3rver's public test credential, never a production credential.
Start the substitute before running `npm run rehearse`, check its log to make
sure it is ready (it creates the `S3_BUCKET` bucket automatically), and stop
only the process you started when the test finishes:

```sh
node s3-rehearsal.mjs > /path/to/private-s3.log 2>&1 &
S3_REHEARSAL_PROCESS_ID=$!
npm run rehearse
kill -TERM "$S3_REHEARSAL_PROCESS_ID"
```

S3rver exercises S3 API and byte handling, not R2 permissions, private bucket
policies, or public signed-URL reachability.

## Phase 2: deploy and cut over later

Local rehearsal doesn't prove Stack deployment, real R2 authorization, database
primary switching, or multi-server operation - keep those checks visibly open
for phase 2.

Build the supplied Dockerfile, record the image digest, and configure the Stack
with `/healthz`, `npm run migrate`, `npm run jobs`, your app settings, and the
bucket. Point the first restore drill at migrations only, adding data checks
once real data is imported, and follow the Stack's deploy and switchover
procedures. During a planned switchover, leave web and job processes running
and record any errors along with the time to the first successful write over
the unchanged database URL.

For final cutover, freeze source writes, uploads, webhooks, and job triggers,
reconcile any in-flight work, and take the final database and object export.
Restore with destination workers stopped, compare rows and file hashes again,
switch traffic, and enable report workers in only one location. Keep the source
maintenance schedule paused unless you explicitly decide to enable its
replacement, testing overdue work and guarding against duplicate external side
effects.

In an isolated check, block the destination from reaching old Lovable backend
endpoints and verify login, server functions, records, private files, and
reports while the source is unreachable. Before destination writes start, you
can roll back by pointing traffic back to the untouched source; once the
destination accepts writes, freeze and reconcile changed rows, files, accounts,
and jobs before returning. Keep the source running until the rollback window
closes - deleting it is a separate destructive decision - and have a fresh
agent replay the guide before marking the work done.

## Fill a laptop or staging with test data

To populate a laptop database or staging environment with invented test data,
configure your local database and bucket settings, run migrations, supply
`FIXTURE_PASSWORD`, and run from `app/`:

```sh
APP_ENV=development npm run seed-test-data
```

For staging, use `APP_ENV=staging` with its own database and bucket. Pass
`--accounts 200000` (`npm run seed-test-data -- --accounts 200000`) to generate
enough rows to expose slow queries. That total includes the two fixed accounts;
extra accounts get one owned record each with no documents or report jobs.
Reruns add any missing rows, while passing a smaller count deletes nothing.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
