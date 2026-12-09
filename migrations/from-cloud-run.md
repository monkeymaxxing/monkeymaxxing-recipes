---
id: from-cloud-run
title: Move from Google Cloud Run to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves a Cloud Run app and its Google Cloud companions (Cloud SQL, Cloud Storage, Secret Manager, Cloud Scheduler, Cloud Tasks, Artifact Registry) to the Monkeymaxxing Stack.
author: monkeymaxxing
---

# Move from Google Cloud Run to your own system

This guide moves an app that runs on Google Cloud Run, with the Google
Cloud services that usually come with it, to the Monkeymaxxing Stack (its
multi-server or 1-server setup). The container moves almost unchanged. Most of
the work is in the companions: the database, the stored files, the secrets, and
the background work.

This guide has **no example app and no recorded test run**, unlike the
[Fly.io](from-fly.md) or [Amazon ECS](from-ecs.md) guides. It is written
from Google's documentation, the
[shared container procedure](from-any-container-platform.md), and the
Stack's [Move a database into the Stack](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_a_database_into_the_stack.md)
guide, which names Cloud SQL. Rehearse every step on copies before the
real move.

## What moves directly and what needs adapting

| On Google Cloud | On the Monkeymaxxing Stack | Work |
| --- | --- | --- |
| The container image, built from a `Dockerfile` | The same `Dockerfile` (or `Containerfile`), built by GitHub Actions and pulled from GitHub's container registry | None, if the repository has a `Dockerfile`. `gcloud run deploy --source .` with no `Dockerfile` builds with Google's buildpacks; then write a `Dockerfile` first. |
| The app listens on `PORT` | The Stack sets `PORT` | None |
| Cloud SQL for PostgreSQL | PostgreSQL 17 on your own servers, with locked backups | Multi-server setup: logical replication through a temporary relay VM. 1-server setup: `pg_dump` and `pg_restore` in a short downtime. |
| The `/cloudsql/PROJECT:REGION:INSTANCE` socket, or the Cloud SQL connector library | The `DATABASE_URL` that the Stack writes | Replace the connection code. IAM database login becomes a password login. |
| Cloud Storage buckets | Cloudflare R2, which speaks the S3 API | Change the storage client to an S3 client, and copy the files with `rclone` |
| Secret Manager | The encrypted vault in the systems repository | Enter each kept value at a hidden prompt; generate new values wherever you can. |
| Cloud Scheduler | The app's own scheduler in its jobs command, or the [scheduled tasks recipe](../services/scheduled-tasks.md) | Pause each Scheduler job; move its schedule |
| Cloud Tasks, Pub/Sub push, Eventarc | A job queue in Postgres, run by the app's jobs command | Handlers that Google called over HTTP become job functions |
| Cloud Run jobs | The jobs command, or a scheduled task | Same code, new trigger |
| Scale to zero, and scaling by request count (`containerConcurrency`, 80 by default) | Always-on app servers. Each web container starts `WEB_CONCURRENCY` workers. | Size the app servers from Cloud Run's busiest hour |
| Artifact Registry, Cloud Build triggers | GitHub's container registry and GitHub Actions | Move the build; delete the old repository after the move |
| Memorystore for Redis | The [Redis cache recipe](../services/redis-cache-pool.md) (multi-server setup) or the [Redis sidecar recipe](../services/one-server-redis-sidecar.md) (1-server setup) | Only if the app really needs Redis |
| Identity-Aware Proxy on an admin service | Cloudflare Access, which the Stack already sets up for private pages | Move the list of allowed people |
| Cloud Logging, Error Reporting, Cloud Monitoring | The server's journal, MMWatchdog, and MMHotline | Keep an outside error tracker if the team reads it |

### Things that do not carry over

- **Requests longer than 100 seconds.** Cloud Run lets a request run up to
  60 minutes. Cloudflare, which carries every request to the Stack, ends a
  request after 100 seconds on its Free and Pro plans and shows error 524. Turn
  each long request into a job, and let the page poll for the result.
- **Uploads larger than 100 MB in one request.** Cloudflare's Free and Pro
  plans refuse them. Send large files straight from the browser to R2 with
  a presigned URL.
- **Google's automatic login for Google APIs.** On Cloud Run, Google's
  client libraries authenticate as the service's service account through the
  metadata server. That server doesn't exist outside Google Cloud, so every
  call to a Google API fails. List each Google client library in the code,
  then either replace the service or keep it as an explicit Google dependency
  with a service-account key in the vault - a kept Google API isn't a
  complete exit.
- **Code that checks for Cloud Run.** Remove checks for `K_SERVICE`,
  `K_REVISION`, or `CLOUD_RUN_JOB`, and logging set up only for Google's
  log format.
- **Background work after the response.** With Cloud Run's request-based
  billing, an instance gets almost no CPU after it answers, so Cloud Run
  apps send that work to Cloud Tasks or Pub/Sub. On the Stack, the
  app's jobs command does it, from a queue in Postgres.

## What it costs, before and after

Google bills each part separately. The list prices below are Google's
Tier 1 prices for Cloud Run, and Cloud SQL Enterprise edition in US
regions, read in November 2026. Check them in Google's
[pricing calculator](https://cloud.google.com/products/calculator) for your
own region and sizes.

A typical small production app on Google Cloud:

| Part | Example | Monthly list price |
| --- | --- | --- |
| Cloud Run | One instance kept warm to avoid slow cold starts (minimum instances 1), 1 vCPU and 2 GiB, instance-based billing ($0.000018 per vCPU-second, $0.000002 per GiB-second) | about $58, less the free tier (240,000 vCPU-seconds and 450,000 GiB-seconds, about $5) |
| Cloud SQL | 2 vCPU, 8 GB, high availability (a standby in a second zone), at $0.0826 per vCPU-hour and $0.014 per GB-hour | about $200 |
| Cloud SQL storage | 50 GB SSD with high availability | about $17, plus backups |
| Network | A Serverless VPC Access connector (small VMs billed by the hour; Direct VPC egress avoids it), Cloud NAT for a fixed outbound address (an hourly charge plus a charge per GB), and internet egress per GB | from a few dollars to much more, with traffic |
| **Total** | | **about $270 a month and up** |

The same app on the multi-server setup, at Hetzner list prices from the Stack's
README: an app server, a database server, the utility server, and a key server,
at €5.99 each, about **€24 a month**. A second database server for failover,
like Cloud SQL's standby, adds €5.99. Backups at Backblaze B2 and files in R2
cost cents for a small app. On the 1-server setup, the app and its database
share one server, **from about $6 a month**, with no standby.

Be honest about the other side:

- **Very quiet apps can be cheaper on Cloud Run.** An app with almost no
  traffic and no Cloud SQL can stay inside Cloud Run's free tier. Most of a
  typical bill is Cloud SQL, not Cloud Run.
- **Scaling takes minutes, not seconds.** Cloud Run adds instances in
  seconds and scales to zero when idle. On the Stack, the triage agent can
  add and remove app servers automatically within your team's growth limits
  (or ask you first, depending on your triage rules), and each new server
  takes a few minutes to come up. Size for the busiest hour, with 30% to
  spare.
- **You run the database.** The Stack configures backups, restore
  drills, and alerts, and on the multi-server setup, weekly maintenance handles
  updates and database switchovers automatically when you run two database
  servers. On a single database server (including the 1-server setup), reboots
  wait for you to run them (with a 30-day reminder), and all servers live in
  your own account.

## Collect the source facts

Before you change anything, save what Google Cloud runs in a protected
inventory directory outside Git. Project only env var names and
`valueFrom.secretKeyRef` - never dump raw `env:` values, because a
`DATABASE_URL` or API key stored as a plain env var would land in the
coding agent's log:

```sh
umask 077
mkdir -p /secure/cloud-run-inventory && cd /secure/cloud-run-inventory
gcloud run services list \
  --format='json(metadata.name,metadata.labels,status.url,spec.template.spec.containerConcurrency,spec.template.spec.timeoutSeconds,spec.template.spec.containers[].image,spec.template.spec.containers[].resources,spec.template.spec.containers[].env[].name,spec.template.spec.containers[].env[].valueFrom)' \
  > services.json
gcloud run services describe "$SERVICE" --region "$REGION" \
  --format='yaml(metadata.name,metadata.annotations,spec.template.metadata.annotations,spec.template.spec.containerConcurrency,spec.template.spec.timeoutSeconds,spec.template.spec.containers[].image,spec.template.spec.containers[].ports,spec.template.spec.containers[].resources,spec.template.spec.containers[].livenessProbe,spec.template.spec.containers[].startupProbe,spec.template.spec.containers[].env[].name,spec.template.spec.containers[].env[].valueFrom)' \
  > service-"$SERVICE".yaml
gcloud run jobs list \
  --format='json(metadata.name,spec.template.spec.template.spec.containers[].image,spec.template.spec.template.spec.containers[].command,spec.template.spec.template.spec.containers[].args,spec.template.spec.template.spec.containers[].resources,spec.template.spec.template.spec.containers[].env[].name,spec.template.spec.template.spec.containers[].env[].valueFrom)' \
  > jobs.json
gcloud sql instances describe "$SQL_INSTANCE" --format=json > sql-instance.json
gcloud scheduler jobs list --location "$REGION" --format=json > scheduler-jobs.json
gcloud tasks queues list --location "$REGION" --format=json > task-queues.json
gcloud pubsub subscriptions list --format=json > pubsub-subscriptions.json
gcloud eventarc triggers list --location "$REGION" --format=json > eventarc-triggers.json
gcloud secrets list --format=json > secret-names.json
gcloud storage buckets list --format=json > buckets.json
gcloud artifacts repositories list --format=json > artifact-repositories.json
gcloud builds triggers list --format=json > build-triggers.json
gcloud run domain-mappings list --region "$REGION" --format=json > domain-mappings.json
gcloud compute networks vpc-access connectors list --region "$REGION" --format=json > vpc-connectors.json
```

Repeat for each region and service the app uses. These commands save names,
settings, and secret references, never env var or secret values:
`gcloud secrets list` prints names only, and the `run` projections omit
plain env var `value` fields. If the app needs non-secret plain env var
values from Cloud Run, read them in the Google Cloud console and add them
under `env:` in `mmx_project_settings.yml` (or enter secret values straight
into the vault at a hidden prompt).

From the saved files and the code, record:

- **App:** the image digest, the `Dockerfile`, the runtime version, the
  CPU and memory per instance, `containerConcurrency`, minimum and maximum
  instances, the request timeout, the health checks, and every env var and
  secret the service reads (in `service-*.yaml`, under `env:` and
  `valueFrom.secretKeyRef`).
- **Peak load:** in Cloud Monitoring, the busiest hour of the last month
  for the service's container instance count and CPU use. Peak vCPUs in
  use are instance count × vCPUs per instance × CPU use. Give the app
  servers at least that many vCPUs, plus 30%.
- **Database:** the PostgreSQL version, every database, every extension
  (`select extname, extversion from pg_extension;` in each database), the
  roles, the size, and whether the instance has a private IP. The Stack
  runs PostgreSQL 17. A Cloud SQL instance on PostgreSQL 18 needs a
  compatibility check first, and an extension that Debian's PostgreSQL 17
  lacks needs a decision before you copy anything.
- **Files:** each bucket, its size (`gcloud storage du -s gs://BUCKET`),
  whether any object is public, and how the app links to files (signed
  URLs, public URLs, or through the app).
- **Background work:** each Scheduler job (its schedule, time zone, and
  target), each Tasks queue (its target URL and retry settings), each
  Pub/Sub push subscription, each Eventarc trigger, and each Cloud Run job.
- **Google APIs:** each Google client library in the code, and the
  service account's roles.
- **Domains:** where each domain's DNS is today (Cloud DNS, a registrar, or
  Cloudflare), and how it reaches Cloud Run (a domain mapping, a load
  balancer, or Firebase Hosting).

Mark each item **move**, **replace**, **keep**, or **retire**, with the
reason, as the [shared procedure](from-any-container-platform.md#define-the-boundary)
says.

## Adapt the app before the move

Do this in the app's repository, and deploy it to Cloud Run first where you
can, so each change is proven before the move:

1. **The app contract.** Read the framework guide for your app in
   [frameworks/](../frameworks/README.md). The app needs separate web,
   migration, and jobs commands, a health URL, logs on standard output, and
   `WEB_CONCURRENCY` for the number of web workers.
2. **The database connection.** Read `DATABASE_URL` from the environment.
   Remove the Cloud SQL connector library and the `/cloudsql/` socket path.
   On the Stack, `DATABASE_URL` names several database servers, and new
   connections must find the writable one; the framework guide shows how.
3. **Files.** Replace the Cloud Storage client with an S3 client that reads
   the R2 settings the Stack writes. Keep the same object keys, so
   the database's file references stay right. Replace Google's V4 signed
   URLs with S3 presigned URLs.
4. **Background work.** Add a job queue in Postgres, with your framework's
   own tool where it has one (Solid Queue, GoodJob, Oban, Procrastinate,
   pg-boss, or `FOR UPDATE SKIP LOCKED` by hand). Each Cloud Tasks handler
   or Pub/Sub push handler becomes a job function. Each Scheduler job
   becomes a schedule in the app's scheduler or in the
   [scheduled tasks recipe](../services/scheduled-tasks.md). Make each job
   safe to run twice.
5. **Long requests and large uploads.** Move work over 100 seconds into
   jobs, and uploads over 100 MB to presigned R2 uploads, as described
   above.

## Set up the destination beside Google Cloud

Build the Stack (multi-server or 1-server setup) with its own setup, in your
own accounts, while the app still runs on Cloud Run. Keep the destination's
workers and schedules paused.

- **Secrets.** Make new values wherever you can: session-signing keys
  (which sign everyone out once), API tokens you can reissue, and the new
  R2 keys, which the setup makes. Keep an old value only when existing data
  depends on it, such as a key that encrypts columns in the database. For
  each kept value, list it in the app's `secrets_from_vault` with
  `where_the_value_comes_from: an_outside_service` and these
  `steps_to_get_it`: open the secret in the Google Cloud console under
  **Security > Secret Manager**, choose **Actions > View secret value**,
  and copy it. The person pastes it at the hidden prompt (`ssh
  key01-secrets` on the multi-server setup, `set-up-single-server secrets set`
  on the 1-server setup). Never run `gcloud secrets versions access` where the
  coding agent reads the output: the value would land in the agent's log.
- **Domain.** The Stack needs the domain's DNS on Cloudflare. If
  it is in Cloud DNS or at a registrar, move the domain's nameservers to
  Cloudflare days before the cutover. Cloudflare copies the existing
  records. Keep the record that points at Google (such as the `CNAME` to
  `ghs.googlehosted.com` of a domain mapping) as **DNS only**, the grey
  cloud, so Google can still renew its certificate until the cutover.
  Check that the site still works on Cloud Run after the nameserver change.
- **Fill a staging copy.** Test the adapted app on the destination with a
  copy of the data before the real move. The rehearsal below does this.

## Rehearse

Do the whole move once on copies, and time each step:

1. Copy the files to the R2 bucket (see [Copy the files](#copy-the-files-from-cloud-storage-to-r2)).
2. Copy the database: on the multi-server setup, rehearse the Stack guide's
   [Rehearse the move first](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_a_database_into_the_stack.md#rehearse-the-move-first);
   on the 1-server setup, run the dump and restore below into the app's
   database.
3. Start the app on the destination without public traffic, with workers
   and schedules paused, and check returning users, their records, and
   their files.
4. Write down the time each step took. The 1-server dump and restore time is
   the downtime of the real move.

Then empty the destination's database and bucket again for the real move,
or restore over them, as the database route below says.

## Freeze Google Cloud's background work

Right before the real move, stop all work that writes, so exactly one
place runs jobs and schedules:

```sh
# Pause every Cloud Scheduler job, and read back that each is PAUSED:
gcloud scheduler jobs pause "$SCHEDULER_JOB" --location "$REGION"
gcloud scheduler jobs list --location "$REGION" --format='table(name,state)'

# Pause each Cloud Tasks queue. A paused queue keeps its tasks but runs none:
gcloud tasks queues pause "$QUEUE" --location "$REGION"
gcloud tasks list --queue "$QUEUE" --location "$REGION" --format=json > /secure/cloud-run-inventory/tasks-left-in-"$QUEUE".json

# Check that no Cloud Run job execution is still running (none without a completion time):
gcloud run jobs executions list --region "$REGION"
```

Tasks still in a paused queue did not run. For each one, either let it run
first (resume the queue until `gcloud tasks list` is empty, while nothing
adds new tasks), or add the same work as a job in the destination's
Postgres queue after the move. Pause Pub/Sub publishers and Eventarc
sources the same way, or accept that their messages wait.

Then turn on the app's maintenance mode, so Cloud Run refuses writes from
customers while the data moves. If the app has none, add a setting that
makes it answer writes with "Down for maintenance" before the move.

## Move the database

### On the multi-server setup: logical replication through a relay VM

Follow [Move a database into the Stack](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_a_database_into_the_stack.md),
row "A managed database without WireGuard access: RDS, Cloud SQL, or
Azure", with `through_relay: true`. That procedure owns the copy, the
switch, the short write pause, and the cleanup. Do not replace it with a
separate dump and restore. Supply these Cloud SQL facts:

- **Logical replication:** set the database flag
  `cloudsql.logical_decoding` to `on`. Changing it restarts the instance,
  so do it in an agreed maintenance window.
- **The replication login:** create `database_moving_in_replication` as
  the `postgres` user and give it `REPLICATION` with
  `ALTER USER database_moving_in_replication WITH REPLICATION;`. Cloud SQL
  allows this for members of its `cloudsqlsuperuser` role, which `postgres`
  is. `postgres` is also the source administrator login that the Stack's
  helper uses, so give it the permissions the procedure lists.
- **The relay VM:** a temporary Debian 13 Compute Engine VM in the same
  VPC network and region as the Cloud SQL instance, which reaches the
  instance's private IP. If the instance has only a public IP, add a
  private IP through private services access first, and check Google's
  documentation on whether that change restarts the instance.
- **TLS from the relay to Cloud SQL:** download the instance's server
  certificate authority with
  `gcloud sql instances describe "$SQL_INSTANCE" --format='value(serverCaCert.cert)'`.
  Older Cloud SQL server certificates name the instance, not its IP
  address, so a check of the host name can fail against the IP. Prove the
  relay's verified connection in the rehearsal before relying on it.

The app moves first, to the Stack, while it still uses Cloud SQL through
the relay. Every query then crosses from your servers to Google's network,
so put the new servers in a nearby region and measure the page times, as
the [shared procedure](from-any-container-platform.md#prepare-the-destination-beside-the-source)
says. The relay's outbound traffic to the Stack is billed as Google Cloud
egress for the weeks it runs.

### On the 1-server setup: dump and restore during a short downtime

The 1-server setup runs a single PostgreSQL instance, so the move is a dump and
restore while Cloud Run stays in maintenance mode. Your rehearsal measures how
long that downtime takes.

1. In Cloud SQL, create a temporary login for the dump, such as
   `migration_reader`, in the console under **Users**. Give it read access
   to every table, sequence, and large object of the app's database.
2. Add `server01`'s public IP address to the instance's **Authorized
   networks**, and require TLS on the instance (`--ssl-mode=ENCRYPTED_ONLY`
   or stricter). Download the server certificate authority to `server01` as
   `/root/cloudsql-server-ca.pem`, with the `gcloud sql instances describe`
   command above.
3. Run the dump on `server01` itself, so the data never passes through a
   laptop. `server01`'s `pg_dump` is PostgreSQL 17's, which reads Cloud SQL
   versions up to 17. The person types the temporary password at a hidden
   prompt:

   ```sh
   # On server01, as root, in a session the person opens:
   read -rs PGPASSWORD && export PGPASSWORD
   umask 077
   pg_dump --format=custom --no-owner --no-acl \
     "host=CLOUD_SQL_PUBLIC_IP dbname=shop user=migration_reader sslmode=verify-ca sslrootcert=/root/cloudsql-server-ca.pem" \
     --file=/root/cloud-sql-shop.dump
   unset PGPASSWORD
   ```

4. Restore into the app's database, which must be empty. If the app's
   migrations already created tables there, the coding agent empties it
   first, after the person agrees.

   ```sh
   # On server01, as root:
   runuser -u postgres -- pg_restore --no-owner --no-acl --role=shop --exit-on-error \
     --dbname=shop < /root/cloud-sql-shop.dump
   ```

   `--role=shop` makes the app's own role the owner of every restored
   table. Stop on any error; never ignore one.
5. Compare row counts of every table on both sides, and check the
   sequences: `select last_value from` each sequence must be at least the
   highest ID in its table.
6. Remove `server01`'s address from **Authorized networks**, delete the
   `migration_reader` login, and move `/root/cloud-sql-shop.dump` to the
   protected place the team agreed for the recovery period. It holds every
   customer's data.

## Copy the files from Cloud Storage to R2

Run the copy on a temporary Compute Engine VM in the same project (on the
Stack, the relay VM is fine). The VM reads the bucket as its own service
account, with the **Storage Object Viewer** role on that bucket only. For
R2, the person creates a temporary R2 API token in the Cloudflare
dashboard, with **Object Read & Write** on the destination bucket only,
and types it at hidden prompts on the VM. Install Debian's `rclone`
package on the VM.

```sh
# On the temporary VM:
read -rs R2_ACCESS_KEY_ID && read -rs R2_SECRET_ACCESS_KEY
export RCLONE_CONFIG_GCS_TYPE='google cloud storage' RCLONE_CONFIG_GCS_ENV_AUTH=true RCLONE_CONFIG_GCS_BUCKET_POLICY_ONLY=true
export RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_ENDPOINT="https://$CLOUDFLARE_ACCOUNT_ID.r2.cloudflarestorage.com"
export RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
rclone copy "gcs:$SOURCE_BUCKET" "r2:$DESTINATION_BUCKET" --checksum --transfers 16
rclone check "gcs:$SOURCE_BUCKET" "r2:$DESTINATION_BUCKET" --one-way
```

Copy once while Cloud Run still serves traffic, then again after the
freeze: the second pass copies only new and changed files. `rclone check`
must report `0 differences found`. Objects that Cloud Storage built from
parts (composite objects) have no MD5, so `rclone check` cannot compare
them by hash; add `--download` to compare their bytes. Files deleted on
Google Cloud after the first pass stay in R2: compare the final lists, and
delete them in R2 only when the database no longer references them.

Delete the temporary R2 token and the VM's bucket access after the final
pass. Internet egress from Cloud Storage is billed per GB, so a large
bucket has a one-time copy cost; Google's pricing calculator shows it.

## Cut over

1. Confirm the freeze: Scheduler jobs `PAUSED`, Tasks queues paused and
   handled, no running job executions, maintenance mode on.
2. Finish the database move: the multi-server guide's switch, or the 1-server
   setup's restore and checks.
3. Make the final file pass, and `rclone check`.
4. Start the destination app, then its jobs and schedules.
5. Point the hostname at the destination. The Stack's Cloudflare
   setup routes the hostname through the Cloudflare Tunnel; it replaces the
   old record that pointed at Google. Because Cloudflare answers for the
   hostname, visitors reach the new servers within seconds, with no wait
   for DNS caches.
6. Stop public traffic to Cloud Run, but keep the service for rollback:

   ```sh
   gcloud run services update "$SERVICE" --region "$REGION" --ingress internal
   ```

   With `--ingress internal`, the `run.app` address no longer answers from
   the internet, so no old link or bookmark can write to the old database.

## Verify

Check on the live hostname, as a customer would:

- Two returning users log in with their existing passwords, and see their
  own records and files, and only theirs.
- A new record, an edit, an upload, and a download work.
- A job runs: trigger a task that used to go through Cloud Tasks, and see
  its result.
- Each schedule runs once at its next time, on the destination only.
- The Stack's checks are green: MMWatchdog, the first backup
  after the move, and the restore drill with the moved data.

## Roll back

- **Before the destination accepts writes:** point the hostname back at
  Cloud Run (restore the old DNS record), run
  `gcloud run services update "$SERVICE" --region "$REGION" --ingress all`,
  resume the Scheduler jobs and Tasks queues, and turn maintenance mode
  off.
- **After the destination accepts writes:** Cloud SQL no longer has the
  newest data. Freeze the destination, copy the new rows and files back,
  and check them before you send traffic to Cloud Run again. The Stack's
  database move is one way; it has no automatic way back.

Agree how long Cloud Run, Cloud SQL, and the bucket stay in place for
rollback, such as two weeks, before you delete them.

## Clean up Google Cloud

After the agreed recovery period, delete only what the inventory lists,
and re-list each kind to prove it is gone:

1. **Take your own final copy of the database first.** Cloud SQL's
   automatic backups can be deleted with the instance. Keep the final
   `pg_dump` in the protected place the team agreed, for the agreed time.
2. Delete the Cloud Run services and jobs
   (`gcloud run services delete`, `gcloud run jobs delete`), the domain
   mappings or the load balancer, and the Scheduler jobs, Tasks queues,
   Pub/Sub subscriptions, and Eventarc triggers.
3. Delete the Cloud SQL instance. Turn off its deletion protection first,
   if it is on.
4. Delete the buckets, after a final `rclone check`.
5. Delete the Secret Manager secrets, the Artifact Registry repositories,
   the Cloud Build triggers, the VPC connector, Cloud NAT and its router,
   the relay or copy VMs, and the service accounts with any keys.
6. Delete the Cloud DNS zone if the domain moved to Cloudflare.
7. If nothing else lives in the project, shut the project down
   (`gcloud projects delete PROJECT_ID`). Google keeps it recoverable for
   30 days, then deletes it.
8. Check the next month's billing report: it shows $0 for the project, or
   only the Google services you chose to keep.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
