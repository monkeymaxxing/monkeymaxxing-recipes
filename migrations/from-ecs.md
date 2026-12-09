---
id: from-ecs
title: Move from Amazon ECS to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves an app from Amazon ECS and replaces the AWS services the app uses.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Amazon ECS to your own system

## Variances and guidance needs

Leaving Amazon ECS means moving your app and replacing the AWS services it
relies on. Start with the [shared container procedure](from-any-container-platform.md),
then handle the AWS-specific differences below.

| ECS source behavior | Migration guidance and example coverage |
| --- | --- |
| Fargate owns the container hosts | Deploy the same container image on Linux. The Fargate fixture and targeted handoff passed. |
| Private RDS PostgreSQL | Use the managed PgBouncer/WireGuard relay with the Stack's logical copy and switch procedure. The managed copy and switch passed with an active writer under load. |
| Secrets Manager references in task definitions | Fetch authorized secret values separately; task-definition exports contain ARNs and references, not values. |
| Task and execution IAM roles | Replace AWS API access inside the app with destination credentials. Image pulls and secret injection use the separate execution role. |
| S3 private uploads | Copy object bytes separately from SQL, then verify keys, hashes, and ownership. |
| SQS report notifications | Keep the durable report ledger and delayed due times. On the destination, workers pull jobs from PostgreSQL without SQS. |
| EventBridge Scheduler launches tasks | Disable the native schedule and check for already-launched tasks before turning on destination scheduling. |
| ECS services and scaling maintain task counts | Stop services, auto-scaling, and outside launchers; stopping a single task won't stop its ECS service from replacing it. |
| Node cluster shutdown on the tested Stack host | Debian 13 AppArmor blocked the web master from signaling its workers. Fix this shared runtime gap before going to production; this guide adds no host-policy workaround. |
| EC2-hosted ECS tasks | Also inventory host mounts, capacity providers, and instance-local state. Documented below, not live-tested. |

## What the example proves

The [portal example](from-ecs/README.md) keeps its application-owned accounts
and database schema intact. On AWS, it runs Fargate web and worker services on
RDS PostgreSQL 17 with private S3, Secrets Manager, SQS, and EventBridge
Scheduler; on the Stack, PostgreSQL tables and an app scheduler replace SQS and
EventBridge.

See the [test record](from-ecs/test_record.md) for the exact checks run. The
managed test used real Stack app, utility, and two-node database roles: the app
first connected to private RDS through the managed PgBouncer/WireGuard relay,
then moved the database into the formation with logical replication. Every
acknowledged write was checked row-for-row on `db01` and `db02`, along with a
non-public schema, a sequence, and a large object, and destination checks ran
after the source RDS instance and relay were powered off. Public DNS/HTTPS and
real destination bucket authorization remain outside this targeted test.

Final shutdown uncovered one unresolved host-policy gap: the tested Debian 13
AppArmor profile blocked the Node cluster master from signaling its workers, so
the web container exited with status 1 while the jobs container stopped cleanly.
Fix and retest that shared runtime behavior before treating this example as
production-ready.

## Collect the source facts

Record the source Git revision, container image digest, CPU architecture,
PostgreSQL version, and installed extensions. Save task-definition revisions,
service deployments, launch type, platform version, overrides, and
capacity-provider settings, keeping web, worker, one-off, and scheduled tasks
separate. Document the schema, stable user IDs, password algorithms, sessions,
ownership links, and migration checksums.

Inventory RDS, S3, SQS, dead-letter queues, Secrets Manager or SSM Parameter
Store, EventBridge, ECR, log groups, and external integrations, marking each one
**move**, **replace**, **retain**, or **retire**. Leaving RDS or SQS in place
means a staged exit; keeping an AWS registry or runtime service leaves an
ongoing AWS dependency.

Save the AWS CLI output in a protected directory:

```sh
umask 077
mkdir -p /secure/ecs-inventory
aws ecs describe-services --cluster "$SOURCE_CLUSTER" --services "$SOURCE_WEB_SERVICE" "$SOURCE_WORKER_SERVICE" \
  > /secure/ecs-inventory/services-before.json
aws ecs describe-task-definition --task-definition "$SOURCE_TASK_DEFINITION" \
  > /secure/ecs-inventory/task-definition.json
aws rds describe-db-instances --db-instance-identifier "$SOURCE_DATABASE_ID" \
  > /secure/ecs-inventory/database.json
aws scheduler get-schedule --name "$SOURCE_SCHEDULE_NAME" --group-name "$SOURCE_SCHEDULE_GROUP" \
  > /secure/ecs-inventory/schedule-before.json
aws sqs get-queue-attributes --queue-url "$SOURCE_QUEUE_URL" --attribute-names All \
  > /secure/ecs-inventory/queue-before.json
```

Capture every task definition, queue, and schedule in use, including dead-letter
queues and older EventBridge rules, along with Application Auto Scaling targets,
policies, scheduled actions, deployment controllers, and CI or webhook task
launchers.

For each AWS service, record the details you'll verify after the move:

- **S3:** bucket region, endpoint, encryption, versioning, current keys, object
  lengths, hashes, and ownership links.
- **Schedules:** schedule expression, timezone, flexible window, retry settings,
  payload, target IAM role, and missed-run behavior.
- **Queues:** visible, in-flight, delayed, and failed work plus your app's
  durable job IDs (approximate queue counts aren't enough to prove every job
  moved).

Fetch referenced secrets with an authorized source identity straight into
protected files or the destination vault - for example, redirect
`secretsmanager get-secret-value --secret-id "$SOURCE_SECRET_ARN"` to a mode-600
file, or use `get-parameter --with-decryption` for SSM (customer-managed KMS
keys may need extra decrypt permission). Keep signing and encryption keys that
existing data depends on, and issue fresh storage credentials for the
destination.

ECS resolves secret references at task startup, so rotating a secret only takes
effect in newly launched tasks; see
[AWS secret injection](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-secrets-manager.html).
Temporary IAM task credentials aren't portable app secrets.

## Freeze and export

Rehearse the read-only inventory first, and freeze writes only during your
agreed cutover window. In this fixture, `node scripts/control.mjs freeze` blocks
HTTP mutations, report jobs, and scheduled work; run it from an authorized
database-connected task (the [source helper](from-ecs/source/run-task.py) runs
tagged one-off tasks without putting credentials in command arguments).

Next, stop every source writer in order: disable each EventBridge schedule via
`update-schedule` (keeping the rest of the schedule definition intact) and
confirm `State=DISABLED`; pause auto-scaling and any external deploy or task
launchers; scale source worker and web services to zero and wait for tasks to
stop; then list all cluster tasks - including one-off tasks EventBridge already
started - and wait for active database transactions and uploads to finish.

SQS messages can stay in flight or delayed even after ECS workers stop. In this
fixture, each SQS notification points to a PostgreSQL `report_jobs` row: failed
dispatch leaves `sqs_notified_at` unset, and SQL completion commits before SQS
acknowledgement. Because SQS can redeliver messages, completion is idempotent by
report ID; see [AWS delivery semantics](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/standard-queues-at-least-once-delivery.html).

Preserve every `report_jobs` row (`state`, `output`, `completed_at`, and
`available_at`) so the destination works straight from SQL and ignores old SQS
notifications. Don't copy raw SQS payloads into this fixture's report table - if
an app stores job state only in SQS, build and test a dedicated drain or
transfer step. Because this fixture only writes report output to PostgreSQL,
external side effects like payments or emails need their own idempotency guard.

The exporter requires frozen app controls and a source execution inventory, plus
`EXPORT_DIR`, `SOURCE_INVENTORY_FILE`, database settings, and storage settings
from your protected environment. Run it on a host that can reach private RDS
with a compatible `pg_dump`. The exporter captures one consistent SQL snapshot,
exact rows, source code, and object bytes separately. Remember that boolean
flags in
your inventory file don't stop AWS resources themselves - they only record that
you checked them.

Set `APP_DIR` to the source checkout on that tool host and pick a fresh
protected export directory:

```sh
export APP_DIR=/srv/portal-source
export EXPORT_DIR=/secure/ecs-export
export SOURCE_INVENTORY_FILE=/secure/ecs-inventory/execution.json
```

`execution.json` records three required execution fields and pointers to the supporting native responses:

```json
{
  "source_execution_stopped": true,
  "schedule_state": "DISABLED",
  "queue_backend": "sqs",
  "services_file": "services-paused.json",
  "tasks_file": "tasks-stopped.json",
  "schedule_file": "schedule-disabled.json"
}
```

Fill in those execution fields only after fresh AWS responses confirm zero
service counts, stopped tasks, and disabled schedules, and keep the full
inventory files alongside the export for review. Note that `verify-export.mjs`
checks these required fields and the inventory checksum, but it doesn't query
AWS or validate the supporting response files.

Load `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, and `PGDATABASE` for RDS from
your protected source settings, set `PGSSLMODE=verify-full`, and point
`PGSSLROOTCERT` at the trusted RDS certificate bundle on the tool host (don't
set the destination's multi-host `DATABASE_URL` during this export). Load
`BUCKET_NAME`, `AWS_REGION`, and the export identity's AWS profile or
credentials without printing them, then run from the source checkout:

```sh
cd "$APP_DIR"
node scripts/export-source.mjs
node scripts/verify-export.mjs
```

## Move onto the Stack

Follow the shared container procedure for app settings, private object storage,
releases, and traffic routing. Build the example's `Containerfile` with exports
and runtime secrets kept outside the build context. Set `QUEUE_BACKEND=postgres`,
drop `SQS_QUEUE_URL`, replace task IAM access with scoped destination storage
credentials, and replace the source `PG*` variables with the Stack's database
configuration. Set `jobs_command` to `node execution.mjs`, `migration_command`
to `node database.mjs`, `asset_directory` to `/app/web`, and `health_url_path`
to `/healthz`.

For the destination's multi-host `DATABASE_URL`, the app includes the current
Stack Node database helper unchanged; single-address native RDS connections use
`node-postgres` with TLS certificate verification instead.

The managed move uses `database_moving_in.through_relay: true` alongside the
normal Stack URLs: PgBouncer on the source relay terminates verified RDS TLS,
and Stack servers reach the relay over WireGuard. The
[managed RDS procedure](from-ecs/source/database-last.md) replaces the earlier
standalone middle phase, with its own separate timing measurements. Because the
database keeps the original bcrypt hashes, UUIDs, ownership, and migration
ledger, returning users keep their existing passwords (they may just need to
sign in again if cookies are bound to the old hostname).

The [disposable replay](from-ecs/testing.md) compares exact rows before any
login modifies sessions, and object import uses conditional creation followed by
a read-back SHA-256 check on every object. Still verify your real private
destination bucket and credentials against the actual provider.

### Database order and replication

The standard move leaves PostgreSQL on RDS until the app and other services are
working on the Stack. Because a managed RDS instance can't join WireGuard itself,
a database-last move needs an approved private VPC path - typically a temporary
WireGuard relay. Measure round-trip latency and confirm RDS stays private before
picking that path.

Move the database into the Stack with logical replication only after the app
moves. Point `database_moving_in` at the source relay connected directly to RDS
PostgreSQL (never behind another pooler), and run `copy_the_database_moving_in`
and `switch_to_the_database_moving_in` (which runs its relay stage when
`through_relay: true`) from the
[Stack procedure](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_a_database_into_the_stack.md).
Keep the `pg_dump` export for recovery and independent replay rather than
restoring it into the managed destination or moving the database first.

RDS logical replication requires the appropriate roles and
`rds.logical_replication=1`, which is a static parameter that requires a reboot
when changed on an existing instance (the fixture enables it before first boot;
see [RDS logical replication](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.FeatureSupport.LogicalReplication.html)).

The managed rehearsal tested the warm relay fence, streaming subscription,
unchanged app and jobs containers, durable replay, and full-row verification on
both database nodes. Record command pause durations and actual HTTP recovery
time separately, and follow the Stack procedure for source defaults, sequence
and large-object transfer, rollback, and slot cleanup instead of writing a
custom manual switch.

Because logical replication doesn't copy DDL, sequence positions, or large
objects (see [PostgreSQL restrictions](https://www.postgresql.org/docs/17/logical-replication-restrictions.html)),
the live managed fixture includes a non-public schema with a sequence and a
large object (plus owner and grants). Still inventory your own app's schema
independently rather than assuming this fixture covers every database feature.

## Verify accounts and execution

Before sending any destination writes, compare every application row and private
object hash against the protected export. Sign in as both returning users to
verify stable IDs, owned records, private downloads, and guessed-ID refusals,
then create and edit a record, upload a new private file, and confirm logout
revokes the session across two web processes.

Keep destination workers paused until all source launchers and workers are
stopped, then start the destination worker with no AWS queue credentials or
access to SQS. Verify pending, completed, and delayed reports separately,
interrupt a live worker transaction to confirm unfinished reports stay queued,
and test that redelivering an old source notification leaves completed output
untouched.

Long-running web and jobs processes need to reconnect automatically across the
brief window when no writable database is available. The destination jobs
process retries database availability errors on its next poll cycle, while
one-shot jobs and unexpected errors still fail visibly.

Every minute, the destination jobs process checks the current UTC hour and
commits the schedule receipt, expired-session cleanup, and completion together.
Restarting or overlapping jobs processes still writes only one receipt per hour.
Missed past hours aren't replayed, since the next run deletes all currently
expired sessions anyway.

## Cut over and define rollback

Set up destination routing, HTTPS, cookies, callbacks, and external webhooks
before the final freeze. Record the last accepted source write, the first
accepted destination write, any failed writes, and which side owns execution at
each step, while keeping the old endpoint blocked from writes as cached traffic
drains.

Until the destination accepts its first write, you can roll back by resuming
execution on the preserved source and reversing the traffic switch. Once the
destination accepts writes, rolling back requires freezing again and reconciling
rows, objects, report output, and schedule receipts first - letting RDS accept
new writes after cutover breaks a simple traffic-only rollback. Keep the old
resources and protected exports through your agreed recovery window.

## Retire the source

After acceptance, delete only the resources in your recorded inventory: ECS
services, tasks, EventBridge schedules, auto-scaling rules, unused task
revisions, IAM roles, and temporary network paths. Clean up RDS instances,
snapshots, replication slots, secrets, S3 object versions, SQS queues and
dead-letter queues, log groups, and ECR repositories separately, since deleting
an ECS service leaves its AWS backends behind.

Verify fresh AWS listings against your recorded IDs and tags (see
[fixture cleanup](from-ecs/source/README.md#cleanup-by-recorded-identity) for
resource boundaries), and keep any retained AWS services documented as active
dependencies.

## EC2-hosted ECS tasks: documented, not live-tested

If your ECS tasks run on EC2 instances instead of Fargate, also inventory
container instances, Auto Scaling groups, capacity providers, launch templates,
and instance IAM roles, and export any bind mounts, attached volumes, or
host-local config before terminating instances. EFS requires a separate byte
export and storage-layer review on both Fargate and EC2. Confirm no unrelated
service shares an EC2 host or volume before removing capacity. Host state, EFS
behavior, and EC2 capacity shutdown aren't covered by this example's live tests.

## Evidence

See the [versioned test record](from-ecs/test_record.md) for exact versions,
checks, failures, and untested branches. Native AWS handoff and database timing
results are tracked separately from standalone regression checks and independent
export replays.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
