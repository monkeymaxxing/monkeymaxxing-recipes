---
id: from-any-container-platform
title: Move from a container platform you run yourself
category: migrations
applies_to: [multi-server, one-server]
summary: Moves an app from a container platform you run yourself. The old database stays in use until the new app works.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from a container platform you run yourself

## Variances and guidance needs

Move the app and its uploaded files first, keeping the old database in place until the new app runs cleanly against it over WireGuard. Once the app works on the Stack, copy PostgreSQL continuously with logical replication and pause writes briefly for the final database switch.

Pair this shared procedure with your platform's source guide for native inventory and shutdown commands. The [Compose example](from-docker-compose/README.md) walks through a complete migration and customer checks, and its [test record](from-docker-compose/test_record.md) documents the live Stack boundary and external-service limits.

| Requirement | Shared route | Variation to assess |
| --- | --- | --- |
| Application | Rebuildable web image and one jobs command | Extra services, privileged containers, shared filesystems, and platform APIs each need an explicit plan. |
| PostgreSQL | Keep the source reachable over WireGuard, then replicate logically | Managed databases and cluster-only addresses may need a different private connection or migration order. |
| Files | Move local uploads to private object storage before cutting over the app | A local disk mount can't become an object bucket without an application change. |
| Execution | One location owns workers and schedules at any time | Controllers, deploy hooks, and external callers can restart source processes if left enabled. |
| Traffic | Prepare destination routing before the database switch | Cookies, callbacks, webhooks, and cached DNS can keep hitting the old endpoint. |

The Stack owns the database move through [Move a database into the Stack](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_a_database_into_the_stack.md) - use its `database_moving_in` setting and its copy and switch playbooks. Your source platform guide owns inventory, shutdown, file conversion, and final retirement.

## Define the boundary

Classify every runtime dependency as **move**, **replace**, **retain**, or **retire**, and write down why. For example, leaving ECS while keeping RDS and S3 still leaves you with an AWS dependency, and keeping an external identity provider means keeping its account and availability requirements too.

Separate code, configuration, and state in a protected migration inventory:

| Part | Required facts |
| --- | --- |
| Code | Revision, Dockerfile, lockfiles, build inputs, runtime versions, and deployed image digest |
| Configuration | Live variable names, mounted secret and config files, secret owners, and authorized transfer routes |
| Accounts | Stable IDs, password-verifier algorithm, external issuer and subject, encryption keys, and session-signing keys |
| PostgreSQL | Every database, schema, extension, owner, role, grant, migration ledger, and server version |
| Files | Mount or bucket, object key, owner link, byte length, hash, and overwrite or deletion behavior |
| Work | Pending, running, delayed, failed, and completed jobs, plus their outputs and external side effects |
| Scheduling | Command, timezone, concurrency, missed-run policy, occurrence ledger, and restart mechanism |
| Traffic | Domains, TLS, cookies, callbacks, webhooks, proxy headers, and required timeouts |

Transfer secret values only through your authorized protected route; record names and checksums in public evidence, never secret values or password verifiers. Keep runtime secrets separate from image-build credentials, and treat your code archive, database backup, and file export as separate artifacts.

## Check the application contract

Review the app against the [Stack checklist](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/monkeymaxxing_stack_checklist.yml) and its real runtime settings. The container image must honor `PORT`, expose a health check, drain in-flight requests on shutdown, and log to standard output. Sessions must work across multiple app servers, with all mutable state stored in PostgreSQL and object storage.

Provide separate web, migration, and jobs commands, and keep durable queue state in PostgreSQL. Keep schema changes additive so the previous release stays usable during deploys, and retain previous-release assets while a rollout is in progress. New database connections must find the writable primary from the Stack's multi-host database URL.

Before choosing your migration boundary, list any requirements that have no direct Stack equivalent - such as Kubernetes operators, IAM task identity, a Redis queue, SQS, shared writable disks, or multi-zone placement - and decide how you will adapt or retain each one before copying data.

## Prepare the destination beside the source

Build the destination using the [Stack setup](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/SKILL.md), and record the Stack revision, app image digest, and chosen software versions. Set up the hostname, Cloudflare Tunnel, TLS, and an empty destination database before the final database pause, keeping destination workers and schedules paused.

Put the new servers close to the old database, ideally in the same region, and measure real page latency over the private link. Until the database moves, every query crosses that link - a page making twenty sequential queries adds roughly a full second of network delay at a 50 ms round trip.

Follow the Stack procedure to enroll the old database host as an unmanaged WireGuard peer and configure database authentication, keeping it outside the Stack's managed server groups. If PostgreSQL runs inside a container, publish it on the source WireGuard address only, with firewall rules that account for Docker's forwarding chains.

## Convert and transfer uploads

Switch the app's storage layer to object storage before replacing a disk mount with a bucket, keeping existing document IDs, owner links, and storage keys wherever practical. Pre-copy files while the source still serves traffic, then freeze upload mutations for a final pass and verify that every document key, byte length, and hash matches on the destination.

Track files overwritten or deleted between passes, because a clean copy run alone doesn't guarantee the final object set matches. List unreferenced files separately and decide whether to keep them. Test authenticated downloads and guessed-ID refusals through the destination app, and verify real bucket permissions separately from any S3-compatible emulator.

File ownership moves together with app execution: as soon as the destination accepts uploads, the old filesystem goes stale. Rolling back after that point means reconciling file changes too, even if the database hasn't moved yet.

## Move app execution before the database

Disable source schedules and deployment triggers, drain source workers, and stop web mutations on the old platform. Wait for active jobs and requests to finish, run the final upload pass, and start the destination app pointing at the old database over WireGuard. Keep the old web endpoint unable to accept mutations while cached DNS drains.

Test the destination with real customer actions: returning logins, stable IDs, CRUD, ownership checks, private file downloads, and queued reports. Also test an interrupted job and a worker restart to confirm retries don't duplicate customer-visible side effects. Turn on destination workers only after source workers have stopped, and enable destination schedules only once the source scheduler can't restart.

Use your framework's built-in scheduler inside the jobs command when it has one. For an external one-shot command, define a systemd timer in your systems repository through MMX, recording `OnCalendar`, timezone, `Persistent`, concurrency, and the app's occurrence key. The Stack has no generic cron importer, and copying a cron line by itself doesn't guarantee exclusive execution.

## Move PostgreSQL through the Stack procedure

Once the app runs cleanly on the Stack against the old database, follow [Move a database into the Stack](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_a_database_into_the_stack.md). That procedure handles source preparation, version compatibility, schema copying, logical replication, fencing, sequences, large objects, switch recovery, and cleanup - do not replace it with a manual dump-and-restore or hand-written subscription.

Gather the container-platform facts that the Stack procedure needs:

- The exact PostgreSQL version, database and login names, extensions, owner and grantee roles, and any state outside ordinary tables.
- The old cluster's service manager and safe restart command (for example, restarting a Compose PostgreSQL service through Compose).
- Every app sharing the moving database, because the final source fence sets each listed database's default to read-only, terminates the listed app sessions, and (for relay moves) disables and stops the relay's app entries.
- Every writer and schema-migration trigger, including workers, schedules, CI jobs, and external tools.
- The old host's WireGuard address and the container's published PostgreSQL port.
- A protected route for the existing app and admin credentials as well as the dedicated replication login.

Point `database_moving_in` directly at the old Postgres server rather than at PgBouncer or another pooler in front of it, because a pooler can defeat the read-only fence. The old platform can keep its pooler until the switch; add the Stack's PgBouncer afterward using [Add PgBouncer](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/add_pgbouncer.md).

Keep the old app's network listeners in place until the app handoff finishes, and expose the container database on WireGuard without opening PostgreSQL to the public internet. Set the source app login password to the matching Stack vault value as the Stack procedure requires. For Node.js apps, copy the current Stack database helper before rebuilding the image so it checks login writability.

The Stack sets up its standard primary and replica formation, and `copy_the_database_moving_in` loads the empty app database and starts logical replication. Keep schema migrations paused while copying and wait for every table to report ready. Monitor source disk and WAL growth just as the shared procedure instructs, including inside the container's volume.

Run a continuous customer HTTP writer throughout `switch_to_the_database_moving_in`. Log every acknowledged ID and response time, then confirm every acknowledged row exists on both the primary and the replica. Log failed requests separately without automatically retrying uncertain writes, and compare web and jobs container start times before and after the switch to confirm they stayed up.

Measure the Stack command's internal pause steps separately from the customer-visible write interruption - a running replication worker alone doesn't prove catch-up or zero lost acknowledged writes. After the switch, follow the Stack procedure to take a backup, remove temporary settings, peers, and credentials, and power off the old system. Repeat returning-user, file, ownership, and new-write checks once the old system is stopped.

## Cutover and rollback

This migration has two separate state transitions: moving app execution and files, then moving the database. Before the destination accepts writes, you can roll back by sending traffic back to the preserved source and deliberately restarting source execution. Once the destination accepts writes, rolling back requires reconciling files, database changes, and external side effects first.

Sharing the old database during the first stage prevents a database split, though it doesn't keep the old upload mount in sync. After the database switch, the old database is stale too, and one-way logical replication provides no automatic reverse sync or failback.

Verify the live public hostname, callbacks, cookies, webhooks, proxy headers, and upload URLs. Keep the old address fenced for the full DNS-cache window, and record the agreed retention period and cleanup owner in your migration brief.

## Prove operation and retire the source

Confirm app and database health, backup enrollment, restored application data, and an urgent alert reaching the right person, using the Stack checklist for backup, restore, monitoring, and alerting acceptance. If your team relies on historical log search or tracing, keep that service explicitly instead of assuming operational monitoring replaces it.

Follow the Stack database-move procedure to drop the migration publication, credentials, and temporary network access once accepted. Delete only resources listed in your inventory, then re-list servers, disks, buckets, schedules, and deployment triggers to verify they're gone. Document any retained backups or dependencies along with their retention period and cleanup owner.

## Evidence

Record source and tool versions, image digests, the Stack revision, dataset size in bytes, commands run, failures, exact checks, and write-pause measurements. Keep standalone rehearsals, live Stack cutovers, real object-provider permission tests, and fresh-reader replays clearly separated in your notes. Reuse existing framework and Stack proof where behavior and versions match, repeating checks only when an interaction changes. Source-specific guides cover native inventory and shutdown details without duplicating this shared procedure.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
