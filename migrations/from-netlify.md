---
id: from-netlify
title: Move from Netlify to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves a Netlify app, including Netlify Identity users. Netlify cannot export their passwords, so those users set new ones.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Netlify to your own system

## Variances and guidance needs

Netlify Identity doesn't offer a self-service password-hash export. Returning users keep their accounts, emails, IDs, and owned data, but they have to set a new password on the Stack using a one-time reset link sent to their existing account email. If Netlify support provides a verifier export, you can treat that as an optional exception, though you shouldn't hold up the migration waiting for it.

A Netlify repository export also leaves out live Database rows, Blobs objects, account metadata, runtime settings, and queued work. Export every service separately and verify the exports before deleting anything. The [destination example](from-netlify/README.md) includes the full React portal, web process, jobs process, migrations, reset mail delivery, and import tools.

## Identify the customer's actual backend

Start by recording the source URL, site ID, production database branch, framework, dependency locks, and runtime versions, along with authentication, private storage, function settings, schedules, and environment-variable names. Keep secret values in private files outside the source checkout.

Bolt apps sometimes use Netlify only for hosting while storing data in another backend. Inspect the code and service panels before assuming Netlify Identity, Database, or Blobs holds the data: a Supabase-backed Bolt app requires Supabase's own account, data, and storage exports, and Bolt Database requires its own authorized export route. The tested fixture here was handwritten on Netlify, so no Bolt-generated app or Bolt account export was tested.

## Source and destination responsibilities

| Part | Netlify source | Destination |
| --- | --- | --- |
| Browser interface | React and Vite | Retained React interface, built as static files |
| HTTP API | Modern Netlify Functions | Persistent Express web process |
| Accounts | Netlify Identity | Same IDs and emails, with app-owned passwords set via a one-time reset |
| Sessions | Native Identity plus application session hashes | New shared Postgres sessions (source sessions are discarded) |
| Records and metadata | Netlify Database, backed by Neon | PostgreSQL 17 |
| Private bytes | Named Netlify Blobs store | Private S3-compatible bucket with unchanged keys |
| Reports | Background Function and Postgres rows | Separate jobs process with transactional `SKIP LOCKED` claims |
| Daily archive | Native Scheduled Function | UTC schedule and durable occurrence history in Postgres |
| Mail | Native Identity emails | Destination SMTP delivery, configured before customer cutover |

The source database ran Postgres 18.6; a logical dump from it was separately restored into an isolated Postgres 17.11 instance for verification, while the destination app imports the verified row audit into its own schema. Do not restore the raw source dump directly over the destination app's tables.

The source frontend's API client is adapted to call the portable server routes. Check the [example README](from-netlify/README.md) for every command and configuration setting, and keep the source code and dependency locks in your protected archive for comparison.

## Export a consistent source snapshot

Before taking the final export, pause application writes, report processing, and scheduled work, and wait for active transactions to finish or roll back. Keep the source intact for rollback until destination checks pass.

Create a mode-700 export directory and set `umask 077` so exported files get mode 600. Connect to the production database branch (Netlify preview branches are separate databases) using a `pg_dump` client that matches or exceeds the source server's major version. The exporter runs both `pg_dump` and the full row audit inside one repeatable-read snapshot so they agree, and the manifest checksums both separately.

The supplied exporter covers the fixture's public schema and ownership tables. Adapt its table and schema list for a different app, and make sure any source-only schema extension doesn't disappear from the export without warning.

Export the source code from your repository or supported download with its revision and archive SHA-256, including migration files, `netlify.toml`, redirects, function code, build rules, and dependency locks. The service exporter records native function runtimes, background settings, cron schedules, and variable names, and never writes service credentials into frontend code.

Download Blobs separately from SQL and compare every database object reference against the full native store listing, verifying each downloaded file's key, byte length, and SHA-256. A database backup can't recover Blobs bytes.

## Preserve accounts and explain the password change

The standard Netlify Identity API exports native account IDs, emails, metadata, and confirmation timestamps without password hashes. In testing, the verifier-export endpoint returned `Invalid export secret` because it relies on a separate operator secret rather than a normal customer export, so this workflow doesn't depend on support tickets or verifier exports.

Warn returning users before cutover that their accounts and data will stay intact, but their first login on the Stack will require setting a new password. Send reset links to the stored account email - never link accounts just because another record shares the same email address. Keep the native Identity issuer and subject mapping alongside the unchanged application user ID, and retain native profile metadata and source schema history for auditing and later updates.

The importer inserts accounts with `NULL` password hashes, so old Netlify passwords won't work until the user completes a reset. Never hash a known fixture password during import and treat it as a preserved credential. If Netlify support does give you a verifier export, validate its format and test verification on the destination before changing this flow.

Because source sessions depend on Netlify Identity, they're discarded on purpose. Returning users sign in again after resetting their password, and old source cookies grant no access on the destination.

## Configure one-time reset delivery

Set `PUBLIC_APP_URL`, `SMTP_URL`, and `MAIL_FROM` before opening the destination to customers. `PUBLIC_APP_URL` defines the canonical HTTPS origin so a request's `Host` header can never steer the reset link's domain. SMTP runs over TLS with credentials stored in the private runtime env file. Verify real mailbox delivery and sender settings before a live cutover; the fixture rehearsal uses a protected file mail sink instead of emailing invented `example.com` addresses.

The reset form returns the same response and request shape for known and unknown emails, while the jobs process generates and sends a token only when the account exists. A per-address one-minute throttle is shared across web processes, and you should add edge rate limits on login and reset endpoints to curb broader automated abuse.

Each reset token holds 256 random bits, expires after thirty minutes, and is stored in the database only as a SHA-256 hash. Because outbound mail carries the raw token, keep staging mail files and operational mail logs private. Reset links place the token in the URL fragment, and the reset page clears the fragment, submits the token in a POST body, loads no third-party resources, and sends no referrer.

Issuing a new token invalidates earlier links for that account. Password replacement, token consumption, invalidation of other tokens, and session revocation all commit in one transaction, so concurrent attempts to redeem the same link succeed at most once. Login also verifies passwords and creates sessions under the same user-row lock as reset, preventing an in-flight login with an old password from escaping revocation. Passwords must be at least twelve characters and at most seventy-two UTF-8 bytes so they don't hit bcrypt's truncation limit. Resetting a password doesn't automatically sign the user in - they confirm the new password and log in normally.

The jobs process still delivers reset emails while report processing is paused. Temporary SMTP errors leave the mail request pending for retry after one minute; if an earlier send fails partway through and a new link is issued, only the latest issued link works. Never expose reset tokens in HTTP responses, access-log URLs, shared screenshots, or public reports.

## Import and prove the destination

Provision a fresh PostgreSQL 17 database and private S3-compatible bucket, run migrations, upload the object bytes, and then import the verified account and application rows. The importer maps source tables to destination names without altering ownership IDs:

| Source | Destination |
| --- | --- |
| `application_users` | `users`, with NULL password hashes |
| Native Identity IDs and metadata | `identities` and `source_identity_metadata` |
| `records` | `records`, retaining descriptions and timestamps |
| `documents.file_name` | `documents.filename`, retaining keys and hashes |
| `report_jobs` | `jobs`, retaining pending state and completed output |
| `scheduled_runs.occurrence_date` | UTC `scheduled_runs.occurrence_at` |
| `portal_schema_migrations` | `source_schema_migrations` |
| `application_sessions` | Discarded, because native sessions are replaced |

An import ledger makes re-running the same snapshot safe without resetting newly chosen passwords or overwriting destination changes, while refusing a different snapshot or an unrelated non-empty database. Likewise, the object importer skips matching bytes and refuses to overwrite a conflicting existing object. Destination writes, reports, and schedules stay paused until you flip the controls on.

For each imported user, request a reset link, set a new password, and sign in. Verify the original user ID, email, record IDs, owners, private file keys, and exact downloaded bytes. Confirm that the session works on a second web process and that logging out or resetting the password revokes it everywhere. Test expired, invalid, replaced, reused, and concurrently redeemed reset tokens, plus cross-owner CRUD, download, and report-read refusals. Run concurrent workers, kill an open job transaction to confirm pending work completes once, and verify both preserved completed outputs and the deduplicated daily schedule.

Run an independent replay into a fresh copy with an empty database and bucket. The [test record](from-netlify/testing.md) lists measured checks and the remaining live-deployment boundaries. The bundled Stack driver picks the writable database server from the configured host list without replaying uncertain writes, while full Stack deployment and live primary promotion remain separate deployment checks.

## Cutover and source deletion

Before routing live traffic, verify SMTP delivery, canonical HTTPS URLs, private bucket permissions, backups, and your rollback window. Keep report workers and schedules running in only one location during cutover, and start web and jobs processes separately so web startup never runs migrations or background work. `seed-test-data` populates a laptop or staging environment with synthetic data on a separate database and bucket, and those test accounts also require a password-reset link.

Once your rehearsal passes, keep the protected exports and delete only the source project's Blobs, Database, Identity instance, and site. You have to delete the database in the dashboard under Data & storage → Database → Delete database - the API returned HTTP 401 (`This operation must be performed from the Netlify dashboard.`) even with personal-token write access. Confirming deletion removes all database branches and managed backups, so double-check the project before typing `delete`. Confirm that the native data services are empty or gone before deleting the site, then verify the site ID is absent and its URL no longer responds. Leave unrelated projects and your retained code and export archives untouched. The tested source project was deleted after reset and login flows, data checks, and independent replay all passed.

## Free-plan and native-service guidance

The tested source ran on Netlify's credit-based Free plan with a 300-credit allowance and credit overages disabled. After two production deploys ([Netlify credit documentation](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/how-credits-work/) lists fifteen credits per production deploy, alongside credits for function and database compute, requests, and bandwidth), the dashboard capability counters stayed stale, so don't rely on those counters as final billing evidence.

Netlify's [Database limits](https://docs.netlify.com/build/data-and-storage/netlify-database/billing-and-usage/) list three databases, twenty branches, and a five-minute idle sleep on Free, plus five GB of storage, monthly writes and outgoing bandwidth, and forty-eight monthly compute units. The source dashboard showed one compute unit, three-day daily backup retention, and a backup of the last published deploy. Because the storage-billing text still references July 2026, check your current account metering instead of assuming storage stays free indefinitely.

On credit-based Free, [Background Functions](https://docs.netlify.com/build/functions/background-functions/) allow up to fifteen minutes, while [Scheduled Functions](https://docs.netlify.com/build/functions/scheduled-functions/) have a thirty-second limit and run automatically only on published deploys. The deployed source functions used 1024 MB of memory with twenty-four-hour log retention. Note that new projects can default to private behind Netlify team login - production needed an explicit Public setting for customer access while previews stayed Private.

In the tested dashboard, Identity confirmation settings lived under Registration → Configure, whereas the documented Emails-panel route led to a Pro upgrade screen. Custom email settings, Identity audit logs, and removing the public Netlify badge all sat behind paid plans, and no paid plan or trial was started during testing.

Netlify's [Blobs limits](https://docs.netlify.com/build/data-and-storage/netlify-blobs/#requirements-and-limitations) allow up to five GB per object, two KB of metadata, sixty-four-byte store names, and six-hundred-byte keys. The example fixture caps transfers at one MiB because uploads are buffered in memory.

## Fill a laptop or staging with test data

After setting up your local database and bucket, run migrations and seed test data:

```sh
APP_ENV=development npm run seed-test-data
```

Use `APP_ENV=staging` on staging. Running `npm run seed-test-data -- --accounts 200000` generates enough rows to surface slow queries (the total includes the two fixed accounts). Generated accounts also start with no password under the same reset-required policy and receive one owned record each, with no documents or report jobs. Reruns keep existing rows and chosen passwords intact, and passing a smaller count deletes nothing.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
