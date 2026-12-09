---
id: from-firebase
title: Move from Firebase to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves a Firebase app and replaces Firebase login, storage, functions, and database.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Firebase to your own system

## Variances and guidance needs

Firebase runs much more than your frontend. Moving off it means replacing Firebase Auth, Firestore, Storage rules, callable report functions, and scheduled functions - copying a Hosting build alone leaves accounts, private files, and server work behind. This guide moves a small customer portal to PostgreSQL 17 and S3-compatible storage; the [working destination](from-firebase/README.md) contains the replacement app, export/import tools, and checks.

The key differences to plan around are:

- **No SQL schema in Firestore:** Firestore documents have no column schema or defaults, so you have to map each document and its owner to a table while preserving original IDs and unmapped fields.
- **Modified scrypt password hashes:** Firebase uses a modified scrypt algorithm rather than standard scrypt. Password hashes alone aren't enough - you must keep each user's salt and the project's private hash settings. Browser sessions don't carry over, so users sign in again after the move.
- **Rules move to your server:** Browser calls used to be gated by Firestore and Storage rules; the new server must enforce those same ownership checks on every read and write.
- **Separate exports for each service:** Database exports don't include Storage bytes, Auth users, deployed source, Scheduler settings, or completed function outputs, so each piece must be exported separately.
- **Freezing the UI isn't enough:** A paused frontend won't stop direct SDK calls, offline cached writes, account creation, or scheduled jobs. Freeze the native Firebase services before taking the final export.

## What this example covers

The source app is a hand-written React portal using Firebase's Web SDK, email/password Auth with Identity Platform enabled, Firestore Native, a private Cloud Storage for Firebase bucket, Firebase Hosting, an authenticated callable report function (which counts only the caller's records), and a scheduled function that archives completed reports older than 30 days once a day at midnight UTC.

The destination recreates that portal with a Node.js server and HTML client, replacing Firebase SDK calls and security rules with server routes, SQL ownership checks, and S3 access. For a larger React app, keep your existing UI and swap out its service calls using the same explicit data and authorization mapping.

The synthetic fixture has two users, each with one invoice and one private 27-byte UTF-8 document, plus two pending reports, one completed proof report, one recorded scheduled run, and two source schema-migration documents. A second release backfilled `records.description` with an empty string before saving fixture descriptions through the hosted app; an older client can still omit the field, and PostgreSQL enforces the actual empty column default.

This source uses root-level collections only. The exporter rejects nested subcollections so it can't drop data without failing. A different app needs its own collection-to-table mapping, including document references, arrays, `Timestamp` values, `GeoPoint`s, and any other Firebase-specific types.

## Inventory the source

Before exporting, record the project ID, Auth providers, custom claims, collection names and rules, bucket names and rules, functions and regions, trigger configuration, schedules and time zones, Hosting sites, code revision, and dependency lockfiles. List environment variable names separately from their values, and check for extensions, webhooks, mail delivery, and third-party connectors (this fixture has none). Preserve the original Auth issuer and UID rather than matching users by email.

The destination maps each piece like this:

| Source | PostgreSQL or S3 |
| --- | --- |
| Auth `localId` | Text `users.id`; same owner IDs everywhere |
| Auth email/password verifier and custom claims | Protected user/config rows; disabled accounts remain disabled |
| `records` | Owned records, with an empty `description` default |
| `documents` | Owned file metadata; original keys and SHA-256 |
| Private Storage objects | Private S3 objects with the same keys and exact bytes |
| `jobs` | Pending/completed reports and completed output |
| `controls`, `schedules`, `scheduled_runs` | Pauses, persisted daily schedule and occurrence ledger |
| Every Firestore document | `source_documents` retains original collection, ID and fields |
| Portable Auth fields and source schema ledger | Protected audit rows; native CLI archive retained separately |

Source `ARCHIVED` reports map to completed jobs with `archived=true`, while the raw source state stays in the audit table. Firebase security rules and callable functions become server authorization and transactional PostgreSQL operations. Keeping raw records in an audit table won't make an unmapped feature work, so check every feature before cutover.

## Export accounts and password settings

Run these steps from a trusted operator machine using credentials for the target project. Accepting Firebase terms is an account-owner console step that can't be done over an API; use the project's existing authorized account and billing settings (this example doesn't require a new trial or an export subscription).

Firebase provides a [native Auth export](https://firebase.google.com/docs/cli/auth):

```sh
umask 077
export FIREBASE_PROJECT_ID=customer-portal-example
mkdir -p /secure/firebase-export
firebase auth:export /secure/firebase-export/native-users.json \
  --format=json --project "$FIREBASE_PROJECT_ID"
```

Export the private project hash configuration through the Identity Toolkit [`projects.getConfig` API](https://docs.cloud.google.com/identity-platform/docs/reference/rest/v2/projects/getConfig) or the Auth console's **Password hash parameters** dialog. You need `signIn.hashConfig.algorithm`, `signerKey`, `saltSeparator`, `rounds`, and `memoryCost`, which requires permission to read the hash parameters. Never print the signer key - the supplied exporter writes the native configuration straight to a private file.

Native CLI exports and Admin SDK user exports can encode the same hash bytes with different base64 alphabets. The exporter normalizes SDK values to the CLI's standard base64 and the importer validates that format; compare decoded bytes, UIDs, and owner mappings instead of ignoring a textual mismatch.

The example verifies Firebase's modified-scrypt passwords locally with Node's `crypto` module and the [official Firebase algorithm](https://github.com/firebase/scrypt), keeping its known-answer test separate from real imported-user login checks. Users with an empty password hash can't use this path, so plan a verified password reset or provider reauthentication for them. Social sign-in, anonymous accounts, MFA, and tenant migrations need separate mappings and aren't covered by this fixture. Firebase ID and refresh tokens aren't PostgreSQL sessions - and in Firebase, local browser sign-out doesn't revoke an ID token already issued to another caller. The destination issues database-backed sessions and revokes them across all app processes on logout.

## Freeze and export the final source

Set `controls/runtime.maintenance`, `worker_paused`, and `scheduler_paused` to `true`, let any in-flight report transaction finish, and pause the native Scheduler job. Update Storage rules to deny create and delete writes while keeping private owner reads, disable client account creation and deletion in Auth configuration, and stop account, profile, or password changes and any other writers for the export window. In the fixture, controlled users are signed out before export.

```sh
gcloud scheduler jobs pause firebase-schedule-archiveReports-europe-west1 \
  --location=europe-west1 --project "$FIREBASE_PROJECT_ID"
```

Verify the actual job name and region against your inventory. Because Cloud Functions can also be invoked directly, the report function must honor its processing pause, and Firestore security rules must block writes during maintenance - including queued writes from clients reconnecting after going offline. Keep only one execution location active throughout the move.

Archive the original source and lockfiles from your repository rather than relying on Firebase Hosting, which serves compiled browser assets instead of the React source, and export function build source and configuration as well. Exclude dependency directories, credentials, provider debug logs, and data from the archive (on macOS, set `COPYFILE_DISABLE=1` and exclude `._*` metadata files), then set `SOURCE_CODE_ARCHIVE` to its absolute path.

From the destination example directory, install the pinned export dependencies and run the exporter using Application Default Credentials for the source project:

```sh
npm ci --no-audit --no-fund
export FIREBASE_STORAGE_BUCKET=customer-portal-example.firebasestorage.app
export SOURCE_CODE_ARCHIVE=/secure/customer-portal-source.tar.gz
export EXPORT_DIR=/secure/firebase-export
npm run export-firebase
npm run verify-export
```

The exporter checks that processing controls are frozen, then saves Auth users and hash settings, all supported root collections, native function/Scheduler/database/bucket/Hosting configuration, observed environment variable names, private object bytes, the source archive, and a SHA-256 manifest, verifying every object's bytes against Firestore metadata. It writes private mode-600 files inside a mode-700 export directory. Keep your operator OAuth credentials on the operator machine - only the export directory moves to the destination.

Keep a [managed Firestore export](https://firebase.google.com/docs/firestore/manage-data/export-import) alongside the portable export:

```sh
gcloud firestore export \
  "gs://$FIREBASE_STORAGE_BUCKET/native-firestore-export" \
  --database='(default)' --project "$FIREBASE_PROJECT_ID"
gcloud storage cp --recursive \
  "gs://$FIREBASE_STORAGE_BUCKET/native-firestore-export" \
  /secure/firebase-export/
```

The managed export requires billing and charges document reads plus object storage. Its native format only restores back to Firestore (it isn't a SQL dump or PostgreSQL import), whereas the portable JSON export drives the table conversion. Because exports taken at different times aren't atomic across Auth, Firestore, and Storage, keep source writers stopped, compare the full inventory, and run one final comparison before retiring the source.

## Restore and prove the destination

Create an empty PostgreSQL 17 database and a separate private S3 bucket. Copy `environment.example` to a protected env file outside the source tree and fill in every setting - the example's README documents the writer-discovery database URL, object endpoint, and required runtime commands.

```sh
set -a
. /secure/portal-destination.env
set +a
export EXPORT_DIR=/secure/firebase-export
npm run verify-export
npm run migrate
npm run import-firebase
npm run import-objects
npm run web
```

The database import runs in a single transaction, refuses to run over existing app data, and preserves stable IDs, password verifiers, owner relationships, full source documents, completed outputs, pending work, and the schedule. Object import runs separately, refuses to overwrite mismatched bytes, and downloads each uploaded file to confirm its hash. Both processing pauses and maintenance mode stay enabled after import. If a metadata write fails after uploading a new file, the server leaves the private bytes in storage rather than deleting them, because the database commit may have succeeded even if the reply was lost; reconcile unreferenced objects later.

Before cutover, verify every imported user and verifier, source document, owned record, file key and hash, job and output, schedule and run history, and schema version. Sign in with both original passwords, test record CRUD, cross-owner refusals, private file bytes, cross-process sessions, and logout, and exercise concurrent and interrupted reports plus the scheduled task against disposable destination data. Run a clean replay from the saved export into a second empty database and bucket. Never run the example's test suite against your production destination, since it modifies data.

## Later production cutover and rollback

Phase 1 is a standalone migration rehearsal: it doesn't switch live traffic or prove deployment on a full Stack fleet, real R2 permissions, primary/replica failover, or backup recovery.

For a production move, deploy the verified app using the Stack's normal image and migration procedure, keep the final source export, and then switch routing. Turn on destination writes and background processing only after confirming the source is still frozen, and verify public behavior and both ownership boundaries before retiring the source.

Before destination writes start, you can roll back simply by routing traffic back to the unchanged source. Once destination writes begin, a route-only rollback would lose them, so freeze the destination and reconcile new accounts, records, files, and jobs before reversing the move. Never run source and destination workers at the same time. Delete source services only after agreed checks and retention windows pass - and remember that deleting a Firebase project removes every Google Cloud and Firebase service inside it.

## Cost and service boundaries

This fixture requires Blaze billing because new default Storage buckets and Cloud Functions can't run on Spark alone, and a managed Firestore export also requires billing - a frontend-only download doesn't prove a free complete exit. Firestore's free tier covers one eligible database, 1 GiB stored, 50,000 reads, 20,000 writes, and 20,000 deletes per day, plus 10 GiB monthly outbound transfer (see the current [Firestore quota table](https://firebase.google.com/docs/firestore/quotas)); native exports still bill document reads against those limits.

Hosting storage and transfer allowances, Auth limits, function compute, build artifacts, and Storage regional allowances are all billed separately, and a Europe Storage bucket doesn't get the US-only Cloud Storage free tier. Cloud Scheduler includes three free jobs per billing account and charges per job beyond that, even while paused. Check the current [Firebase pricing table](https://firebase.google.com/pricing), [Auth limits](https://firebase.google.com/docs/auth/limits), and [Scheduler pricing](https://cloud.google.com/scheduler/pricing) before running a real export; a tiny fixture estimate isn't a measured bill.

## Fill a laptop or staging with test data

This command populates a developer's laptop database or staging environment with invented test data. After setting up the local database and bucket from the rehearsal steps and running migrations, supply `FIXTURE_PASSWORD` and run:

```sh
APP_ENV=development npm run seed-test-data
```

For staging, pass `APP_ENV=staging` with staging's own database and bucket. Running `npm run seed-test-data -- --accounts 200000` creates enough rows to surface slow queries (the count includes the two fixed accounts). Reruns keep existing values intact and add only missing accounts and records. Production data stays on production servers.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
