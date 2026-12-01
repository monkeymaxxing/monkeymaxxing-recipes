---
id: plausible-analytics
title: Add Plausible web analytics
category: services
applies_to: [stack]
summary: Runs Plausible Community Edition on a private analytics server behind your Cloudflare Tunnel, with its accounts in your existing Postgres and its events in ClickHouse, backed up every night to a locked Backblaze B2 bucket, and with MMWatchdog checks.
author: monkeymaxxing
---

# Add Plausible web analytics

This recipe runs [Plausible Community Edition](https://github.com/plausible/community-edition) - open-source, cookie-free web analytics - on its own host name such as `plausible.example.com`. Your site loads Plausible's lightweight tracking script, which sends page views back to your server. Plausible splits its storage across two databases:

- **Accounts, sites, and settings** live in a new `plausible` database on your existing Postgres server, so the Stack's core backups cover them automatically.
- **Page views and events** live in ClickHouse on the analytics server added by [Add a ClickHouse analytics server](clickhouse-analytics-pool.md), which backs ClickHouse up nightly to a locked Backblaze B2 bucket and proves restores every week. **Apply that recipe first**, using the values in step 1 below.

## When to use this (and when you don't need it)

Use this recipe when you want Plausible's reports - pages, sources, countries, devices, goals, funnels, and multiple sites in one dashboard - hosted in your own accounts. Because Plausible sets no cookies, many sites don't need a cookie banner (confirm with your legal adviser for your jurisdiction).

**Most teams are better served by something lighter.** Plausible requires ClickHouse, which means adding an 8 GB server, a second database engine to upgrade, and a second backup pipeline. Pick the lightest option that answers your questions:

- **Cloudflare Web Analytics** is free, needs no server, and turns on with one toggle in Cloudflare's dashboard for any proxied hostname.
- **[Add Umami web analytics](umami-analytics.md)** gives similar reports (pages, sources, events, funnels) backed by your existing Postgres - no extra server and no extra backup pipeline. Postgres handles millions of page views a month easily.
- **Plausible's hosted service** runs the same software for a monthly fee with zero servers to maintain.

Pick this recipe when you specifically want Plausible's dashboard and the extra server is worth it - for instance, if your sites get tens of millions of page views a month or your team already uses Plausible and wants to keep its reports.

## What it adds and what it costs

| Part | What it is |
| --- | --- |
| Everything from the ClickHouse recipe | `analytics001` at `10.20.7.1`, ClickHouse, the locked B2 bucket, nightly backups, weekly restore checks, and their MMWatchdog checks |
| Container | `custom-plausible.container` (a Podman Quadlet unit) managed by systemd as `custom-plausible.service` on `analytics001`, bound to its WireGuard address `10.20.7.1:8000` |
| Software | Plausible's official image `ghcr.io/plausible/community-edition:v3.2.2`, pinned by SHA-256 digest, plus Debian's `podman` package |
| Postgres database | Role `plausible` and database `plausible` on your existing Postgres, with one login rule in `/etc/postgresql/pg_hba_custom_plausible.conf` |
| Network | Three rules in `connections_between_server_pools`: tunnel servers to `analytics001` on TCP `8000`, and `analytics001` to database servers on TCP `5432` |
| Two vault secrets | `shop_PLAUSIBLE_DATABASE_PASSWORD` and `shop_PLAUSIBLE_SECRET_KEY_BASE`, both random (prefixed with your app name: `<app>_PLAUSIBLE_...`) |
| Two roles | `roles/custom_plausible_database/main.yml` and `roles/custom_plausible/` (`main.yml` and `files/plausible.env`) |
| Two fleet stages | `custom_plausible_database` on database servers and `custom_plausible` on analytics servers, inside the `# --- Custom extensions ---` block |
| Setting | `custom.plausible` in `mmx_project_settings.yml` |
| MMWatchdog check file | `mmwatchdog_checks/custom_plausible.yml`, defining check group `custom_plausible` |
| Edits to core files | One route in `cloudflared_config.yml`, one restore-drill query in app settings, two entries in `secrets_from_vault`, and six `app_secrets` lines |
| Cloudflare | One proxied DNS record and a Cloudflare Access app protecting the dashboard, with bypass rules for the tracking script and event endpoint |

**Cost:** the ClickHouse server and backups - roughly €10 to €20/month for the server plus around $1/month of B2 storage for a few gigabytes of events. Plausible itself uses roughly 300 to 600 MB of RAM on `analytics001` (check with `systemctl status custom-plausible.service`), and its Postgres database stays tiny since it only stores accounts, sites, and goals. Cloudflare Access is free for up to 50 users.

**Ongoing work:**

- **You handle updates.** Both the Plausible image and ClickHouse packages are pinned. Follow [Plausible's releases](https://github.com/plausible/community-edition/releases): read the release notes, trigger a manual ClickHouse backup, update `custom.plausible.image` with the new tag and digest, and run the `custom_plausible` stage. Plausible runs its Postgres and ClickHouse migrations on startup. If a release's `compose.yml` requires a newer ClickHouse version, upgrade ClickHouse first following the ClickHouse recipe.
- **Reboots** of `analytics001` follow the ClickHouse recipe: a 30-day reminder and a maintenance-window reboot. Page views arriving while Plausible is down aren't buffered and will be missed.
- **Data grows until you trim it.** Delete old site data from site settings once you no longer need it.

## Data, security, and backups

**Stateful in two places, both backed up.**

- **Postgres:** the `plausible` database stores accounts, sites, goals, and shared links. Core continuous pgBackRest backups (with locked retention) cover every database in the cluster automatically, and step 8 adds a query to the weekly restore drill so it fails if `plausible` is missing.
- **ClickHouse:** `plausible_events_db` stores every page view, event, and computed session. The ClickHouse recipe backs it up nightly to its locked B2 bucket, and the weekly restore check loads the newest backup into a throwaway database to confirm `events_v2` has at least as many rows as before the backup.

The container itself holds no durable state - Plausible keeps a small in-memory cache under `/var/lib/plausible` for its bundled country database and active visitor sessions across restarts.

**If `analytics001` is lost,** replace the server and restore ClickHouse using the ClickHouse recipe's "Bringing the data back after a lost server" section. Postgres data never leaves `db01`; only page views since the last nightly backup are lost.

**No open public ports.** Plausible listens only on `analytics001`'s WireGuard IP (`10.20.7.1:8000`). Cloudflare's tunnel connector on your app servers (or load-balancer servers) forwards `plausible.example.com` to `http://10.20.7.1:8000` over WireGuard, while Plausible talks to ClickHouse locally over `127.0.0.1`.

| Connection | Where it comes from |
| --- | --- |
| TCP `8000` on `analytics001` from every app server | Rule in `connections_between_server_pools` from `app_servers` |
| TCP `8000` on `analytics001` from load-balancer servers | Second rule from `load_balancer_servers` (opens nothing if you don't run load balancers) |
| TCP `5432` on database servers from `analytics001` | Third rule from `analytics_servers` to `database_servers`, paired with the login rule below |
| Plausible to ClickHouse | Local inside `analytics001` over `127.0.0.1:8123` (no firewall rule needed) |

**Scoped Postgres login.** `/etc/postgresql/pg_hba_custom_plausible.conf` allows role `plausible` to log in only to database `plausible`, with its password, from the analytics subnet. Core `pg_hba.conf` loads it via `include_if_exists`.

**Locked-down container.** Plausible runs under the same hardening as your app containers: read-only root filesystem with tmpfs mounts for `/tmp` and `/var/lib/plausible`, `UserNS=auto` (container root isn't host root, and the image already runs unprivileged), all Linux capabilities dropped, `NoNewPrivileges=true`, and the Stack's app-container AppArmor profile. Because core `every_server` only installs that AppArmor profile and the `containers` subuid/subgid range on app, jobs, and staging servers, this role installs them on `analytics001` too.

**Secrets.** Two random secrets live in the encrypted vault and never in Git:

- The password for the `plausible` Postgres role.
- `SECRET_KEY_BASE`, which signs Plausible's login sessions and derives the key protecting two-factor codes (so no separate `TOTP_VAULT_KEY` is needed).

MMX writes them to `/etc/custom_plausible/plausible.env` on `analytics001` (mode `0600`, owned by `root`) for Podman. Because the Stack distributes vault keys to servers through an app's `secrets_from_vault`, they also appear in `/etc/shop/shop.env`, where your app ignores them.

**Access control.** Plausible's dashboard sits behind Cloudflare Access (step 10), requiring a passkey (Touch ID, Face ID, or security key) or one-time email code with a 30-day session, matching the Stack's other private pages. Only the tracking script, event endpoint, and health endpoint remain public. Plausible's own login and two-factor auth sit behind Access as a second layer, and `DISABLE_REGISTRATION=invite_only` lets only the first person register (everyone else needs an invite).

> [!CAUTION]
> **The first person to open `/register` becomes Plausible's owner.** Step
> 10 puts the dashboard behind Cloudflare Access before the address is
> public, and step 12 registers the owner at once. Do not skip either.

**MMWatchdog checks added** under group `custom_plausible` (underscores only so the triage agent can run it):

1. `plausible_container_runs`: confirms `custom-plausible.service` is active.
2. `plausible_is_ready`: confirms `http://10.20.7.1:8000/api/system/health/ready` returns 200 (Plausible only returns 200 when both Postgres and ClickHouse respond).
3. `plausible_public_address_answers`: confirms `https://plausible.example.com/api/health` returns 200 through Cloudflare, catching a missing tunnel route, DNS record, or Access bypass.
4. `plausible_reaches_its_postgres_database`: watches Plausible's journal for Postgres connection or write failures, such as after a database failover (see the note in step 7).

All four fire at `warn` severity because your site keeps working if analytics goes down. MMHotline routes warnings to the triage agent first and escalates to a person if unhandled after 15 minutes; change `alert_severity` to `sos` if you want to be woken up.

## Apply steps

> [!WARNING]
> **This recipe adds vault keys**, a new server and B2 bucket (through the
> ClickHouse recipe), and a public address. It changes the app's
> `secrets_from_vault`, six `app_secrets` lines, the core's
> `cloudflared_config.yml`, and the app's restore-drill queries, outside the
> extension block. The coding agent tells the person all of this, with the
> server's monthly price, and waits for yes before it starts. This recipe
> touches no `sudoers`, no `ssh/`, and no file that the Stack's systems desk
> update (`ssh desk01-update`) watches.

**Values your coding agent adapts:** the hostname (`plausible.example.com`, in a domain already on Cloudflare), your app's name (`shop`), and the analytics server's WireGuard IP if the ClickHouse recipe used a subnet other than `10.20.7.0/24`.

### 1. Apply the ClickHouse recipe, with Plausible's values

Apply [Add a ClickHouse analytics server](clickhouse-analytics-pool.md) first, adjusting three things for Plausible:

- **ClickHouse version:** Plausible v3.2.2's [`compose.yml`](https://github.com/plausible/community-edition/blob/v3.2.2/compose.yml) targets ClickHouse 24.12, so set `custom.clickhouse_analytics.version: "24.12.6.70"` (the newest 24.12 build in ClickHouse's apt repo). Because ClickHouse no longer ships fixes for 24.12, upgrade to whatever newer version a future Plausible release supports.
- **Database and row-count table:** set `custom.clickhouse_analytics.database: plausible_events_db` and `custom.clickhouse_analytics.backups.restore_check_row_count_tables: "events_v2"`. Rows only leave `events_v2` if someone manually deletes a site's data in Plausible, so the row count won't drop during nightly backups.
- **Skip the app login:** only Plausible talks to ClickHouse, locally on the same server. Omit the ClickHouse recipe's `app_servers` firewall rule on port `8123`, `CLICKHOUSE_URL`, `CLICKHOUSE_DATABASE`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` and its three `app_secrets` lines, and step 8.5. In the ClickHouse fleet stage, set `app_user_name: ""` and omit `app_user_networks` and `app_user_password`. Keep the two B2 key secrets for backups.

**Check:** verification steps 1, 2, 4, 5, and 6 of the ClickHouse recipe pass (step 3 doesn't apply without an app login).

### 2. The connections, in `inventories/servers.yml`

Add three lines under `vars.connections_between_server_pools`:

```yaml
# inventories/servers.yml, under vars.connections_between_server_pools
    - from_pool: app_servers
      to_pool: analytics_servers
      tcp_ports: [8000]
      why: The tunnel connector on the app servers sends plausible.example.com to Plausible on analytics001.
    - from_pool: load_balancer_servers
      to_pool: analytics_servers
      tcp_ports: [8000]
      why: The tunnel connector on the load-balancer servers, when the team has them, sends plausible.example.com to Plausible.
    - from_pool: analytics_servers
      to_pool: database_servers
      tcp_ports: [5432]
      why: Plausible keeps its accounts and sites in the database plausible on Postgres.
```

Append `custom_plausible.yml` to the `mmwatchdog_check_files` list of the
`analytics_servers` group, which then reads
`mmwatchdog_check_files: [every_server.yml, custom_clickhouse.yml, custom_plausible.yml]`.

### 3. The setting, in `mmx_project_settings.yml`

Add the `plausible:` key under `custom:`, beside `clickhouse_analytics:`:

```yaml
# mmx_project_settings.yml, between the Custom extensions lines, under custom
    plausible:
      # Plausible's official image, pinned by tag and by digest. Podman pulls
      # by the digest, so the image cannot change under the same tag. To
      # update, replace both with the new release's tag and digest.
      image: ghcr.io/plausible/community-edition:v3.2.2@sha256:f92a0d7f608187ae6163fb9a033281d0a0c1d4fcb895205676432eff82c9aec4
      host_name: plausible.example.com
      # Plausible's port on the WireGuard address. Reason for 8000: Plausible's own default.
      listen_port: 8000
```

### 4. The secrets

Add the two secrets to the app's `secrets_from_vault` in
`mmx_project_settings.yml`:

```yaml
# mmx_project_settings.yml, in apps.shop.secrets_from_vault
        PLAUSIBLE_DATABASE_PASSWORD:
          where_the_value_comes_from: generated_by_the_setup
        PLAUSIBLE_SECRET_KEY_BASE:
          where_the_value_comes_from: generated_by_the_setup
```

Add two lines to each of the three `app_secrets:` lists in
`playbooks/every_server.yml`, in the stages `jobs_server`, `app_server`,
and `app_server_on_staging01`, beside the app's other secrets:

```yaml
# playbooks/every_server.yml, in the app_secrets of jobs_server and app_server
            shop_PLAUSIBLE_DATABASE_PASSWORD: "{{ .secrets.shop_PLAUSIBLE_DATABASE_PASSWORD }}"
            shop_PLAUSIBLE_SECRET_KEY_BASE: "{{ .secrets.shop_PLAUSIBLE_SECRET_KEY_BASE }}"
```

```yaml
# playbooks/every_server.yml, in the app_secrets of app_server_on_staging01
            shop_PLAUSIBLE_DATABASE_PASSWORD: "{{ .secrets.staging_shop_PLAUSIBLE_DATABASE_PASSWORD }}"
            shop_PLAUSIBLE_SECRET_KEY_BASE: "{{ .secrets.staging_shop_PLAUSIBLE_SECRET_KEY_BASE }}"
```

These lines are outside the `# --- Custom extensions ---` lines. Record
them under `## Custom extensions` in your systems repository's `AGENTS.md`.
Commit and push. Then the person runs `ssh desk01-secrets` on the laptop,
which makes the keys at random and pushes the vault.

**Check:** `ssh desk01-agent sudo -n -u servers-mmx run-mmx-on-the-servers secrets usage`
lists both keys, and not as `not defined`.

### 5. The Postgres role, `roles/custom_plausible_database/main.yml`

```yaml
# roles/custom_plausible_database/main.yml
# Plausible's Postgres database, from the recipe
# custom_recipes/plausible-analytics.md: one login rule, the role plausible,
# and the database plausible. The core's pgBackRest backups and restore
# drill cover the whole cluster, so they cover this database too.
#
# Every database server gets the login rule, so a replica that becomes the
# primary already lets Plausible in. The role and the database are created
# on the server that takes writes only; the replicas get them through
# replication.
inputs:
  postgresql_major_version:                 # vars.postgresql_major_version
    type: integer
    required: true
  pg_hba_file:                              # the cluster's pg_hba.conf
    type: string
    required: true
  login_address:                            # the analytics servers' address block
    type: string
    required: true
  this_server_takes_writes:                 # true on the primary only
    type: boolean
    required: true
  database_password:                        # the vault key <app>_PLAUSIBLE_DATABASE_PASSWORD
    type: string
    required: true
    secret: true

node_tasks:
  - id: include_the_plausible_login_in_pg_hba_conf
    line:
      path: "{{ .inputs.pg_hba_file }}"
      line: include_if_exists /etc/postgresql/pg_hba_custom_plausible.conf
      insert_at_end_of_file: true
  - task_block:
      id: custom_plausible_login
      changes:
        - id: write_the_plausible_login_rule
          file:
            path: /etc/postgresql/pg_hba_custom_plausible.conf
            content: |
              # Managed by MMX from roles/custom_plausible_database/main.yml in the systems repository.
              # Plausible's role logs in to its own database only, with its
              # password, only from the analytics servers.
              host    plausible   plausible   {{ .inputs.login_address }}   scram-sha-256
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

  - id: login_role_of_plausible
    when: "{{ .inputs.this_server_takes_writes }}"
    postgresql_role:
      name: plausible
      password: "{{ .inputs.database_password }}"
      can_log_in: true
      superuser: false
      can_create_databases: false
      can_create_roles: false
      can_start_replication: false
      member_of_roles: []
      member_of_roles_not_listed: remove
  # The same collation as the apps' databases: C.UTF-8 never changes with
  # the operating system's C library. Plausible's migrations create the
  # citext extension, which a database owner may create.
  - id: database_of_plausible
    when: "{{ .inputs.this_server_takes_writes }}"
    postgresql_database:
      name: plausible
      owner: plausible
      encoding: UTF8
      locale: C.UTF-8
      template_database: template0
```

### 6. The container role, `roles/custom_plausible/`

First create the environment file template,
`roles/custom_plausible/files/plausible.env`. It picks the WireGuard
address of the database server that takes writes, and refuses to render if
no server takes writes:

```text
{{- /*
  /etc/custom_plausible/plausible.env, mode 0600, root. Podman passes it to
  the container. Both secrets are letters and digits, so the URL needs no
  escaping.
*/ -}}
{{- $host := "" -}}
{{- range $name, $server := .inputs.database_servers -}}
{{- if eq (toString $server.takes_writes) "true" }}{{ $host = toString $server.private_ip }}{{ end -}}
{{- end -}}
{{- if not (regexMatch `^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$` $host) -}}
{{ fail "No database server reported that it takes writes, so Plausible has no database to connect to. Check the database servers with show_the_database_servers_and_their_health, then run again." }}
{{- end -}}
# Managed by MMX from roles/custom_plausible/files/plausible.env in the systems repository.
BASE_URL=https://{{ .inputs.host_name }}
SECRET_KEY_BASE={{ .inputs.secret_key_base }}
DATABASE_URL=postgresql://plausible:{{ .inputs.database_password }}@{{ $host }}:5432/plausible
# ClickHouse runs on this server and lets its default login in from 127.0.0.1 only.
CLICKHOUSE_DATABASE_URL=http://127.0.0.1:8123/{{ .inputs.clickhouse_database }}
```

Then create `roles/custom_plausible/main.yml`:

```yaml
# roles/custom_plausible/main.yml
# Plausible Community Edition in a Podman container on the analytics servers,
# from the recipe custom_recipes/plausible-analytics.md. Plausible listens on
# the server's WireGuard address only. The tunnel connectors that the core
# runs send the host name to it, by the route in the core's
# cloudflared_config.yml. Plausible keeps its data in Postgres (the database
# plausible) and in ClickHouse on this server; the container keeps nothing.
inputs:
  image:                                    # custom.plausible.image: a tag and a sha256 digest
    type: string
    required: true
  host_name:                                # custom.plausible.host_name
    type: string
    required: true
  listen_port:                              # custom.plausible.listen_port, on private_ip only
    type: integer
    required: true
  private_ip:                               # vars.private_ip: this server's WireGuard address
    type: string
    required: true
  clickhouse_database:                      # custom.clickhouse_analytics.database
    type: string
    required: true
  database_servers:                         # .outputs.custom_plausible_database
    type: mapping
    required: true
  database_password:
    type: string
    required: true
    secret: true
  secret_key_base:
    type: string
    required: true
    secret: true

node_tasks:
  - id: the_image_is_pinned_by_its_digest
    assert:
      that:
        matches: ["{{ .inputs.image }}", '^ghcr\.io/plausible/community-edition:v[0-9A-Za-z._-]+@sha256:[0-9a-f]{64}$']
      message: >-
        custom.plausible.image in mmx_project_settings.yml is "{{ .inputs.image }}". Write
        the image with its tag and its digest, such as
        ghcr.io/plausible/community-edition:v3.2.2@sha256:<64 hexadecimal characters>.
        Nothing changed.

  - id: install_podman
    apt_package:
      packages:
        - {name: podman, version: newest_when_first_installed}

  # roles/every_server installs AppArmor, the app-container profile, and the
  # containers subuid/subgid range only on app, jobs, and staging servers.
  # Load the same profile and range on analytics_servers so UserNS=auto and
  # apparmor=monkeymaxxing-app-containers work here too.
  - task_block:
      id: app_container_apparmor
      changes:
        - id: install_apparmor
          apt_package:
            packages:
              - {name: apparmor, version: newest_when_first_installed}
        - id: run_apparmor_at_boot
          systemd_service:
            name: apparmor
            state: running
            start_at_boot: true
        - id: write_the_app_container_profile
          file:
            path: /etc/apparmor.d/monkeymaxxing-app-containers
            source: ../../roles/every_server/files/monkeymaxxing-app-containers
            owner: root
            group: root
            permissions_mode: "0644"
            check_new_file:
              shell:
                script: apparmor_parser --skip-kernel-load --skip-read-cache "$NEW_FILE"
                dryrun: apparmor_parser --skip-kernel-load --skip-read-cache "$NEW_FILE"
                env:
                  NEW_FILE: "{{ .new_file.path }}"
        - id: give_app_containers_a_range_of_user_ids
          line:
            path: /etc/subuid
            match: '^containers:'
            line: "containers:2147483647:2147483648"
            insert_at_end_of_file: true
        - id: give_app_containers_a_range_of_group_ids
          line:
            path: /etc/subgid
            match: '^containers:'
            line: "containers:2147483647:2147483648"
            insert_at_end_of_file: true
      activate:
        - id: load_the_app_container_profile
          systemd_service:
            name: apparmor
            state: running
            refresh: restart

  - id: pull_the_plausible_image
    podman_image:
      image: "{{ .inputs.image }}"
      pull_image: when_missing

  - task_block:
      id: custom_plausible
      changes:
        - id: create_the_settings_directory
          directory:
            path: /etc/custom_plausible
            owner: root
            group: root
            permissions_mode: "0755"
        # Only root reads it. Podman passes it to the container.
        - id: write_the_plausible_environment_file
          file:
            path: /etc/custom_plausible/plausible.env
            template: files/plausible.env
            owner: root
            group: root
            permissions_mode: "0600"
        - id: install_the_quadlet_file
          podman_quadlet:
            name: custom-plausible.container
            content: |
              # Managed by MMX from roles/custom_plausible/main.yml in the systems repository.
              [Unit]
              Description=Plausible web analytics (WireGuard address only)
              # Plausible needs ClickHouse at start, and listens on wg0's address.
              After=clickhouse-server.service wg-quick@wg0.service
              Wants=clickhouse-server.service wg-quick@wg0.service

              [Container]
              ContainerName=custom-plausible
              Image={{ .inputs.image }}
              # The server's own network, so Plausible reaches ClickHouse on
              # 127.0.0.1 and listens on the WireGuard address.
              Network=host
              # The image's default command also runs "db createdb", which
              # connects to Postgres's maintenance database. The login rule
              # lets the plausible role into its own database only, and the
              # roles create both databases, so the container only migrates
              # the tables and starts.
              Exec=sh -ec '/entrypoint.sh db migrate; exec /entrypoint.sh run'
              # The image sets LISTEN_IP=0.0.0.0; this replaces it.
              Environment=LISTEN_IP={{ .inputs.private_ip }}
              Environment=HTTP_PORT={{ .inputs.listen_port }}
              Environment=DISABLE_REGISTRATION=invite_only
              Environment=TMPDIR=/tmp
              EnvironmentFile=/etc/custom_plausible/plausible.env
              LogDriver=journald
              # The same limits as the apps' containers. Plausible's cache
              # folder is memory-backed: it holds a downloaded country
              # database and the visitors' current sessions, nothing that
              # needs a backup.
              ReadOnly=true
              ReadOnlyTmpfs=true
              Tmpfs=/var/lib/plausible:mode=1777,size=512m
              UserNS=auto
              DropCapability=all
              NoNewPrivileges=true
              PodmanArgs=--security-opt=apparmor=monkeymaxxing-app-containers
              StopTimeout=30

              [Service]
              Restart=always
              # Plausible changes its tables at start, which can take a while
              # after an update.
              TimeoutStartSec=600

              [Install]
              WantedBy=multi-user.target
      activate:
        - id: run_plausible
          systemd_service:
            name: custom-plausible.service
            state: running
            refresh: restart
      verify:
        - id: wait_until_plausible_is_ready
          wait_for:
            url_responds: "http://{{ .inputs.private_ip }}:{{ .inputs.listen_port }}/api/system/health/ready"
            expected_http_status_codes: [200]
            wait_at_most: 300s
```

If the container fails to start with a "read-only file system" error,
read `journalctl -u custom-plausible -n 50` on `analytics001`. Add a
`Tmpfs=` line for the one folder that the error names, with a comment that
says why. Never remove `ReadOnly`, `UserNS`, or `DropCapability`.

### 7. The fleet stages, in `playbooks/every_server.yml`

Put both stages between the `# --- Custom extensions (start) ---` and
`# --- Custom extensions (end) ---` lines, **after** the ClickHouse
recipe's stage `custom_clickhouse_analytics_server`, so ClickHouse and its
database are ready. The first stage asks each database server whether it
takes writes, and creates the database on the one that does. The second
gives Plausible that server's address.

```yaml
# playbooks/every_server.yml, between the Custom extensions lines,
# after custom_clickhouse_analytics_server
  - id: custom_plausible_database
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
      - role: custom_plausible_database
        inputs:
          postgresql_major_version: "{{ .vars.postgresql_major_version }}"
          pg_hba_file: "/var/lib/postgresql/{{ .vars.postgresql_major_version }}/pg_auto_failover_node/pg_hba.conf"
          login_address: "{{ .vars.private_ip_ranges.analytics_servers }}"
          this_server_takes_writes: "{{ .node_tasks.find_whether_this_server_takes_writes.stdout_json.takes_writes }}"
          database_password: "{{ .secrets.shop_PLAUSIBLE_DATABASE_PASSWORD }}"
    outputs:
      takes_writes: "{{ .node_tasks.find_whether_this_server_takes_writes.stdout_json.takes_writes }}"
      private_ip: "{{ .vars.private_ip }}"

  - id: custom_plausible
    nodes: analytics_servers
    skip_when_no_nodes_are_selected: true
    max_nodes_at_once: 1
    on_node_failure: stop_fleet_stage
    node_tasks:
      - role: custom_plausible
        inputs:
          image: "{{ .vars.custom.plausible.image }}"
          host_name: "{{ .vars.custom.plausible.host_name }}"
          listen_port: "{{ .vars.custom.plausible.listen_port }}"
          private_ip: "{{ .vars.private_ip }}"
          clickhouse_database: "{{ .vars.custom.clickhouse_analytics.database }}"
          database_servers: "{{ .outputs.custom_plausible_database }}"
          database_password: "{{ .secrets.shop_PLAUSIBLE_DATABASE_PASSWORD }}"
          secret_key_base: "{{ .secrets.shop_PLAUSIBLE_SECRET_KEY_BASE }}"
```

> [!NOTE]
> **After a database failover.** Your app finds the new primary by itself,
> because its `DATABASE_URL` lists every database server. Plausible takes
> one server only, so it keeps using the server that took writes at the
> last run. After a failover, Plausible cannot save new sites or settings,
> and the check `plausible_reaches_its_postgres_database` warns. Page views
> still go to ClickHouse. Run the two stages again, and Plausible follows
> the new primary:
> `./server_management_scripts/run_mmx_on_util01 run every_server --only-fleet-stages custom_plausible_database,custom_plausible`.
> With one database server, which is the Stack's default, this never happens.

### 8. The restore proof of the Postgres data

Add one query to the app's existing `restore_drill_check_queries` in
`mmx_project_settings.yml`. The ClickHouse data has its own weekly restore
check, from the ClickHouse recipe.

```yaml
# mmx_project_settings.yml, in apps.shop.restore_drill_check_queries
        - name: the_plausible_analytics_database_came_back
          sql: select exists (select 1 from pg_database where datname = 'plausible')
```

### 9. The checks, `mmwatchdog_checks/custom_plausible.yml`

Step 2 already appended the file's name to the analytics servers'
`mmwatchdog_check_files`. Change `10.20.7.1` when the analytics server has
another address.

```yaml
# Managed by MMX from mmwatchdog_checks/custom_plausible.yml in the systems repository.
# Plausible web analytics, from the recipe custom_recipes/plausible-analytics.md.
# Reason for warn: the site works without analytics. To be woken for a
# check, set that check's alert_severity to sos.
check_groups:
  custom_plausible:
    check_every: 1m
    time_limit_per_run: 10s
    # Reason for 10 minutes: Plausible changes its tables at start after an update.
    alert_after_failing_for: 10m
    recovered_after_healthy_for: 1m
    checks:
      plausible_container_runs:
        systemd_unit_state:
          systemd_unit: custom-plausible.service
          fail_when: the_unit_is_not_active
        alert_severity: warn
      # Plausible answers 200 only when it reaches Postgres and ClickHouse.
      # A request from the server to its own WireGuard address stays on the
      # loopback interface, so it needs no firewall rule.
      plausible_is_ready:
        http:
          url: "http://10.20.7.1:{{ .inputs.custom.plausible.listen_port }}/api/system/health/ready"
          expected_http_status_codes: [200]
        alert_severity: warn
      # Asks through Cloudflare and the tunnel. It also fails when the route
      # in cloudflared_config.yml, the DNS record, or the Cloudflare Access
      # bypass for /api/health is missing.
      plausible_public_address_answers:
        http:
          url: "https://{{ .inputs.custom.plausible.host_name }}/api/health"
          expected_http_status_codes: [200]
        alert_severity: warn
      # An event check: it warns at the first new log line that says
      # Plausible cannot reach Postgres or cannot write to it, such as after
      # a failover. It ends 30 minutes after the last such line.
      plausible_reaches_its_postgres_database:
        log_lines:
          journal_of_systemd_unit: custom-plausible.service
          fail_when_a_new_line_matches_regex: "read_only_sql_transaction|Postgres health check failure|password authentication failed"
        alert_severity: warn
        recovered_after_healthy_for: 30m
```

### 10. The route, the dashboard's protection, and the DNS record

**The route in the tunnel.** Open
`roles/tunnel_connector_and_caddy/files/cloudflared_config.yml` and add
one route above the catch-all line `- service: http_status:404`:

```yaml
  # custom_recipes/plausible-analytics.md: Plausible, on analytics001 over WireGuard.
  - hostname: plausible.example.com
    service: http://10.20.7.1:8000
```

The host name, the address, and the port must match step 3 and the
analytics server. Record the edit under `## Custom extensions` in your
systems repository's `AGENTS.md`: the file now differs from the core's.

**Cloudflare Access in front of the dashboard.** The person does this in
Cloudflare's dashboard, under Zero Trust, Access, Applications, **before**
the DNS record exists:

1. A self-hosted application for `plausible.example.com`, all paths, with
   an Allow policy for the team's email addresses. Allow the same sign-in
   methods as the Stack's private pages, passkeys and One-time PIN, and set
   the session duration to 30 days (`720h`). Cloudflare's default session
   lasts 24 hours.
2. A second self-hosted application for the same host name, with the paths
   `js/*`, `api/event`, and `api/health`, and a Bypass policy for
   Everyone. Visitors' browsers load the script from `js/` and send their
   page views to `api/event`, and MMWatchdog's public check reads
   `api/health`. Access applies the more specific path first. If the team
   shares a public dashboard link, add `share/*` too.

**The DNS record at Cloudflare.** Add a proxied CNAME record for the host
name, to the same tunnel that your app uses: `plausible` →
`TUNNEL_ID.cfargotunnel.com`, with "Proxied" on, the same way the setup
made the DNS record of your app's host name. Tell the person first: this
adds a public address.

### 11. Record it and run

Save this recipe as `custom_recipes/plausible-analytics.md` with
`source_url`, `source_commit`, and `applied_on` at the top. Add an entry to
`custom_extensions:` in `monkeymaxxing_stack_checklist.yml`, after the
ClickHouse recipe's entry:

```yaml
# monkeymaxxing_stack_checklist.yml, in custom_extensions
  - id: plausible-analytics
    title: Add Plausible web analytics
    recipe: services/plausible-analytics.md
    source_url: https://github.com/monkeymaxxing/monkeymaxxing-recipes/blob/<SHA>/services/plausible-analytics.md
    source_commit: "<SHA>"
    applied_on: "2026-11-25"
    state: done
    verification: "The seven steps of the Verification check section passed."
```

Replace `<SHA>` with the full commit you read and the date with the UTC
date of the applying commit.

Then follow your `AGENTS.md`: run `mmx validate`, commit, publish, run the
dryrun, and run `./server_management_scripts/run_mmx_on_util01 run every_server`
in a quiet hour, because the tunnel connectors restart once for the new
route.

### 12. Register the owner, and add the site

Open `https://plausible.example.com/register` immediately, sign in through Cloudflare Access, register the owner account with a long password from your password manager, and turn on two-factor sign-in in Plausible's account settings.

Next, add your website in Plausible and paste its tracking snippet into your app's page layout (it loads a script from `https://plausible.example.com/js/`). If your app sends a `Content-Security-Policy` header, add `https://plausible.example.com` to both `script-src` and `connect-src`.

This recipe doesn't configure outbound email, so email invitations and password resets won't send - the owner creates invite links and shares them directly. To enable email later, add Plausible's `MAILER_` and `SMTP_` variables to `plausible.env` and store the SMTP password in the vault.

## Verification check

Run steps 1, 2, and 4 on `analytics001` via `./server_management_scripts/run_mmx_on_util01 run-command --nodes analytics001 -- COMMAND`.

1. **Only the WireGuard address listens:**

   ```sh
   ss -tlnp | grep ':8000'
   ```

   Expected: one line showing `10.20.7.1:8000`. If you see `0.0.0.0:8000`, `*:8000`, or `[::]:8000`, stop and fix the binding before continuing.

2. **Plausible reaches both databases:**

   ```sh
   curl -fsS http://10.20.7.1:8000/api/system/health/ready
   ```

   Expected: exit code 0 and a response containing `"postgres":"ok"` and `"clickhouse":"ok"`.

3. **The public address works, and the dashboard is protected.** From any machine:

   ```sh
   curl -fsS https://plausible.example.com/api/health
   curl -sS -o /dev/null -w '%{http_code}\n' https://plausible.example.com/js/script.js
   curl -sS -o /dev/null -w '%{http_code}\n' https://plausible.example.com/login
   ```

   Expected: the same health payload as step 2, `200` for the script, and a `302` redirect to Cloudflare Access for `/login`. A `404` from Cloudflare means the tunnel route is missing or mismatched; a DNS error means the DNS record isn't active yet.

4. **MMWatchdog is happy:**

   ```sh
   sudo mmwatchdog check-now custom_plausible --count-as-scheduled-run --json
   ```

   Expected: exit code 0, with all four checks (`plausible_container_runs`, `plausible_is_ready`, `plausible_public_address_answers`, and `plausible_reaches_its_postgres_database`) healthy.

5. **Page views arrive in ClickHouse.** Load a page on your site in a browser, wait a minute, then run on `analytics001`:

   ```sh
   clickhouse-client --host 127.0.0.1 --query "SELECT count() FROM plausible_events_db.events_v2"
   ```

   Expected: a count above 0. Plausible batches writes, so the first view can take a few seconds to appear.

6. **The ClickHouse backup and restore check pass** with live page views included. Run verification step 5 from the ClickHouse recipe; expect `events_v2: N rows restored, N counted before the backup` with matching nonzero counts and `custom_clickhouse_analytics_backups` healthy.

7. **Only the owner is registered.** Opening `/register` again confirms that registration requires an invitation.

The next weekly Postgres restore drill verifies Plausible's Postgres data and reports `the_plausible_analytics_database_came_back` as passed.

## Clean removal

Follow these steps in order so no spurious alerts fire while tearing things down:

1. **Export old stats if you want to keep them.** Plausible exports site stats as CSV files from site settings, and step 1 of the ClickHouse recipe's removal keeps the raw events.
2. **Remove the public integration.** Delete the tracking snippet from your app and deploy, remove the proxied CNAME record and both Cloudflare Access apps, and delete the Plausible route (`hostname:`, `service:`, and comment) from `cloudflared_config.yml`.
3. **Swap the stages for removal stages.** Inside `# --- Custom extensions ---`, replace the two Plausible stages with the two below, in order (removing the container first ensures no active session blocks dropping the database):

   ```yaml
     - id: remove_the_custom_plausible_container
       nodes: analytics_servers
       skip_when_no_nodes_are_selected: true
       on_node_failure: stop_fleet_stage
       node_tasks:
         - id: remove_the_plausible_container
           podman_quadlet:
             name: custom-plausible.container
             state: file_and_service_removed_named_volumes_kept
         - id: remove_the_plausible_settings
           directory:
             path: /etc/custom_plausible
             state: absent
             also_delete_everything_inside: true
         - id: remove_the_plausible_image
           shell:
             script: podman image rm --ignore "$IMAGE"
             env:
               IMAGE: ghcr.io/plausible/community-edition:v3.2.2@sha256:f92a0d7f608187ae6163fb9a033281d0a0c1d4fcb895205676432eff82c9aec4

     - id: remove_the_custom_plausible_database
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
         - id: drop_the_plausible_database
           when: "{{ .node_tasks.find_whether_this_server_takes_writes.stdout_json.takes_writes }}"
           postgresql_database:
             name: plausible
             state: deleted_with_all_its_data
         - id: drop_the_plausible_role
           when: "{{ .node_tasks.find_whether_this_server_takes_writes.stdout_json.takes_writes }}"
           postgresql_role:
             name: plausible
             state: absent
         - id: remove_the_include_line
           line:
             path: "/var/lib/postgresql/{{ .vars.postgresql_major_version }}/pg_auto_failover_node/pg_hba.conf"
             line: include_if_exists /etc/postgresql/pg_hba_custom_plausible.conf
             state: absent
         - id: remove_the_plausible_login_rule
           file:
             path: /etc/postgresql/pg_hba_custom_plausible.conf
             state: absent
         - id: reload_postgres
           shell:
             script: '"/usr/lib/postgresql/$POSTGRESQL_MAJOR_VERSION/bin/psql" --no-psqlrc --quiet --port 5432 --command "select pg_reload_conf()"'
             run_as_user_account: postgres
             env:
               POSTGRESQL_MAJOR_VERSION: "{{ .vars.postgresql_major_version }}"
   ```

   Use the exact image string you had in `custom.plausible.image`. These stages leave the `podman` package installed.
4. **Remove checks, restore query, firewall rules, and settings.** Remove `custom_plausible.yml` from the analytics servers' `mmwatchdog_check_files` and delete `mmwatchdog_checks/custom_plausible.yml`. Remove `the_plausible_analytics_database_came_back` from the app's `restore_drill_check_queries`, the three `connections_between_server_pools` entries from step 2, the `plausible:` key under `custom:`, `PLAUSIBLE_DATABASE_PASSWORD` and `PLAUSIBLE_SECRET_KEY_BASE` from `secrets_from_vault`, and the six `app_secrets` lines from step 4.
5. **Apply and verify.** Commit, push, and run `every_server`. Confirm that `systemctl status custom-plausible.service` on `analytics001` reports the unit isn't found, `ss -tlnp | grep ':8000'` prints nothing, and `runuser -u postgres -- psql --no-psqlrc --tuples-only --command "select count(*) from pg_database where datname = 'plausible'"` on the primary database server returns `0`.
6. **Delete the remaining files in a second commit.** Remove both removal stages, `roles/custom_plausible/`, `roles/custom_plausible_database/`, `custom_recipes/plausible-analytics.md`, the `plausible-analytics` entry under `custom_extensions:`, and the notes under `## Custom extensions` in `AGENTS.md`. The two unused vault keys can stay in the vault safely. Run `mmx validate`, commit, and push.
7. **Remove ClickHouse unless something else uses it.** Follow the ClickHouse recipe's "Clean removal" to tear down `analytics001`, its checks, and its settings, and to delete the B2 key and (once locked retention expires) the bucket. Your system is then back to its original state.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack or Solo release and are outside core support.
