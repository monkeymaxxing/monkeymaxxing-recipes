---
id: from-kamal
title: Move from Kamal to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves a Rails app deployed with Kamal that already uses PostgreSQL and S3-compatible file storage.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Kamal to your own system

## Variances and guidance needs

This guide covers a Rails 8 app that already runs on PostgreSQL and private S3-compatible storage. You move the app, workers, and scheduler first while leaving PostgreSQL on the source host until customer checks pass on the destination, then move PostgreSQL last via logical replication using [Move a database into the Stack][database-move]. Converting from SQLite is outside this guide.

Follow [the shared container migration procedure](from-any-container-platform.md) for inventory, file transfer, and traffic cutover. The Stack database procedure owns database preparation, copying, fencing, switching, and cleanup, while the [copyable example](from-kamal/README.md) adds Kamal-specific source config and Rails destination checks.

| Kamal difference | Guidance and example coverage |
| --- | --- |
| Base configuration plus `-d production` | Inventory the resolved destination, role commands, hooks, image, and runtime settings. |
| Common and destination secrets | `.kamal/secrets-common` loads before `.kamal/secrets.production`, with destination values overriding common ones. `.kamal/secrets` isn't loaded when `-d` is set. |
| PostgreSQL accessory | Move the actual database, users, extensions, storage, and rows - accessory YAML isn't a database export. |
| Separate worker and clock roles | Stop both roles along with any automation that could redeploy or restart them, and run one combined destination jobs command. |
| Rails fixed-port defaults | The example runs Puma directly and honors `PORT`; check whether your app uses Thruster or hardcoded listener ports. |
| Release asset bridging | Keep fingerprinted Propshaft CSS under `/app/public/assets` so open pages from the previous release still load their files. |
| Existing Rails accounts and queues | Keep bcrypt verifiers, IDs, ownership, sessions, report state, and Rails migration versions unchanged. |
| Unmanaged source database | Point `database_moving_in` at the accessory host, and keep the old host out of Stack inventory nodes and groups. |

Kamal documents [destination secret precedence](https://kamal-deploy.org/docs/configuration/environment-variables/), [separate accessory management](https://kamal-deploy.org/docs/configuration/accessories/), and [role commands](https://kamal-deploy.org/docs/configuration/roles/). Note that an ordinary app deploy doesn't touch accessories.

## What the example proves

The [test record](from-kamal/test_record.md) is the source of truth for executed checks and exact versions. The tested source ran Kamal 2.12.0, Rails 8.1.4, PostgreSQL 17, separate web, worker, and clock roles, and a PostgreSQL accessory. The destination passed returning sessions and passwords, stable IDs, owner isolation, exact private file bytes, reports, scheduling, and release assets - even after the source VM was stopped. PostgreSQL replication carried 75 HTTP writes that arrived after copying began. (An earlier standalone rehearsal measured a 10.494-second switch with stopped and restarted containers, which doesn't measure the Stack switch playbook.) The destination follows the standard Rails portal contract and private object storage interface.

Instead of translating identities or queue rows, the example preserves the PostgreSQL schema as-is. An added `schedule_runs` table records one daily UTC session-cleanup occurrence, and both queue completion and schedule receipts commit atomically with their changes.

Use the supported [Stack database procedure][database-move] for the production move. Because the Rails app uses libpq's native writable-host selection, it doesn't need a Node database helper.

## Collect the source facts

Record the source commit SHA, dependency lockfile, Containerfile, release tag, image digest, and selected Kamal destination, keeping the resolved inventory and secret values in protected storage outside Git.

| Part | Inventory |
| --- | --- |
| Deployment | `config/deploy.yml`, `config/deploy.production.yml`, `.kamal/hooks/`, aliases, registry, SSH targets, and release automation |
| Roles | Every host, command, health check, proxy setting, restart policy, and stop timeout for web, worker, and schedule roles |
| Secrets | Common and destination files, substitution commands, secret-manager owners, encryption keys, and authorized transfer route |
| PostgreSQL | Accessory host, actual image and version, bind address, mount, database names, roles and grants, extensions, large objects, and Rails migration versions |
| Accounts | Account IDs, password-verifier format, session behavior, and any external identity-provider dependency |
| Objects | Bucket, current keys, referenced owners, byte lengths, hashes, version retention, and private-download behavior |
| Execution | Pending, running, and completed reports, output, clock command, timezone, missed-run rule, and occurrence ledger |
| External writers | Cron, CI, deploy hooks, admin scripts, integrations, and webhooks that can mutate state or restart processes |

For the production destination, run these commands from the source app directory:

```sh
umask 077
kamal version
kamal app details -d production > /secure/kamal/app-details.txt
kamal accessory details postgres -d production > /secure/kamal/postgres-details.txt
```

Create `/secure/kamal` with private permissions first, or use your own protected export directory. Those commands inspect live containers - back up your destination YAML and hooks separately. Never dump `kamal config` or secret-file contents into a shared log; resolve secret values straight into the destination vault, keeping any Rails signing or encryption keys required by existing data or cookies, and separating registry/build credentials from runtime secrets.

See the [Kamal environment documentation](https://kamal-deploy.org/docs/configuration/environment-variables/) for substitution and aliases. Don't store an unresolved placeholder like `$PRODUCTION_SECRET_KEY_BASE` in the destination vault - resolve it for the target destination and verify both the secret names and working app behavior without printing values.

## Freeze and export

Rehearse on a populated synthetic source before freezing production. A source archive contains no PostgreSQL rows or private file bytes, so keep a protected database backup and an independent object copy even though continuous replication handles the cutover.

Freeze schema changes before creating the destination schema and starting replication, while keeping the source database running throughout the app-first stage. Pre-copy private objects, pause upload mutations for the final pass, and verify every referenced key and hash; the example's [object transfer command](from-kamal/app/scripts/transfer_objects.rb) exports all current keys and keeps document references intact.

At the app handoff, disable deploy triggers, host cron jobs, and hooks that could restart source containers. Drain active report transactions and stop the worker and clock roles before enabling destination jobs:

```sh
kamal app stop --roles worker,clock -d production
kamal app details --roles worker,clock -d production > /secure/kamal/execution-stopped.txt
```

Stop source web containers once the destination becomes the sole web writer. Because a Docker restart policy can bring a stopped container back after a host reboot, recheck stopped state after changing restart policies or deploy triggers. Don't stop or remove the PostgreSQL accessory during the app handoff.

The final database pause happens later, after customer flows pass against the old database. Leave the Stack's web and jobs containers running during the switch, as [the database procedure][database-move] requires, and disable any source admin scripts or external writers that explicitly open read-write transactions.

## Restore on Linux

Follow [the Rails integration guide](../frameworks/rails-pg.md) for settings, assets, driver config, image builds, and app registration. Keep the three existing migration versions, `jobs_command: bin/migration-jobs`, and `asset_directory: /app/public/assets`. Leave schema changes frozen and Kamal redeploy triggers disabled throughout the copy, since the source role commands run migrations on startup.

Prepare the accessory host using [Prepare the old server][database-move].

Point `database_moving_in` directly at the PostgreSQL accessory - never at PgBouncer or another pooler in front of it, because a pooler between the Stack apps and the old database defeats the read-only fence. Find the direct published port in `accessories.postgres.port` in your Kamal config. The old deployment can keep its pooler until cutover, and you can add the Stack's PgBouncer after the move by following [Add PgBouncer](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/add_pgbouncer.md).

Bind the accessory's published Postgres port to the old host's WireGuard address, matching `database_moving_in.postgres_port` (in this fixture, `SOURCE_DATABASE_BIND` supplies that address while the container listens on port 5432). Because the WireGuard IP belongs to the host rather than the bridge-networked container, leave PostgreSQL's `listen_addresses = '*'` inside the container instead of copying the procedure's host listener addresses. Restrict Docker-published traffic as well as the host firewall so Postgres stays unreachable publicly. The source host joins WireGuard, but the database container never becomes a Stack inventory node.

Open a superuser shell inside the running accessory container on its host:

```sh
docker exec -it migration-portal-postgres psql -X -U portal -d portal
```

Because the fixture sets `POSTGRES_USER=portal`, `portal` starts out as the bootstrap superuser. If no `postgres` role exists yet, create the admin login the Stack procedure expects:

```sql
CREATE ROLE postgres LOGIN SUPERUSER;
\password postgres
```

Reconnect as `postgres` and verify administrator access before demoting the fixture's application role:

```sql
\connect portal postgres
SELECT current_user, rolsuper FROM pg_roles WHERE rolname = current_user;
ALTER ROLE portal NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
```

For an existing accessory, plug your actual bootstrap superuser into the first `docker exec` command; the Stack admin login must still be named `postgres`. Editing `POSTGRES_USER` or `POSTGRES_PASSWORD` in accessory YAML doesn't change roles inside an already-initialized data directory. Use `SHOW config_file` and `SHOW hba_file` to find the config files inside the persistent mount, then apply the procedure's role grants, passwords, publication, `pg_hba.conf`, and source Postgres settings there. Keep your Kamal destination's connection password in sync with the Stack vault password, use `portal` wherever the procedure uses `shop`, and set `database_name: portal` with matching vault credentials in the Stack app entry.

The fixture enables logical WAL, four replication slots and senders, and the procedure's 4-second `wal_sender_timeout` - check slot and sender headroom against the Stack procedure. Changing published ports or container command flags requires recreating the accessory rather than merely restarting Postgres: run `kamal accessory reboot postgres -d production` during your maintenance window while preserving the recorded data mount (rebooting the accessory interrupts the database, whereas a normal app deploy won't update it).

The Stack fence sets each moving database's default to read-only and terminates the listed app sessions, so include every app and writer that shares the database. Check role and database read-only overrides and explicit writable transactions against [Switch and verify][database-move]. The Rails example uses standard transactions and libpq `target_session_attrs=read-write`, runs on PostgreSQL 17, and has no large objects (the procedure covers large-object handling and other compatibility limits).

Import private objects into the destination bucket with the example's transfer command, set `database_moving_in` in your systems inventory, and run the app-first `every_server` pass. Once customer flows pass against the old database, run the Stack's [copy playbook][database-copy] and [switch playbook][database-switch] verbatim - there is no separate Kamal database copy or switch command.

## Verify accounts and execution

Run the [returning-user check](from-kamal/tests/check_migrated.py) against the destination both before and after the database switch. Returning users must sign in with their original password and keep their record, document, and report IDs; verify foreign-owner refusal, exact private downloads, new writes, and completed report output.

Reuse [the Rails destination checks](../frameworks/rails-pg.md#seed-switch-restore-and-roll-back) for cross-server sessions, worker interruption, primary selection, and release assets, running destructive fixture checks only on a disposable copy. Separately verify that Kamal's worker and clock roles stay stopped.

For scheduling, preserve UTC timezone, one daily occurrence, transactional receipts, and the missed-run policy: run two overlapping schedule commands and verify you get one receipt and the expected expired-session count, then restart destination jobs and confirm the completed run stays completed while all source triggers remain disabled.

Save a page rendered by the old release, deploy updated CSS, and request the old CSS URL from the destination to verify matching bytes and content type; save a record from that open page without reloading. (Because this portal has only one page, it doesn't exercise lazy route loading or other frontend asset types.)

Once PostgreSQL has switched over, stop the source accessory and repeat customer checks to prove the destination works with the source host offline - any leftover source bucket or database address means a hidden dependency remains.

## Cut over and define rollback

Set up routing and TLS via the shared procedure before sending production traffic to the destination. During the app-first stage there is still only one PostgreSQL database, so rolling web execution back to Kamal still reads current rows - just restore the file-store settings, preserve any newly uploaded objects, and pause jobs during any handoff so only one side processes the queue.

Follow [Switch and verify][database-move] for the write fence, failure recovery, timing measurements, and rollback boundaries. Keep an HTTP writer running across the switch, verify every acknowledged record ID afterward, and compare MMX's pause timings with observed HTTP recovery time (the procedure keeps generated URLs unchanged and reconnects drivers without restarting app containers).

Never restart Kamal's web, worker, or clock roles as a rollback shortcut once the Stack has accepted writes - returning to the old accessory after that point requires reconciling rows, files, job outputs, and schedule receipts first.

## Retire the source

Finish the database procedure's final backup, temporary-peer removal, and source-off checks first. After acceptance and your agreed retention period, remove the Kamal app containers, the accessory container, and the PostgreSQL data directory (keeping the source export and code archive for your named recovery step), and clean up obsolete hooks, CI deploy keys, cron jobs, proxy routes, temporary WireGuard access, and source-only runtime or registry credentials once nothing else uses them.

Note that Kamal accessory removal can delete persistent storage when requested, so double-check the recorded mount before removing directories. Re-list Docker containers, volumes, host directories, schedules, and old object storage to confirm everything is gone - removing the web container alone leaves accessories and their data behind.

## Evidence

See [test_record.md](from-kamal/test_record.md) for versions, commands, checks, timings, failures, and untested branches. Shared Stack checks and an independent fresh replay need their own recorded runs - an isolated private-IP rehearsal doesn't prove public routing, real bucket permissions, alert delivery, or the Stack backup chain.

[database-move]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_a_database_into_the_stack.md
[database-copy]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/playbooks/copy_the_database_moving_in.yml
[database-switch]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/playbooks/switch_to_the_database_moving_in.yml

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
