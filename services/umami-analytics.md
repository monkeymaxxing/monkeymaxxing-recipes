---
id: umami-analytics
title: Add Umami web analytics
category: services
applies_to: [multi-server, one-server]
summary: Runs Umami, cookieless web analytics, in a locked-down container behind your Cloudflare Tunnel, with its data in your existing Postgres and its backups, and with MMWatchdog checks.
author: monkeymaxxing
vetted_on: 2026-12-07
vetted_against:
  multi-server: v0.1.0
  one-server: v0.1.0
vetted_method: review-only
---

# Add Umami web analytics

This recipe runs [Umami](https://umami.is/), an open-source web analytics tool,
on its own host name (such as `analytics.example.com`). Your site loads Umami's
small script to count page views and visitors without cookies, and Umami stores
its data in a new `umami` database on your existing Postgres server so core
backups cover it automatically.

## When to use this (and when you don't need it)

Use this recipe when you want to see which pages people read, where they come
from, and how many visitors you get - while keeping that data on your own
servers instead of a third party's. Because Umami sets no cookies and doesn't
store IP addresses, you often won't need a cookie banner (check with your own
legal adviser for your country).

You may not need it:

- **Cloudflare Web Analytics** is free, needs no server, and turns on with one
  switch in Cloudflare's dashboard for any proxied host name. It reports page
  views, referrers, and countries - choose it if that's all you need, since it
  costs nothing to run or update.
- **Your app's own logs and metrics** already count requests per route.
- **Umami Cloud**, hosted by Umami's makers, has a free tier if you want
  Umami's reports without running it yourself.

Choose this recipe when you want Umami's reports (events, funnels, goals, and
multiple sites in one dashboard) stored in your own database.

## What it adds and what it costs

| Part | What it is |
| --- | --- |
| A container | `custom-umami.container`, a Podman Quadlet file run by systemd as `custom-umami.service` on `127.0.0.1:3000` |
| Software | Umami's official image, `ghcr.io/umami-software/umami:3.5.0`, pinned by SHA-256 digest, plus the `podman` package the core installs anyway |
| A database | The role `umami` and database `umami` on your existing Postgres, with one login rule in `/etc/postgresql/pg_hba_custom_umami.conf` |
| Two vault secrets | The database password and Umami's `APP_SECRET`, both randomly generated (step 2 names them for each setup) |
| Two roles | `roles/custom_umami_database/main.yml` and `roles/custom_umami/` (`main.yml` and `files/umami.env`) |
| Fleet stages | On the 1-server setup, one stage (`custom_umami`). On the multi-server setup, two (`custom_umami_database` on database servers and `custom_umami` where the tunnel connector runs), both inside `# --- Custom extensions ---`. |
| One setting | `custom.umami` in `mmx_project_settings.yml` |
| An MMWatchdog check file | `mmwatchdog_checks/custom_umami.yml`, with the check group `custom_umami` |
| Edits to core files | One route in `cloudflared_config.yml`, one restore-drill query in the app's settings, and (on the multi-server setup only) `secrets_from_vault` plus `app_secrets` lines (step 2) |
| Cloudflare | One proxied DNS record and, as recommended below, a Cloudflare Access application protecting the dashboard |

**Cost:** $0 a month in new servers. Umami uses about 200 to 400 MB of memory
on each server where it runs (measure it with
`systemctl status custom-umami.service`). Each page view adds one small row in
Postgres, so a million page views a month adds a few hundred megabytes a year
to the database and its backups. Cloudflare Access is free for up to 50 users.

**Ongoing work:**

- **Updates are yours.** Because the image is pinned by digest, Umami security
  fixes don't arrive automatically. Watch Umami's GitHub releases; to update,
  put the new tag and digest in `custom.umami.image` and run the `custom_umami`
  stage. Umami runs Prisma schema migrations at startup, so read the release
  notes first and update during a quiet hour.
- **The tunnel restarts once** when you add the route, as with any edit to
  `cloudflared_config.yml`. With a single tunnel connector (such as on the
  1-server setup), requests drop for a few seconds.
- **Data grows until you trim it.** Umami keeps every event indefinitely; prune
  old data in Umami's website settings when you no longer need it.

## Data, security, and backups

**Stateful, and covered by core backups.** Umami keeps all its state in the
`umami` database on your existing Postgres server, while the container itself
is stateless. That means your core continuous pgBackRest backups (with locked
retention) and weekly restore drill cover Umami with no extra backup job.
Because pgBackRest backs up the entire Postgres cluster, a restore brings
`umami` back alongside your app's data at the exact same point in time.

**Proving the restore.** Step 7 adds one query to your app's
`restore_drill_check_queries`:

```sql
select exists (select 1 from pg_database where datname = 'umami')
```

The weekly restore drill fails if a restored backup is missing the `umami`
database. The query runs inside your app's database and reads the cluster-wide
database catalog, which any database can see; because pgBackRest restores the
cluster byte for byte, the tables inside `umami` come back with it.

**No open port.** Umami listens on `127.0.0.1:3000` only. Because Umami's
default startup script (`scripts/start-docker.sh`) forces `HOSTNAME=0.0.0.0`,
the Quadlet overrides `Exec=` to run the same database check and tracker update
before launching `node server.js` with `HOSTNAME=127.0.0.1`. Your existing
Cloudflare Tunnel connector routes `analytics.example.com` straight to
`127.0.0.1:3000`, and this recipe adds no firewall rules or WireGuard peers:

- On the 1-server setup, Umami connects to Postgres over `server01`'s WireGuard
  address, just like your app.
- On the multi-server setup, Umami runs on the app servers and reaches Postgres
  over the WireGuard link and port 5432 firewall rule your apps already use.

**One login rule in Postgres.** `/etc/postgresql/pg_hba_custom_umami.conf`
allows the `umami` role to connect only to the `umami` database, with its
password, and only from where Umami runs (`server01`'s address or the app
servers' address range). The core `pg_hba.conf` loads it via `include_if_exists`,
just like your apps' own rules.

**A locked-down container.** Umami runs with the same confinement as your app
containers: a read-only file system with memory-backed `/tmp` and `.next/cache`,
`UserNS=auto` (so root inside isn't root on the host, and the image already
runs as `nextjs`), all Linux capabilities dropped, `NoNewPrivileges=true`, and
the core AppArmor profile for app containers. `DISABLE_TELEMETRY=1` and
`DISABLE_UPDATES=1` stop Umami from phoning home or checking for new releases.

> [!CAUTION]
> **Umami starts with the account `admin` and the password `umami`.**
> Anyone who can reach the dashboard can sign in with them. Step 9 puts the
> dashboard behind Cloudflare Access before the address goes public, and step
> 11 changes the password at first sign-in. Do not skip either step.

**Secrets.** Two random values live in the vault and never touch Git:

- The database password for the `umami` role.
- `APP_SECRET`, which Umami uses to sign login tokens.

Both are written to `/etc/custom_umami/umami.env` (mode `0600`, owner `root`),
which Podman passes to the container. On the Stack, they also appear in your
app's own secrets file (such as `/etc/shop/shop.env`), because the Stack only
delivers vault keys to app servers via an app's `secrets_from_vault` (step 2).

**MMWatchdog checks added** in check group `custom_umami` (underscores only so
the triage agent can invoke it):

1. `umami_container_runs`: `custom-umami.service` is active.
2. `umami_answers_on_loopback`: `http://127.0.0.1:3000/api/heartbeat` returns
   HTTP 200.
3. `umami_public_address_answers`: `https://analytics.example.com/api/heartbeat`
   returns HTTP 200 through Cloudflare (fails if the tunnel route, DNS record,
   or Access bypass for the heartbeat is missing).
4. `umami_reaches_its_database`: watches Umami's logs for new lines saying it
   can't reach or write to Postgres - on the Stack, that's the signal that a
   database failover happened (see the note in step 6).

All four send a `warn` alert because your site keeps working without analytics.
Change `alert_severity` to `sos` if you want to be woken up.

## Apply steps

> [!WARNING]
> **This recipe adds vault keys** and, on the multi-server setup, adds entries to your app's
> `secrets_from_vault` and `app_secrets` outside the custom extensions block.
> It also edits `cloudflared_config.yml` and creates a public DNS address. Your
> coding agent tells you all of this and waits for your yes before starting.
> This recipe never touches `sudoers`, `ssh/`, firewall rules, or any file
> watched by the Stack's key server update (`ssh key01-update`).

**Values your coding agent adapts:** the host name (`analytics.example.com`, on
a domain already managed by Cloudflare), your app's name (`shop`), and
`listen_port` if another service already uses port 3000 (`ss -tlnp | grep ':3000'`
prints nothing when it's free).

**Where it runs on the Stack.** Umami runs wherever the tunnel connector runs:
on every app server, rolled out one server at a time. Each app server's
`cloudflared` forwards `analytics.example.com` to its own `127.0.0.1:3000`, so
each app server runs an Umami container sharing the single `umami` database.
Rolling out one server at a time - combined with Prisma's Postgres migration
lock - ensures two starts never migrate tables concurrently.

**App-server tunnel setups only.** Load-balancer servers don't have a firewall
rule to reach Postgres, so Umami can't run on them out of the box. Before
adding load-balancer servers, either remove this recipe or extend it with a
`connections_between_server_pools` rule from `load_balancer_servers` to
`database_servers` on port 5432 plus a second `pg_hba` login rule for their
subnet (a firewall change, so your coding agent asks you first). Otherwise, the
load-balancer servers' `cloudflared` would forward analytics requests to an
empty port.

### 1. The settings, in `mmx_project_settings.yml`

Replace `custom: {}` with the block below. If `custom:` already holds other
keys, add only `umami:` beneath it.

```yaml
# mmx_project_settings.yml, between the Custom extensions lines
  custom:
    umami:
      # Umami's official image, pinned by tag and by digest. Podman pulls by
      # the digest, so the image cannot change under the same tag. To update,
      # replace both with the new release's tag and digest.
      image: ghcr.io/umami-software/umami:3.5.0@sha256:27775432b252a187bd1e39c2e4e5e686ca71742f5fa08943ee2d18a1850ffc59
      host_name: analytics.example.com
      # Umami's port on 127.0.0.1. Reason for 3000: Umami's own default.
      listen_port: 3000
```

### 2. The secrets

**On the 1-server setup,** your coding agent generates both random values
directly inside MMX without printing either:

```sh
set-up-single-server secrets generate --repo-dir . --key umami_database_password --length 48
set-up-single-server secrets generate --repo-dir . --key umami_APP_SECRET --length 64
```

**Check:** `set-up-single-server secrets list --repo-dir .` lists both keys.

**On the multi-server setup,** `ssh key01-secrets` only generates keys declared under an
app's `secrets_from_vault`, so list `UMAMI_DATABASE_PASSWORD` and
`UMAMI_APP_SECRET` under your app (creating vault keys
`shop_UMAMI_DATABASE_PASSWORD` and `shop_UMAMI_APP_SECRET`). The trade-off:
your app's own containers also receive both env vars and ignore them.

```yaml
# mmx_project_settings.yml, in apps.shop.secrets_from_vault
        UMAMI_DATABASE_PASSWORD:
          where_the_value_comes_from: generated_by_the_setup
        UMAMI_APP_SECRET:
          where_the_value_comes_from: generated_by_the_setup
```

Because the Stack refuses to run if a key in `secrets_from_vault` is missing
from `app_secrets:`, add two lines to each of the three `app_secrets:` blocks
in `playbooks/every_server.yml` (`jobs_server`, `app_server`, and
`app_server_on_staging01`) alongside the app's other secrets:

```yaml
# playbooks/every_server.yml, in the app_secrets of jobs_server and app_server
            shop_UMAMI_DATABASE_PASSWORD: "{{ .secrets.shop_UMAMI_DATABASE_PASSWORD }}"
            shop_UMAMI_APP_SECRET: "{{ .secrets.shop_UMAMI_APP_SECRET }}"
```

```yaml
# playbooks/every_server.yml, in the app_secrets of app_server_on_staging01
            shop_UMAMI_DATABASE_PASSWORD: "{{ .secrets.staging_shop_UMAMI_DATABASE_PASSWORD }}"
            shop_UMAMI_APP_SECRET: "{{ .secrets.staging_shop_UMAMI_APP_SECRET }}"
```

Because those edits sit outside `# --- Custom extensions ---`, note them under
`## Custom extensions` in your systems repository's `AGENTS.md`. Commit and
push, then run `ssh key01-secrets` to generate the random values and push the
vault. **Check:**
`ssh key01-agent sudo -n -u servers-mmx run-mmx-on-the-servers secrets usage`
lists both keys without marking them `not defined`.

### 3. The database role, `roles/custom_umami_database/main.yml`

```yaml
# roles/custom_umami_database/main.yml
# The database of Umami on the existing Postgres, from the recipe
# custom_recipes/umami-analytics.md: one login rule, the role umami, and the
# database umami. The core's pgBackRest backups and restore drill cover the
# whole cluster, so they cover this database too.
#
# The login rule lives in /etc/postgresql/pg_hba_custom_umami.conf, which
# pg_hba.conf includes, the same way the core includes the apps' rules. On
# the Stack, every database server gets the file, so a replica that becomes
# the primary already lets Umami in. The role and the database are created
# on the server that takes writes only; the replicas get them through
# replication.
inputs:
  postgresql_major_version:                 # vars.postgresql_major_version
    type: integer
    required: true
  pg_hba_file:                              # the cluster's pg_hba.conf
    type: string
    required: true
  login_address:                            # where Umami connects from, as one pg_hba.conf address
    type: string
    required: true
  this_server_takes_writes:                 # true on 1-server setup; on multi-server setup, true on the primary only
    type: boolean
    required: true
  database_password:                        # the vault key of the umami role's password
    type: string
    required: true
    secret: true

node_tasks:
  - id: include_the_umami_login_in_pg_hba_conf
    line:
      path: "{{ .inputs.pg_hba_file }}"
      line: include_if_exists /etc/postgresql/pg_hba_custom_umami.conf
      insert_at_end_of_file: true
  - task_block:
      id: custom_umami_login
      changes:
        - id: write_the_umami_login_rule
          file:
            path: /etc/postgresql/pg_hba_custom_umami.conf
            content: |
              # Managed by MMX from roles/custom_umami_database/main.yml in the systems repository.
              # Umami's role logs in to its own database only, with its password,
              # only from where Umami runs.
              host    umami   umami   {{ .inputs.login_address }}   scram-sha-256
            owner: root
            group: postgres
            permissions_mode: "0640"
      activate:
        # Postgres reads pg_hba.conf again without dropping a connection.
        - id: reload_postgres
          shell:
            script: '"/usr/lib/postgresql/$POSTGRESQL_MAJOR_VERSION/bin/psql" --no-psqlrc --quiet --port 5432 --command "select pg_reload_conf()"'
            run_as_user_account: postgres
            env:
              POSTGRESQL_MAJOR_VERSION: "{{ .inputs.postgresql_major_version }}"
            only_when_tracked_inputs_changed: true

  - id: login_role_of_umami
    when: "{{ .inputs.this_server_takes_writes }}"
    postgresql_role:
      name: umami
      password: "{{ .inputs.database_password }}"
      can_log_in: true
      superuser: false
      can_create_databases: false
      can_create_roles: false
      can_start_replication: false
      member_of_roles: []
      member_of_roles_not_listed: remove
  # The same collation as the apps' databases: C.UTF-8 never changes with
  # the operating system's C library.
  - id: database_of_umami
    when: "{{ .inputs.this_server_takes_writes }}"
    postgresql_database:
      name: umami
      owner: umami
      encoding: UTF8
      locale: C.UTF-8
      template_database: template0
```

### 4. The container role, `roles/custom_umami/`

First create the environment file template, `roles/custom_umami/files/umami.env`.
It picks the WireGuard address of the database server that takes writes
(directly from `database_host` on the 1-server setup, or from `database_servers`
on the multi-server setup) and refuses to render if no server takes writes:

```text
{{- /*
  /etc/custom_umami/umami.env, mode 0600, root. Podman passes it to the
  container. Both secrets are letters and digits, so the URL needs no
  escaping.
*/ -}}
{{- $host := .inputs.database_host -}}
{{- if not $host -}}
{{- range $name, $server := .inputs.database_servers -}}
{{- if eq (toString $server.takes_writes) "true" }}{{ $host = toString $server.private_ip }}{{ end -}}
{{- end -}}
{{- end -}}
{{- if not (regexMatch `^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$` $host) -}}
{{ fail "No database server reported that it takes writes, so Umami has no database to connect to. Check the database servers with show_the_database_servers_and_their_health, then run again." }}
{{- end -}}
# Managed by MMX from roles/custom_umami/files/umami.env in the systems repository.
DATABASE_URL=postgresql://umami:{{ .inputs.database_password }}@{{ $host }}:5432/umami?connect_timeout=3
APP_SECRET={{ .inputs.app_secret }}
```

Then create `roles/custom_umami/main.yml`:

```yaml
# roles/custom_umami/main.yml
# Umami web analytics in a Podman container, from the recipe
# custom_recipes/umami-analytics.md. Umami listens on 127.0.0.1 only. The
# tunnel connector that the core runs (cloudflared) sends the host name to
# it, by the route in the core's cloudflared_config.yml. Umami keeps its data
# in the database umami; the container keeps nothing.
#
# The role installs Podman itself. Reason: the custom extension stages run
# before the core's app stages, which install Podman, so a new server would
# not have it yet. The core installs the same package later, which changes
# nothing.
inputs:
  image:                                    # custom.umami.image: a tag and a sha256 digest
    type: string
    required: true
  listen_port:                              # custom.umami.listen_port, on 127.0.0.1 only
    type: integer
    required: true
  database_host:                            # 1-server setup: server01's WireGuard address; multi-server setup: leave empty
    type: string
    default: ""
  database_servers:                         # multi-server setup: .outputs.custom_umami_database; 1-server setup: leave empty
    type: mapping
    default: {}
  apparmor_profile:                         # one-server-app-containers on 1-server setup, monkeymaxxing-app-containers on multi-server setup
    type: string
    required: true
  database_password:
    type: string
    required: true
    secret: true
  app_secret:                               # Umami's APP_SECRET, which signs its sign-in tokens
    type: string
    required: true
    secret: true

node_tasks:
  - id: the_image_is_pinned_by_its_digest
    assert:
      that:
        matches: ["{{ .inputs.image }}", '^ghcr\.io/umami-software/umami:[0-9A-Za-z._-]+@sha256:[0-9a-f]{64}$']
      message: >-
        custom.umami.image in mmx_project_settings.yml is "{{ .inputs.image }}". Write
        the image with its tag and its digest, such as
        ghcr.io/umami-software/umami:3.5.0@sha256:<64 hexadecimal characters>.
        Nothing changed.

  - id: install_podman
    apt_package:
      packages:
        - {name: podman, version: newest_when_first_installed}
  - id: pull_the_umami_image
    podman_image:
      image: "{{ .inputs.image }}"
      pull_image: when_missing

  - task_block:
      id: custom_umami
      changes:
        - id: create_the_settings_directory
          directory:
            path: /etc/custom_umami
            owner: root
            group: root
            permissions_mode: "0755"
        # Only root reads it. Podman passes it to the container.
        - id: write_the_umami_environment_file
          file:
            path: /etc/custom_umami/umami.env
            template: files/umami.env
            owner: root
            group: root
            permissions_mode: "0600"
        - id: install_the_quadlet_file
          podman_quadlet:
            name: custom-umami.container
            content: |
              # Managed by MMX from roles/custom_umami/main.yml in the systems repository.
              [Unit]
              Description=Umami web analytics (loopback only)

              [Container]
              ContainerName=custom-umami
              Image={{ .inputs.image }}
              # The server's own network, as the apps' containers have.
              # Umami's default scripts/start-docker.sh forces HOSTNAME=0.0.0.0,
              # so Exec runs the same startup steps with HOSTNAME=127.0.0.1.
              Network=host
              Exec=sh -ec 'export PATH="$PWD/node_modules/.bin:$PATH"; node scripts/check-db.js; node scripts/update-tracker.js; export HOSTNAME=127.0.0.1; exec node server.js'
              Environment=PORT={{ .inputs.listen_port }}
              Environment=DISABLE_TELEMETRY=1
              Environment=DISABLE_UPDATES=1
              EnvironmentFile=/etc/custom_umami/umami.env
              LogDriver=journald
              # The same limits as the apps' containers. Next.js writes its
              # cache to /app/.next/cache, an empty memory-backed folder here.
              ReadOnly=true
              ReadOnlyTmpfs=true
              Tmpfs=/app/.next/cache:mode=1777
              UserNS=auto
              DropCapability=all
              NoNewPrivileges=true
              PodmanArgs=--security-opt=apparmor={{ .inputs.apparmor_profile }}
              StopTimeout=30

              [Service]
              Restart=always
              # Umami changes its tables at start, which can take a while
              # after an update.
              TimeoutStartSec=300

              [Install]
              WantedBy=multi-user.target
      activate:
        - id: run_umami
          systemd_service:
            name: custom-umami.service
            state: running
            refresh: restart
      verify:
        - id: wait_until_umami_answers
          wait_for:
            url_responds: "http://127.0.0.1:{{ .inputs.listen_port }}/api/heartbeat"
            expected_http_status_codes: [200]
            wait_at_most: 180s
```

### 5. The fleet stage on the 1-server setup, in `playbooks/one_server.yml`

Put this stage between the `# --- Custom extensions (start) ---` and
`# --- Custom extensions (end) ---` lines, above the last "Keep these three
boundary comment lines" line. The block runs after `postgres_and_backups`, so
Postgres is ready.

```yaml
  - id: custom_umami
    nodes: one_server
    on_node_failure: stop_run
    node_tasks:
      - role: custom_umami_database
        inputs:
          postgresql_major_version: "{{ .vars.postgresql_major_version }}"
          pg_hba_file: "/etc/postgresql/{{ .vars.postgresql_major_version }}/main/pg_hba.conf"
          login_address: "{{ .vars.private_ip }}/32"
          this_server_takes_writes: true
          database_password: "{{ .secrets.umami_database_password }}"
      - role: custom_umami
        inputs:
          image: "{{ .vars.custom.umami.image }}"
          listen_port: "{{ .vars.custom.umami.listen_port }}"
          database_host: "{{ .vars.private_ip }}"
          apparmor_profile: one-server-app-containers
          database_password: "{{ .secrets.umami_database_password }}"
          app_secret: "{{ .secrets.umami_APP_SECRET }}"
```

### 6. The fleet stages on the multi-server setup, in `playbooks/every_server.yml`

Put both stages, in this order, between the `# --- Custom extensions (start) ---`
and `# --- Custom extensions (end) ---` lines. The block runs after the
database servers' stages, so Postgres is ready.

The first stage asks each database server whether it takes writes, and
creates the database on the one that does. The second stage gives Umami that
server's address, on each app server, while the tunnel connector runs
there.

```yaml
  - id: custom_umami_database
    nodes: database_servers
    max_nodes_at_once: 1
    on_node_failure: stop_fleet_stage
    node_tasks:
      - id: find_whether_this_server_takes_writes
        shell:
          script: '"/usr/lib/postgresql/$POSTGRESQL_MAJOR_VERSION/bin/psql" --no-psqlrc --quiet --port 5432 --tuples-only --no-align --command "select json_build_object(''takes_writes'', not pg_is_in_recovery())"'
          run_as_user_account: postgres
          run_script_in_dryrun: true
          changed_when: false
          env:
            POSTGRESQL_MAJOR_VERSION: "{{ .vars.postgresql_major_version }}"
      - role: custom_umami_database
        inputs:
          postgresql_major_version: "{{ .vars.postgresql_major_version }}"
          pg_hba_file: "/var/lib/postgresql/{{ .vars.postgresql_major_version }}/pg_auto_failover_node/pg_hba.conf"
          login_address: "{{ .vars.private_ip_ranges.app_servers }}"
          this_server_takes_writes: "{{ .node_tasks.find_whether_this_server_takes_writes.stdout_json.takes_writes }}"
          database_password: "{{ .secrets.shop_UMAMI_DATABASE_PASSWORD }}"
    outputs:
      takes_writes: "{{ .node_tasks.find_whether_this_server_takes_writes.stdout_json.takes_writes }}"
      private_ip: "{{ .vars.private_ip }}"

  - id: custom_umami
    nodes: app_servers
    when:
      not: "{{ .vars.tunnel_connector_and_caddy_run_only_on_the_load_balancer_servers }}"
    max_nodes_at_once: 1
    on_node_failure: stop_fleet_stage
    node_tasks:
      - role: custom_umami
        inputs:
          image: "{{ .vars.custom.umami.image }}"
          listen_port: "{{ .vars.custom.umami.listen_port }}"
          database_servers: "{{ .outputs.custom_umami_database }}"
          apparmor_profile: monkeymaxxing-app-containers
          database_password: "{{ .secrets.shop_UMAMI_DATABASE_PASSWORD }}"
          app_secret: "{{ .secrets.shop_UMAMI_APP_SECRET }}"
```

> [!NOTE]
> **After a database failover on the Stack.** Your app finds the new primary
> automatically because its `DATABASE_URL` lists every database server. Umami's
> Prisma client only accepts a single host, so it keeps pointing at whichever
> database server took writes on the last MMX run. After a failover, Umami
> stops recording visits and `umami_reaches_its_database` warns; re-run both
> stages so Umami switches to the new primary:
> `./server_management_scripts/run_mmx_on_util01 run every_server --only-fleet-stages custom_umami_database,custom_umami`.
> With a single database server (the Stack default), this doesn't happen.

### 7. The restore proof, in the app's settings

Add one query to the app's existing `restore_drill_check_queries` in
`mmx_project_settings.yml`:

```yaml
# mmx_project_settings.yml, in apps.shop.restore_drill_check_queries
        - name: the_umami_analytics_database_came_back
          sql: select exists (select 1 from pg_database where datname = 'umami')
```

### 8. The checks, `mmwatchdog_checks/custom_umami.yml`

Create the file. Then append `custom_umami.yml` to the end of the
`mmwatchdog_check_files` list that already exists. Never replace the list.

- Multi-server setup: in `inventories/servers.yml`, in the group `app_servers`. A default
  list then reads `mmwatchdog_check_files: [every_server.yml, app_servers.yml, custom_umami.yml]`.
- 1-server setup: in `mmx_project_settings.yml`. A default list then reads
  `mmwatchdog_check_files: [every_server.yml, postgres_and_backups.yml, apps_and_tunnel.yml, custom_umami.yml]`.

```yaml
# Managed by MMX from mmwatchdog_checks/custom_umami.yml in the systems repository.
# Umami web analytics, from the recipe custom_recipes/umami-analytics.md.
# Reason for warn: the site works without analytics. To be woken for a
# check, set that check's alert_severity to sos.
check_groups:
  custom_umami:
    check_every: 1m
    time_limit_per_run: 10s
    # Reason for 5 minutes: Umami changes its tables at start after an update.
    alert_after_failing_for: 5m
    recovered_after_healthy_for: 1m
    checks:
      umami_container_runs:
        systemd_unit_state:
          systemd_unit: custom-umami.service
          fail_when: the_unit_is_not_active
        alert_severity: warn
      umami_answers_on_loopback:
        http:
          url: "http://127.0.0.1:{{ .inputs.custom.umami.listen_port }}/api/heartbeat"
          expected_http_status_codes: [200]
        alert_severity: warn
      # Asks through Cloudflare and the tunnel. It also fails when the route
      # in cloudflared_config.yml, the DNS record, or the Cloudflare Access
      # bypass for /api/heartbeat is missing.
      umami_public_address_answers:
        http:
          url: "https://{{ .inputs.custom.umami.host_name }}/api/heartbeat"
          expected_http_status_codes: [200]
        alert_severity: warn
      # An event check: it warns at the first new log line that says Umami
      # cannot reach Postgres or cannot write to it, such as after a
      # failover on the Stack. It ends 30 minutes after the last such line.
      umami_reaches_its_database:
        log_lines:
          journal_of_systemd_unit: custom-umami.service
          fail_when_a_new_line_matches_regex: "read-only transaction|Can't reach database server|password authentication failed"
        alert_severity: warn
        recovered_after_healthy_for: 30m
```

### 9. The route, the dashboard's protection, and the DNS record

**The route in the tunnel.** Open the core tunnel config and add this route
above the catch-all `- service: http_status:404`:

- Multi-server setup: `roles/tunnel_connector_and_caddy/files/cloudflared_config.yml`
- 1-server setup: `roles/apps_and_tunnel/files/cloudflared_config.yml`

```yaml
  # custom_recipes/umami-analytics.md: Umami, on this server's loopback.
  - hostname: analytics.example.com
    service: http://127.0.0.1:3000
```

Keep the host name and port in sync with `host_name` and `listen_port` from
step 1, and note the edit under `## Custom extensions` in your systems
repository's `AGENTS.md` because this file now differs from core.

**Cloudflare Access in front of the dashboard (recommended).** Set this up in
Cloudflare's dashboard under Zero Trust, Access, Applications **before**
creating the DNS record:

1. Create a self-hosted application for `analytics.example.com` (all paths)
   with an Allow policy for your team's email addresses so only your team can
   reach the login page and reports. Set session duration to 30 days (`720h`)
   instead of Cloudflare's 24-hour default, and allow the same sign-in methods
   as the Stack's private pages (Passkeys and One-time PIN).
2. Create a second self-hosted application for the same host name covering the
   paths `script.js`, `api/send`, and `api/heartbeat`, with a Bypass policy for
   Everyone. That lets visitors' browsers load the script and send page views
   and lets MMWatchdog reach the public heartbeat (Access evaluates more
   specific paths first).

Without Access, the login page is exposed publicly - if you skip Access, finish
step 11 immediately after adding the DNS record before anyone else finds it.

**The DNS record at Cloudflare.** Add a proxied CNAME record pointing to your
app's tunnel (`analytics` → `TUNNEL_ID.cfargotunnel.com`, with "Proxied" on),
just like your app's DNS record. Confirm with the owner first, since this
creates a public address.

### 10. Record it and run

Save a copy of this recipe as `custom_recipes/umami-analytics.md` with
`source_url`, `source_commit`, and `applied_on` at the top, and add an entry
under `custom_extensions:` in `monkeymaxxing_stack_checklist.yml`:

```yaml
custom_extensions:
  - id: umami-analytics
    title: Add Umami web analytics
    recipe: services/umami-analytics.md
    source_url: https://github.com/monkeymaxxing/monkeymaxxing-recipes/blob/<SHA>/services/umami-analytics.md
    source_commit: "<SHA>"
    applied_on: "2026-11-23"
    state: done
    verification: "The six steps of the Verification check section passed."
```

Replace `<SHA>` with the full commit hash you read and `applied_on` with the
UTC date of the applying commit.

Follow your `AGENTS.md`: run `mmx validate`, commit, publish, preview with
`mmx dryrun`, and apply during a quiet hour (since the tunnel restarts). On the
multi-server setup, run `./server_management_scripts/run_mmx_on_util01 run every_server`;
on the 1-server setup, run `mmx run one_server`.

### 11. Change the password, and add the site

Sign in at `https://analytics.example.com/login` as `admin` with password
`umami`, and immediately change it in Settings, Profile to a long password from
your password manager. Then add your site in Settings, Websites and paste its
tracking script into your app's page layout, for example:

```html
<script defer src="https://analytics.example.com/script.js" data-website-id="WEBSITE_ID"></script>
```

If your app sends a `Content-Security-Policy` header, add
`https://analytics.example.com` to both `script-src` and `connect-src`.

## Verification check

Run steps 1, 2, and 4 on a server running Umami (an app server on the
multi-server setup, or `server01` on the 1-server setup) using
`./server_management_scripts/run_mmx_on_util01 run-command --nodes app_servers -- COMMAND`
on the multi-server setup or `mmx run-command --nodes one_server -- COMMAND` on
the 1-server setup.

1. **Only the loopback address listens:**

   ```sh
   ss -tlnp | grep ':3000'
   ```

   Expected: one line showing `127.0.0.1:3000`. If you see `0.0.0.0:3000`,
   `*:3000`, or `[::]:3000`, stop and fix the Quadlet before continuing.

2. **Umami answers on loopback:**

   ```sh
   curl -fsS http://127.0.0.1:3000/api/heartbeat
   ```

   Expected: exit code 0 and a short JSON response such as `{"ok":true}`.

3. **The public address works, and the dashboard is protected.** From any
   machine:

   ```sh
   curl -fsS https://analytics.example.com/api/heartbeat
   curl -sS -o /dev/null -w '%{http_code}\n' https://analytics.example.com/script.js
   curl -sS -o /dev/null -w '%{http_code}\n' https://analytics.example.com/login
   ```

   Expected: the same heartbeat JSON, HTTP `200` for `script.js`, and (with
   Access enabled) a `302` redirect to Cloudflare Access for `/login`. A `404`
   from Cloudflare means the tunnel route is missing or mismatched; a DNS error
   means the CNAME record isn't in place yet.

4. **MMWatchdog is happy:**

   ```sh
   sudo mmwatchdog check-now custom_umami --count-as-scheduled-run --json
   ```

   Expected: exit code 0 with all four checks (`umami_container_runs`,
   `umami_answers_on_loopback`, `umami_public_address_answers`, and
   `umami_reaches_its_database`) healthy.

5. **Data is landing in Postgres.** Visit a page on your site in a browser,
   then run on `server01` or the multi-server setup's primary database server:

   ```sh
   runuser -u postgres -- psql --no-psqlrc --dbname umami --tuples-only --command "select count(*) from website_event"
   ```

   Expected: a count greater than 0.

6. **The default password no longer works.** Signing in as `admin` with `umami`
   fails.

The next weekly restore drill confirms backup coverage when its result marks
`the_umami_analytics_database_came_back` as passed.

## Clean removal

Remove everything in this order so no alerts fire during teardown.

1. **Archive the data first, if you want to keep it.** Dropping the database
   deletes all recorded page views, and core backups only retain them until
   their retention window expires. To keep a copy longer, dump `umami` on
   `server01` or the multi-server setup's primary database server and move the
   file to your long-term archive:

   ```sh
   runuser -u postgres -- pg_dump --format=custom --dbname umami --file /var/lib/postgresql/umami-final.dump
   ```

2. **Remove the public side.** Strip the tracking script from your app and
   deploy, delete the proxied CNAME record and both Cloudflare Access
   applications, and remove the Umami route (its `hostname:`, `service:`, and
   comment lines) from `cloudflared_config.yml`.
3. **Swap in the removal stages.** Inside `# --- Custom extensions ---`,
   replace the Umami stages with these in order so the container stops before
   dropping the database (preventing active sessions from blocking the drop):

   ```yaml
     - id: remove_the_custom_umami_container
       nodes: app_servers                               # 1-server setup: one_server
       on_node_failure: stop_fleet_stage                # 1-server setup: stop_run
       node_tasks:
         - id: remove_the_umami_container
           podman_quadlet:
             name: custom-umami.container
             state: file_and_service_removed_named_volumes_kept
         - id: remove_the_umami_settings
           directory:
             path: /etc/custom_umami
             state: absent
             also_delete_everything_inside: true
         - id: remove_the_umami_image
           shell:
             script: podman image rm --ignore "$IMAGE"
             env:
               IMAGE: ghcr.io/umami-software/umami:3.5.0@sha256:27775432b252a187bd1e39c2e4e5e686ca71742f5fa08943ee2d18a1850ffc59

     - id: remove_the_custom_umami_database
       nodes: database_servers                          # 1-server setup: one_server
       max_nodes_at_once: 1
       on_node_failure: stop_fleet_stage                # 1-server setup: stop_run
       node_tasks:
         - id: find_whether_this_server_takes_writes
           shell:
             script: '"/usr/lib/postgresql/$POSTGRESQL_MAJOR_VERSION/bin/psql" --no-psqlrc --quiet --port 5432 --tuples-only --no-align --command "select json_build_object(''takes_writes'', not pg_is_in_recovery())"'
             run_as_user_account: postgres
             run_script_in_dryrun: true
             changed_when: false
             env:
               POSTGRESQL_MAJOR_VERSION: "{{ .vars.postgresql_major_version }}"
         - id: drop_the_umami_database
           when: "{{ .node_tasks.find_whether_this_server_takes_writes.stdout_json.takes_writes }}"
           postgresql_database:
             name: umami
             state: deleted_with_all_its_data
         - id: drop_the_umami_role
           when: "{{ .node_tasks.find_whether_this_server_takes_writes.stdout_json.takes_writes }}"
           postgresql_role:
             name: umami
             state: absent
         - id: remove_the_include_line
           line:
             path: "/var/lib/postgresql/{{ .vars.postgresql_major_version }}/pg_auto_failover_node/pg_hba.conf"   # 1-server setup: /etc/postgresql/{{ .vars.postgresql_major_version }}/main/pg_hba.conf
             line: include_if_exists /etc/postgresql/pg_hba_custom_umami.conf
             state: absent
         - id: remove_the_umami_login_rule
           file:
             path: /etc/postgresql/pg_hba_custom_umami.conf
             state: absent
         - id: reload_postgres
           shell:
             script: '"/usr/lib/postgresql/$POSTGRESQL_MAJOR_VERSION/bin/psql" --no-psqlrc --quiet --port 5432 --command "select pg_reload_conf()"'
             run_as_user_account: postgres
             env:
               POSTGRESQL_MAJOR_VERSION: "{{ .vars.postgresql_major_version }}"
   ```

   Match `IMAGE` to what you had in `custom.umami.image`. These stages leave
   the `podman` package installed because core uses it for your apps.
4. **Remove checks, restore query, and settings.** Delete `custom_umami.yml`
   from each `mmwatchdog_check_files` list (keeping the other entries) and
   remove `mmwatchdog_checks/custom_umami.yml`. Remove
   `the_umami_analytics_database_came_back` from `restore_drill_check_queries`.
   Delete `umami:` under `custom:` (restoring `custom: {}` if nothing else
   remains). On the Stack, remove `UMAMI_DATABASE_PASSWORD` and
   `UMAMI_APP_SECRET` from the app's `secrets_from_vault` along with the six
   `app_secrets` lines from step 2.
5. **Run the removal.** Commit, publish, and run `every_server` (or
   `one_server` on the 1-server setup). Confirm `systemctl status custom-umami.service`
   reports the unit can't be found, `ss -tlnp | grep ':3000'` prints nothing,
   and
   `runuser -u postgres -- psql --no-psqlrc --tuples-only --command "select count(*) from pg_database where datname = 'umami'"`
   prints `0`.
6. **Clean up the leftover files in a second commit.** Remove both removal
   stages, `roles/custom_umami/`, `roles/custom_umami_database/`,
   `custom_recipes/umami-analytics.md`, the `umami-analytics` entry in
   `custom_extensions:`, and the Umami notes under `## Custom extensions` in
   `AGENTS.md`. Unused vault keys can stay in the vault harmlessly. Run
   `mmx validate`, commit, and publish - your system is back to its previous
   state.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
