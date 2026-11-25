---
id: clickhouse-analytics-pool
title: Add a ClickHouse analytics server
category: services
applies_to: [stack]
summary: Adds a private ClickHouse server for large volumes of event data, which your apps reach over WireGuard, with nightly backups to a locked Backblaze B2 bucket, a weekly restore check, and MMWatchdog checks.
author: monkeymaxxing
---

# Add a ClickHouse analytics server

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack or Solo release and are outside core support.

This recipe adds one new server, `analytics001`, that runs
[ClickHouse](https://clickhouse.com/), a database built for counting and
grouping very large numbers of rows. Your apps write events to ClickHouse,
such as page views, clicks, or API calls, and read reports from it over
WireGuard. ClickHouse keeps data that matters, so the recipe also backs the
database up every night to a locked Backblaze B2 bucket, and proves once a
week that the newest backup restores.

## When to use this (and when you don't need it)

**Most teams do not need this recipe.** Postgres, which the Stack already
runs and backs up, handles event data well for a long time:

- **A Postgres events table, partitioned by month,** with a BRIN index on
  its time column, keeps hundreds of millions of rows. Old months drop in
  one step (`DROP TABLE events_2025_01`), and a query for one month reads
  only that month's partition.
- **A small summary table,** refreshed by a scheduled job every hour, turns
  "page views per day for a year" into a read of 365 rows. The
  [scheduled tasks recipe](scheduled-tasks.md) runs such a job.
- **For page views only,** [Add Umami web analytics](umami-analytics.md)
  keeps its data in your existing Postgres, with no new server and no new
  backup.

Add ClickHouse only when a **measurement** says Postgres is the wrong tool
for the event data. For example:

- The app records millions of events a day, and the reports group them in
  many different ways, so no summary table covers them.
- Report queries on the events take many seconds, and the CPU of the
  database servers is the part that is full while they run.
- You want [Plausible Analytics](plausible-analytics.md), which needs
  ClickHouse. That recipe builds on this one.

**ClickHouse costs memory and care.** ClickHouse wants at least 4 GB of
memory, and 8 GB to run well, so it needs its own server. It is a second
database to upgrade and back up. Its backups are separate from the core's
Postgres backups, so a restore of Postgres does not bring back the events.

**Keep the source of truth in Postgres.** Write only events to ClickHouse:
data that is useful for reports, and whose loss is a nuisance, not a
disaster. Orders, payments, accounts, and anything a customer paid for
stay in Postgres.

## What it adds and what it costs

| Part | What it is |
| --- | --- |
| A new server pool | `analytics_servers`, with one server, `analytics001`, at `10.20.7.1`, in the address block `10.20.7.0/24` |
| Software | ClickHouse's own Debian packages, `clickhouse-server`, `clickhouse-client`, and `clickhouse-common-static`, at the exact version `26.8.47.5` (the 26.8 long-term-support line), from ClickHouse's signed apt repository. MMX checks the repository's signing key by its SHA-256. The Stack's own pinned rclone release does the uploads to B2. |
| Network | WireGuard peers between `analytics001` and the app servers, and a firewall rule on `analytics001` that opens TCP port `8123` (ClickHouse's HTTP port) to the app servers only, through `connections_between_server_pools` |
| A B2 bucket | One new private bucket, such as `acme-clickhouse-backups`, with Object Lock in compliance mode, which the person makes on Backblaze's website (step 3) |
| Three vault secrets | `shop_CLICKHOUSE_PASSWORD`, the app's random ClickHouse password, and the bucket's key, `shop_CLICKHOUSE_BACKUP_B2_KEY_ID` and `shop_CLICKHOUSE_BACKUP_B2_APPLICATION_KEY`, which the person pastes at a hidden prompt. Named for your app: `<app>_CLICKHOUSE_...`. |
| A role | `roles/custom_clickhouse_server/`, with `main.yml` and five files under `files/` |
| A fleet stage | `custom_clickhouse_analytics_server` in `playbooks/every_server.yml`, inside the `# --- Custom extensions ---` lines |
| Edits outside the extension block | One line in each of the three `app_secrets:` lists of `playbooks/every_server.yml` for each of the three secrets (step 4), and two entries in `software_outside_the_distribution.yml` |
| Settings | `custom.clickhouse_analytics` in `mmx_project_settings.yml` |
| Two scheduled jobs on `analytics001` | `custom_clickhouse_backup`, every night at 02:30 UTC, and `custom_clickhouse_restore_check`, every Sunday at 05:00 UTC |
| An MMWatchdog check file | `mmwatchdog_checks/custom_clickhouse.yml`, with the check groups `custom_clickhouse_analytics`, `custom_clickhouse_analytics_backups`, and `custom_clickhouse_analytics_capacity` |
| Records | `custom_recipes/clickhouse-analytics-pool.md` and an entry under `custom_extensions:` in `monkeymaxxing_stack_checklist.yml` |

**Cost:**

- **The server:** one server with 8 GB of memory, such as a Hetzner Cloud
  `cx33`, at roughly €10 to €20 a month. Check your provider's current
  price. The pool has no entry in `growth_limits`, so the coding agent asks
  you, with the price, before it creates the server.
- **The backups:** every night is a full backup, and the bucket keeps each
  one for 21 days, so the bucket holds about 22 copies of the database.
  ClickHouse compresses event data well. For example, 100 million page-view
  events often fit in a few gigabytes, so 22 copies of 5 GB are 110 GB,
  about one dollar a month at Backblaze's price per terabyte. Check
  Backblaze's current price.

**Ongoing work:**

- **Updates are yours.** The packages are pinned to one exact version, so
  ClickHouse's fixes do not arrive by themselves. The scheduled software
  review reads ClickHouse's advisories (step 7). To update, read the
  release notes, run a backup by hand (see "Verification check", step 5),
  then put the new version in `custom.clickhouse_analytics.version` and run
  the stage. ClickHouse upgrades its data in place and cannot go back to an
  older version, so stay on a long-term-support line (a version that ends
  in `.3` or `.8`, such as 26.8).
- **Reboots.** `analytics001` is the only server of its pool, so the
  Stack's automatic weekly maintenance never reboots it. MMWatchdog's
  `no_reboot_waits` check reminds you after 30 days that a reboot waits.
  Then the coding agent runs
  `./server_management_scripts/run_mmx_on_util01 run reboot_servers_after_updates`
  inside the maintenance window (Wednesday 03:00 UTC for 120 minutes by
  default). Add
  `--var reboot_the_only_server_of_a_pool_outside_the_maintenance_window=true`
  to reboot it outside the window. ClickHouse is down for a minute or two,
  so the apps must keep events in a queue and retry.
- **Disk.** The weekly restore check restores a full copy of the database
  beside the live one, and downloads the backup first. Keep the ClickHouse
  data below about a third of the disk. The core's disk check on every
  server warns before the disk is full.
- **One server.** A second ClickHouse server needs replication or sharding,
  which this recipe does not cover.

## Data, security, and backups

**Stateful.** ClickHouse keeps its data in `/var/lib/clickhouse/` on
`analytics001`. Losing the server loses every event since the last backup,
so the recipe backs the database up every night and proves the restore every
week, as the Stack's
[Add a new kind of server pool](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/add_a_new_kind_of_server_pool.md)
procedure asks (decision 4).

**The nightly backup.** At 02:30 UTC, after the core's database backups
(01:00) and uploads copy (02:00), the job `custom_clickhouse_backup` on
`analytics001` does four things:

1. It counts the tables of the database, and the rows of the tables named in
   `custom.clickhouse_analytics.backups.restore_check_row_count_tables`,
   such as `events`.
2. ClickHouse's own `BACKUP DATABASE` command writes the whole database into
   one zip file on the server. Every night is a full backup, not an
   incremental one.
3. The Stack's pinned rclone release uploads the zip file, then the counts,
   into the B2 bucket, under a folder named for the start time, such as
   `analytics/20261125T023000Z/`. The counts go last, so a folder with
   `row_counts.tsv` holds a whole backup.
4. It deletes the local zip file and writes the start time into
   `/var/lib/custom_clickhouse_backups/latest_passed_backup`.

**Why the backups are safe from deletion.** The bucket has Object Lock in
compliance mode, for the same number of days as the core's backups
(`backups.lock_backups_against_deletion_for_days`, 14 by default). B2 then
refuses to delete or change any file version for 14 days after it was
written, for every key, the account's master key included. Every nightly
backup is a new set of files, so every backup is locked for its first 14
days. A lifecycle rule on the bucket hides each backup after 21 days (the
core's `backups.keep_database_backups_for_days`) and deletes it a day later.

> [!NOTE]
> **The bucket's key can delete files, and the lock stops it.** The Stack's
> own setup command makes keys without the `deleteFiles` capability, but it
> makes only the Stack's own buckets. Backblaze's website makes a "Read and
> Write" key that includes `deleteFiles`. So a person who steals the key
> from `analytics001` can delete only backups older than the lock, which the
> lifecycle rule deletes soon anyway. The newest 14 days of backups stay.
> rclone's settings also set `hard_delete = false`, and the jobs only ever
> copy, so the jobs never delete or hide a file.

**The weekly restore check.** Every Sunday at 05:00 UTC, the job
`custom_clickhouse_restore_check` proves that the newest whole backup in B2
restores:

1. It downloads the newest folder that has `row_counts.tsv`.
2. ClickHouse's `RESTORE DATABASE` command restores the zip file as a
   throwaway database, such as `analytics_restore_check`, beside the live
   one.
3. It compares the restore with the counts taken before the backup. The
   restore must have the same number of tables, and each counted table must
   have at least as many rows as were counted. Name only tables that the
   app never deletes rows from, such as an events table, so the count can
   only grow while the backup runs.
4. It drops the throwaway database, deletes the download, and writes the
   time into `/var/lib/custom_clickhouse_backups/latest_passed_restore_check`.

**Bringing the data back after a lost server.** A person replaces
`analytics001` with the Stack's
[Replace a server](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/replace_a_server.md)
procedure. The triage agent's replacement playbooks replace only app, jobs,
and load-balancer servers. The new server starts with an empty database.
Then the coding agent restores the newest whole backup, with the same
program that the weekly check uses:

```sh
# On analytics001, through run-command. Lists the whole backups, oldest first.
runuser -u clickhouse -- /usr/local/sbin/custom_clickhouse_restore_check --list
# Restores one backup as analytics_restore_check, checks it, and keeps it.
runuser -u clickhouse -- /usr/local/sbin/custom_clickhouse_restore_check --backup 20261125T023000Z --keep-the-restored-database
# Swaps the restored database in. The empty database stays until you drop it.
clickhouse-client --host 127.0.0.1 --query "RENAME DATABASE analytics TO analytics_empty_before_restore"
clickhouse-client --host 127.0.0.1 --query "RENAME DATABASE analytics_restore_check TO analytics"
```

Choose the newest backup from before the server was lost. The nightly job
runs at 02:30 UTC on the new server too, so restore before then, or the
newest folder in B2 will be a backup of the empty database. After the
restore, check the app's reports, then drop `analytics_empty_before_restore`.

**Network.** ClickHouse listens only on `127.0.0.1` and on `analytics001`'s
WireGuard address, `10.20.7.1`. It never listens on `0.0.0.0` or on the
public address, and the recipe opens no public port. The role turns off
ClickHouse's MySQL, PostgreSQL, and server-to-server ports, which a single
server does not use.

| Connection | Where it comes from |
| --- | --- |
| WireGuard peers between `app_servers` and `analytics_servers` | One line in `connections_between_server_pools` |
| UFW: TCP `8123` on `analytics001`, from every app server | The same line |
| The same for `jobs_servers` | An optional second line, only when the apps' job containers use ClickHouse |
| `analytics001` to B2, over HTTPS | Outgoing traffic, which the firewall already allows, as for every server's updates |
| MMWatchdog on `analytics001` to ClickHouse | Inside `analytics001`, over `127.0.0.1:8123`, so it needs no rule |

The two pools talk over WireGuard, which already encrypts the traffic, so
ClickHouse itself runs without TLS.

**Logins.** ClickHouse has two logins:

- `default`, ClickHouse's own administrator login, with no password, which
  the role allows **only** from `127.0.0.1` and `::1`. The backup jobs and
  MMWatchdog use it, from inside `analytics001`.
- `shop`, the app's login, named for your app, with the password
  `shop_CLICKHOUSE_PASSWORD`, allowed only from the app servers' address
  block, with every right on the database `analytics` and no right on any
  other database.

**Secrets.** Three vault keys, never in Git:

- `shop_CLICKHOUSE_PASSWORD`, which `ssh desk01-secrets` makes at random.
  It reaches `/etc/clickhouse-server/users.d/custom_monkeymaxxing_users.xml`
  on `analytics001` (mode `0640`, owner `root`, group `clickhouse`) and the
  app's own secrets file, `/etc/shop/shop.env`, as `CLICKHOUSE_PASSWORD`.
- `shop_CLICKHOUSE_BACKUP_B2_KEY_ID` and
  `shop_CLICKHOUSE_BACKUP_B2_APPLICATION_KEY`, the bucket's key, which the
  person pastes at the hidden prompt of `ssh desk01-secrets`. They reach
  rclone's settings on `analytics001`,
  `/etc/custom_clickhouse_backup/rclone.conf` (mode `0600`, owner
  `clickhouse`).

> [!NOTE]
> **Why the B2 key is listed under the app.** The person's command,
> `ssh desk01-secrets`, makes or asks for only the keys that the apps list
> under `secrets_from_vault`, so the coding agent never sees a value. The
> Stack also refuses to run while an app's `secrets_from_vault` name is
> missing from `app_secrets:`. The cost: the app's containers get the B2 key
> in their environment too, and the app ignores it. The lock above limits
> what a stolen key can do.

**MMWatchdog checks added**, in `mmwatchdog_checks/custom_clickhouse.yml`.
Every group name uses underscores only, so the triage agent may run
`mmwatchdog check-now NAME --count-as-scheduled-run` on it:

- `custom_clickhouse_analytics`: `clickhouse-server.service` is active, and
  ClickHouse answers `Ok.` at `http://127.0.0.1:8123/ping`.
- `custom_clickhouse_analytics_backups`: a backup passed in the last 26
  hours, and a restore check passed in the last 8 days. A backup job that
  fails also leaves a failed unit, which the core's `every_systemd_unit`
  check reports.
- `custom_clickhouse_analytics_capacity`: CPU below 70% and memory below
  75%, copied from the jobs servers' limits.

Every check sends a `warn`. MMHotline gives a warning to the triage agent
first and sends it to a person if the agent has not handled it within 15
minutes (`warn_waits_for_the_triage_agent_minutes`). Change a check's
`alert_severity` to `sos` to be woken for it.

**Files that stay as they are.** The recipe touches no `sudoers`, no
`ssh/`, and no file that the systems desk update (`ssh desk01-update`)
watches. It adds vault keys and changes files outside the extension block,
so the warning at the top of the apply steps lists them.

## Apply steps

> [!WARNING]
> **This recipe adds vault keys**, a new B2 bucket, and a new server. It also
> changes the app's `secrets_from_vault`, nine `app_secrets` lines, and
> `software_outside_the_distribution.yml`, outside the extension block. The
> coding agent tells the person all of this, with the server's monthly
> price, and waits for yes before it starts. The recipe touches no
> `sudoers`, no `ssh/`, and no file that the Stack's systems desk update
> (`ssh desk01-update`) watches.

Read the [Add a new kind of server pool](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/add_a_new_kind_of_server_pool.md)
procedure in your systems repository first. This recipe is its six
decisions, written out for ClickHouse.

**The coding agent adapts these values:** the app's name (`shop` below),
the next free address block (`10.20.7.0/24`, or the next one if `10.20.7.x` is
taken, with `10.20.7.1` changed everywhere below), the server's `server_type` and
`location` (the same `location` as the app servers'), the bucket's name,
the database's name (`analytics`), and the tables whose rows the restore
check counts.

### 1. The pool, in `inventories/servers.yml`

Add the address block under `vars.private_ip_ranges`:

```yaml
# inventories/servers.yml, under vars.private_ip_ranges
    analytics_servers: 10.20.7.0/24
```

Add the connection under `vars.connections_between_server_pools`. Add the
second line only when the app's job containers use ClickHouse:

```yaml
# inventories/servers.yml, under vars.connections_between_server_pools
    - from_pool: app_servers
      to_pool: analytics_servers
      tcp_ports: [8123]
      why: The apps write events to ClickHouse and read reports from it, over ClickHouse's HTTP port.
    - from_pool: jobs_servers
      to_pool: analytics_servers
      tcp_ports: [8123]
      why: The apps' job containers on the jobs servers write events to ClickHouse too.
```

Add the flag among the other `is_..._server` flags in the top-level `vars`.
No role reads the flag today. It records what kind of pool this is, as the
pool procedure asks:

```yaml
# inventories/servers.yml, in vars, beside the other is_..._server flags
  is_analytics_server: false
```

Add the group at the end of `groups:`, with no server yet:

```yaml
# inventories/servers.yml, under groups
  # ClickHouse, from the clickhouse-analytics-pool recipe. analytics001 is
  # added with operating_procedures/add_a_server.md after mmx validate passes.
  analytics_servers:
    nodes: []
    vars:
      is_analytics_server: true
      mmwatchdog_check_files: [every_server.yml, custom_clickhouse.yml]
```

Add the pool's row to the table "Server names and private addresses" in
your systems repository's `AGENTS.md`: `analytics001` | `analytics_servers`
| `10.20.7.N`.

### 2. The settings, in `mmx_project_settings.yml`

Put the settings between the `# --- Custom extensions ---` lines. Replace
`custom: {}` with the block below. When `custom:` already has other keys,
add only the `clickhouse_analytics:` key under it:

```yaml
# mmx_project_settings.yml, between the Custom extensions lines
  custom:
    clickhouse_analytics:
      # The exact version of ClickHouse's three Debian packages. 26.8 is a
      # long-term-support line, with fixes for a year. Change it only for a
      # reason: a security advisory, or a feature the app needs. ClickHouse
      # cannot go back to an older version after an upgrade.
      version: "26.8.47.5"
      # The database the app uses. The role creates it.
      database: analytics
      # The most of the server's memory ClickHouse may use. Reason for 0.6:
      # it leaves room for the operating system and the restore check, under
      # the 75% memory check. ClickHouse's own default is 0.9.
      max_server_memory_usage_to_ram_ratio: 0.6
      backups:
        # The B2 bucket the person makes in step 3.
        b2_bucket: acme-clickhouse-backups
        # UTC. Reason for 02:30: after the core's database backups (01:00)
        # and the uploads' copy (02:00), in the quietest hours.
        backup_starts_at: "02:30"
        # UTC, once a week. Reason for Sunday 05:00: after that night's
        # backup, and after the core's Sunday restore drill starts (03:00).
        restore_check_day: Sun
        restore_check_starts_at: "05:00"
        # Tables, separated by spaces, whose rows the restore check counts.
        # Name only tables the app never deletes rows from, such as an events
        # table. An empty value checks only the number of tables.
        restore_check_row_count_tables: "events"
```

### 3. The locked bucket and its key, on Backblaze's website

The person does this in the Backblaze account that already holds the
Stack's backups, because only they have the account's sign-in. The coding
agent gives them these steps, with the bucket's name from step 2 and the
two numbers from `backups:` in `mmx_project_settings.yml`:

1. **Create the bucket.** On
   [Buckets](https://secure.backblaze.com/b2_buckets.htm), choose "Create a
   Bucket". Name: `acme-clickhouse-backups`. Files in Bucket: **Private**.
   Object Lock: **Enable**.
2. **Lock it.** On the new bucket, open "Object Lock", and set the default
   retention policy to **Compliance** mode, for **14** days
   (`backups.lock_backups_against_deletion_for_days`).
3. **Expire old backups.** On the bucket, open "Lifecycle Settings", choose
   "Use custom lifecycle rules", and add one rule for all files (an empty
   prefix): hide files **21** days after uploading
   (`backups.keep_database_backups_for_days`), and delete them **1** day
   after hiding.
4. **Make the key.** On
   [Application Keys](https://secure.backblaze.com/app_keys.htm), choose
   "Add a New Application Key". Name: `analytics001-clickhouse-backups`.
   Allow access to Bucket(s): only `acme-clickhouse-backups`. Type of
   Access: **Read and Write**. Leave "Allow List All Bucket Names" off.
   Keep the page open: Backblaze shows the `applicationKey` only once.

**Check:** the bucket's page shows "Object Lock: Enabled" with a default
retention of 14 days in compliance mode.

### 4. The secrets, through the app's `secrets_from_vault`

Add the connection settings and the three secrets to the app's entry under
`apps:` in `mmx_project_settings.yml`, under the keys that already exist:

```yaml
# mmx_project_settings.yml, in apps.shop.env
        CLICKHOUSE_URL: http://10.20.7.1:8123
        CLICKHOUSE_DATABASE: analytics
        CLICKHOUSE_USER: shop
```

```yaml
# mmx_project_settings.yml, in apps.shop.secrets_from_vault
        CLICKHOUSE_PASSWORD:
          where_the_value_comes_from: generated_by_the_setup
        CLICKHOUSE_BACKUP_B2_KEY_ID:
          where_the_value_comes_from: an_outside_service
          what_it_is_for: analytics001 uploads the nightly ClickHouse backups to the locked B2 bucket with it.
          steps_to_get_it:
            - Make the key as step 3 of the clickhouse-analytics-pool recipe says.
            - Copy its  keyID.
        CLICKHOUSE_BACKUP_B2_APPLICATION_KEY:
          where_the_value_comes_from: an_outside_service
          what_it_is_for: The secret half of the same B2 key.
          steps_to_get_it:
            - Copy the  applicationKey  that Backblaze showed once, beside the keyID.
```

**Staging.** `staging01`, if the team has it, has no connection to
`analytics001`, so it must never try production's `10.20.7.1`. Replace the
URL with an empty value under the app's existing `staging_env:` key, and
make the app treat an empty `CLICKHOUSE_URL` as "no analytics database":

```yaml
# mmx_project_settings.yml, in apps.shop.staging_env
        CLICKHOUSE_URL: ""
```

**Pass the secrets to the servers.** Add three lines to each of the three
`app_secrets:` lists in `playbooks/every_server.yml`, in the stages
`jobs_server`, `app_server`, and `app_server_on_staging01`, beside the
app's other secrets:

```yaml
# playbooks/every_server.yml, in the app_secrets of jobs_server and app_server
            shop_CLICKHOUSE_PASSWORD: "{{ .secrets.shop_CLICKHOUSE_PASSWORD }}"
            shop_CLICKHOUSE_BACKUP_B2_KEY_ID: "{{ .secrets.shop_CLICKHOUSE_BACKUP_B2_KEY_ID }}"
            shop_CLICKHOUSE_BACKUP_B2_APPLICATION_KEY: "{{ .secrets.shop_CLICKHOUSE_BACKUP_B2_APPLICATION_KEY }}"
```

```yaml
# playbooks/every_server.yml, in the app_secrets of app_server_on_staging01
            shop_CLICKHOUSE_PASSWORD: "{{ .secrets.staging_shop_CLICKHOUSE_PASSWORD }}"
            shop_CLICKHOUSE_BACKUP_B2_KEY_ID: "{{ .secrets.staging_shop_CLICKHOUSE_BACKUP_B2_KEY_ID }}"
            shop_CLICKHOUSE_BACKUP_B2_APPLICATION_KEY: "{{ .secrets.staging_shop_CLICKHOUSE_BACKUP_B2_APPLICATION_KEY }}"
```

These lines are outside the `# --- Custom extensions ---` lines. Record them
under `## Custom extensions` in your systems repository's `AGENTS.md`.
Commit and push. Then the person runs this on the laptop:

```sh
ssh desk01-secrets
```

The command makes `shop_CLICKHOUSE_PASSWORD` at random, asks for the B2
key's two halves at hidden prompts, and pushes the vault. The coding agent
never sees a value. With `staging01`, the command also asks for the two
staging B2 values. Staging never backs up ClickHouse, so the person types
`not-used-on-staging` at both staging prompts. A real key would only put
production's backups within staging's reach.

**Check:** `ssh desk01-agent sudo -n -u servers-mmx run-mmx-on-the-servers secrets usage`
lists the three keys, and none as `not defined`.

### 5. The role, `roles/custom_clickhouse_server/`

The role has `main.yml` and five files under `files/`. First the two
ClickHouse settings files.

`roles/custom_clickhouse_server/files/clickhouse_settings.xml`, which
becomes `/etc/clickhouse-server/config.d/custom_monkeymaxxing.xml`:

```xml
<!-- Managed by MMX from roles/custom_clickhouse_server/files/clickhouse_settings.xml in the systems repository. -->
<clickhouse>
    <!-- Only the loopback address and the WireGuard address: never 0.0.0.0. -->
    <listen_host>127.0.0.1</listen_host>
    <listen_host>{{ .inputs.private_ip }}</listen_host>
    <!-- A single server needs no MySQL, PostgreSQL, or server-to-server port. -->
    <mysql_port remove="remove"/>
    <postgresql_port remove="remove"/>
    <interserver_http_port remove="remove"/>

    <max_server_memory_usage_to_ram_ratio>{{ .inputs.max_server_memory_usage_to_ram_ratio }}</max_server_memory_usage_to_ram_ratio>
    <!-- 512 MB, as ClickHouse's advice for servers with less than 16 GB of memory. -->
    <mark_cache_size>536870912</mark_cache_size>

    <!-- BACKUP and RESTORE may read and write files only in this directory. -->
    <backups>
        <allowed_path>/var/lib/custom_clickhouse_backups/</allowed_path>
    </backups>

    <!-- ClickHouse's package logs at the trace level, which fills the disk. -->
    <logger>
        <level>warning</level>
    </logger>
    <!-- Keep 30 days of the query log, and none of the other system logs,
         which grow without end on a small server. -->
    <query_log replace="replace">
        <database>system</database>
        <table>query_log</table>
        <flush_interval_milliseconds>7500</flush_interval_milliseconds>
        <engine>ENGINE = MergeTree PARTITION BY event_date ORDER BY (event_time) TTL event_date + INTERVAL 30 DAY SETTINGS ttl_only_drop_parts = 1</engine>
    </query_log>
    <metric_log remove="remove"/>
    <asynchronous_metric_log remove="remove"/>
    <query_thread_log remove="remove"/>
    <text_log remove="remove"/>
    <trace_log remove="remove"/>
    <session_log remove="remove"/>
    <part_log remove="remove"/>
</clickhouse>
```

`roles/custom_clickhouse_server/files/clickhouse_users.xml`, which becomes
`/etc/clickhouse-server/users.d/custom_monkeymaxxing_users.xml`. The
password is only letters and digits, so it needs no XML escaping:

```xml
<!-- Managed by MMX from roles/custom_clickhouse_server/files/clickhouse_users.xml in the systems repository. -->
<clickhouse>
    <users>
        <!-- ClickHouse's administrator login has no password, so it may log in
             only from this server itself. -->
        <default>
            <networks replace="replace">
                <ip>127.0.0.1</ip>
                <ip>::1</ip>
            </networks>
        </default>
{{- if .inputs.app_user_name }}
        <!-- The app's login: only from the address blocks that the app runs
             in, and only on its own database. -->
        <{{ .inputs.app_user_name }}>
            <password>{{ .inputs.app_user_password }}</password>
            <networks>
{{- range .inputs.app_user_networks }}
                <ip>{{ . }}</ip>
{{- end }}
            </networks>
            <profile>default</profile>
            <quota>default</quota>
            <grants>
                <query>GRANT ALL ON `{{ .inputs.database }}`.*</query>
            </grants>
        </{{ .inputs.app_user_name }}>
{{- end }}
    </users>
</clickhouse>
```

Then the settings of the two jobs, and rclone's settings with the B2 key.

`roles/custom_clickhouse_server/files/backup_settings.env`, which becomes
`/etc/custom_clickhouse_backup/settings.env`:

```text
# Managed by MMX from roles/custom_clickhouse_server/files/backup_settings.env in the systems repository.
# Read by custom_clickhouse_backup_to_b2 and custom_clickhouse_restore_check.
DATABASE={{ .inputs.database }}
B2_BUCKET={{ .inputs.backups.b2_bucket }}
ROW_COUNT_TABLES="{{ .inputs.backups.restore_check_row_count_tables }}"
```

`roles/custom_clickhouse_server/files/backup_rclone.conf`, which becomes
`/etc/custom_clickhouse_backup/rclone.conf`:

```text
# Managed by MMX from roles/custom_clickhouse_server/files/backup_rclone.conf
# in the systems repository. MMX hides this file's content in its output.
# The locked B2 bucket of the ClickHouse backups, through B2's own API.
# hard_delete = false: rclone hides a file instead of deleting it, and the
# jobs only ever copy, so they never hide one either.
[clickhouse_backup]
type = b2
account = {{ .inputs.b2_key_id }}
key = {{ .inputs.b2_application_key }}
hard_delete = false
```

Then the two programs. `roles/custom_clickhouse_server/files/custom_clickhouse_backup_to_b2`:

```bash
#!/usr/bin/env bash
# Backs up the ClickHouse database to the locked B2 bucket. analytics001 runs
# it as the clickhouse account, every night, from the timer
# custom_clickhouse_backup (roles/custom_clickhouse_server), from the recipe
# custom_recipes/clickhouse-analytics-pool.md.
#
# 1. It counts the database's tables, and the rows of each table in
#    ROW_COUNT_TABLES, before the backup starts.
# 2. ClickHouse writes the whole database into one zip file, a full backup.
# 3. rclone uploads the zip, then the counts, into
#    clickhouse_backup:BUCKET/DATABASE/<start time>/. A folder with
#    row_counts.tsv therefore holds a whole backup.
# 4. It deletes the local files and writes the start time into
#    latest_passed_backup, which MMWatchdog reads.
# A failed run exits 1 and leaves a failed unit, which MMWatchdog reports.
set -euo pipefail
source /etc/custom_clickhouse_backup/settings.env

backups_dir=/var/lib/custom_clickhouse_backups
outgoing_dir=$backups_dir/outgoing
rclone_settings_file=/etc/custom_clickhouse_backup/rclone.conf
started_at=$(date -u +%Y%m%dT%H%M%SZ)
destination="clickhouse_backup:$B2_BUCKET/$DATABASE/$started_at"

query() { clickhouse-client --host 127.0.0.1 --receive_timeout 82800 --format TSV --query "$1" < /dev/null; }

# A failed run can leave files behind.
find "$outgoing_dir" -mindepth 1 -delete

{
    printf 'table_count\t%s\n' "$(query "SELECT count() FROM system.tables WHERE database = '$DATABASE'")"
    for table in $ROW_COUNT_TABLES; do
        printf 'rows\t%s\t%s\n' "$table" "$(query "SELECT count() FROM \`$DATABASE\`.\`$table\`")"
    done
} > "$outgoing_dir/row_counts.tsv"

printf 'backing up the database %s\n' "$DATABASE"
result=$(query "BACKUP DATABASE \`$DATABASE\` TO File('$outgoing_dir/backup.zip')")
if [[ $result != *BACKUP_CREATED* ]]; then
    printf 'ClickHouse did not report BACKUP_CREATED: %s\n' "$result" >&2
    exit 1
fi

printf 'uploading the backup to %s\n' "$destination"
rclone --config "$rclone_settings_file" copyto "$outgoing_dir/backup.zip" "$destination/backup.zip" \
    --stats 10m --stats-one-line --stats-log-level NOTICE
rclone --config "$rclone_settings_file" copyto "$outgoing_dir/row_counts.tsv" "$destination/row_counts.tsv"

find "$outgoing_dir" -mindepth 1 -delete
printf '%s\n' "$started_at" > "$backups_dir/latest_passed_backup.new"
mv -fT -- "$backups_dir/latest_passed_backup.new" "$backups_dir/latest_passed_backup"
printf 'the backup of %s that started at %s is in B2\n' "$DATABASE" "$started_at"
```

`roles/custom_clickhouse_server/files/custom_clickhouse_restore_check`:

```bash
#!/usr/bin/env bash
# Proves that a backup in the locked B2 bucket restores. analytics001 runs it
# as the clickhouse account, every week, from the timer
# custom_clickhouse_restore_check (roles/custom_clickhouse_server), from the
# recipe custom_recipes/clickhouse-analytics-pool.md.
#
# 1. It downloads the newest whole backup (a folder with row_counts.tsv), or
#    the one that --backup names.
# 2. ClickHouse restores it as DATABASE_restore_check, beside the live database.
# 3. The restore must have the counted number of tables, and each counted
#    table at least the counted rows.
# 4. It drops the restored database, unless --keep-the-restored-database is
#    given, and deletes the download. A check of the newest backup that
#    passes writes latest_passed_restore_check, which MMWatchdog reads.
#
# --list prints the whole backups in B2, oldest first, and changes nothing.
set -euo pipefail
source /etc/custom_clickhouse_backup/settings.env

backups_dir=/var/lib/custom_clickhouse_backups
restore_dir=$backups_dir/restore_check
rclone_settings_file=/etc/custom_clickhouse_backup/rclone.conf
source_folder="clickhouse_backup:$B2_BUCKET/$DATABASE"
restored_database="${DATABASE}_restore_check"

query() { clickhouse-client --host 127.0.0.1 --receive_timeout 82800 --format TSV --query "$1" < /dev/null; }
whole_backups() {
    rclone --config "$rclone_settings_file" lsf --recursive --files-only --include '/*/row_counts.tsv' "$source_folder" \
        | sed 's|/row_counts.tsv$||' | sort
}

backup_name=''
keep_the_restored_database=false
while (( $# > 0 )); do
    case $1 in
        --list) whole_backups; exit 0 ;;
        --backup) backup_name=${2:?--backup needs a backup name, such as 20261125T023000Z}; shift ;;
        --keep-the-restored-database) keep_the_restored_database=true ;;
        *) printf 'unknown argument: %s\n' "$1" >&2; exit 2 ;;
    esac
    shift
done
checks_the_newest_backup=false
if [[ -z $backup_name ]]; then
    backup_name=$(whole_backups | tail -n 1)
    checks_the_newest_backup=true
fi
if [[ -z $backup_name ]]; then
    printf 'B2 holds no whole backup in %s\n' "$source_folder" >&2
    exit 1
fi

find "$restore_dir" -mindepth 1 -delete
printf 'downloading the backup %s\n' "$backup_name"
rclone --config "$rclone_settings_file" copy "$source_folder/$backup_name" "$restore_dir" \
    --stats 10m --stats-one-line --stats-log-level NOTICE

query "DROP DATABASE IF EXISTS \`$restored_database\` SYNC" > /dev/null
result=$(query "RESTORE DATABASE \`$DATABASE\` AS \`$restored_database\` FROM File('$restore_dir/backup.zip')")
if [[ $result != *RESTORED* ]]; then
    printf 'ClickHouse did not report RESTORED: %s\n' "$result" >&2
    exit 1
fi

failed=''
while IFS=$'\t' read -r kind first second; do
    case $kind in
        table_count)
            restored=$(query "SELECT count() FROM system.tables WHERE database = '$restored_database'")
            printf '%s tables restored, %s counted before the backup\n' "$restored" "$first"
            (( restored == first )) || failed+="the restore has $restored tables, not $first. "
            ;;
        rows)
            restored=$(query "SELECT count() FROM \`$restored_database\`.\`$first\`")
            printf '%s: %s rows restored, %s counted before the backup\n' "$first" "$restored" "$second"
            (( restored >= second )) || failed+="$first has $restored rows, fewer than $second. "
            ;;
    esac
done < "$restore_dir/row_counts.tsv"

if ! $keep_the_restored_database; then
    query "DROP DATABASE \`$restored_database\` SYNC" > /dev/null
fi
find "$restore_dir" -mindepth 1 -delete
if [[ -n $failed ]]; then
    printf 'the restore check of %s failed: %s\n' "$backup_name" "$failed" >&2
    exit 1
fi
if $checks_the_newest_backup; then
    date -u +%Y-%m-%dT%H:%M:%SZ > "$backups_dir/latest_passed_restore_check.new"
    mv -fT -- "$backups_dir/latest_passed_restore_check.new" "$backups_dir/latest_passed_restore_check"
fi
printf 'the backup %s restores, with every count as expected\n' "$backup_name"
```

Then `roles/custom_clickhouse_server/main.yml`:

```yaml
# roles/custom_clickhouse_server/main.yml
# ClickHouse on the analytics servers, from the clickhouse-analytics-pool
# recipe, with nightly backups to a locked B2 bucket and a weekly restore
# check. ClickHouse comes from ClickHouse's signed apt repository, pinned to
# one exact version (custom.clickhouse_analytics.version). rclone comes from
# the Stack's own pin, stack_software.rclone.
#
# ClickHouse listens only on 127.0.0.1 and on the server's WireGuard
# address, never on 0.0.0.0. The apps reach it at private_ip:8123 over
# WireGuard (the firewall line comes from connections_between_server_pools).
inputs:
  private_ip:                               # vars.private_ip
    type: string
    required: true
  version:                                  # custom.clickhouse_analytics.version
    type: string
    required: true
  database:                                 # custom.clickhouse_analytics.database
    type: string
    required: true
  max_server_memory_usage_to_ram_ratio:     # custom.clickhouse_analytics.max_server_memory_usage_to_ram_ratio
    type: string
    required: true
  backups:                                  # custom.clickhouse_analytics.backups
    type: mapping
    required: true
  rclone_release:                           # stack_software.rclone: version, download_url, and sha256
    type: mapping
    required: true
  app_user_name:                            # the app's ClickHouse login; "" for no app login
    type: string
    default: ""
  app_user_networks:                        # the address blocks the app's login may come from
    type: list
    default: []
  app_user_password:                        # the vault key <app>_CLICKHOUSE_PASSWORD
    type: string
    default: ""
    secret: true
  b2_key_id:                                # the vault key <app>_CLICKHOUSE_BACKUP_B2_KEY_ID
    type: string
    required: true
    secret: true
  b2_application_key:                       # the vault key <app>_CLICKHOUSE_BACKUP_B2_APPLICATION_KEY
    type: string
    required: true
    secret: true

node_tasks:
  # ClickHouse's repository key, checked by its SHA-256 before apt trusts it.
  - id: add_the_clickhouse_apt_repository
    apt_repository:
      name: clickhouse
      uris: [https://packages.clickhouse.com/deb]
      suites: [stable]
      components: [main]
      signing_key_url: https://packages.clickhouse.com/rpm/lts/repodata/repomd.xml.key
      signing_key_sha256: "74c1dfd89393b27c5739ee579a5af661ebe628cef9c33222c6fb29d0b8d42ad0"
  - id: install_clickhouse
    apt_package:
      packages:
        - {name: clickhouse-common-static, version: "{{ .inputs.version }}"}
        - {name: clickhouse-server, version: "{{ .inputs.version }}"}
        - {name: clickhouse-client, version: "{{ .inputs.version }}"}

  # rclone, at the Stack's pinned release, as roles/uploads_backup installs it.
  - id: create_the_rclone_program_directory
    directory:
      path: /usr/local/lib/rclone
      owner: root
      group: root
      permissions_mode: "0755"
  - id: create_the_rclone_releases_directory
    directory:
      path: /usr/local/lib/rclone/releases
      owner: root
      group: root
      permissions_mode: "0755"
  - id: unpack_the_rclone_release
    unpack_archive:
      url: "{{ .inputs.rclone_release.download_url }}"
      sha256: "{{ .inputs.rclone_release.sha256 }}"
      path: "/usr/local/lib/rclone/releases/{{ .inputs.rclone_release.version }}"
      unpack_without_wrapping_folder: true
  - id: use_the_rclone_release_program
    symlink:
      path: /usr/local/bin/rclone
      target: "/usr/local/lib/rclone/releases/{{ .inputs.rclone_release.version }}/rclone"
  - id: remove_earlier_rclone_releases
    directory:
      path: /usr/local/lib/rclone/releases
      delete_everything_inside_except: ["{{ .inputs.rclone_release.version }}"]

  # The backups' working directory. ClickHouse writes and reads the zip files
  # here, so the clickhouse account owns it.
  - id: create_the_backups_directory
    directory:
      path: /var/lib/custom_clickhouse_backups
      owner: clickhouse
      group: clickhouse
      permissions_mode: "0750"
  - id: create_the_outgoing_directory
    directory:
      path: /var/lib/custom_clickhouse_backups/outgoing
      owner: clickhouse
      group: clickhouse
      permissions_mode: "0750"
  - id: create_the_restore_check_directory
    directory:
      path: /var/lib/custom_clickhouse_backups/restore_check
      owner: clickhouse
      group: clickhouse
      permissions_mode: "0750"
  - id: install_the_backup_program
    file:
      path: /usr/local/sbin/custom_clickhouse_backup_to_b2
      source: files/custom_clickhouse_backup_to_b2
      owner: root
      group: root
      permissions_mode: "0755"
  - id: install_the_restore_check_program
    file:
      path: /usr/local/sbin/custom_clickhouse_restore_check
      source: files/custom_clickhouse_restore_check
      owner: root
      group: root
      permissions_mode: "0755"
  - id: create_the_backup_settings_directory
    directory:
      path: /etc/custom_clickhouse_backup
      owner: root
      group: clickhouse
      permissions_mode: "0750"
  - id: write_the_backup_settings
    file:
      path: /etc/custom_clickhouse_backup/settings.env
      template: files/backup_settings.env
      owner: root
      group: clickhouse
      permissions_mode: "0640"
  - id: back_up_every_night
    systemd_scheduled_job:
      name: custom_clickhouse_backup
      systemd_calendar_schedule: "*-*-* {{ .inputs.backups.backup_starts_at }}:00 UTC"
      run_missed_job_after_downtime: true
      # A hung run never holds back the next night's backup.
      stop_a_run_after: 23h
      run_as_user_account: clickhouse
      run_from_directory: /var/lib/custom_clickhouse_backups
      script: exec /usr/local/sbin/custom_clickhouse_backup_to_b2
  - id: check_a_restore_every_week
    systemd_scheduled_job:
      name: custom_clickhouse_restore_check
      systemd_calendar_schedule: "{{ .inputs.backups.restore_check_day }} *-*-* {{ .inputs.backups.restore_check_starts_at }}:00 UTC"
      run_missed_job_after_downtime: true
      stop_a_run_after: 23h
      run_as_user_account: clickhouse
      run_from_directory: /var/lib/custom_clickhouse_backups
      script: exec /usr/local/sbin/custom_clickhouse_restore_check

  # The node tasks from here on read secrets, so MMX hides their output.
  - id: write_the_rclone_settings_of_the_backups
    file:
      path: /etc/custom_clickhouse_backup/rclone.conf
      template: files/backup_rclone.conf
      owner: clickhouse
      group: clickhouse
      permissions_mode: "0600"

  - task_block:
      id: clickhouse
      changes:
        - id: write_the_clickhouse_settings
          file:
            path: /etc/clickhouse-server/config.d/custom_monkeymaxxing.xml
            template: files/clickhouse_settings.xml
            owner: root
            group: clickhouse
            permissions_mode: "0640"
        - id: write_the_clickhouse_logins
          file:
            path: /etc/clickhouse-server/users.d/custom_monkeymaxxing_users.xml
            template: files/clickhouse_users.xml
            # The file holds the app's password: root writes it, ClickHouse reads it.
            owner: root
            group: clickhouse
            permissions_mode: "0640"
        - id: settings_of_the_clickhouse_unit
          systemd_unit:
            name: clickhouse-server.service
            drop_in: 10-monkeymaxxing-recipes.conf
            content: |
              # Managed by MMX from roles/custom_clickhouse_server/main.yml in the systems repository.
              [Unit]
              # ClickHouse listens on this server's WireGuard address, which wg0 holds.
              After=wg-quick@wg0.service
              Wants=wg-quick@wg0.service
      activate:
        - id: run_clickhouse
          systemd_service:
            name: clickhouse-server
            state: running
            start_at_boot: true
            refresh: restart
      verify:
        - id: wait_until_clickhouse_answers_on_the_wireguard_address
          wait_for:
            url_responds: "http://{{ .inputs.private_ip }}:8123/ping"
            response_body_contains: Ok.
            wait_at_most: 120s

  - id: create_the_database
    shell:
      script: clickhouse-client --host 127.0.0.1 --query "CREATE DATABASE IF NOT EXISTS \`$DATABASE\`" < /dev/null
      dryrun: printf 'would create the ClickHouse database %s, unless it exists\n' "$DATABASE"
      skip_if_this_command_succeeds: test "$(clickhouse-client --host 127.0.0.1 --query "EXISTS DATABASE \`$DATABASE\`" < /dev/null)" = 1
      env:
        DATABASE: "{{ .inputs.database }}"
      output_holds_no_secret: true
```

### 6. The fleet stage, in `playbooks/every_server.yml`

Put the stage between the `# --- Custom extensions (start) ---` and
`# --- Custom extensions (end) ---` lines, which sit before the stage
`mmwatchdog_joins_the_fleet_hub_after_the_roles`. Keep the boundary
comments intact. Add `{{ .vars.private_ip_ranges.jobs_servers }}` to
`app_user_networks` when you added the jobs servers' connection in step 1.

```yaml
# playbooks/every_server.yml, between the Custom extensions lines
  - id: custom_clickhouse_analytics_server
    nodes: analytics_servers
    skip_when_no_nodes_are_selected: true     # a system with no analytics server yet
    max_nodes_at_once: 1
    on_node_failure: stop_fleet_stage
    node_tasks:
      - role: custom_clickhouse_server
        inputs:
          private_ip: "{{ .vars.private_ip }}"
          version: "{{ .vars.custom.clickhouse_analytics.version }}"
          database: "{{ .vars.custom.clickhouse_analytics.database }}"
          max_server_memory_usage_to_ram_ratio: "{{ .vars.custom.clickhouse_analytics.max_server_memory_usage_to_ram_ratio }}"
          backups: "{{ .vars.custom.clickhouse_analytics.backups }}"
          rclone_release: "{{ .vars.stack_software.rclone }}"
          app_user_name: shop
          app_user_networks: ["{{ .vars.private_ip_ranges.app_servers }}"]
          app_user_password: "{{ .secrets.shop_CLICKHOUSE_PASSWORD }}"
          b2_key_id: "{{ .secrets.shop_CLICKHOUSE_BACKUP_B2_KEY_ID }}"
          b2_application_key: "{{ .secrets.shop_CLICKHOUSE_BACKUP_B2_APPLICATION_KEY }}"
```

### 7. The checks and the software inventory

Create `mmwatchdog_checks/custom_clickhouse.yml`:

```yaml
# mmwatchdog_checks/custom_clickhouse.yml
# Managed by MMX from mmwatchdog_checks/custom_clickhouse.yml in the systems repository.
# ClickHouse on the analytics servers, from the clickhouse-analytics-pool recipe.
# Reason for warn everywhere: the apps keep working without reports, and a
# late backup loses data only if analytics001 is also lost. To be woken for a
# check, set that check's alert_severity to sos.
check_groups:
  # Group names use underscores only, so triage's mmwatchdog check-now can run them.
  custom_clickhouse_analytics:
    check_every: 1m
    time_limit_per_run: 10s
    # 3 minutes ignores a restart in progress, such as an upgrade.
    alert_after_failing_for: 3m
    recovered_after_healthy_for: 1m
    checks:
      clickhouse_server_runs:
        systemd_unit_state:
          systemd_unit: clickhouse-server.service
          fail_when: the_unit_is_not_active
        alert_severity: warn
      # /ping needs no login. Reason for 127.0.0.1: ClickHouse listens there
      # too, so the check needs no firewall rule.
      clickhouse_answers_ping:
        http:
          url: http://127.0.0.1:8123/ping
          expected_http_status_codes: [200]
          response_body_contains: Ok.
        alert_severity: warn

  # The jobs write these files only after a pass. A failed run also leaves a
  # failed unit, which every_server.yml's every_systemd_unit check reports.
  # What to do: journalctl -u custom_clickhouse_backup (or
  # custom_clickhouse_restore_check) on analytics001 says why.
  custom_clickhouse_analytics_backups:
    check_every: 10m
    time_limit_per_run: 10s
    # Reason for 2 hours: time for the first backup and restore check after
    # the server joins (step 8).
    alert_after_failing_for: 2h
    recovered_after_healthy_for: 0s
    checks:
      # Reason for 26 hours: one night's backup plus 2 hours for a slow upload.
      a_backup_passed_in_the_last_26_hours:
        file:
          path: /var/lib/custom_clickhouse_backups/latest_passed_backup
        fail_when_measurement_above:
          file_age_hours: 26
        alert_severity: warn
      # Reason for 8 days: one week's check plus a day.
      a_restore_check_passed_in_the_last_8_days:
        file:
          path: /var/lib/custom_clickhouse_backups/latest_passed_restore_check
        fail_when_measurement_above:
          file_age_days: 8
        alert_severity: warn

  # Each reading covers the 5 minutes since the previous reading. A warning
  # goes out after 15 minutes past a limit.
  custom_clickhouse_analytics_capacity:
    check_every: 5m
    time_limit_per_run: 10s
    alert_after_failing_for: 15m
    recovered_after_healthy_for: 5m
    checks:
      # Reason for 70%: the same limit as the jobs servers. A long report or
      # the restore check can pass it for a while; a steady reading above it
      # means a bigger server.
      cpu_is_below_70_percent:
        node_resource: cpu
        fail_when_measurement_above:
          cpu_used_percent: 70
        alert_severity: warn
      # Reason for 75%: above it, lower max_server_memory_usage_to_ram_ratio,
      # or move to a server with more memory.
      memory_is_below_75_percent:
        node_resource: memory
        fail_when_measurement_above:
          memory_used_percent: 75
        alert_severity: warn
```

Disk space is already checked on every server by `every_server.yml`, which
`mmwatchdog_check_files` lists first.

In `software_outside_the_distribution.yml`, under
`software_outside_the_distribution:`, add ClickHouse, and add
`analytics_servers` to the `installed_on_server_groups` list of the existing
`rclone` entry:

```yaml
# software_outside_the_distribution.yml, under software_outside_the_distribution
  clickhouse:
    # From the clickhouse-analytics-pool recipe. Pinned to an exact version
    # under custom.clickhouse_analytics.version in mmx_project_settings.yml,
    # so it does not update itself with the security updates.
    installed_on_server_groups: [analytics_servers]
    installed_from: vendor_apt_repository
    installed_version_command: clickhouse-server --version
    releases_page: https://github.com/ClickHouse/ClickHouse/releases
    security_advisories_page: https://github.com/ClickHouse/ClickHouse/security/advisories
```

### 8. Add the server, then apply

1. Run `mmx validate`, commit, and push.
   **Check:** `mmx validate` passes.
2. Add `analytics001` with `operating_procedures/add_a_server.md`: name
   `analytics001`, group `analytics_servers`, `private_ip: 10.20.7.1`, and
   the `server_type` and `location` that the provider script's receipt
   records. Ask the person first, with the monthly price.
   **Check:** the checks of `add_a_server.md`. The run applies
   `custom_clickhouse_analytics_server` and joins MMWatchdog to the fleet hub.
3. Preview and run `every_server`, as the Stack's "Making a change" says:
   push, `dryrun`, then run.
   **Check:** the dryrun proposes only `analytics001`'s changes, the
   changes to the firewall and WireGuard of the app servers (and the jobs
   servers), and the new `CLICKHOUSE_` settings in the app's settings and
   secrets files, which restart the app containers.
4. Run the first backup and the first restore check at once, so the backup
   checks pass from the first day. Each command waits until its job ends:

   ```sh
   ./server_management_scripts/run_mmx_on_util01 run-command --nodes analytics001 -- systemctl start custom_clickhouse_backup.service
   ./server_management_scripts/run_mmx_on_util01 run-command --nodes analytics001 -- systemctl start custom_clickhouse_restore_check.service
   ```

   **Check:** both commands exit 0. The empty database backs up and
   restores in seconds.
5. Let the app use ClickHouse. The app creates its tables with its own
   migrations, through `CLICKHOUSE_URL`, `CLICKHOUSE_DATABASE`,
   `CLICKHOUSE_USER`, and `CLICKHOUSE_PASSWORD`. ClickHouse wants inserts in
   batches: send events in batches of a thousand or more, or add the
   setting `async_insert=1` to each insert, so ClickHouse batches them. The
   app must keep working when ClickHouse is down, for example by keeping
   events in its Postgres job queue and retrying.
   **Check:** the app's events arrive (the verification below, step 6).

### 9. The records

Copy this recipe to `custom_recipes/clickhouse-analytics-pool.md` in your
systems repository, with `source_url`, `source_commit` (the commit you
read), and `applied_on` (the UTC date of the applying commit) at the top,
as the Stack's "Using a recipe" says. Then add the entry to
`custom_extensions:` in `monkeymaxxing_stack_checklist.yml`:

```yaml
# monkeymaxxing_stack_checklist.yml, in custom_extensions
  - id: clickhouse-analytics-pool
    title: Add a ClickHouse analytics server
    recipe: services/clickhouse-analytics-pool.md
    source_url: https://github.com/monkeymaxxing/monkeymaxxing-recipes/blob/<SHA>/services/clickhouse-analytics-pool.md
    source_commit: "<SHA>"
    applied_on: "2026-11-25"
    state: done
    verification: "ClickHouse listens only on 127.0.0.1 and 10.20.7.1; the first backup is in the locked bucket; the restore check restored it with every count as expected."
```

Replace `<SHA>` with the full commit you read, the date with the UTC date
of the applying commit, and the `verification` text with what you
measured. Also add one line about the pool, its bucket, and how to restore
it, under `## Custom extensions` in your systems repository's `AGENTS.md`,
and `analytics001` to the README's list of servers.

## Verification check

Run these on the laptop, after the apply steps. They only read, except
step 5, which runs one backup and one restore check. The laptop reaches only
the systems desk, so each command goes through `ssh desk01-agent`, in the
desk's checkout of your systems repository. None of these commands shows a
password or a key.

**1. The firewall and WireGuard on `analytics001`:**

```sh
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.7.1 "ufw status verbose; ufw show added; wg show wg0 allowed-ips"'
```

Expect the default `deny (incoming)`. Port `8123/tcp` is allowed from the
app servers' addresses only, such as `10.20.1.1` (and the jobs servers', if
you added the second line). No rule opens a port to `Anywhere`.
`wg show wg0 allowed-ips` lists the app servers (and jobs servers),
`util01`, and the systems desks, and no other peer.

**2. ClickHouse listens only where it should, at the pinned version:**

```sh
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.7.1 "ss -tlnp | grep clickhouse; clickhouse-server --version"'
```

Expect lines for ports `8123` and `9000` on `127.0.0.1` and on `10.20.7.1`
only. The output has no `0.0.0.0`, no `*:`, no `[::]`, no public address,
and no port `9004`, `9005`, or `9009`. The version is the one in
`custom.clickhouse_analytics.version`.

**3. The app server reaches ClickHouse, and ClickHouse refuses a request
with no login.** The lines between the two `EOF` lines run on the app
server. The quotes in `<<'EOF'` stop the laptop and the desk from changing
them:

```sh
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.1.1 bash -s' <<'EOF'
curl -sS --max-time 5 http://10.20.7.1:8123/ping
curl -sS --max-time 5 'http://10.20.7.1:8123/?query=SELECT%201'
EOF
```

Expect `Ok.` from `/ping`, then an answer that holds
`Authentication failed`: a request with no login is the `default` login,
which may log in only from `analytics001` itself. Run the same lines with
`root@10.20.2.1` (`db01`, a server outside the app pool) in place of
`root@10.20.1.1`. There both requests must fail, by timing out or with
`No route to host`.

**4. MMWatchdog sees ClickHouse healthy:**

```sh
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.7.1 "mmwatchdog check-now custom_clickhouse_analytics --count-as-scheduled-run --json"'
```

Expect `clickhouse_server_runs` and `clickhouse_answers_ping` healthy. Run
the same command for `custom_clickhouse_analytics_capacity` and expect
healthy.

**5. A backup and a restore check pass, and MMWatchdog sees them:**

```sh
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.7.1 "systemctl start custom_clickhouse_backup.service && systemctl start custom_clickhouse_restore_check.service && journalctl -u custom_clickhouse_restore_check -n 20 --no-pager && mmwatchdog check-now custom_clickhouse_analytics_backups --count-as-scheduled-run --json"'
```

Expect the journal to show one line per counted table, such as
`events: 120334 rows restored, 120334 counted before the backup`, and then
`the backup 20261125T143000Z restores, with every count as expected`. Both
checks, `a_backup_passed_in_the_last_26_hours` and
`a_restore_check_passed_in_the_last_8_days`, are healthy.

**6. The backup is locked.** The person opens the bucket on Backblaze's
website, under "Browse Files", and opens the newest `backup.zip`. Its
details show a retention mode of compliance, with a date 14 days after the
upload. The coding agent cannot check this itself, because it never holds a
Backblaze key.

**7. The app's events arrive.** Use the app for a few minutes, then count
the events:

```sh
./server_management_scripts/run_mmx_on_util01 run-command --nodes analytics001 -- clickhouse-client --host 127.0.0.1 --query "SELECT count() FROM analytics.events"
```

Expect a number above 0. Record what you measured in the `verification`
field of the checklist entry.

## Clean removal

Take everything out in this order, so no app points at a ClickHouse that is
gone. Each step is a commit, pushed and applied as the Stack's "Making a
change" says.

1. **Keep the data, if the team wants it.** Removing the server deletes
   every event. The locked backups stay in B2 only until the lifecycle rule
   deletes them, 22 days after each upload. To keep the events longer, run
   one last backup (verification step 5) and download its folder from B2 to
   wherever the team keeps records.
2. **Stop the apps from using it.** Remove the app's use of ClickHouse and
   deploy. Remove `CLICKHOUSE_URL`, `CLICKHOUSE_DATABASE`, and
   `CLICKHOUSE_USER` from `apps.shop.env` (and the empty line from
   `apps.shop.staging_env`), and the three `CLICKHOUSE_` entries from
   `apps.shop.secrets_from_vault`. Remove the nine `shop_CLICKHOUSE_` lines
   from the `app_secrets:` lists of the `jobs_server`, `app_server`, and
   `app_server_on_staging01` stages, and the note about them from
   `AGENTS.md`. Run `every_server`.
   **Check:** the app works, and `/etc/shop/shop.env` has no
   `CLICKHOUSE_PASSWORD`.
3. **Remove `analytics001`** with `operating_procedures/remove_a_server.md`
   (`server_name: analytics001`), which takes the server out of the
   inventory and out of the peers and firewall rules, and then destroys it
   at the provider. The person agrees to the destroy.
4. **In one commit, remove the rest:**
   - the fleet stage `custom_clickhouse_analytics_server` from
     `playbooks/every_server.yml` (keep the boundary comments);
   - `roles/custom_clickhouse_server/`;
   - `mmwatchdog_checks/custom_clickhouse.yml`;
   - from `inventories/servers.yml`: the `analytics_servers` group, the
     `is_analytics_server` flag, the `analytics_servers` line in
     `private_ip_ranges`, and the `connections_between_server_pools` lines
     that name `analytics_servers` (the run refuses a line for a pool that
     no longer exists);
   - `custom.clickhouse_analytics` from `mmx_project_settings.yml` (leave
     `custom: {}` when nothing else is there);
   - the `clickhouse` entry from `software_outside_the_distribution.yml`,
     and `analytics_servers` from the `rclone` entry's
     `installed_on_server_groups`;
   - the `custom_extensions:` entry in `monkeymaxxing_stack_checklist.yml`,
     `custom_recipes/clickhouse-analytics-pool.md`, and the pool's row and
     note in `AGENTS.md` and the README.
5. **Run `every_server`.**
   **Check:** `mmx validate` passes, and the dryrun of `every_server`
   proposes no change. `ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.1.1 "ufw show added; wg show wg0 allowed-ips"'`
   shows no `10.20.7.` address.
6. **The person cleans up Backblaze.** Delete the application key
   `analytics001-clickhouse-backups` on the Application Keys page at once.
   The bucket cannot be deleted while it holds locked files, so the person
   deletes it after the lifecycle rule has deleted the last backup, 22 days
   after the last upload. Until then it costs only its storage.
7. **Leave the vault keys.** `mmx secrets` has no command that deletes a
   key, and the coding agent never opens the vault. Step 2 took the three
   names out of `secrets_from_vault`, so nothing reads or asks for them.
   They stay in `secrets_vault.age`, and the B2 key they hold no longer
   works after step 6. This is the one thing removal leaves behind.
