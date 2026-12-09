---
id: one-server-redis-sidecar
title: Add a Redis cache sidecar (1-server setup)
category: services
applies_to: [one-server]
summary: Runs Redis as a cache in a locked-down container on server01, on 127.0.0.1 only, with MMWatchdog checks. Redis keeps no data that needs a backup.
author: monkeymaxxing
vetted_on: 2026-12-07
vetted_against:
  one-server: v0.1.0
vetted_method: review-only
---

# Add a Redis cache sidecar (1-server setup)

This recipe runs Redis alongside your app on `server01` inside a locked-down
Podman container bound strictly to `127.0.0.1:6379`. Redis is an in-memory
store where your app can cache data that is slow to compute - rendered page
fragments, rate-limit counters, or expensive query results.

## When to use this (and when you don't need it)

**Most small apps don't need this recipe.** The 1-server setup already gives you two caches
out of the box:

- **Cloudflare's cache** serves public pages and static files from Cloudflare's
  edge before a request ever reaches `server01`.
- **Postgres** handles most reads fast on its own: shared buffers and the Linux
  page cache keep frequently read rows in RAM, and a missing index or a cleaner
  query often beats adding a separate cache.

Add Redis only when a **measurement** shows a separate cache will actually
help. For example:

- The same expensive query or page fragment runs thousands of times a minute
  and Postgres is the bottleneck on `server01`.
- Your app tracks short-lived counters or locks (rate limits, "send this email
  once") that would otherwise hit Postgres with a write on every request.
- Your framework's cache, rate limiter, or Action Cable has a Redis adapter
  that fits better than its Postgres backend.

**Store only data you can rebuild, never data you can't lose.** This recipe
configures Redis as a pure *cache*: nothing is written to disk, and the least
recently used keys are evicted whenever memory fills up. Any container restart,
server reboot, or Redis upgrade wipes it clean. If your app stores orders,
payments, a job queue, or the sole copy of login sessions in Redis without a
copy in Postgres, the next restart will erase them. Keep durable state in
Postgres - a stateful Redis needs locked backups and restore drills that this
recipe doesn't include.

For a dedicated Redis server shared across multiple app servers, use the
multi-server setup with the [Add a Redis cache](redis-cache-pool.md) recipe
instead.

## What it adds and what it costs

| Part | What it is |
| --- | --- |
| A container | `custom-redis.container`, a Podman Quadlet file that systemd runs as `custom-redis.service` on `server01` |
| Software | The official Redis image, `docker.io/library/redis:7.4-alpine`, pinned by its SHA-256 digest, plus the `podman` package that the 1-server setup already installs |
| One vault secret | `shop_REDIS_PASSWORD` (named `<app>_REDIS_PASSWORD` for your app), a random 64-character password generated inside MMX |
| A role | `roles/custom_redis_sidecar/main.yml` and one script, `roles/custom_redis_sidecar/files/start_redis` |
| A fleet stage | `custom_redis_sidecar` in `playbooks/one_server.yml`, inside the `# --- Custom extensions ---` lines |
| Two edits outside the extension block | The app's `env:` and `secrets_from_vault:` in `mmx_project_settings.yml`, and one line in `app_secrets:` under the `apps_and_tunnel` stage in `playbooks/one_server.yml` (step 3 explains why) |
| One setting | `custom.redis_sidecar` in `mmx_project_settings.yml` |
| An MMWatchdog check file | `mmwatchdog_checks/custom_redis_sidecar.yml`, with the check group `custom_redis_sidecar` |
| Records | `custom_recipes/one-server-redis-sidecar.md` and an entry under `custom_extensions:` in `monkeymaxxing_stack_checklist.yml` |

**Cost:** $0/month in new servers. Redis uses up to `max_memory_megabytes` of
`server01`'s RAM (256 MB by default) plus a few megabytes of overhead. Because
the 1-server setup's memory check warns at 80% RAM usage, keep
`max_memory_megabytes` well below what your app and Postgres leave free - check
`free -m` before raising it.

**Ongoing work:**

- **Updates are yours.** Because the image is pinned by digest, Redis security
  updates don't install automatically. Watch the Redis 7.4 release notes; to
  upgrade, put the new tag and digest in `custom.redis_sidecar.image` and run
  `one_server`. That pulls the new image and restarts Redis, which empties the
  cache.
- **First apply restarts your app containers.** Adding three new environment
  settings to your app triggers a brief restart (a few seconds on a 1-server
  setup), just like any other app settings change.
- **Hit rate and evictions.** MMWatchdog's `redis` check verifies only that
  Redis answers `PING`. To inspect `evicted_keys`, `keyspace_hits`, and
  `keyspace_misses`, run
  `podman exec custom-redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli INFO stats'`
  (using `REDISCLI_AUTH` keeps the password off `redis-cli`'s command line), or
  read your app's own metrics.

## Data, security, and backups

**Stateless.** Redis keeps no durable data, so this recipe adds no backup and
no restore drill. The start script enforces cache-only settings so a restart
only drops cached copies:

- `save ""` disables RDB snapshots to disk.
- `appendonly no` disables the append-only log.
- `maxmemory` caps memory at `custom.redis_sidecar.max_memory_megabytes`, and
  `maxmemory-policy allkeys-lru` evicts the least recently used keys when full
  so writes never fail for lack of room.

The 1-server setup's Postgres backups remain untouched. **Never put sessions,
jobs, orders, or anything you can't rebuild in this cache.**

**No open ports.** The container shares the host network (`Network=host`) and
binds to `127.0.0.1` only, so only local processes on `server01` can reach it
(your app containers share the host network and connect to `127.0.0.1:6379`).
This recipe adds no firewall rule and no WireGuard peer, and Redis never
listens on `0.0.0.0`, WireGuard, or the public interface.

**Locked-down container.** It uses the same hardening as your app containers:

- `ReadOnly=true` and `ReadOnlyTmpfs=true`: the container filesystem is
  read-only, and `/tmp`, `/run`, and Redis's working directory live in memory.
- `UserNS=auto` and `User=redis`: root inside the container isn't root on the
  host, and Redis runs as its own unprivileged user.
- `DropCapability=all` and `NoNewPrivileges=true`: drops all Linux capabilities
  and blocks privilege escalation.
- `--security-opt=apparmor=one-server-app-containers`: applies the 1-server
  setup's AppArmor profile for app containers.

**Password.** Redis requires a password (`requirepass`) so other processes on
`server01` can't read the cache without it. The coding agent generates a random
vault key (`shop_REDIS_PASSWORD`) via `set-up-single-server secrets generate`
without ever seeing the value, and the password never appears in Git, on the
Redis command line, or in any file inside the container:

- `/etc/custom_redis/redis.env` (mode `0600`, owner `root`): passed into the
  container by Podman as environment variables. The start script feeds the
  config - including the password - to `redis-server -` on standard input, so
  `ps` never exposes it and no config file stores it inside the container.
- `/etc/mmwatchdog/secrets/custom-redis-password` (mode `0600`, owner `root`):
  read by MMWatchdog's built-in `redis` check via `login_password_file`.
- `/etc/shop/shop.env`: the 1-server setup writes it as `REDIS_PASSWORD` for
  your app, just like every other `secrets_from_vault` entry.

> [!NOTE]
> **Why the vault key is `shop_REDIS_PASSWORD` instead of a `custom_` name.**
> Both Redis and your app need the same password, and the 1-server setup only
> passes secrets to an app through `secrets_from_vault` using the
> `<app>_<VARIABLE>` naming pattern. Sharing one key means rotating a single
> secret instead of keeping two copies in sync. If a second app shares the same
> Redis, it reads the first app's key in its own `app_secrets` line.

**MMWatchdog.** Adds `mmwatchdog_checks/custom_redis_sidecar.yml` with the check
group `custom_redis_sidecar` (underscores only, matching `^[a-z0-9_]+$`):

- `redis_sidecar_container_runs`: verifies `custom-redis.service` is active.
- `redis_sidecar_answers_ping`: authenticates and confirms Redis answers `PING`.

Both checks alert at `warn` severity - a cache outage slows the site down while
the app falls back to Postgres. Change `alert_severity` to `sos` if you want to
be woken up.

## Apply steps

> [!WARNING]
> **This recipe adds a vault key** (`shop_REDIS_PASSWORD`). The coding agent
> must tell the operator and wait for approval before starting. This recipe touches no
> `sudoers`, `ssh/`, or firewall rules.

**The coding agent adapts these values:** the app's name (`shop` below),
`max_memory_megabytes`, and `listen_port` when something else on `server01`
already uses 6379 (`ss -tlnp | grep ':6379'` shows nothing when it is free).

### 1. The setting, in `mmx_project_settings.yml`

Replace `custom: {}` with the block below. When `custom:` already has other
keys, add only the `redis_sidecar:` key under it.

```yaml
# mmx_project_settings.yml, between the Custom extensions lines
  custom:
    redis_sidecar:
      # The official Redis image, pinned by tag and by digest. Podman pulls
      # by the digest, so the image cannot change under the same tag. To
      # update, replace both with the new release's tag and digest.
      image: docker.io/library/redis:7.4-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe
      # Redis's port on 127.0.0.1. Reason for 6379: Redis's usual port, which
      # most Redis clients use by default.
      listen_port: 6379
      # The most memory Redis may use for cached data. When it is full, Redis
      # throws away the least recently used keys. Reason for 256: room for a
      # small app's hot data on a 4 GB server, well under the 80% memory
      # check. Raise it when the hit rate is low and free -m shows room.
      max_memory_megabytes: 256
```

### 2. The password, in the vault

Run this in the systems repository. It makes a random 64-character password
of letters and digits inside MMX and never prints it:

```sh
set-up-single-server secrets generate --repo-dir . --key shop_REDIS_PASSWORD --length 64
```

**Check:** `set-up-single-server secrets list --repo-dir .` lists
`shop_REDIS_PASSWORD`.

### 3. The app's connection settings

Add the connection settings and the secret to the app's entry under `apps:`
in `mmx_project_settings.yml`. Add each line under the key that already
exists (`env:` and `secrets_from_vault:`):

```yaml
# mmx_project_settings.yml, in apps.shop.env
        REDIS_HOST: 127.0.0.1
        REDIS_PORT: "6379"
```

```yaml
# mmx_project_settings.yml, in apps.shop.secrets_from_vault
        REDIS_PASSWORD:
          where_the_value_comes_from: generated_by_the_setup
```

Then pass the secret to the app. The 1-server setup gives the app only the
secrets that `app_secrets:` names. In `playbooks/one_server.yml`, in the
`apps_and_tunnel` stage, add one line to `app_secrets:`, beside the app's other
secrets:

```yaml
# playbooks/one_server.yml, in the app_secrets of the apps_and_tunnel stage
            shop_REDIS_PASSWORD: "{{ .secrets.shop_REDIS_PASSWORD }}"
```

These lines are outside the `# --- Custom extensions ---` lines. A Stack
upgrade can leave a conflict in them, so record them under
`## Custom extensions` in your systems repository's `AGENTS.md`.

The 1-server setup writes `REDIS_HOST` and `REDIS_PORT` to
`/etc/shop/shop_settings.env` and `REDIS_PASSWORD` to `/etc/shop/shop.env`. The
app builds its connection from the three values. The password is only letters
and digits, so it needs no URL escaping when the app joins them into one
address:

```text
redis://:REDIS_PASSWORD@127.0.0.1:6379/0
```

For example, Rails reads them in `config/environments/production.rb`:

```ruby
config.cache_store = :redis_cache_store, {
  url: "redis://#{ENV.fetch('REDIS_HOST')}:#{ENV.fetch('REDIS_PORT')}/0",
  password: ENV.fetch("REDIS_PASSWORD"),
}
```

A Node app passes `{ socket: { host, port }, password }` to `createClient`
of the `redis` package. Let the app treat a Redis error as a cache miss, so a
Redis restart never fails a request.

### 4. The role, `roles/custom_redis_sidecar/`

Create `roles/custom_redis_sidecar/files/start_redis`. Podman mounts it
read-only into the container, and it is the program the container runs:

```sh
#!/bin/sh
# Managed by MMX from roles/custom_redis_sidecar/files/start_redis in the systems repository.
# Starts Redis as a cache that keeps nothing on disk, from the recipe
# custom_recipes/one-server-redis-sidecar.md. The settings, password included, go
# to Redis on its standard input (redis-server -), so the password is never
# on a command line that ps shows and never in a file inside the container.
# The values come from /etc/custom_redis/redis.env, which Podman passes in
# as environment variables.
set -eu
: "${REDIS_PASSWORD:?REDIS_PASSWORD is missing from /etc/custom_redis/redis.env}"
: "${REDIS_PORT:?REDIS_PORT is missing from /etc/custom_redis/redis.env}"
: "${REDIS_MAX_MEMORY_MB:?REDIS_MAX_MEMORY_MB is missing from /etc/custom_redis/redis.env}"
# exec makes Redis the container's first process, so Podman's stop signal
# reaches Redis itself.
exec redis-server - <<EOF
bind 127.0.0.1
port ${REDIS_PORT}
protected-mode yes
save ""
appendonly no
maxmemory ${REDIS_MAX_MEMORY_MB}mb
maxmemory-policy allkeys-lru
requirepass "${REDIS_PASSWORD}"
EOF
```

Create `roles/custom_redis_sidecar/main.yml`:

```yaml
# roles/custom_redis_sidecar/main.yml
# Redis as a stateless cache in a Podman container on server01, from the recipe
# custom_recipes/one-server-redis-sidecar.md. Redis listens on 127.0.0.1 only. The
# apps' containers use the server's network, so they reach it there.
#
# Redis keeps nothing on disk: no snapshots (save ""), no append-only log
# (appendonly no). When the memory is full, the least recently used keys go
# (allkeys-lru). A restart loses only cached copies.
#
# The role installs Podman itself. Reason: the custom extension stages run
# before the apps_and_tunnel stage, which installs Podman for the apps, so a
# new or rebuilt server01 would not have it yet. apps_and_tunnel installs the
# same package later in the run, which changes nothing.
inputs:
  image:                                    # custom.redis_sidecar.image: a tag and a sha256 digest
    type: string
    required: true
  listen_port:                              # custom.redis_sidecar.listen_port, on 127.0.0.1 only
    type: integer
    required: true
  max_memory_megabytes:                     # custom.redis_sidecar.max_memory_megabytes
    type: integer
    required: true
  redis_password:                           # the vault key <app>_REDIS_PASSWORD
    type: string
    required: true
    secret: true

node_tasks:
  # A pin without a digest could change under the same tag.
  - id: the_image_is_pinned_by_its_digest
    assert:
      that:
        matches: ["{{ .inputs.image }}", '^docker\.io/library/redis:[0-9A-Za-z._-]+@sha256:[0-9a-f]{64}$']
      message: >-
        custom.redis_sidecar.image in mmx_project_settings.yml is "{{ .inputs.image }}".
        Write the image with its tag and its digest, such as
        docker.io/library/redis:7.4-alpine@sha256:<64 hexadecimal characters>.
        Nothing changed.

  - id: install_podman
    apt_package:
      packages:
        - {name: podman, version: newest_when_first_installed}

  # MMWatchdog's redis check reads the password from this file. base_server
  # created /etc/mmwatchdog/secrets (mode 0700) earlier in the run.
  - id: write_the_password_for_the_mmwatchdog_redis_check
    file:
      path: /etc/mmwatchdog/secrets/custom-redis-password
      content: "{{ .inputs.redis_password }}\n"
      owner: root
      group: root
      permissions_mode: "0600"

  - id: pull_the_redis_image
    podman_image:
      image: "{{ .inputs.image }}"
      pull_image: when_missing

  - task_block:
      id: custom_redis_sidecar
      changes:
        - id: create_the_settings_directory
          directory:
            path: /etc/custom_redis
            owner: root
            group: root
            permissions_mode: "0755"
        # Only root reads it. Podman passes it to the container.
        - id: write_the_redis_environment_file
          file:
            path: /etc/custom_redis/redis.env
            content: |
              # Managed by MMX from roles/custom_redis_sidecar/main.yml in the systems repository.
              REDIS_PASSWORD={{ .inputs.redis_password }}
              REDIS_PORT={{ .inputs.listen_port }}
              REDIS_MAX_MEMORY_MB={{ .inputs.max_memory_megabytes }}
            owner: root
            group: root
            permissions_mode: "0600"
        # Holds no secret: it reads the password from the environment.
        - id: install_the_start_script
          file:
            path: /etc/custom_redis/start_redis
            source: files/start_redis
            owner: root
            group: root
            permissions_mode: "0755"
        - id: install_the_quadlet_file
          podman_quadlet:
            name: custom-redis.container
            content: |
              # Managed by MMX from roles/custom_redis_sidecar/main.yml in the systems repository.
              [Unit]
              Description=Redis cache for the apps (loopback only, keeps nothing on disk)

              [Container]
              ContainerName=custom-redis
              Image={{ .inputs.image }}
              # The server's own network, as the apps' containers have. Redis
              # binds 127.0.0.1 only (see start_redis), so nothing outside
              # server01 reaches it.
              Network=host
              EnvironmentFile=/etc/custom_redis/redis.env
              Volume=/etc/custom_redis/start_redis:/usr/local/bin/start_redis:ro
              Exec=/usr/local/bin/start_redis
              User=redis
              LogDriver=journald
              # The same limits as the apps' containers: a read-only file
              # system, root inside is not root on the server, no capability,
              # and the 1-server setup's AppArmor profile for app containers.
              # --image-volume=tmpfs keeps the image's /data volume in memory.
              ReadOnly=true
              ReadOnlyTmpfs=true
              UserNS=auto
              DropCapability=all
              NoNewPrivileges=true
              PodmanArgs=--security-opt=apparmor=one-server-app-containers --image-volume=tmpfs
              StopTimeout=10

              [Service]
              Restart=always

              [Install]
              WantedBy=multi-user.target
      activate:
        - id: run_redis
          systemd_service:
            name: custom-redis.service
            state: running
            refresh: restart
      verify:
        - id: wait_until_redis_accepts_connections
          wait_for:
            tcp_port_accepts_connections: "{{ .inputs.listen_port }}"
            wait_at_most: 30s
```

### 5. The fleet stage, in `playbooks/one_server.yml`

Put this stage between the `# --- Custom extensions (start) ---` and
`# --- Custom extensions (end) ---` lines, above the last "Keep these three
boundary comment lines" line. The block runs after `postgres_and_backups` and
before `monitoring_and_outside_alarm` and `apps_and_tunnel`, so Redis runs
before MMWatchdog checks it and before the app starts.

```yaml
# playbooks/one_server.yml, between the Custom extensions lines
  - id: custom_redis_sidecar
    nodes: one_server
    on_node_failure: stop_run
    node_tasks:
      - role: custom_redis_sidecar
        inputs:
          image: "{{ .vars.custom.redis_sidecar.image }}"
          listen_port: "{{ .vars.custom.redis_sidecar.listen_port }}"
          max_memory_megabytes: "{{ .vars.custom.redis_sidecar.max_memory_megabytes }}"
          redis_password: "{{ .secrets.shop_REDIS_PASSWORD }}"
```

### 6. The check file, `mmwatchdog_checks/custom_redis_sidecar.yml`

Create the file, then append `custom_redis_sidecar.yml` to the end of the
`mmwatchdog_check_files` list in `mmx_project_settings.yml`. Never replace
the list. A default list then reads
`mmwatchdog_check_files: [every_server.yml, postgres_and_backups.yml, apps_and_tunnel.yml, custom_redis_sidecar.yml]`.

```yaml
# Managed by MMX from mmwatchdog_checks/custom_redis_sidecar.yml in the systems repository.
# The Redis cache on server01, from the recipe custom_recipes/one-server-redis-sidecar.md.
# A cache outage slows the site down but loses no data, because the app
# reads from Postgres meanwhile. So every check here is warn. To be woken for
# a check, set that check's alert_severity to sos.
check_groups:
  custom_redis_sidecar:
    check_every: 1m
    time_limit_per_run: 10s
    # Reason for 3 minutes: it ignores a restart in progress, such as an image update.
    alert_after_failing_for: 3m
    recovered_after_healthy_for: 1m
    checks:
      # systemd restarts the container after a crash; the warning means it did not stay up.
      redis_sidecar_container_runs:
        systemd_unit_state:
          systemd_unit: custom-redis.service
          fail_when: the_unit_is_not_active
        alert_severity: warn
      # Logs in with the password, sends PING, and expects PONG. Reason for
      # unencrypted: the connection never leaves server01.
      redis_sidecar_answers_ping:
        redis:
          connection_security: unencrypted
          address: "127.0.0.1:{{ .inputs.custom.redis_sidecar.listen_port }}"
          login_password_file: /etc/mmwatchdog/secrets/custom-redis-password
        alert_severity: warn
```

### 7. Record it

Save this recipe as `custom_recipes/one-server-redis-sidecar.md` with
`source_url`, `source_commit`, and `applied_on` at the top. Add an entry to
`custom_extensions:` in `monkeymaxxing_stack_checklist.yml`:

```yaml
custom_extensions:
  - id: one-server-redis-sidecar
    title: Add a Redis cache sidecar (1-server setup)
    recipe: services/one-server-redis-sidecar.md
    source_url: https://github.com/monkeymaxxing/monkeymaxxing-recipes/blob/<SHA>/services/one-server-redis-sidecar.md
    source_commit: "<SHA>"
    applied_on: "2026-12-07"
    state: done
    verification: "The three steps of the Verification check section passed."
```

Replace `<SHA>` with the full commit you read and the date with the UTC date
of the applying commit. Also add one line under `## Custom extensions` in your
systems repository's `AGENTS.md`: this recipe adds `REDIS_*` lines to the app
and one `app_secrets` line in `playbooks/one_server.yml`.

Then follow your `AGENTS.md`: run `mmx validate one_server`, commit, push,
run `mmx dryrun one_server`, tell the person that the run restarts the app
for a few seconds, and run `mmx run one_server`.

## Verification check

Run these on `server01` with `mmx run-command --nodes one_server -- COMMAND`.

1. **Only the loopback address listens:**

   ```sh
   ss -tlnp | grep ':6379'
   ```

   Expected: exactly one line, with `127.0.0.1:6379` and `redis-server` in the
   process column. A line with `0.0.0.0:6379`, `*:6379`, `[::]:6379`, or
   `server01`'s WireGuard address means the recipe is wrong: stop and fix it.

2. **The container runs:**

   ```sh
   systemctl status custom-redis.service --no-pager
   ```

   Expected: `Active: active (running)`.

3. **MMWatchdog is happy:**

   ```sh
   sudo mmwatchdog check-now custom_redis_sidecar --count-as-scheduled-run --json
   ```

   Expected: exit code 0, both checks healthy, and the `redis` check's
   message `the Redis server at 127.0.0.1:6379 answered PING`.

Optionally, prove that the app reaches it: after the app's next request
that uses the cache, `podman exec custom-redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli DBSIZE'`
prints a number above 0.

## Clean removal

Remove everything, in this order, so the app never tries a Redis that is
gone and no alert fires while it goes.

1. **Take the app off Redis first.** Change the app so it no longer needs
   Redis, deploy that release, and remove `REDIS_HOST`, `REDIS_PORT`, and
   `REDIS_PASSWORD` from the app's `env:` and `secrets_from_vault:`. Remove
   the `shop_REDIS_PASSWORD` line from `app_secrets:` in the `apps_and_tunnel`
   stage.
2. **Remove the checks.** Remove `custom_redis_sidecar.yml` from
   `mmwatchdog_check_files`, keeping the other entries, and delete
   `mmwatchdog_checks/custom_redis_sidecar.yml`. MMX then removes the check
   group from `server01`.
3. **Swap the stage for a removal stage.** In the `# --- Custom extensions ---`
   block, replace the `custom_redis_sidecar` stage with this stage:

   ```yaml
     - id: remove_the_custom_redis_sidecar
       nodes: one_server
       on_node_failure: stop_run
       node_tasks:
         # Stops custom-redis.service, deletes the Quadlet file, and reloads systemd.
         - id: remove_the_redis_container
           podman_quadlet:
             name: custom-redis.container
             state: file_and_service_removed_named_volumes_kept
         - id: remove_the_redis_settings
           directory:
             path: /etc/custom_redis
             state: absent
             also_delete_everything_inside: true
         - id: remove_the_password_of_the_mmwatchdog_check
           file:
             path: /etc/mmwatchdog/secrets/custom-redis-password
             state: absent
         - id: remove_the_redis_image
           shell:
             script: podman image rm --ignore "$IMAGE"
             env:
               IMAGE: docker.io/library/redis:7.4-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe
   ```

   Write the image you had in `custom.redis_sidecar.image`. The stage leaves the
   `podman` package in place: the 1-server setup installs it for the apps.
4. **Remove the setting.** Delete the `redis_sidecar:` key under `custom:`.
   When it was the only key, write `custom: {}` again.
5. **Run it.** Run `mmx validate one_server`, commit, push, and run
   `mmx run one_server`. Check that `systemctl status custom-redis.service`
   says the unit could not be found, that `ss -tlnp | grep ':6379'` prints
   nothing, and that `ls /etc/custom_redis /etc/mmwatchdog/secrets/custom-redis-password`
   fails.
6. **Delete the rest in a second commit.** Remove the
   `remove_the_custom_redis_sidecar` stage, the folder `roles/custom_redis_sidecar/`,
   `custom_recipes/one-server-redis-sidecar.md`, the `one-server-redis-sidecar` entry of
   `custom_extensions:`, and the note under `## Custom extensions` in
   `AGENTS.md`. The vault key `shop_REDIS_PASSWORD` stays in the vault, unused,
   which does no harm. Run `mmx validate one_server`, commit, and push. The
   system is then the same as before.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
