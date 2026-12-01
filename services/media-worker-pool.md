---
id: media-worker-pool
title: Add media worker servers for heavy jobs
category: services
applies_to: [stack]
summary: Adds a pool of media worker servers that run the app's heavy jobs, such as video transcoding or large image and PDF rendering, apart from the ordinary background jobs, with an optional GPU. The servers keep no data, so they need no backup.
author: monkeymaxxing
---

# Add media worker servers for heavy jobs

This recipe adds a new server pool, `media_worker_servers`, with one server,
`media001`. It runs your app's own container image with a second worker
command, such as `bin/media-jobs`, that takes only the heavy jobs: video
transcoding with FFmpeg, large image or PDF rendering, or machine-learning
inference on the server. Your ordinary background jobs, such as emails and
webhooks, stay where they are and no longer wait behind a 20-minute video.

## When to use this (and when you don't need it)

**Most apps do not need this recipe.** The Stack already runs background
jobs, and already has a place for more of them:

- Each app's **job container** runs its `jobs_command` on the app servers.
- When jobs compete with web requests for CPU, the Stack's own
  [Add jobs servers](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/add_jobs_servers.md)
  procedure moves every job container to `jobs001` and up.
- A short image resize, a thumbnail, or a small PDF is an ordinary job.
  It belongs in the ordinary job queue.

Add media worker servers only when one of these is true, and you can show
it:

- **Heavy jobs starve ordinary jobs.** For example, the `jobs_servers`
  pool's CPU stays above its 70% limit while transcodes run, and a sign-up
  email waits 15 minutes behind them. The
  [background job queue check](../watchdog-checks/background-job-queue.md)
  measures that wait.
- **Heavy jobs need different hardware.** A transcode wants many dedicated
  CPU cores and lots of memory for a few minutes. Inference wants a GPU.
  Sizing all jobs servers for the heaviest job wastes money on every
  ordinary job.
- **Heavy jobs need a hard limit.** One large video must not use all of a
  server's memory and get the ordinary job worker killed with it.

If more `jobs_servers` or a bigger `jobs_servers` type would solve the
problem, do that instead. It is a Stack step with no new pool.

## What it adds and what it costs

| Part | What it is |
| --- | --- |
| A new server pool | `media_worker_servers`, with one server, `media001`, at `10.20.8.1`, in the address block `10.20.8.0/24` |
| Software | Podman and the app's own image, as on the jobs servers. FFmpeg, ImageMagick, or a model runtime goes **inside the app's image**, from the image's own Debian packages. Nothing new is downloaded on the server. With a GPU: Debian's NVIDIA driver and NVIDIA's Container Toolkit ([GPU servers](#gpu-servers)). |
| A container | `shop-media-jobs.service`: the app's image at a pinned tag, running `bin/media-jobs`, with a systemd CPU and memory limit and a scratch folder that is emptied at every start |
| Network | WireGuard peers between `media001` and the database servers, and a firewall rule on each database server that opens TCP `5432` to `media001`, through one line of `connections_between_server_pools`. `media001` reaches R2 over outbound HTTPS, which is already allowed on every server. |
| One Postgres login rule | One line in `roles/database_server/files/pg_hba_logins_of_the_apps.conf`, so the app's database role may log in from `10.20.8.0/24`. This file is outside the extension block. Step 3 explains why. |
| A role | `roles/custom_media_worker_server/main.yml` |
| A fleet stage | `custom_media_worker_server` in `playbooks/every_server.yml`, inside the `# --- Custom extensions ---` lines |
| Settings | `custom.media_workers` in `mmx_project_settings.yml`: the app, the image tag, the command, the limits, and whether the server has a GPU |
| An MMWatchdog check file | `mmwatchdog_checks/custom_media_worker.yml`, with the check groups `custom_media_worker`, `custom_media_worker_readings`, and, with a GPU, `custom_media_worker_gpu` |
| App code | A separate `media` queue in the app's Postgres job queue, and the `bin/media-jobs` command that runs only that queue. Step 7 describes both. |
| Records | `custom_recipes/media-worker-pool.md` and an entry under `custom_extensions:` in `monkeymaxxing_stack_checklist.yml` |

**Cost without a GPU:** one Hetzner Cloud server sized for your heaviest
job. A shared-vCPU `cx33` (4 vCPU, 8 GB) costs a few euros a month and
suits image and PDF work. For steady video work, choose dedicated vCPUs
(Hetzner's `ccx` types, from a few tens of euros a month): FFmpeg keeps
every core busy for minutes, and a shared core can be slowed by its
neighbors. Check your provider's current price before you add the server:
the pool has no entry in `growth_limits`, so the coding agent must ask you,
with the price, before it creates the server.

**Cost with a GPU:** much higher. See [GPU servers](#gpu-servers).

**Ongoing work:**

- **A release reaches the media workers by its own commit.** A deploy
  changes the app servers and jobs servers. The media workers stay on the
  tag in `custom.media_workers.image_tag` until the coding agent sets it to
  the new tag and runs `every_server` (step 8). The Stack already requires
  every migration to keep the running release working, so a media worker
  that is one release behind keeps working.
- **Reboots.** Debian security updates install automatically, and kernel
  updates require a reboot. While `media001` is the only server in its pool,
  the Stack's automatic weekly maintenance won't reboot it because weekly
  maintenance only reboots pools with two or more servers. After 30 days,
  MMWatchdog's `no_reboot_waits` check warns that `media001` is waiting for a
  reboot. Your coding agent then runs
  `./server_management_scripts/run_mmx_on_util01 run reboot_servers_after_updates`
  inside the maintenance window (`maintenance_window` in
  `mmx_project_settings.yml`, Wednesday 03:00 UTC for 120 minutes by
  default). Any media job in flight stops and gets retried from the queue
  after the reboot. Once you add `media002`, weekly maintenance reboots
  `media001` and `media002` one at a time automatically.
- **Database connections.** Each media worker holds Postgres connections.
  Keep the media command's pool small, such as 2 connections, so the
  Stack's sum of connections stays under 70 of Postgres's 100.

## Data, security, and backups

**Stateless, because nothing on `media001` is the only copy of anything.**

- **The input files** are in Cloudflare R2, in the app's uploads bucket,
  which `util01` already copies every night to the locked B2 bucket.
- **The job state** (which video, which step, which result) is in Postgres,
  in the app's job queue and tables, which pgBackRest already backs up.
- **The output files** go back to R2, under new object keys, and the job
  records their keys in Postgres in the same transaction that marks the job
  done.
- **The scratch folder,** `/var/lib/shop-media-scratch` on the server, is
  `/scratch` in the container. The job writes its working files there and
  deletes its own folder when it ends. systemd empties the whole folder
  every time the container starts, so a crash leaves nothing behind for
  long.

Because nothing unique lives on it, `media001` needs no backup or restore
drill. If `media001` fails, replace it with a new server using
[Add a server](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/add_a_server.md),
and any jobs it was running will be retried from the queue. The triage
agent's replacement playbooks only cover app, jobs, and load-balancer
servers, so a person replaces a failed `media001`.

**Never keep the only copy of a file on `media001`.** If a job's result
exists only on the scratch disk, a reboot loses it. Upload the result to R2
before the job is marked done.

**Network.** `media001` listens on no port of its own. It only connects
out:

| Connection | Where it comes from |
| --- | --- |
| WireGuard peers between `media_worker_servers` and `database_servers` | One line in `connections_between_server_pools` |
| UFW: TCP `5432` on each database server, from `media001` | The same line |
| Postgres login of the app's role from `10.20.8.0/24` | One line in `pg_hba_logins_of_the_apps.conf` (step 3) |
| Outbound HTTPS to R2 (`<account>.r2.cloudflarestorage.com`) | Already allowed on every server |
| MMWatchdog on `media001` | Already part of every server |

Media workers connect to Postgres directly on port `5432` rather than through
PgBouncer on `6432`, because a long media job often holds its database
session across transactions, which PgBouncer's transaction mode doesn't
preserve.

**Secrets.** `media001` gets the app's existing secrets, the same ones the
jobs servers get (including the database password and R2 keys). They come
from the vault into `/etc/shop/shop.env` (mode `0600`, owner `root`) and
never enter Git. This recipe adds no new vault key.

**The container** keeps every protection of the Stack's job containers: a
read-only file system, its own unprivileged user range (`UserNS=auto`), no
Linux capabilities, no new privileges, and the Stack's AppArmor profile
`monkeymaxxing-app-containers`. The only writable disk path is `/scratch`.

**Limits.** systemd caps the container at `cpu_limit_percent` of one core
and `memory_limit_megabytes` of RAM so SSH, WireGuard, and MMWatchdog keep
enough headroom during a transcode for you to log in and for checks to
report. If a job exceeds the memory limit, the kernel kills it, MMWatchdog's
built-in `out_of_memory_kills` check warns you, and the queue retries the
job. A job that gets killed repeatedly is too large for the server - either
give the server more memory or split the work into smaller jobs.

**MMWatchdog.** One new file, `mmwatchdog_checks/custom_media_worker.yml`.
Every group name uses underscores only, so it matches `^[a-z0-9_]+$` and the
triage agent may run `mmwatchdog check-now` on it:

- `custom_media_worker`: `shop-media-jobs.service` is active. `warn`: when
  the worker stops, media jobs wait in Postgres, but nothing is lost and the
  rest of the app works. MMHotline gives the triage agent 15 minutes
  (`warn_waits_for_the_triage_agent_minutes`) to look before a warning
  reaches a person.
- `custom_media_worker_readings`: the container's CPU and memory, recorded
  only, never alerting. A media server is busy by design, so a CPU limit
  would warn all day. The triage agent reads these numbers when it looks
  at a slow queue.
- `custom_media_worker_gpu`, only with a GPU: `nvidia-smi -L` lists the GPU.
  `warn`: after a kernel update, the driver can fail to load, and the jobs
  then fail.

Disk space and memory kills are already checked on every server by
`every_server.yml`. **The signal to add another media server is the queue,
not the CPU:** add the `media` queue to the
[background job queue check](../watchdog-checks/background-job-queue.md)
with a `max_oldest_job_age_minutes` that fits your users, such as 30.

**Files that change outside the extension block.** The recipe touches no
vault key, no `sudoers`, no `ssh/`, and no file that the systems desk
update (`ssh desk01-update`) watches, so the coding agent has no reason to
stop and ask for those. It does change two Stack files outside the
extension block: one line in
`roles/database_server/files/pg_hba_logins_of_the_apps.conf` (step 3), and,
with a GPU, one line in `roles/every_server/files/unattended_upgrades.conf`
([GPU servers](#gpu-servers)). It also adds `MEDIA_JOBS_RUN_HERE` to the
app's `env:` and `staging_env:` (step 7). A later Stack upgrade merges these
files with `--3way`, so the lines survive unless upstream changes the same
lines. Record them under `## Custom extensions` in your systems
repository's `AGENTS.md`.

## Apply steps

> [!WARNING]
> **This recipe adds a new server pool** and changes two core Stack files
> outside the extension block (`roles/database_server/files/pg_hba_logins_of_the_apps.conf`,
> and with a GPU `roles/every_server/files/unattended_upgrades.conf`), plus
> `MEDIA_JOBS_RUN_HERE` in the app's `env:` and `staging_env:`. The coding
> agent tells the person all of this, with the new server's monthly price,
> and waits for yes before it starts. It touches no vault key, no `sudoers`,
> no `ssh/`, and no file that the Stack's systems desk update
> (`ssh desk01-update`) watches.

Read the [Add a new kind of server pool](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/add_a_new_kind_of_server_pool.md)
procedure in your systems repository first: this recipe is its six
decisions, written out for media workers. Then follow it, section by
section.

**The coding agent adapts these values:** the app's name (`shop` below),
the next free address block (`10.20.8.0/24`, if `10.20.8.x` is taken; then
change `10.20.8.1` everywhere below), the server's `server_type` and
`location` (use the same `location` as the database servers', for short
round trips to Postgres), the media command, the limits, and whether the
server has a GPU. The app's secrets in step 5 must be exactly the list in
the `jobs_server` stage's `app_secrets:`.

### 1. The pool, in `inventories/servers.yml`

```yaml
# inventories/servers.yml, under vars.private_ip_ranges
    media_worker_servers: 10.20.8.0/24
```

```yaml
# inventories/servers.yml, under vars.connections_between_server_pools
    - from_pool: media_worker_servers
      to_pool: database_servers
      tcp_ports: [5432]
      why: The media workers take media jobs from the apps' Postgres job queue, directly on 5432, never through PgBouncer.
```

```yaml
# inventories/servers.yml, in vars, beside the other is_..._server flags
  is_media_worker_server: false
```

Add the group at the end of `groups:`, with no server yet:

```yaml
# inventories/servers.yml, under groups
  # Media workers, from the media-worker-pool recipe. media001 is added
  # with operating_procedures/add_a_server.md after mmx validate passes.
  media_worker_servers:
    nodes: []
    vars:
      is_media_worker_server: true
      mmwatchdog_check_files: [every_server.yml, custom_media_worker.yml]
```

Add the pool's row to the table "Server names and private addresses" in
your systems repository's `AGENTS.md`: `media001` | `media_worker_servers`
| `10.20.8.N`.

### 2. The settings, in `mmx_project_settings.yml`

Put the settings between the `# --- Custom extensions ---` lines. Replace
`custom: {}` with the form below. If `custom:` already has other keys, add
only the `media_workers:` key under it:

```yaml
# mmx_project_settings.yml, between the Custom extensions lines
  custom:
    media_workers:
      # The app whose media jobs these servers run. One app per pool.
      app: shop
      # The image tag media001 runs: a full app commit ID, or the same with
      # -rebuilt-<N>, as in deployed_image_tags. Set it to production's tag
      # after each production deploy (recipe media-worker-pool, step 8).
      # Reason for a tag of its own: a deploy runs the migrations before the
      # new code starts; the media workers move only after the deploy passed.
      image_tag: "3f2a1c97d4e85b60a1c2d3e4f5061728394a5b6c"
      # The command that runs only the media queue.
      command: bin/media-jobs
      # How many media jobs one server runs at once. Reason for 1: one
      # FFmpeg transcode already uses every core. Raise it for small jobs,
      # such as PDF pages.
      jobs_at_once: 1
      # How long a running media job gets to finish when the container stops,
      # such as at a release change, from 10 to 3600 seconds. Reason for 600:
      # most transcodes of a short video finish in 10 minutes; a longer job
      # is stopped and runs again from the start.
      seconds_a_job_gets_to_finish_when_stopped: 600
      # The container's CPU limit, in percent of one core. Reason for 350 on
      # a 4-core server: half a core stays free for SSH, WireGuard, and
      # MMWatchdog. Use (cores - 0.5) x 100.
      cpu_limit_percent: 350
      # The container's memory limit. Reason for 6144 on an 8 GB server:
      # 2 GB stay for the system. A job past the limit is killed and retried.
      memory_limit_megabytes: 6144
      # true only on a server with an NVIDIA GPU and its driver (GPU servers).
      gpu: false
```

### 3. The Postgres login, in `roles/database_server/files/pg_hba_logins_of_the_apps.conf`

The firewall line of step 1 lets `media001` reach Postgres, but Postgres
also checks where a login comes from. Add these lines at the end of the
file. They let only the app's own role log in to its own database from the
media workers' block, with its password:

```text
{{- if not .inputs.is_staging_server }}
# From the media-worker-pool recipe: shop's media workers log in from their block.
host    shop   shop   10.20.8.0/24   scram-sha-256
{{- end }}
```

This file is outside the extension block, because the Stack gives Postgres
logins no extension slot. Keep the two lines together, with their comment,
so a later Stack upgrade's `--3way` merge keeps them.

### 4. The role, `roles/custom_media_worker_server/main.yml`

The role reuses the Stack's own env-file templates, so `media001` gets
exactly the settings and secrets a jobs server gets.

```yaml
# roles/custom_media_worker_server/main.yml
# Media workers, from the media-worker-pool recipe. Each server runs one
# app's image with its media command, which takes only the media queue.
# The server keeps no data: inputs and outputs are in R2, job state is in
# Postgres, and the scratch folder is emptied at every start.
inputs:
  apps:                                     # one entry: the app named by custom.media_workers.app
    type: mapping
    required: true
  media_workers:                            # vars.custom.media_workers
    type: mapping
    required: true
  is_staging_server: {type: boolean, default: false}
  database_moving_in: {type: mapping, default: {}}
  nightly_work_starts_at:                   # vars.nightly_work_starts_at: the image cleanup timer's time follows from it
    type: string
    required: true
  weekly_work_day:                          # vars.weekly_work_day: the image cleanup's day
    type: string
    required: true
  database_servers:                         # the servers the app's DATABASE_URL lists
    type: list
    required: true
  apps_connect_through_pgbouncer:           # read by app_secrets.env; the media container reads the direct file last
    type: boolean
    required: true
  container_registry_username:
    type: string
    required: true
  container_registry_password:
    type: string
    required: true
    secret: true
  app_secrets:                              # the same entries as the jobs_server stage's app_secrets
    type: mapping
    required: true
    secret: true

node_tasks:
  - id: install_podman
    apt_package:
      packages:
        - {name: podman, version: newest_when_first_installed}

  # roles/every_server installs AppArmor, the app-container profile, and the
  # containers subuid/subgid range only on app, jobs, and staging servers.
  # Load the same profile and range on media_worker_servers so UserNS=auto
  # and apparmor=monkeymaxxing-app-containers work here too.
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

  - id: create_the_settings_directory_of_the_app
    loop: "{{ .inputs.apps }}"
    as: app
    directory:
      path: "/etc/{{ .app.key }}"
      owner: root
      group: root
      permissions_mode: "0755"

  # Emptied by systemd at every start of the container (ExecStartPre below).
  - id: create_the_scratch_directory
    loop: "{{ .inputs.apps }}"
    as: app
    directory:
      path: "/var/lib/{{ .app.key }}-media-scratch"
      owner: root
      group: root
      permissions_mode: "0700"

  - id: settings_and_secrets_of_the_app
    loop: "{{ .inputs.apps }}"
    as: app
    key: "{{ .app.key }}"
    task_block:
      id: settings_and_secrets
      changes:
        - id: write_the_plain_settings
          file:
            path: "/etc/{{ .app.key }}/{{ .app.key }}_settings.env"
            template: ../../files_used_by_several_roles/app_settings.env
            owner: root
            group: root
            permissions_mode: "0644"
        - id: write_the_secrets
          file:
            path: "/etc/{{ .app.key }}/{{ .app.key }}.env"
            template: ../../files_used_by_several_roles/app_secrets.env
            owner: root
            group: root
            permissions_mode: "0600"
        - id: write_the_database_settings_direct_to_postgres
          file:
            path: "/etc/{{ .app.key }}/{{ .app.key }}_database_direct_to_postgres.env"
            template: ../../files_used_by_several_roles/app_database_direct_to_postgres.env
            owner: root
            group: root
            permissions_mode: "0600"
      activate:
        - id: restart_the_media_container
          systemd_service:
            name: "{{ .app.key }}-media-jobs.service"
            state: do_not_start_or_stop

  - id: media_container_of_the_app
    loop: "{{ .inputs.apps }}"
    as: app
    key: "{{ .app.key }}"
    task_block:
      id: media_container
      changes:
        - id: pull_the_image_of_the_release
          podman_image:
            image: "{{ .app.value.image }}:{{ .inputs.media_workers.image_tag }}"
            pull_image: when_missing
            registry_username: "{{ .inputs.container_registry_username }}"
            registry_password: "{{ .inputs.container_registry_password }}"
        - id: install_the_quadlet_file_of_the_media_container
          podman_quadlet:
            name: "{{ .app.key }}-media-jobs.container"
            content: |
              # Managed by MMX from roles/custom_media_worker_server/main.yml in the systems repository.
              [Unit]
              Description={{ .app.key }} media job container (media-worker-pool recipe)

              [Container]
              ContainerName={{ .app.key }}-media-jobs
              Image={{ .app.value.image }}:{{ .inputs.media_workers.image_tag }}
              Network=host
              EnvironmentFile=/etc/{{ .app.key }}/{{ .app.key }}_settings.env
              EnvironmentFile=/etc/{{ .app.key }}/{{ .app.key }}.env
              # Read last: DATABASE_URL at Postgres's own port 5432, never PgBouncer.
              EnvironmentFile=/etc/{{ .app.key }}/{{ .app.key }}_database_direct_to_postgres.env
              Environment=MEDIA_JOBS_AT_ONCE={{ .inputs.media_workers.jobs_at_once }}
              Environment=MEDIA_SCRATCH_DIRECTORY=/scratch
              Exec={{ .inputs.media_workers.command }}
              LogDriver=journald
              # The same protections as the Stack's job containers.
              ReadOnly=true
              ReadOnlyTmpfs=true
              UserNS=auto
              DropCapability=all
              NoNewPrivileges=true
              PodmanArgs=--security-opt=apparmor=monkeymaxxing-app-containers
              # The only writable disk path. :U gives it to the container's own user range.
              Volume=/var/lib/{{ .app.key }}-media-scratch:/scratch:U
              {{- if .inputs.media_workers.gpu }}
              # Every NVIDIA GPU, from the CDI file that nvidia-cdi-refresh writes.
              AddDevice=nvidia.com/gpu=all
              {{- end }}
              StopTimeout={{ .inputs.media_workers.seconds_a_job_gets_to_finish_when_stopped }}

              [Service]
              # A crash or a reboot can leave scratch files: start empty.
              ExecStartPre=/usr/bin/find /var/lib/{{ .app.key }}-media-scratch -mindepth 1 -delete
              CPUAccounting=yes
              MemoryAccounting=yes
              CPUQuota={{ .inputs.media_workers.cpu_limit_percent }}%
              MemoryMax={{ .inputs.media_workers.memory_limit_megabytes }}M
              Restart=always

              [Install]
              WantedBy=multi-user.target
      activate:
        - id: run_the_media_container
          systemd_service:
            name: "{{ .app.key }}-media-jobs.service"
            state: running

  # Each image change pulls a new image, so the jobs servers' weekly image
  # cleanup runs here too.
  - task_block:
      id: podman_image_cleanup
      changes:
        - id: install_the_image_cleanup_service
          systemd_unit:
            name: podman-image-cleanup.service
            template: ../../files_used_by_several_roles/podman_image_cleanup.service
        - id: install_the_image_cleanup_timer
          systemd_unit:
            name: podman-image-cleanup.timer
            template: ../../files_used_by_several_roles/podman_image_cleanup.timer
      activate:
        - id: run_the_image_cleanup_timer
          systemd_service:
            name: podman-image-cleanup.timer
            state: running
            start_at_boot: true
```

### 5. The fleet stage, in `playbooks/every_server.yml`

Put the stage between the `# --- Custom extensions (start) ---` and
`# --- Custom extensions (end) ---` lines. Keep the boundary comments
intact. Copy the `app_secrets:` entries from the `jobs_server` stage of the
same file, so the lists stay equal:

```yaml
# playbooks/every_server.yml, between the Custom extensions lines
  - id: custom_media_worker_server
    nodes: media_worker_servers
    skip_when_no_nodes_are_selected: true     # a system with no media worker yet
    max_nodes_at_once: 1
    on_node_failure: stop_fleet_stage
    node_tasks:
      - role: custom_media_worker_server
        inputs:
          apps:
            shop: "{{ .vars.apps.shop }}"
          media_workers: "{{ .vars.custom.media_workers }}"
          nightly_work_starts_at: "{{ .vars.nightly_work_starts_at }}"
          weekly_work_day: "{{ .vars.weekly_work_day }}"
          database_moving_in: "{{ .vars.database_moving_in }}"
          database_servers: "{{ .inventory.groups.database_servers }}"
          apps_connect_through_pgbouncer: "{{ .vars.apps_connect_through_pgbouncer.production }}"
          container_registry_username: "{{ .vars.container_registry_read_only_username }}"
          container_registry_password: "{{ .secrets.container_registry_read_only_token }}"
          # The same entries as app_secrets in the jobs_server stage.
          app_secrets:
            shop_database_password: "{{ .secrets.shop_database_password }}"
            shop_SECRET_KEY_BASE: "{{ .secrets.shop_SECRET_KEY_BASE }}"
            shop_STRIPE_API_KEY: "{{ .secrets.shop_STRIPE_API_KEY }}"
            shop_R2_ACCESS_KEY_ID: "{{ .secrets.shop_R2_ACCESS_KEY_ID }}"
            shop_R2_SECRET_ACCESS_KEY: "{{ .secrets.shop_R2_SECRET_ACCESS_KEY }}"
```

When the team later adds a secret to the app, add it here too, in the same
commit as the `jobs_server` stage. Without it, the run fails and names the
missing secret, so no worker starts with a missing setting.

### 6. The check file, `mmwatchdog_checks/custom_media_worker.yml`

```yaml
# mmwatchdog_checks/custom_media_worker.yml
# Managed by MMX from mmwatchdog_checks/custom_media_worker.yml in the systems repository.
# Media workers, from the media-worker-pool recipe. When the worker stops,
# media jobs wait in Postgres and nothing is lost, so the checks are warn.
# The signal for another media server is the media queue's wait, from the
# background-job-queue recipe, not this server's CPU, which is busy by design.
check_groups:
  custom_media_worker:
    check_every: 1m
    time_limit_per_run: 10s
    # 3 minutes ignores a restart in progress, such as a release change.
    alert_after_failing_for: 3m
    recovered_after_healthy_for: 1m
    checks:
      # Reason for warn: systemd restarts the container after a crash; the
      # warning means it did not stay up. Media jobs wait meanwhile.
      media_worker_runs:
        systemd_unit_state:
          systemd_unit: shop-media-jobs.service
          fail_when: the_unit_is_not_active
        alert_severity: warn

  # Recorded only: the triage agent reads them when the media queue is slow.
  custom_media_worker_readings:
    check_every: 5m
    time_limit_per_run: 10s
    alert_after_failing_for: 15m
    recovered_after_healthy_for: 5m
    checks:
      media_worker_cpu:
        only_record_readings: true
        systemd_unit_resource:
          systemd_unit: shop-media-jobs.service
          resource: cpu
      media_worker_memory:
        only_record_readings: true
        systemd_unit_resource:
          systemd_unit: shop-media-jobs.service
          resource: memory
```

With `gpu: true`, add this group to the same file:

```yaml
  # Only on a GPU server. Reason for warn: after a kernel update the NVIDIA
  # module can fail to build or load; GPU jobs then fail and wait for a person.
  custom_media_worker_gpu:
    check_every: 5m
    time_limit_per_run: 20s
    alert_after_failing_for: 10m
    recovered_after_healthy_for: 5m
    checks:
      the_gpu_answers:
        shell:
          script: nvidia-smi -L | grep -q '^GPU 0:'
        alert_severity: warn
```

### 7. Let the app use it: a separate media queue

The app needs two small changes, in its own repository:

**A. Put heavy jobs on their own queue,** named `media`, in the app's
existing Postgres job queue. Most queue libraries have named queues:
Solid Queue and GoodJob (`queue_as :media`), Oban (`queue: :media`),
Procrastinate, pg-boss, or a `queue_name` column with `FOR UPDATE SKIP
LOCKED`. Each media job:

1. downloads its input from R2 into `$MEDIA_SCRATCH_DIRECTORY/<job id>/`,
2. does the work, with FFmpeg or the renderer in the app's image,
3. uploads the result to R2 under a new key,
4. in one database transaction, records the result's key and marks the
   job done,
5. deletes its scratch folder.

A job that stops halfway runs again from step 1, so make it safe to run
twice: a second upload under the same new key replaces the first.

**B. Add the command `bin/media-jobs`,** which starts the queue's worker for
the `media` queue only, with `MEDIA_JOBS_AT_ONCE` workers and a database
pool of 2.

**C. Keep the ordinary worker off the media queue in production, and on it
elsewhere.** The app's normal `jobs_command` reads `MEDIA_JOBS_RUN_HERE`:
`"true"` means it runs the `media` queue as well. Add it in
`mmx_project_settings.yml`:

```yaml
# mmx_project_settings.yml, in apps.shop.env
        MEDIA_JOBS_RUN_HERE: "true"
```

```yaml
# mmx_project_settings.yml, in apps.shop.staging_env
        MEDIA_JOBS_RUN_HERE: "true"
```

Start with `"true"` everywhere, so media jobs keep running before
`media001` exists. Step 8 turns it off in production once `media001` takes
the jobs, as the Stack's jobs servers move does. `staging01` keeps
`"true"`: it has no media worker, and its own job container runs the
media queue on seed data.

Deploy the app with these changes, as the Stack says.

### 8. Add the server, move the media jobs, and follow releases

1. Run `mmx validate`, commit, and push.
   **Check:** `mmx validate` passes.
2. Set `custom.media_workers.image_tag` to production's tag from
   `deployed_image_tags.production.shop`, the release that has
   `bin/media-jobs`.
3. Add `media001` with `operating_procedures/add_a_server.md`: name
   `media001`, group `media_worker_servers`, `private_ip: 10.20.8.1`, and
   the `server_type` and `location` that the provider script's receipt
   records. Ask the person first, with the monthly price.
   **Check:** the checks of `add_a_server.md`. The dryrun of `every_server`
   proposes `media001`'s changes, and a firewall and `pg_hba` change on
   each database server.
4. Check that `media001` runs media jobs: queue one, such as by uploading a
   short video in the app, and read the worker's journal (Verification
   check 3).
5. Set `MEDIA_JOBS_RUN_HERE: "false"` in `apps.shop.env` (leave
   `staging_env` at `"true"`), commit, push, and run `every_server`. The
   job containers restart one server at a time, without the media queue.
   Waiting media jobs stay in the queue, where `media001` takes them.
   **Check:** a new media job runs on `media001`, and the ordinary job
   container's journal shows no media job after the run.

**After each production deploy:** set `custom.media_workers.image_tag` to
the tag that `deploy` just released, commit, push, and run `every_server`.
`media001` restarts on the new release after its running job finishes or
`seconds_a_job_gets_to_finish_when_stopped` ends. Record this rule in your
systems repository's `AGENTS.md`, under `## Custom extensions`, so every
later coding agent follows it.

**A rollback** sets the tag back in the same way.

### 9. The records

Copy this recipe to `custom_recipes/media-worker-pool.md` in your systems
repository, with `source_url`, `source_commit` (the commit you read), and
`applied_on` (the UTC date of the applying commit) at the top, as the
Stack's "Using a recipe" says. Then add the entry to `custom_extensions:`
in `monkeymaxxing_stack_checklist.yml`:

```yaml
# monkeymaxxing_stack_checklist.yml, in custom_extensions
  - id: media-worker-pool
    title: Add media worker servers for heavy jobs
    recipe: services/media-worker-pool.md
    source_url: https://github.com/monkeymaxxing/monkeymaxxing-recipes/blob/<SHA>/services/media-worker-pool.md
    source_commit: "<SHA>"
    applied_on: "2026-11-25"
    state: done
    verification: "media001 runs shop-media-jobs on the pinned tag with CPUQuota 350% and MemoryMax 6144M; a 2-minute test video transcoded in 95 seconds and left no scratch files; custom_media_worker is healthy."
```

Replace `<SHA>`, the date, and the `verification` text with what you
measured. Add one line about the pool and the release rule of step 8 under
`## Custom extensions` in `AGENTS.md`, and `media001` to the README's list
of servers.

## GPU servers

Add a GPU only for work that needs one, such as running a speech-to-text or
image model on your own server, or hardware video encoding at high volume.
FFmpeg on CPU cores is simpler, cheaper, and fast enough for most apps.

**Where to get one.** Hetzner Cloud has no GPU servers.

- **Hetzner's dedicated GPU servers** (GEX44, GEX45) cost a fixed monthly
  price plus a one-time setup fee. The GEX44 was announced at €184 a month
  plus setup, and later Hetzner pages show about €232 a month with a €114
  setup fee. Check Hetzner's current page. They are ordered in Hetzner's
  Robot, not through the Cloud API, so the Stack's Hetzner provider script
  does not create them. Use
  [Without the provider scripts](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#without-the-provider-scripts)
  and install Debian 13 with Hetzner's installer.
- **Cloud GPU servers** from the providers that have Stack provider guides
  ([DigitalOcean](../providers/digitalocean.md),
  [Scaleway](../providers/scaleway.md), [AWS EC2](../providers/aws-ec2.md),
  [Google Compute Engine](../providers/google-compute-engine.md)) are billed
  by the hour. Kept on all month, they usually cost several hundred dollars
  or more. Check each provider's current price and whether it offers
  Debian 13 on its GPU types.

**What changes on the server.** Add these to the role, in tasks that run
only when `media_workers.gpu` is `true`:

1. **The driver, from Debian.** Add Debian's `contrib`, `non-free`, and
   `non-free-firmware` components for `trixie` and `trixie-security` with
   an `apt_repository` task, then install `linux-headers-amd64`,
   `nvidia-open-kernel-dkms` (for Turing cards and newer) or
   `nvidia-kernel-dkms` (older cards), `nvidia-driver`,
   `firmware-nvidia-gsp`, and `nvidia-smi`, each with
   `version: newest_when_first_installed`. Debian's security updates then
   cover the driver. Debian 13 shipped the 550 driver series. A card newer
   than that driver, such as a Blackwell card, needs NVIDIA's own driver
   repository instead, and more upgrade work; check NVIDIA's support list
   for your card first.
2. **NVIDIA's Container Toolkit, from NVIDIA's apt repository,** following
   the Stack's
   [Add or update a program from outside the distribution](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/add_or_update_a_program_from_outside_the_distribution.md):
   commit NVIDIA's signing key after checking its fingerprint against
   NVIDIA's installation page, add the repository with `apt_repository`,
   and add its Origin and Codename to
   `Unattended-Upgrade::Origins-Pattern` in
   `roles/every_server/files/unattended_upgrades.conf`. Install only
   `nvidia-container-toolkit-base`: Podman uses CDI (the Container Device
   Interface, a file that lists the GPU's device files) and needs no
   runtime hook. Toolkit 1.18 and newer runs `nvidia-cdi-refresh.service`,
   which writes `/var/run/cdi/nvidia.yaml` at boot and after each driver
   update. Add an entry `nvidia-container-toolkit` to
   `software_outside_the_distribution.yml` with
   `installed_on_server_groups: [media_worker_servers]` and
   `installed_from: vendor_apt_repository`.
3. **Secure Boot off.** The driver is a kernel module that DKMS builds on
   the server. With Secure Boot on, the kernel refuses an unsigned module.
   Hetzner's dedicated servers and most cloud GPU servers boot without
   Secure Boot. If yours has it on, stop and ask the person: signing
   modules is a separate project.
4. **Set `gpu: true`** and add the `custom_media_worker_gpu` check group.
   The Quadlet file then adds `AddDevice=nvidia.com/gpu=all`.
5. **The app's image** needs the user-space libraries its model runtime
   expects, such as CUDA from the runtime's own base image. Match its CUDA
   version to the driver: `nvidia-smi` on the server prints the highest
   CUDA version the driver supports.

**Check:** on `media001`, `nvidia-smi -L` lists the GPU, and inside the
container, `podman exec shop-media-jobs nvidia-smi -L` lists it too. The
Stack's AppArmor profile was not tested with GPU device files. If the
container sees no GPU and the journal shows an `apparmor="DENIED"` line,
stop and ask the person. Never turn the profile off.

**The honest trade-offs:**

- **Every kernel update rebuilds the driver,** and a reboot loads it. If
  the build fails for a new kernel, the GPU is missing after the reboot,
  the `custom_media_worker_gpu` check warns, and GPU jobs wait. The fix is
  to boot the previous kernel from the provider's console, or wait for
  Debian's fixed driver. Reboot a lone GPU server when a person can watch,
  inside the maintenance window.
- **A GPU server costs many times a CPU server.** Run the numbers: a CPU
  server that finishes the queue overnight may be cheaper than a GPU that
  is idle most of the day.
- **One more vendor repository** updates itself with the security updates,
  and the scheduled software review reads its advisories.

## Verification check

Run these read-only commands on your laptop after the apply steps. Each
command goes through `ssh desk01-agent` in the desk's checkout of your
systems repository, and none of them prints a secret.

**1. The firewall and WireGuard:**

```sh
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.8.1 "ufw status verbose; wg show wg0 allowed-ips"'
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.2.1 "ufw show added | grep 10.20.8"'
```

Expect `deny (incoming)` on `media001` and no allowed port beyond the
Stack's own SSH and MMX rules from `util01` and the desks. `media001`'s
peers are the database servers (`10.20.2.N`), `util01`, and the systems
desks, and no app server. On `db01`, one rule allows `5432/tcp` from
`10.20.8.1`.

**2. The container runs the pinned release, with its limits:**

```sh
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.8.1 "podman ps --format \"{{.Names}} {{.Image}}\"; systemctl show shop-media-jobs -p CPUQuotaPerSecUSec -p MemoryMax; ss -tlnp | grep -v 127.0.0"'
```

Expect one container, `shop-media-jobs`, on the image with the tag in
`custom.media_workers.image_tag`. `CPUQuotaPerSecUSec=3.500000s` for 350%,
and `MemoryMax=6442450944` for 6144 MB. `ss` lists only the Stack's own
listeners (SSH and MMX on the WireGuard address), and nothing from the
container.

**3. A media job runs.** Queue a short test video, or the app's smallest
real media job, then:

```sh
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.8.1 "journalctl -u shop-media-jobs --since \"15 minutes ago\" | tail -n 20; ls -A /var/lib/shop-media-scratch | wc -l"'
```

Expect the worker's lines for the job's start and finish, and `0` files
left in the scratch folder. In the app, the result appears. Write down how
long the job took.

**4. MMWatchdog sees it healthy:**

```sh
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.8.1 "mmwatchdog check-now custom_media_worker --count-as-scheduled-run --json && mmwatchdog status custom_media_worker_readings --json"'
```

Expect `media_worker_runs` healthy, and readings recorded for
`media_worker_cpu` and `media_worker_memory`. With a GPU, run the same for
`custom_media_worker_gpu` and expect `the_gpu_answers` healthy.

**5. The ordinary jobs no longer run media jobs** (after step 8.5): the
ordinary job container's journal on `jobs001` (or `app001`) shows no media
job since the run, and the media queue's wait, in the background job queue
check, stays under its limit.

## Clean removal

Take everything out in this order, so no media job is left without a
worker. Each step is a commit, pushed and applied as the Stack's "Making a
change" says.

1. **Give the media queue back to the ordinary worker.** Set
   `MEDIA_JOBS_RUN_HERE: "true"` in `apps.shop.env` and run `every_server`.
   **Check:** a new media job runs in the ordinary job container.
2. **Remove `media001`** with `operating_procedures/remove_a_server.md`
   (`server_name: media001`), confirming the server destruction when
   prompted. Nothing on the server needs saving because any in-flight jobs
   will retry on the ordinary worker.
3. **In one commit, remove the rest:**
   - the fleet stage `custom_media_worker_server` from
     `playbooks/every_server.yml` (keep the boundary comments);
   - `roles/custom_media_worker_server/`;
   - `mmwatchdog_checks/custom_media_worker.yml`;
   - the two lines and their comment from
     `roles/database_server/files/pg_hba_logins_of_the_apps.conf`;
   - from `inventories/servers.yml`: the `media_worker_servers` group, the
     `is_media_worker_server` flag, its line in `private_ip_ranges`, and its
     `connections_between_server_pools` line;
   - `custom.media_workers` from `mmx_project_settings.yml` (leave
     `custom: {}` when nothing else is there);
   - with a GPU: the `nvidia-container-toolkit` entry from
     `software_outside_the_distribution.yml` and NVIDIA's line from
     `unattended_upgrades.conf`;
   - the `custom_extensions:` entry, `custom_recipes/media-worker-pool.md`,
     and the notes in `AGENTS.md` and the README.
4. **Leave the app's media queue and `MEDIA_JOBS_RUN_HERE`** in the app, or
   remove them in the app's own repository later. They do no harm.
5. **Run `every_server`.**
   **Check:** `mmx validate` passes, and the dryrun of `every_server`
   proposes no change. On `db01`, `ufw show added` and
   `cat /etc/postgresql/pg_hba_logins_of_the_apps.conf` show no
   `10.20.8.` address. MMWatchdog has no `custom_media_worker` group
   (`mmwatchdog status --json` on any remaining server).

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack or Solo release and are outside core support.
