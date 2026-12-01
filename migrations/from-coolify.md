---
id: from-coolify
title: Move from Coolify to your own system
category: migrations
applies_to: [stack, solo]
summary: Moves an app from Coolify, with its settings, database, and stored files.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  stack: v0.3.0
vetted_method: review-only
---

# Move from Coolify to your own system

## Variances and guidance needs

Moving a Coolify-hosted portal means exporting its live resource settings
alongside code, database rows, and mounted files, because Git doesn't hold
Coolify's production variables, storage definitions, or Scheduled Tasks. Move
PostgreSQL last using the Stack's [database-move procedure][database-move]
(logical replication), which owns database preparation, copying, write fencing,
switching, and cleanup. This guide covers the Coolify-specific side: settings,
storage, scheduler, and database container details.

| Coolify source behavior | Migration guidance and example scope |
| --- | --- |
| Coolify v4.6.0 image application | Export resource settings, image identity, generated container configuration, and the source revision separately. |
| Shared project variable | Export shared scopes along with the application variable reference, then compare the resolved production value against the running container. |
| Runtime-only signing key | An authorized `read:sensitive` token can recover ordinary values. Keep the existing key so the fixture's session hashes remain valid. |
| Shown-once or locked value | Record the missing value and recover it from its owning secret store or reissue it - the API doesn't promise universal secret recovery. |
| Persistent upload volume | Export the mount definition through the API, and copy the actual host files separately (including unreferenced files). |
| Native Scheduled Task | Export the command, frequency, target container, timeout, enabled state, and execution history, then disable the task before handing over execution. |
| Automatic and manual deployment triggers | Disable automatic and preview deployments, rotate manual webhook secrets, and revoke deployment tokens once inventory is done. |
| Coolify-managed PostgreSQL | Keep the old database private while moving the app, then move PostgreSQL last with `database_moving_in` and the Stack logical-replication playbooks. |

## What the example proves

The [example](from-coolify/README.md) reuses the portal's PostgreSQL accounts,
bcrypt verifiers, ownership checks, and report queue. The source stores private
files on a Coolify persistent volume; the destination stores them through an
S3-compatible API with unchanged object keys.

Native checks proved recovering Coolify-held settings, stopping source
execution, and keeping customer actions working on an independent destination.
The earlier standalone database experiment used physical replication, so its
timing is historical evidence only - not evidence for the Stack's
logical-replication procedure.

At runtime, the source fixture injects `SESSION_SIGNING_KEY` and resolves
`PORTAL_NOTICE` from a shared project variable (neither belongs in the app
repository). Because the app signs session hashes with that key, preserving it
gives a visible continuity check.

The [test record](from-coolify/test_record.md) documents measured results,
exact versions, and limits. A standalone destination proves independence from
Coolify, not a full MMX-managed deployment, production routing, real R2
authorization, backups, or alert delivery. Follow the current Stack procedure
for the database move; this example doesn't repeat its formation-level tests.

## Inventory the source

Keep the native inventory outside Git with `umask 077`, and make sure you
record the real production environment rather than a preview environment.

| Part | Collect |
| --- | --- |
| Code and image | Repository revision, lockfile, Containerfile, deployed digest, and any Coolify build/start overrides |
| Runtime settings | Variable names, production/preview scope, build/runtime flags, literal/multiline behavior, shared references, resolved values, and signing/encryption keys |
| Database | Resource type, version, extensions, role/database names, PGDATA mount, application schema and migration ledger |
| Authentication | Stable IDs, password verifiers, session format, external identity providers, and retained identity dependencies |
| Private files | Mounts, host paths or volume names, all bytes, object keys, lengths, hashes, and owner references |
| Execution | Web and worker resources, active jobs, Scheduled Tasks, timezone, timeout, missed-run behavior, and task receipts |
| Triggers and services | Automatic deploys, previews, manual webhooks, API deploy tokens, external writers, DNS/TLS, mail, and other connectors |

Enable the Coolify API and create an export token authorized for the production
resource: use `read` and `read:sensitive` for the inventory, and a separate
token with `write` and `deploy` when disabling execution (token scope and team
membership still apply). See Coolify's
[API documentation](https://coolify.io/docs/api/overview) for API setup and
authentication.

From the example directory, export the instance URL, token-file path, and
recorded production resource UUIDs:

```sh
umask 077
export COOLIFY_API_URL=https://coolify.example.com/api/v1
export COOLIFY_API_TOKEN_FILE=/secure/coolify-export-token
export COOLIFY_APPLICATION_UUID=REPLACE_WITH_APPLICATION_UUID
export COOLIFY_PROJECT_UUID=REPLACE_WITH_PROJECT_UUID
export COOLIFY_ENVIRONMENT_UUID=REPLACE_WITH_PRODUCTION_ENVIRONMENT_UUID
export COOLIFY_DATABASE_UUID=REPLACE_WITH_POSTGRESQL_RESOURCE_UUID
export EXPORT_DIR=/secure/coolify-before-freeze
python3 scripts/coolify_inventory.py
```

The helper creates a new directory and saves `coolify.json` without printing
API responses. It captures the resource, variables, shared team/project/environment
values, storage, tasks, task history, deployment history, and the selected
native database resource. Run the helper for every web and worker resource in
the application boundary.

Check the protected responses for missing values before stopping any production
service. Ordinary `read` omits sensitive settings, shown-once values stay
hidden even with `read:sensitive`, and locked or externally referenced values
need their own authorized recovery path. Preserve `SESSION_SIGNING_KEY` and any
encryption keys instead of generating replacements. See Coolify's
[environment variables](https://coolify.io/docs/applications/configuration/environment-variables)
and [environment API](https://coolify.io/docs/api/endpoints/applications/list-envs-by-application-uuid)
docs.

On the source Docker host, save protected `docker inspect` output for the web,
worker, and database containers along with the generated Compose and
environment files from the resource directory. Because `docker inspect` exposes
runtime secrets, redirect its output straight into the protected inventory.
Compare the running environment, mounts, image digest, command, health check,
restart policy, and timezone against Git and the API inventory, and export the
actual repository revision from its authenticated Git host.

A Coolify instance backup protects the control plane, not an application
migration. Keep its `/data/coolify/source/.env` and `APP_KEY` separately if you
are keeping the instance for rollback; the
[instance-backup guide](https://coolify.io/docs/core/backup-and-recovery/instance-backup)
explains why `APP_KEY` is required.

## Freeze and export

A read-only inventory doesn't require stopping the source. For the final file
handoff, pause all app mutations and background writers, disable source tasks,
and drain active transactions, while keeping PostgreSQL running so you can
verify the destination app against the old database.

For this portal, set `controls.maintenance=true` and `controls.jobs_paused=true`
through the authorized database connection (maintenance blocks registration,
login, and other HTTP mutations). Before disabling execution, export each
Scheduled Task's frequency, command, container, timeout, timezone, and
receipts, then disable every task with
`PATCH /applications/{uuid}/scheduled-tasks/{task_uuid}` and `{"enabled":false}`.
Re-read the tasks and wait for any running execution to finish - Coolify's
scheduler runs independently of the app container lifecycle (see
[Scheduled Tasks](https://coolify.io/docs/core/automation/scheduled-tasks/overview)).

Disable `is_auto_deploy_enabled` and `is_preview_deployments_enabled` via
`PATCH /applications/{uuid}`, rotate manual webhook secrets, and remove old
Git-provider hooks. Stop web and worker resources with
`POST /applications/{uuid}/stop`, then verify both native resource state and
Docker container state. Revoke source deployment tokens after the final
inventory so an old API client can't restart the resource, and confirm that no
restart policy can bring the source back after a host reboot.

Run the state exporter on the source host using Node.js 24, PostgreSQL 17
client tools, and the app's pinned dependencies. Load the database connection
and upload directory from protected runtime settings (`UPLOADS_DIR` must point
to the actual host-mounted directory):

```sh
export EXPORT_DIR=/secure/coolify-state
node scripts/export-state.mjs
```

The exporter expects paused HTTP mutations and reports, and uses a PostgreSQL
snapshot so `pg_dump` and the row audit see one consistent view. It writes
`database.dump`, `table-audit.json`, `manifest.json`, and checksum-named files
under `objects/`, walking unreferenced regular files too and verifying every
document row against the actual bytes. Keep the native inventory, code,
generated configuration, and portable state export together in the protected
migration record.

## Prepare Coolify PostgreSQL for the Stack procedure

Identify the application database resource separately from Coolify's own
control-plane database, and record its resource UUID, container, generated
Compose file, published ports, persistent volume, database name, and
administrator login. If the database runs as a Compose service, use that
service's config rather than the standalone database-resource API. Account for
every app and writer sharing a moving database - the Stack fence sets each
listed database to read-only by default and terminates the listed app sessions.

Point `database_moving_in` at the old PostgreSQL server directly, not at
PgBouncer or another pooler in front of it (the old Coolify app can keep its
pooler until the switch). The fixture's native PostgreSQL resource listens on
container port `5432` directly; if your app uses a separate pooler, confirm the
PostgreSQL container's real port with `SHOW port` and use that in the WireGuard
host mapping below. Add the
[Stack's PgBouncer](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/add_pgbouncer.md)
after the move.

Follow [Prepare the old server][prepare-old] for logical replication,
publications, roles, passwords, and WireGuard. Apply PostgreSQL settings inside
the database container or its persistent configuration without dropping
listeners the old app still needs. The WireGuard address lives on the host while
PostgreSQL keeps its container-interface listener, so start WireGuard before
restarting the database container. For a team-managed Compose database, keep its
existing volume and add the private port mapping in that service's Compose file.

For a native PostgreSQL resource on Coolify v4.6.0, open Configuration, then
Access → Public access. Leave Access set to **Private** and enter this value in
**Port mappings**:

```text
10.20.11.1:5432:5432
```

Substitute the old host's actual `database_moving_in.wireguard_address` and
recorded PostgreSQL ports, then save and restart the resource during the
preparation window. Setting Access to Private turns off Coolify's Nginx proxy,
while **Port mappings** publishes a direct Docker socket on the WireGuard
address with the original client IP preserved. In testing, that bind survived
both a native restart and a stop/start redeploy with the same volume and data.

On this Coolify version, the database REST update endpoint rejected both
`ports_mappings` and `custom_docker_run_options` with HTTP 422, and `-p` or
`--publish` flags in Custom Docker options were saved but ignored when Coolify
generated Compose. Use the web form's **Port mappings** field to save the direct
bind and the read API to inventory it.

Install the Stack procedure's source restrictions on Docker's forwarding path
before publishing the port. On Docker's iptables backend:

```sh
iptables -N COOLIFY_DATABASE_MOVING_IN
iptables -A COOLIFY_DATABASE_MOVING_IN -i wg0 -s 10.20.1.0/24 -j RETURN
iptables -A COOLIFY_DATABASE_MOVING_IN -i wg0 -s 10.20.2.0/24 -j RETURN
iptables -A COOLIFY_DATABASE_MOVING_IN -i wg0 -s 10.20.3.0/24 -j RETURN
iptables -A COOLIFY_DATABASE_MOVING_IN -j DROP
iptables -I DOCKER-USER 1 -p tcp -m conntrack --ctdir ORIGINAL \
  --ctorigdst 10.20.11.1 --ctorigdstport 5432 -j COOLIFY_DATABASE_MOVING_IN
```

Use the actual address, host port, interface, and app, jobs, and database ranges
from the Stack inventory. Create this chain once without disturbing the host's
other firewall rules, and persist it in the old host's firewall config so it
loads before Docker starts the database. Matching `--ctdir ORIGINAL` preserves
reply traffic while allowing only the listed WireGuard source ranges, and
`--ctorigdst` accounts for Docker's DNAT before `DOCKER-USER`. Keep existing
source-app access and the procedure's role-specific `pg_hba.conf` rules intact.

After restarting or redeploying, inspect the rendered port bindings, volume, and
PostgreSQL settings. Confirm that connections work over WireGuard, that
`SELECT inet_client_addr()` returns the Stack peer address, and that
non-WireGuard addresses are refused (in testing, this also blocked a direct
Ethernet route to the private bind address and an unlisted WireGuard peer). On
Docker's nftables backend, apply the equivalent forwarding rule in the host
firewall - that backend wasn't exercised in this example.

Restart a standalone resource with `POST /databases/{uuid}/restart`. For a
stop/start redeploy, wait until `GET /databases/{uuid}` reports `exited` before
calling `POST /databases/{uuid}/start`, because the API status can lag behind
the container actually stopping. For a Compose database, use its existing
service manager. Keep PostgreSQL running when stopping Coolify web and worker
resources for the app handoff.

The fixture uses `portal` as its initial PostgreSQL administrator, whereas the
Stack procedure connects as `postgres`. If `postgres` doesn't exist yet, create
it from the existing administrator session with
`CREATE ROLE postgres LOGIN SUPERUSER` and set its password as the procedure
describes. Keep `portal` as the app role name with its password matching the
Stack vault's app database password; the destination app role isn't an imported
source administrator.

The fixture's tables all have primary keys and live in `public`. For another
app, run the procedure's checks for replica identity, extra schemas, extensions,
unsupported relations, sequences, and large objects, and freeze schema
migrations while copying. The source restart, container bind, and logical
replication setup are part of the shared procedure, not a separate Coolify copy
method.

## Restore files and move the app

Follow [Prepare the Stack and move the app][move-app]. Set `database_moving_in`
under inventory `vars` as shown there (leave the template default empty outside
a migration), and keep the old host out of the Stack's managed inventory groups.
Copy the current [Node database helper][node-helper] into the app unchanged
before building - it checks `transaction_read_only` for the login so the app
can't accidentally treat the unfinished Stack copy as writable. Resolve
production settings from your recorded source values into the systems repository
and vault, leaving Coolify-generated service names and internal database URLs
behind.

Build the example's `Containerfile` with the values from `environment.example`.
Switch `FILE_STORAGE=s3` at the destination so bucket settings replace the
source's `FILE_STORAGE=disk` and `UPLOADS_DIR`. Keep `SESSION_SIGNING_KEY`,
`PORTAL_NOTICE`, the schema, IDs, object keys, and ordered migration checksums
unchanged, and keep `COOKIE_SECURE=true` for production HTTPS.

Verify the protected export, then import files into the destination S3 bucket:

```sh
node scripts/verify-export.mjs
node scripts/import-objects.mjs
```

The importer downloads each uploaded object back and verifies its SHA-256 hash.
Use a fresh bucket for rehearsal and a final frozen file sync for production -
file writes must have a single owner while database rows still point to the
copied keys.

For a standalone dump/restore rehearsal, restore `database.dump` into a fresh
PostgreSQL 17 database (passing credentials via PostgreSQL env vars or a
protected passfile) and run `node scripts/compare-database.mjs` before allowing
destination writes. That optional rehearsal doesn't replace the database-last
production sequence.

## Verify accounts and execution

Start destination web processes with workers and scheduling paused. After exact
row and file checks pass - and while the old web endpoint stays fenced - clear
`controls.maintenance` through the authorized database connection. Test existing
passwords, stable user IDs, shared sessions, owned records, wrong-owner
refusals, and exact private downloads. Confirm the resolved shared variable via
`/healthz`, verify a source-issued session before logging in again, and create
and read back a new record and file through the destination while still backed
by the old database.

Once source workers and Scheduled Tasks are stopped, give the destination
exclusive ownership of background work by setting `controls.jobs_paused=false`
through the authorized database connection. Set `jobs_command: node jobs.mjs` in
the app settings so the app owns both reports and scheduling (the Stack doesn't
import Coolify tasks automatically). `node jobs.mjs` checks for due cleanup once
a minute while `controls.jobs_paused=false`; `node schedule.mjs` remains
available for native dispatch and tests and records at most one cleanup per UTC
hour (Coolify's fixture fires it every minute to exercise native dispatch, while
the destination keeps hourly behavior). See the example's
[testing instructions](from-coolify/testing.md) for interrupted reports,
concurrent workers, and duplicate schedule attempts.

## Cut over and define rollback

Confirm app traffic works cleanly against the old private database before
starting the database move, then run the Stack's [copy playbook][copy-playbook]
from the systems repository:

```sh
./server_management_scripts/run_mmx_on_util01 run copy_the_database_moving_in
```

Follow [Copy the database][copy-database] for readiness, replica, and
retained-WAL checks, then run [Switch and verify][switch-database] and the
Stack's [switch playbook][switch-playbook]:

```sh
./server_management_scripts/run_mmx_on_util01 run switch_to_the_database_moving_in
```

The procedure owns the write fence, final catch-up, sequences, large objects,
subscription cleanup, and opening destination writes. Keep Coolify web
processes, workers, Scheduled Tasks, and deploy triggers stopped throughout. Use
the procedure's measurements and continuous HTTP writer to record the real write
pause, and follow its failure and recovery rules instead of reopening the old
database on your own.

Before destination writes begin, you can roll back to source execution and
traffic after verifying file ownership. Once the destination accepts file or
database writes, rollback requires reconciling rows, objects, job output, and
external side effects - even during the old-database stage, any new destination
upload makes the source upload volume stale. After the Stack database accepts
writes, never reopen the old database without reconciling newer data first.

## Retire the source

Finish the Stack procedure's backup, `database_moving_in` removal, peer and URL
cleanup, and credential cleanup before retiring the source, and keep the
forwarding firewall rule in place until the source container stops or its
private **Port mappings** entry is removed. After acceptance, stop the migrated
PostgreSQL resource and repeat customer checks on the destination (on a
dedicated host, stop Coolify and the old host too; on a shared host, note which
other resources remain). Check for stray connections to the source database,
mount, registry, and Coolify API, and agree on the recovery retention window and
cleanup owner.

Delete only the recorded source resources once the rollback copy is no longer
needed - treat resource deletion, instance deletion, persistent volumes,
backups, Git hooks, deploy tokens, and registry retention as separate
decisions. Re-list resources and inspect containers, volumes, and retained
mounts on the host to verify the cleanup.

## Evidence

The example's [test record](from-coolify/test_record.md) separates native source
proof, standalone destination results, and untested production branches.

[database-move]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/move_a_database_into_the_stack.md
[prepare-old]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/move_a_database_into_the_stack.md#prepare-the-old-server
[move-app]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/move_a_database_into_the_stack.md#prepare-the-stack-and-move-the-app
[copy-database]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/move_a_database_into_the_stack.md#copy-the-database
[switch-database]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/move_a_database_into_the_stack.md#switch-and-verify
[copy-playbook]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/playbooks/copy_the_database_moving_in.yml
[switch-playbook]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/playbooks/switch_to_the_database_moving_in.yml
[node-helper]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/files_for_your_app/node/pg_with_multiple_database_servers.mjs

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack or Solo release and are outside core support.
