---
id: from-docker-compose
title: Move from Docker Compose to your own system
category: migrations
applies_to: [stack, solo]
summary: Moves a Docker Compose app, with its user accounts, private uploads, and background jobs.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  stack: v0.3.0
vetted_method: review-only
---

# Move from Docker Compose to your own system

## Variances and guidance needs

This guide moves a team-owned Docker Compose app to the Stack while keeping
user accounts, private uploads, and background jobs intact. Follow the
[shared container procedure](from-any-container-platform.md) for the app
contract, database-last replication, and cutover; the steps below add the
Compose-specific inventory and shutdown commands.

| Compose source behavior | Migration guidance | Example coverage |
| --- | --- | --- |
| Base file plus production override | Record the exact `-f` file order, project name, profiles, and interpolation inputs | Explicit `compose.yaml` and `compose.production.yaml` |
| Secret files | Read the real mounted values through an authorized protected route | A database URL mounted under `/run/secrets` |
| PostgreSQL named volume | Replicate through PostgreSQL instead of copying a live data directory | PostgreSQL 15 → Stack PostgreSQL 17, with a 3 GiB fixture |
| Private uploads in a bind mount | Switch the storage interface, copy the bytes, and verify owner links | Local files become private S3-compatible objects |
| Worker with a restart policy | Stop the service and remove whatever can restart or redeploy it | PostgreSQL queue with pending reports |
| Host systemd timer | Inventory scheduled work outside Compose and disable the timer before handing off execution | Hourly expired-session cleanup with an occurrence ledger |
| Source container DNS names | Replace internal names such as `postgres:5432` with the Stack database connection | Stack app connects to the old database over WireGuard |

The example covers web apps using PostgreSQL and application-owned accounts.
Complex Compose service graphs, privileged containers, and non-PostgreSQL
databases need separate adaptation.

## What the example proves

The [example](from-docker-compose/README.md) reuses the portal's account,
ownership, and queue logic. On the source side, Docker Compose runs on a Linux
server with a production override, mounted secret files, a PostgreSQL named
volume, and local uploads. On the destination side, the app runs on standard
Stack app services with a primary/replica PostgreSQL formation and private
S3-compatible lab storage. See the
[test record](from-docker-compose/test_record.md) for measured results and
remaining limits.

The database move itself uses the Stack's
[native operating procedure](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/move_a_database_into_the_stack.md).
The test record separates live Stack checks from standalone and
external-service evidence.

## Inventory the running source

Before resolving Compose config, check the exact command production runs -
recording every `-f` file in order, `--project-name`, `--profile`,
`--env-file`, working directory, and interpolation variable. A production
override often changes commands, mounts, and restart policies that don't show
up in the base file.

Run the inventory commands with that real production invocation inside a
protected directory:

```sh
umask 077
mkdir -p /secure/compose-export
docker compose -f compose.yaml -f compose.production.yaml config \
  > /secure/compose-export/resolved-production.yaml
docker compose -f compose.yaml -f compose.production.yaml ps --all --format json \
  > /secure/compose-export/containers.json
docker compose -f compose.yaml -f compose.production.yaml images --format json \
  > /secure/compose-export/images.json
```

Include any production project, profile, or environment-file flags. Because
`docker compose config` merges files and expands variables, its output can
contain secrets (see the
[Docker reference](https://docs.docker.com/reference/cli/docker/compose/config/)).

Save full inspection output for each recorded container and volume privately,
along with host schedules:

```sh
docker inspect RECORDED_CONTAINER_ID > /secure/compose-export/container-inspect.json
docker volume inspect RECORDED_VOLUME_NAME > /secure/compose-export/volume-inspect.json
systemctl list-timers --all > /secure/compose-export/host-timers.txt
crontab -l > /secure/compose-export/user-crontab.txt
```

Repeat with separate filenames for every container and volume, recording
bind-mount host paths, named volumes, file owners, and restart policies. Check
for work running outside Compose too: systemd timers, cron directories, CI
deploys, webhooks, and external writers (the example's
`portal-session-cleanup.timer` isn't listed in `compose.yaml`).

List every secret name, mounted container path, and protected transfer route -
an environment variable pointing to `/run/secrets/database_url` is a file path,
not the URL itself. Keep any session or encryption keys that returning users or
existing encrypted rows depend on.

Save the source Git revision and deployed image digest separately alongside
Dockerfiles, lockfiles, migrations, Compose overrides, and host timer units. A
database volume name alone doesn't prove data consistency or stand in for a
proper application export.

## Freeze and export

Rehearse first without stopping production. When you are ready for the real app
and file handoff, pause source writes, drain in-flight requests and jobs, and
disable every source executor. For the example's host timer and Compose
services:

```sh
systemctl disable --now portal-session-cleanup.timer
systemctl stop portal-session-cleanup.service
docker compose -f compose.yaml -f compose.production.yaml stop worker web
systemctl show portal-session-cleanup.timer -p ActiveState -p UnitFileState
docker compose -f compose.yaml -f compose.production.yaml ps --all
```

Because the example uses `restart: unless-stopped`, a stray deploy command can
still bring stopped services back up. Disable CI jobs, host units, and deploy
hooks that can run `compose up`, then check pending or running jobs and active
database sessions before calling source execution stopped. Leave PostgreSQL and
its volume running for the database-last stage, and never run `down --volumes`
as part of a migration.

Take an independent protected database backup and final file manifest for
recovery. Follow the shared procedure for logical replication, keeping the old
database reachable from the new app over WireGuard. Pre-copy local uploads
ahead of time, pause upload writes for the final pass, and verify final byte
hashes and owner links.

## Restore on Linux

Build the Stack beside the existing Compose server using the standard Stack
setup. Adapt the app before deploying: read settings from environment
variables, log to standard output, keep sessions in shared storage, and drop
mutable local upload mounts. Consolidate workers into the single jobs command,
and schedule any hourly one-shot command through MMX if the app doesn't run its
own scheduler.

In this example, `UPLOADS_DIR` selects local disk storage only on the source -
leave it unset at the destination and supply private S3-compatible storage
settings instead. On the source, `file-secrets.mjs` reads `DATABASE_URL_FILE`;
on the Stack, `DATABASE_URL` is injected directly. The
[upload copier](from-docker-compose/scripts/copy-uploads.mjs) preserves object
keys, verifies downloaded bytes after upload, and refuses to overwrite an
existing object whose bytes differ. Inventory any orphaned local files
separately, since the copier walks the document table rather than the
filesystem.

Point `database_moving_in` directly at the old Compose PostgreSQL service, not
at PgBouncer or another pooler in front of it, because a pooler can bypass the
read-only write fence. Find PostgreSQL's published host port in your resolved
production Compose config and container port mappings (in this example,
container port 5432 is published on the source WireGuard address at port 5432).
Existing source services can keep their pooler until cutover; add the Stack's
PgBouncer afterward by following
[Add PgBouncer](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/add_pgbouncer.md).

For the database-last move, point every destination process at the old database
through supported Stack configuration, keep source execution stopped, and
verify the destination app against the old database. Complete replication and
the final cutover with `database_moving_in`, `copy_the_database_moving_in`, and
`switch_to_the_database_moving_in` from the Stack procedure. Copy the current
Node database helper into the app before rebuilding so it checks whether the
login can write before choosing a server.

## Verify accounts and execution

Verify returning passwords, stable user IDs, original record IDs, owner links,
and exact private download bytes. Test accessing another user's records,
documents, and reports to confirm ownership checks reject them. Create, edit,
and delete a record, upload and download a new private document, and confirm
that logging out revokes the session.

Confirm that pending reports, completed output, and schema-migration checksums
survived intact. Interrupt a live worker transaction to verify unfinished work
stays pending, run concurrent workers to verify each report completes once with
owner-specific output, and restart the scheduler to confirm a repeated window
doesn't run twice.

Run the [example checks](from-docker-compose/README.md#replay) only against the
disposable fixture, because they create sessions, records, and files.

## Cut over and define rollback

Prepare destination routing before either execution handoff, and measure the
app/files pause separately from the final database write pause. Test the real
public hostname and make sure the old endpoint can't accept mutations while DNS
caches drain.

Before the destination accepts writes, you can roll back deliberately to source
routing and execution if needed. Once the destination accepts writes, reconcile
new objects and external side effects before returning to the source app - and
after the database switch, source rows are stale too. Keep the source database
and uploads for the agreed recovery window with a named cleanup owner.

## Retire the source

After acceptance, remove replication slots, the publication, temporary
credentials, and temporary network access, then verify a fresh source slot
listing before stopping PostgreSQL. Stop and remove only the inventoried
Compose services and recorded project volume, archive disabled host timer units,
and revoke old deployment access.

Re-list containers, volumes, host timers, and open source ports, and record any
retained snapshots, independent exports, and their cleanup owner. Removing a
Compose project won't remove an unrelated bind-mount directory or an external
database.

## Evidence

See the [test record](from-docker-compose/test_record.md) for versions,
commands, dataset size, failures, and measured results. The
[Stack procedure](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/move_a_database_into_the_stack.md)
owns database replication and switching, while the shared container guide owns
the app contract and execution handoff. Source-specific scripts and config stay
in this example so the build doesn't depend on another platform directory.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack or Solo release and are outside core support.
