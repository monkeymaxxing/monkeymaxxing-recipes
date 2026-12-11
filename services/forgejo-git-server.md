---
id: forgejo-git-server
title: Add a self-hosted private Git server, CI runner, and container registry
category: services
applies_to: [multi-server]
summary: Adds a private Forgejo Git server, isolated Forgejo Actions runners, and a WireGuard-only Zot container registry on git001, behind Cloudflare Tunnel and Access, with nightly encrypted backups to locked Backblaze B2 and weekly restore drills on util01.
author: monkeymaxxing
vetted_on: 2026-12-11
vetted_against:
  multi-server: v0.1.0
vetted_method: live-checkpoint
---

# Add a self-hosted private Git server, CI runner, and container registry

This recipe adds one dedicated server, `git001`, running [Forgejo](https://forgejo.org/) for private Git hosting and Forgejo Actions CI, `forgejo-runner` for isolated builds, and [Zot](https://zotregistry.dev/) as a WireGuard-only OCI container registry. It lets a team move private application repositories, CI runs, and private container images off GitHub and `ghcr.io` while keeping every rule of the Monkeymaxxing Stack: zero open public web or SSH ports, WireGuard-only server-to-server traffic, pinned software checksums, locked encrypted backups, and proven weekly restore drills.

## When to use this (and when you don't need it)

**Most teams do not need this recipe.** GitHub and `ghcr.io` are the default in core Monkeymaxxing Stack because they remove one more stateful server to patch, monitor, and back up. Stay on GitHub if you are happy with GitHub's private repositories, Actions minutes, and `ghcr.io`.

Use this recipe when:

- You want your private application source code, CI runs, and private container images on your own server instead of a third-party Git host.
- You want predictable flat monthly pricing for CI minutes and private container storage.
- You want app servers to pull images over your private WireGuard network without external registry rate limits.

**Important scope limits:**

- **Private team repositories only.** Never run self-hosted CI runners against untrusted public pull requests. Keep public open-source repositories on a public Git forge.
- **Keep your systems repository backup independent.** `systems_repository.backup_url_at_the_git_host` in `mmx_project_settings.yml` must point to an off-site Git remote outside `git001` (such as a separate private Git host or a bare Git server on another machine). If `git001` is lost at the same time as `util01`, you still need your systems repository to rebuild the fleet.
- **Multi-server setup only.** This recipe adds a dedicated `git001` node in a `git_servers` pool. Never run CI workloads on `util01`, which holds root SSH access and fleet credentials.

## What it adds and what it costs

| Part | What it is |
| --- | --- |
| A new server pool | `git_servers`, with one server, `git001`, at `10.20.12.1` in `10.20.12.0/24` |
| Pinned software | Forgejo `v17.0.3`, `forgejo-runner` `v12.13.3`, and Zot `v2.1.24`, each verified by SHA-256 checksum, plus `rclone` from `stack_software` |
| Debian packages | `age`, `podman`, `uidmap`, `slirp4netns`, `skopeo`, `sqlite3`, `apache2-utils`, `git`, and `cloudflared` (on `git001`), plus `age`, `skopeo`, `sqlite3`, and `git` (on `util01`) |
| Front door | Locally managed Cloudflare Tunnel on `git001` serving `git.example.com` (behind Cloudflare Access) and `git-http.example.com` (strictly limited to Git Smart HTTP endpoints) |
| Internal registry | Zot listening only on `10.20.12.1:5000` over WireGuard, with per-app htpasswd ACLs and tag retention |
| Three roles | `roles/custom_git_registry_client`, `roles/custom_forgejo_git_server`, and `roles/custom_forgejo_restore_check` |
| Two MMWatchdog check files | `mmwatchdog_checks/custom_forgejo.yml` (on `git001`) and `mmwatchdog_checks/custom_forgejo_restore_check.yml` (on `util01`) |
| Off-site backups | One Compliance-Locked Backblaze B2 bucket (`example-com-git-backups`, 14-day Object Lock) with scoped write-only (`git001`) and read-only (`util01`) keys, encrypted with `age` |
| Vault secrets | `git_cloudflare_tunnel_token`, `git_backup_age_identity`, B2 write/read keys, and `container_registry_read_only_token` (Zot `servers-pull` password) |
| Records | `custom_recipes/forgejo-git-server.md`, notes under `# Custom extensions` in `AGENTS.md`, and a `custom_extensions:` entry in `monkeymaxxing_stack_checklist.yml` |

**Cost:** about $6 to $8 a month for one small VPS (4 vCPU, 8 GB RAM, 75 GB disk is plenty for Forgejo, rootless Podman builds, and Zot), plus pennies a month for Backblaze B2 backup storage.

**Ongoing work:**

- **Single-node reboots:** Debian security updates install automatically. Because `git001` is the only server in `git_servers`, weekly maintenance will not reboot it automatically. When MMWatchdog's `no_reboot_waits` check warns after 30 days, run `reboot_servers_after_updates` during your maintenance window. Your live website keeps serving traffic while `git001` reboots.
- **Pinned binary upgrades:** Update the Forgejo, `forgejo-runner`, and Zot version URLs and SHA-256 hashes in `mmx_project_settings.yml` and `software_outside_the_distribution.yml`, then run `every_server`.
- **Disk and image retention:** Zot automatically retains the most recent `zot_retention_keep_tags` tags (default `15`) per repository and garbage-collects untagged blobs after 24 hours. Periodically prune unused Podman build cache under `/var/lib/forgejo-runner` if disk usage grows.

## Data, security, and backups

**Stateful.** `git001` stores your private Git repositories, Forgejo's SQLite database (issues, pull requests, tokens, Actions secrets), Forgejo's internal secret files, Zot's `htpasswd`, and built OCI container images.

### Access and network boundaries

- **Zero open public ports.** `git001` runs the Stack's default `ufw` firewall: only WireGuard (`51820/udp`) is exposed publicly. No public HTTP, HTTPS, or SSH port is opened.
- **Web UI behind Cloudflare Access.** `git.example.com` routes through a locally managed Cloudflare Tunnel to `127.0.0.1:3000`, protected by a Cloudflare Access application allowing only your team's emails. Forgejo sets `DISABLE_REGISTRATION = true` and `REQUIRE_SIGNIN_VIEW = true`.
- **Strict Git Smart HTTP isolation.** `git-http.example.com` routes only paths matching `^/[^/]+/[^/]+(\.git)?/(info/refs|git-upload-pack|git-receive-pack)$` to `127.0.0.1:3000` (rewriting `httpHostHeader` to `git.example.com`), and returns `HTTP 403` for every other path (including `/`, `/user/login`, and `/api/*`). Git clients authenticate with scoped Forgejo personal access tokens stored in their OS keychain. Never enable Forgejo reverse-proxy header authentication while `git-http.example.com` shares port `3000` outside Cloudflare Access.
- **Read-only `app.ini`.** Forgejo loads `SECRET_KEY`, `INTERNAL_TOKEN`, and OAuth2 `JWT_SECRET` from `/etc/forgejo/secrets/*` via native `*_URI` settings. `/etc/forgejo/app.ini` stays `0640 root:forgejo`, deterministic, and drift-free.
- **WireGuard-only registry (`10.20.12.1:5000`).** Zot binds only to `git001`'s WireGuard IP. `connections_between_server_pools` opens TCP port `5000` on `wg0` only from `app_servers`, `jobs_servers`, `staging_server`, and `util_server` (never `database_servers`). WireGuard encrypts all traffic in transit, and `/etc/containers/registries.conf.d/custom-git-registry.conf` marks `10.20.12.1:5000` as plain HTTP over WireGuard.
- **Per-app registry ACLs.** `servers-pull` has read-only access across repositories. Each app gets its own writer user (for example `ci-push-app`) allowed to push only to its own repository path (`myorg/my-app`).

### CI privilege separation

In Forgejo Actions, anyone who can push a feature branch in a repository can edit `.forgejo/workflows/` on that branch and read that repository's Actions secrets. To prevent an unmerged branch from pushing a forged `newest-main-build` image:

1. **Ordinary app repository (`myorg/my-app`):** Holds **zero** registry or deployment secrets. Its `.forgejo/workflows/test.yml` runs tests on `push` and `pull_request` on the instance-wide `forgejo-runner` inside isolated rootless Podman containers with `docker_host: "-"` (no container socket mounted).
2. **Maintainer-restricted release repository (`myorg/my-app-release`):** Only maintainers have write access. It holds `REGISTRY_USERNAME`, `REGISTRY_PASSWORD` (`ci-push-app`), and a read-only source PAT (`SOURCE_READ_TOKEN`), and runs on a repo-scoped `forgejo-runner-release` (`--scope myorg/my-app-release`, label `podman-builder:host`) running as unprivileged user `forgejo-runner`.
3. **Host-side `main` watcher (`custom_forgejo_release_dispatch`):** A 1-minute systemd timer on `git001` checks `refs/heads/main` of `myorg/my-app.git` on disk. Only when `main` moves to a new commit does it call Forgejo's local `workflow_dispatch` API on `myorg/my-app-release` using `/etc/forgejo/release_dispatch_token` (`0600 root:root`).

### Consistent encrypted backups and isolated restore drill

- **Consistent nightly snapshot (`custom_forgejo_backup` on `git001`, 02:30 UTC):**
  1. While Forgejo is still running, exports the 2 most recently created unique OCI image digests per configured app repository (current production + previous rollback, preferring immutable release tags) using `skopeo copy --preserve-digests` to `oci-archive` files. This guarantees exact byte-for-byte restoration even for apps whose builds fetch external content.
  2. Briefly stops `forgejo.service` (with an `EXIT` trap that always restarts it) so the SQLite database, bare Git repositories, attachments, LFS objects, `/etc/forgejo/app.ini`, `/etc/forgejo/secrets`, `/etc/zot/htpasswd`, and `/etc/forgejo/release_dispatch_token` are archived together at one consistent point in time.
  3. Encrypts the `.tar.zst` archive with an `age` **public key only**. `git001` never holds the `age` private decryption key.
  4. Uploads `forgejo-backup.tar.zst.age` first and `counts.tsv` last (its presence marks a complete backup) to a Backblaze B2 bucket with **14-day Compliance Object Lock** and a lifecycle rule hiding files after 21 days and deleting them 1 day later.
- **Weekly isolated restore drill (`custom_forgejo_restore_check` on `util01`, Sunday 05:00 UTC):**
  1. Runs on `util01`, outside `git001`'s compromise boundary, using a separate read-only B2 key and `git_backup_age_identity` from `secrets_vault.age`.
  2. Downloads the newest complete backup, decrypts it, verifies `/etc/forgejo/app.ini` and `/etc/forgejo/secrets/*`, runs `sqlite3 "PRAGMA integrity_check;"`, runs `git fsck --full --no-dangling` on every bare repository, verifies repo and table counts against `counts.tsv`, and runs `skopeo inspect` on every archived OCI image to verify its exact digest.

### MMWatchdog checks

All checks use `alert_severity: warn` because your live web app continues serving traffic if `git001` goes down:

- `custom_forgejo` (on `git001`, every 1m): `forgejo.service` active, `http://127.0.0.1:3000/api/healthz` returns `200` with `"status": "pass"`, `zot.service` active, `http://10.20.12.1:5000/v2/` returns `401`, `cloudflared.service` active.
- `custom_forgejo_backups` (on `git001`, every 10m): `/var/lib/custom_forgejo_backups/latest_passed_backup` is less than 26 hours old.
- `custom_forgejo_capacity` (on `git001`, every 5m): CPU below 70%, memory below 75%.
- `custom_forgejo_restore_check` (on `util01`, every 1h): `/var/lib/custom_forgejo_restore_check/latest_passed_restore_check` is less than 8 days old.

## Apply steps

> [!NOTE]
> This recipe adds `git001`'s SSH host key to `ssh/known_hosts` and saves new secrets to `secrets_vault.age`. Because `ssh/known_hosts` is watched by the key server update check, remind the owner to run `ssh key01-update` after applying the recipe.

Adapt these placeholder values to your system before applying:

- `example.com` -> your domain (`git.example.com`, `git-http.example.com`)
- `myorg` / `my-app` -> your Forgejo organization and private app repository name
- `example-com-git-backups` -> your globally unique Backblaze B2 bucket name
- `10.20.12.1` / `10.20.12.0/24` -> an unused `/24` inside your `wireguard_network` (`10.20.0.0/16` by default)
- `203.0.113.20` -> `git001`'s public IPv4 address from your server provider

### Step 1: Provision `git001` and update the inventory

Create one Debian 13 VPS (`git001`, recommended at least 4 vCPU, 8 GB RAM, 75 GB disk) with your Stack's standard first-boot cloud-init WireGuard enrollment, record its WireGuard public key, and trust its SSH host key in `ssh/known_hosts`. Add its provider service-name mapping in `server_management_scripts/list_the_servers_at_the_provider`.

In `inventories/servers.yml`, add `git_servers` under `groups:`, `git_servers: 10.20.12.0/24` under `vars.private_ip_ranges:`, and WireGuard TCP `5000` connections under `vars.connections_between_server_pools:`:

```yaml
groups:
  git_servers:
    vars:
      mmwatchdog_check_files:
        - every_server.yml
        - custom_forgejo.yml
    nodes:
      git001:
        address: 10.20.12.1
        public_ip: 203.0.113.20
        wireguard_public_key: "<git001 WireGuard public key>"
```

Under `groups.util_server.vars.mmwatchdog_check_files`, add `- custom_forgejo_restore_check.yml`. Under `vars.connections_between_server_pools`, add:

```yaml
  - from: app_servers
    to: git_servers
    port: 5000
    protocol: tcp
    why: App servers pull container images from Zot on git001.
  - from: jobs_servers
    to: git_servers
    port: 5000
    protocol: tcp
    why: Jobs servers pull container images from Zot on git001.
  - from: staging_server
    to: git_servers
    port: 5000
    protocol: tcp
    why: staging01 pulls container images from Zot on git001.
  - from: util_server
    to: git_servers
    port: 5000
    protocol: tcp
    why: util01 checks Zot on git001 for releases and image verification.
```

### Step 2: Create Cloudflare Tunnel + Access, B2 bucket + keys, and `age` identity

1. **Cloudflare Tunnel and DNS:** Create a locally managed tunnel (`remote_config: false`) named `<project>-git001`, copy its tunnel token, and create two proxied CNAME records (`git.example.com` and `git-http.example.com`) pointing to `<tunnel-id>.cfargotunnel.com`.
2. **Cloudflare Access:** Create a self-hosted Access application on `git.example.com` (do **not** put Access on `git-http.example.com`) with an Allow policy restricted to your team's email addresses.
3. **Backblaze B2:** Create a private bucket `example-com-git-backups` with encryption enabled, **Object Lock enabled (Compliance mode, 14 days)**, and a custom lifecycle rule (empty prefix: hide after 21 days, delete 1 day after hiding). Create two application keys scoped **only** to `example-com-git-backups` with "Allow List All Bucket Names" disabled:
   - `git001-forgejo-backups-write` (Read and Write)
   - `util01-forgejo-restore-read` (Read Only)
4. **`age` keypair:** On your key server (never on a laptop), generate an `age` keypair with `age-keygen`. Record the `age1...` public key for `mmx_project_settings.yml` and store the `AGE-SECRET-KEY-...` private identity in `secrets_vault.age` as `git_backup_age_identity` (keep a backup copy in your team's password manager alongside your recovery bundle).
5. **Save secrets into `secrets_vault.age` on your key server:**
   - `git_cloudflare_tunnel_token`
   - `git_backup_age_identity`
   - `git_backup_b2_write_key_id` and `git_backup_b2_write_application_key`
   - `git_backup_b2_read_key_id` and `git_backup_b2_read_application_key`

### Step 3: Add settings in `mmx_project_settings.yml` and `software_outside_the_distribution.yml`

Under `vars.custom:` (inside the `# --- Custom extensions ---` boundary) in `mmx_project_settings.yml`:

```yaml
    forgejo_git_server:
      app_name: "example.com Git"
      web_hostname: git.example.com
      git_http_hostname: git-http.example.com
      registry_address: "10.20.12.1:5000"
      zot_pull_username: servers-pull
      zot_retention_keep_tags: 15
      zot_repository_writers:
        myorg/my-app: ci-push-app
      release_builder:
        source_repository: myorg/my-app
        release_repository: myorg/my-app-release
        workflow_file: build_and_push.yml
      forgejo:
        version: "17.0.3"
        download_url: https://codeberg.org/forgejo/forgejo/releases/download/v17.0.3/forgejo-17.0.3-linux-amd64
        sha256: "f9188d197d6ec5100165100a12ba71612e86f3dba772ad99eebc897c439fe79a"
      forgejo_runner:
        version: "12.13.3"
        download_url: https://code.forgejo.org/forgejo/runner/releases/download/v12.13.3/forgejo-runner-12.13.3-linux-amd64
        sha256: "7f3cce915b922e6567272bf706d35c3b9cec6b69ed4d27340ace5cf52abdeefe"
      zot:
        version: "2.1.24"
        download_url: https://github.com/project-zot/zot/releases/download/v2.1.24/zot-linux-amd64
        sha256: "7492e83683ed74ec5ca1b62217a96d0f1ed281b78d13249fabffed4d4dabb1fa"
      backups:
        b2_bucket: example-com-git-backups
        backup_starts_at: "02:30"
        restore_check_day: Sun
        restore_check_starts_at: "05:00"
        age_public_key: "age1<your-public-key>"
        oci_repositories: "myorg/my-app"
```

Record `forgejo`, `forgejo_runner`, `zot`, `rclone`, and `git_servers` under `cloudflared` in `software_outside_the_distribution.yml`.

### Step 4: Add the three roles, two check files, and fleet stages

#### 4.1 `roles/custom_git_registry_client/main.yml`

Marks the WireGuard Zot address as plain HTTP for Podman and Skopeo on `app_servers`, `jobs_servers`, `staging_server`, `util_server`, and `git_servers`:

```yaml
inputs:
  registry_address:
    type: string
    required: true

node_tasks:
  - id: create_containers_registries_conf_d
    directory:
      path: /etc/containers/registries.conf.d
      owner: root
      group: root
      permissions_mode: "0755"
      create_missing_parent_directories: true
  - id: configure_wireguard_git_registry
    file:
      path: /etc/containers/registries.conf.d/custom-git-registry.conf
      content: |
        # Managed by MMX from the systems repository (roles/custom_git_registry_client).
        # WireGuard encrypts traffic to the internal Zot registry on git001.
        [[registry]]
        location = "{{ .inputs.registry_address }}"
        insecure = true
      owner: root
      group: root
      permissions_mode: "0644"
```

#### 4.2 `roles/custom_forgejo_git_server/`

Create the templates and scripts under `roles/custom_forgejo_git_server/files/`:

- `app.ini`:
```ini
APP_NAME = {{ .inputs.config.app_name }}
RUN_USER = forgejo
RUN_MODE = prod
WORK_PATH = /var/lib/forgejo

[database]
DB_TYPE = sqlite3
PATH = /var/lib/forgejo/data/forgejo.db
SQLITE_JOURNAL_MODE = WAL

[repository]
ROOT = /var/lib/forgejo/data/forgejo-repositories

[server]
PROTOCOL = http
HTTP_ADDR = 127.0.0.1
HTTP_PORT = 3000
DOMAIN = {{ .inputs.config.web_hostname }}
ROOT_URL = https://{{ .inputs.config.web_hostname }}/
DISABLE_SSH = true
OFFLINE_MODE = true
APP_DATA_PATH = /var/lib/forgejo/data

[security]
INSTALL_LOCK = true
COOKIE_SECURE = true
SECRET_KEY_URI = file:/etc/forgejo/secrets/secret_key
INTERNAL_TOKEN_URI = file:/etc/forgejo/secrets/internal_token

[oauth2]
JWT_SECRET_URI = file:/etc/forgejo/secrets/oauth2_jwt_secret

[service]
DISABLE_REGISTRATION = true
REQUIRE_SIGNIN_VIEW = true
REGISTER_EMAIL_CONFIRM = false
ENABLE_NOTIFY_MAIL = false
DEFAULT_KEEP_EMAIL_PRIVATE = true
DEFAULT_ALLOW_CREATE_ORGANIZATION = false
NO_REPLY_ADDRESS = noreply.{{ .inputs.config.web_hostname }}

[actions]
ENABLED = true
DEFAULT_ACTIONS_URL = https://code.forgejo.org

[packages]
ENABLED = false

[log]
MODE = console
LEVEL = info
```

- `cloudflared_config.yml`:
```yaml
ingress:
  - hostname: {{ .inputs.config.web_hostname }}
    service: http://127.0.0.1:3000
  - hostname: {{ .inputs.config.git_http_hostname }}
    path: ^/[^/]+/[^/]+(\.git)?/(info/refs|git-upload-pack|git-receive-pack)$
    service: http://127.0.0.1:3000
    originRequest:
      httpHostHeader: {{ .inputs.config.web_hostname }}
  - service: http_status:403
```

- `zot_config.json`:
```json
{
  "distSpecVersion": "1.1.1",
  "storage": {
    "rootDirectory": "/var/lib/zot",
    "dedupe": true,
    "gc": true,
    "gcDelay": "24h",
    "gcInterval": "24h",
    "retention": {
      "dryRun": false,
      "delay": "24h",
      "policies": [
        {
          "repositories": ["**"],
          "deleteUntagged": true,
          "keepTags": [
            {
              "patterns": [".*"],
              "mostRecentlyPushedCount": {{ .inputs.config.zot_retention_keep_tags }}
            }
          ]
        }
      ]
    }
  },
  "http": {
    "address": "{{ .inputs.private_ip }}",
    "port": "5000",
    "auth": {
      "htpasswd": {
        "path": "/etc/zot/htpasswd"
      }
    },
    "accessControl": {
      "repositories": {
{{- range $repo, $writer := .inputs.config.zot_repository_writers }}
        "{{ $repo }}": {
          "policies": [
            {
              "users": ["{{ $writer }}"],
              "actions": ["read", "create", "update"]
            },
            {
              "users": ["{{ $.inputs.config.zot_pull_username }}"],
              "actions": ["read"]
            }
          ]
        },
{{- end }}
        "**": {
          "policies": [
            {
              "users": ["{{ .inputs.config.zot_pull_username }}"],
              "actions": ["read"]
            }
          ]
        }
      }
    }
  },
  "log": {
    "level": "info"
  }
}
```

- `forgejo_runner_config.yml` (instance-wide container runner; `docker_host: "-"` ensures no container socket is mounted inside job containers):
```yaml
log:
  level: info

runner:
  file: /var/lib/forgejo-runner/.runner
  capacity: 1
  timeout: 30m
  insecure: false
  fetch_timeout: 5s
  fetch_interval: 2s

cache:
  enabled: true
  dir: /var/lib/forgejo-runner/cache

container:
  network: ""
  privileged: false
  options: ""
  workdir_parent:
  valid_volumes: []
  docker_host: "-"
  force_pull: false
  force_rebuild: false
```

- `forgejo_runner_release_config.yml` (repo-scoped release builder runner, host mode as unprivileged `forgejo-runner` for rootless `podman build`):
```yaml
log:
  level: info

runner:
  file: /var/lib/forgejo-runner-release/.runner
  capacity: 1
  timeout: 30m
  insecure: false
  fetch_timeout: 5s
  fetch_interval: 2s

cache:
  enabled: true
  dir: /var/lib/forgejo-runner-release/cache

container:
  docker_host: "-"
```

- `forgejo.service`, `zot.service`, `forgejo-runner.service`, `forgejo-runner-release.service`, `cloudflared.service`, `rclone.conf`:
  - `forgejo.service`: runs `/usr/local/bin/forgejo web --config /etc/forgejo/app.ini` as user `forgejo` with `ProtectSystem=strict`, `NoNewPrivileges=true`, `ReadWritePaths=/var/lib/forgejo`.
  - `zot.service`: runs `/usr/local/bin/zot serve /etc/zot/config.json` as user `zot` with `ProtectSystem=strict`, `ReadWritePaths=/var/lib/zot`.
  - `forgejo-runner.service`: runs `/usr/local/bin/forgejo-runner daemon --config /etc/forgejo-runner/config.yml` as user `forgejo-runner`, setting `XDG_RUNTIME_DIR="/run/user/$(id -u)"` and `DOCKER_HOST="unix://$XDG_RUNTIME_DIR/podman/podman.sock"` (with `loginctl enable-linger forgejo-runner` and user-level `podman.socket` enabled).
  - `forgejo-runner-release.service`: runs `/usr/local/bin/forgejo-runner daemon --config /etc/forgejo-runner/release_config.yml` as user `forgejo-runner` in `/var/lib/forgejo-runner-release` with `ConditionPathExists=/var/lib/forgejo-runner-release/.runner`.
  - `cloudflared.service`: runs `cloudflared tunnel --no-autoupdate --config /etc/cloudflared/config.yml run` using `EnvironmentFile=/etc/cloudflared/tunnel_token.env` (`0600 root:root`).
  - `rclone.conf`: B2 remote `[forgejo_backup]` using `b2_write_key_id` and `b2_write_application_key` (`0600 root:root`).

- `custom_forgejo_release_dispatch` (installed to `/usr/local/sbin/custom_forgejo_release_dispatch`, run every minute via `systemd_scheduled_job`):
```bash
#!/bin/bash
set -euo pipefail
: "${SOURCE_REPOSITORY:?SOURCE_REPOSITORY is required}"
: "${RELEASE_REPOSITORY:?RELEASE_REPOSITORY is required}"
: "${WORKFLOW_FILE:?WORKFLOW_FILE is required}"

token_file=/etc/forgejo/release_dispatch_token
repo_dir="/var/lib/forgejo/data/forgejo-repositories/${SOURCE_REPOSITORY}.git"
state_dir=/var/lib/custom_forgejo_release_dispatch
state_file="${state_dir}/last_dispatched_sha"

[ -s "$token_file" ] && [ -d "$repo_dir" ] || exit 0
current_sha=$(git --git-dir="$repo_dir" rev-parse --verify refs/heads/main 2>/dev/null || true)
[ -n "$current_sha" ] || exit 0

mkdir -p "$state_dir"
last_sha=$(cat "$state_file" 2>/dev/null || true)
[ "$current_sha" != "$last_sha" ] || exit 0

token=$(cat "$token_file")
curl -fsS -X POST \
  -H "Authorization: token $token" \
  -H "Content-Type: application/json" \
  -d '{"ref":"main","inputs":{"trigger":"push"}}' \
  "http://127.0.0.1:3000/api/v1/repos/${RELEASE_REPOSITORY}/actions/workflows/${WORKFLOW_FILE}/dispatches" \
  >/dev/null
unset token

printf '%s\n' "$current_sha" > "${state_file}.new"
mv -fT -- "${state_file}.new" "$state_file"
```

- `custom_forgejo_backup` (installed to `/usr/local/sbin/custom_forgejo_backup`, run nightly at `02:30 UTC` via `systemd_scheduled_job`):
```bash
#!/bin/bash
set -euo pipefail
: "${B2_BUCKET:?B2_BUCKET is required}"
: "${AGE_PUBLIC_KEY:?AGE_PUBLIC_KEY is required}"
: "${REGISTRY_ADDRESS:?REGISTRY_ADDRESS is required}"
: "${BACKUP_OCI_REPOSITORIES:=}"

rclone_conf=/etc/custom_forgejo_backup/rclone.conf
zot_pull_creds=/etc/custom_forgejo_backup/zot_pull_creds
backups_dir=/var/lib/custom_forgejo_backups
mkdir -p "$backups_dir"

started_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
stamp=$(date -u +%Y%m%dT%H%M%SZ)
work=$(mktemp -d /var/tmp/forgejo-backup.XXXXXX)
forgejo_stopped=0
cleanup() {
  [ "$forgejo_stopped" -eq 1 ] && systemctl start forgejo.service || true
  rm -rf "$work"
}
trap cleanup EXIT

mkdir -p "$work/oci"
counts_file="$work/counts.tsv"
: > "$counts_file"

if [ -n "$BACKUP_OCI_REPOSITORIES" ] && [ -f "$zot_pull_creds" ]; then
  pull_auth=$(cat "$zot_pull_creds")
  for repo in $BACKUP_OCI_REPOSITORIES; do
    tags=$(curl -fsS -u "$pull_auth" "http://$REGISTRY_ADDRESS/v2/$repo/tags/list" 2>/dev/null | jq -r '.tags[]? // empty' || true)
    [ -n "$tags" ] || continue
    ordered_tags=()
    while IFS=$'\t' read -r _created t; do
      [ -n "$t" ] && ordered_tags+=("$t")
    done < <(
      for t in $(printf '%s\n' "$tags" | grep -vx 'newest-main-build' || true); do
        created=$(skopeo inspect --tls-verify=false --creds "$pull_auth" --format '{{.Created}}' "docker://$REGISTRY_ADDRESS/$repo:$t" 2>/dev/null || echo "")
        printf '%s\t%s\n' "${created:-0}" "$t"
      done | sort -r
    )
    if printf '%s\n' "$tags" | grep -qx 'newest-main-build'; then
      ordered_tags+=("newest-main-build")
    fi
    seen_digests=""
    exported_count=0
    for tag in "${ordered_tags[@]}"; do
      [ "$exported_count" -lt 2 ] || break
      digest=$(skopeo inspect --tls-verify=false --creds "$pull_auth" --format '{{.Digest}}' "docker://$REGISTRY_ADDRESS/$repo:$tag" 2>/dev/null || true)
      [ -n "$digest" ] || continue
      case " $seen_digests " in *" $digest "*) continue ;; esac
      seen_digests="$seen_digests $digest"
      safe_name=$(printf '%s_%s' "$repo" "$tag" | tr '/:' '__')
      skopeo copy --preserve-digests --src-tls-verify=false --src-creds "$pull_auth" \
        "docker://$REGISTRY_ADDRESS/$repo@$digest" \
        "oci-archive:$work/oci/${safe_name}.tar:$tag"
      printf 'oci_image\t%s\t%s\t%s\toci/%s.tar\n' "$repo" "$tag" "$digest" "$safe_name" >> "$counts_file"
      exported_count=$((exported_count + 1))
    done
  done
  unset pull_auth
fi

systemctl stop forgejo.service
forgejo_stopped=1

repo_count=$(find /var/lib/forgejo/data/forgejo-repositories -maxdepth 2 -type d -name '*.git' 2>/dev/null | wc -l | tr -d ' ')
table_count=$(sqlite3 /var/lib/forgejo/data/forgejo.db "SELECT count(*) FROM sqlite_master WHERE type='table';" 2>/dev/null || echo 0)
printf 'forgejo_repos\t%s\n' "$repo_count" >> "$counts_file"
printf 'sqlite_tables\t%s\n' "$table_count" >> "$counts_file"

extra_paths=()
[ -f /etc/forgejo/release_dispatch_token ] && extra_paths+=(etc/forgejo/release_dispatch_token)

tar -C / --zstd -cf "$work/forgejo-backup.tar.zst" \
  var/lib/forgejo \
  etc/forgejo/app.ini \
  etc/forgejo/secrets \
  etc/zot/htpasswd \
  "${extra_paths[@]}" \
  -C "$work" oci

systemctl start forgejo.service
forgejo_stopped=0

age -r "$AGE_PUBLIC_KEY" -o "$work/forgejo-backup.tar.zst.age" "$work/forgejo-backup.tar.zst"
rm -f "$work/forgejo-backup.tar.zst"

dest="forgejo_backup:${B2_BUCKET}/forgejo/${stamp}"
rclone --config "$rclone_conf" copyto "$work/forgejo-backup.tar.zst.age" "$dest/forgejo-backup.tar.zst.age"
rclone --config "$rclone_conf" copyto "$counts_file" "$dest/counts.tsv"

printf '%s\n' "$started_at" > "$backups_dir/latest_passed_backup.new"
mv -fT -- "$backups_dir/latest_passed_backup.new" "$backups_dir/latest_passed_backup"
```

In `roles/custom_forgejo_git_server/main.yml`:
1. Install Debian packages (`age`, `podman`, `uidmap`, `slirp4netns`, `skopeo`, `sqlite3`, `apache2-utils`, `git`, `cloudflared`).
2. Create system users `forgejo`, `zot`, and `forgejo-runner` (with subuid/subgid ranges and `loginctl enable-linger forgejo-runner`).
3. Download pinned `forgejo`, `forgejo-runner`, `zot`, and `rclone` binaries, verifying SHA-256 before symlinking into `/usr/local/bin/`.
4. Generate `/etc/forgejo/secrets/{secret_key,internal_token,oauth2_jwt_secret}` once (`0600 forgejo:forgejo`), write `/etc/forgejo/app.ini` (`0640 root:forgejo`), start `forgejo.service`, and verify port `3000` accepts connections (`wait_for: tcp_port_accepts_connections: 3000`).
5. Validate `/etc/zot/config.json` with `zot verify` before starting `zot.service`.
6. Enable user-level `podman.socket` for `forgejo-runner`, register the global `git001-runner` (container labels only) and the repo-scoped `git001-release-builder` (`--scope` set to `release_builder.release_repository`, label `podman-builder:host`, guarded so it skips cleanly until the release repo is created), and start both services.
7. Validate `/etc/cloudflared/config.yml` with `cloudflared tunnel --config "$NEW_FILE" ingress validate`, write `/etc/cloudflared/tunnel_token.env` (`0600 root:root`), and start `cloudflared.service`.
8. Write `/etc/custom_forgejo_backup/rclone.conf`, `/etc/custom_forgejo_backup/zot_pull_creds` (`0600 root:root`), install `custom_forgejo_backup` and `custom_forgejo_release_dispatch`, and schedule both timers.

#### 4.3 `roles/custom_forgejo_restore_check/` (runs on `util01`)

Installs `age`, `skopeo`, `sqlite3`, and `git` on `util01`, writes `/etc/custom_forgejo_restore_check/rclone.conf` (using the read-only B2 key) and `/etc/custom_forgejo_restore_check/age_identity.txt` (`0600 root:root`, from `git_backup_age_identity`), installs `/usr/local/sbin/custom_forgejo_restore_check`, and schedules it weekly (`Sun 05:00 UTC`). The script downloads the newest folder containing `counts.tsv`, decrypts with `age -d`, checks `etc/forgejo/app.ini` and `etc/forgejo/secrets/*`, runs `sqlite3 "PRAGMA integrity_check;"`, checks repo and table counts, runs `git fsck --full --no-dangling` on every bare repo, runs `skopeo inspect --format '{{.Digest}}'` on every `oci_image` entry, and atomically updates `/var/lib/custom_forgejo_restore_check/latest_passed_restore_check`.

#### 4.4 MMWatchdog check files

`mmwatchdog_checks/custom_forgejo.yml`:

```yaml
check_groups:
  custom_forgejo:
    check_every: 1m
    time_limit_per_run: 10s
    alert_after_failing_for: 3m
    recovered_after_healthy_for: 1m
    checks:
      forgejo_runs:
        systemd_unit_state:
          systemd_unit: forgejo.service
          fail_when: the_unit_is_not_active
        alert_severity: warn
      forgejo_is_healthy:
        http:
          url: http://127.0.0.1:3000/api/healthz
          expected_http_status_codes: [200]
          response_body_contains: '"status": "pass"'
        alert_severity: warn
      zot_runs:
        systemd_unit_state:
          systemd_unit: zot.service
          fail_when: the_unit_is_not_active
        alert_severity: warn
      zot_answers_v2:
        http:
          url: http://{{ .inputs.custom.forgejo_git_server.registry_address }}/v2/
          expected_http_status_codes: [401]
        alert_severity: warn
      cloudflared_runs:
        systemd_unit_state:
          systemd_unit: cloudflared.service
          fail_when: the_unit_is_not_active
        alert_severity: warn

  custom_forgejo_backups:
    check_every: 10m
    time_limit_per_run: 10s
    alert_after_failing_for: 2h
    recovered_after_healthy_for: 0s
    checks:
      a_backup_passed_in_the_last_26_hours:
        file:
          path: /var/lib/custom_forgejo_backups/latest_passed_backup
        fail_when_measurement_above:
          file_age_hours: 26
        alert_severity: warn

  custom_forgejo_capacity:
    check_every: 5m
    time_limit_per_run: 10s
    alert_after_failing_for: 15m
    recovered_after_healthy_for: 5m
    checks:
      cpu_is_below_70_percent:
        node_resource: cpu
        fail_when_measurement_above:
          cpu_used_percent: 70
        alert_severity: warn
      memory_is_below_75_percent:
        node_resource: memory
        fail_when_measurement_above:
          memory_used_percent: 75
        alert_severity: warn
```

`mmwatchdog_checks/custom_forgejo_restore_check.yml`:

```yaml
check_groups:
  custom_forgejo_restore_check:
    check_every: 1h
    time_limit_per_run: 10s
    alert_after_failing_for: 4h
    recovered_after_healthy_for: 0s
    checks:
      a_restore_check_passed_in_the_last_8_days:
        file:
          path: /var/lib/custom_forgejo_restore_check/latest_passed_restore_check
        fail_when_measurement_above:
          file_age_days: 8
        alert_severity: warn
```

#### 4.5 Wire the fleet stages in `playbooks/every_server.yml`

Inside `# --- Custom extensions ---`, add `custom_git_registry_client` (targeting `app_servers`, `jobs_servers`, `staging_server`, `util_server`, and `git_servers`), `custom_forgejo_git_server` (targeting `git_servers`), and `custom_forgejo_restore_check` (targeting `util_server`).

### Step 5: Validate and apply `every_server`

```sh
mmx validate
./server_management_scripts/run_mmx_on_util01 dryrun every_server
./server_management_scripts/run_mmx_on_util01 run every_server
```

### Step 6: Bootstrap Forgejo, Zot accounts, and developer credentials

On `git001` over WireGuard:

1. Create your initial admin user with `forgejo --config /etc/forgejo/app.ini admin user create --admin --random-password --must-change-password=false`.
2. Create your private organization (`myorg`) and two private repositories with Actions enabled: `myorg/my-app` and `myorg/my-app-release`.
3. Provision `/etc/zot/htpasswd` (`0640 root:zot`) with `htpasswd -niB` for `servers-pull` and `ci-push-app`.
4. Save `REGISTRY_USERNAME` (`ci-push-app`), `REGISTRY_PASSWORD`, and a read-only Forgejo PAT (`WEBSITE_SOURCE_READ_TOKEN`, scope `read:repository`) as Actions secrets on `myorg/my-app-release` only (never on `myorg/my-app`).
5. Save a scoped `write:repository` dispatch token to `/etc/forgejo/release_dispatch_token` (`0600 root:root`), then re-run `every_server` so `register_forgejo_runner_release_once` registers `git001-release-builder` scoped to `myorg/my-app-release`.
6. Generate a scoped `write:repository` PAT for each developer's laptop and store it in the OS credential helper (such as macOS Keychain) for `https://git-http.example.com`.

### Step 7: Add split Forgejo Actions workflows

- In `myorg/my-app/.forgejo/workflows/test.yml`: trigger on `push` and `pull_request`, run on `debian-13` inside a digest-pinned container image, clone `${{ github.sha }}` from `https://git-http.example.com/${{ github.repository }}.git` using `${{ github.token }}`, and run your test suite with zero push secrets.
- In `myorg/my-app-release/.forgejo/workflows/build_and_push.yml`: trigger on `workflow_dispatch` and optional daily `schedule` (for example `17 6 * * *`), run on `podman-builder`, clone only `refs/heads/main` of `myorg/my-app`, run tests in a throwaway `podman run --rm` container, build a native `linux/amd64` OCI image (`podman build --format oci --label org.opencontainers.image.version="$RELEASE_TAG"`), push both `:<tag>` (`<sha>` on push, `<sha>-rebuilt-<run>` on scheduled or repeat builds) and `:newest-main-build` to `10.20.12.1:5000/myorg/my-app`, and verify both tags and labels with `skopeo inspect`.

### Step 8: Safe cutover from GitHub and `ghcr.io`

If you are migrating an existing live app from GitHub and `ghcr.io`, follow this exact order so no running job ever submits your new Zot password to `ghcr.io`:

1. Mirror your app repository branches and tags to `https://git-http.example.com/myorg/my-app.git` and run one successful build in `myorg/my-app-release` so Zot already holds the current release tag.
2. If you run an automatic release job (such as a minute timer querying `ghcr.io`), pause it first, run `every_server`, and confirm the timer unit is idle.
3. Update `apps.<app>.image` to `10.20.12.1:5000/myorg/my-app`, `container_registry_read_only_username` to `servers-pull`, `deployed_image_tags` to the tag already present in Zot, and any release-lookup script to authenticate against `http://10.20.12.1:5000` using Basic auth over stdin (`curl -K -`) instead of `ghcr.io`.
4. Atomically generate a strong `servers-pull` password on your key server and pipe it to both `git001`'s `/etc/zot/htpasswd` and `secrets_vault.age` (`container_registry_read_only_token`).
5. Run `every_server` and `deploy --var environment_name=production`, verify `app001` pulls from `10.20.12.1:5000` and your app's `/health` check passes, and only then re-enable automatic releases.
6. Switch your local app repo `origin` to `https://git-http.example.com/myorg/my-app.git`, remove legacy `.github/workflows/` files, and keep `systems_repository.backup_url_at_the_git_host` pointing at an independent private Git remote.

### Step 9: Record the extension

Copy this recipe into `custom_recipes/forgejo-git-server.md`, add notes inside the custom extensions boundary in `AGENTS.md`, update the server links in `README.md`, and add a `forgejo_git_server` entry under `custom_extensions:` in `monkeymaxxing_stack_checklist.yml`.

## Verification check

Run these checks after applying and bootstrapping:

```sh
# 1. Cloudflare Access gates the web UI; git-http blocks non-Git paths with 403
curl -sSI https://git.example.com/ | grep -iE '^(HTTP/|location:)'
# Expected: HTTP/2 302 redirecting to *.cloudflareaccess.com
curl -sSI https://git-http.example.com/user/login | head -n 1
# Expected: HTTP/2 403
curl -sSI https://git-http.example.com/api/v1/version | head -n 1
# Expected: HTTP/2 403

# 2. Unauthenticated Git is rejected; PAT-authenticated Git succeeds
GIT_TERMINAL_PROMPT=0 git -c credential.helper= ls-remote https://git-http.example.com/myorg/my-app.git
# Expected: non-zero exit (401 Unauthorized)
GIT_TERMINAL_PROMPT=0 git ls-remote https://git-http.example.com/myorg/my-app.git
# Expected: exit 0 listing refs/heads/main

# 3. WireGuard isolation: app001 reaches Zot (401); db01 is blocked
ssh -F ssh/config root@10.20.1.1 'curl -sS -o /dev/null -w "HTTP %{http_code}\n" http://10.20.12.1:5000/v2/'
# Expected: HTTP 401
ssh -F ssh/config root@10.20.2.1 'curl -sS --max-time 3 http://10.20.12.1:5000/v2/'
# Expected: connection refused or timed out

# 4. Run manual backup on git001 and isolated restore drill on util01
ssh -F ssh/config root@10.20.12.1 'systemctl start custom_forgejo_backup.service && mmwatchdog check-now custom_forgejo --count-as-scheduled-run && mmwatchdog check-now custom_forgejo_backups --count-as-scheduled-run'
# Expected: forgejo backup completed; all custom_forgejo and custom_forgejo_backups checks ok
ssh -F ssh/config root@10.20.0.1 'systemctl start custom_forgejo_restore_check.service && mmwatchdog check-now custom_forgejo_restore_check --count-as-scheduled-run'
# Expected: forgejo restore check passed (SQLite ok, git fsck ok, OCI digests matched); check ok
```

## Clean removal

1. **Move apps off `git001` first.** Mirror each private repository back to your external Git host, build and push the current production image to your external container registry, pause any automatic release job, switch `apps.<app>.image`, `container_registry_read_only_username`, and `container_registry_read_only_token` back, and run `every_server` and `deploy`.
2. **Remove the extension from your systems repository:**
   - Remove the `custom_git_registry_client`, `custom_forgejo_git_server`, and `custom_forgejo_restore_check` stages from `playbooks/every_server.yml`.
   - Delete `roles/custom_git_registry_client/`, `roles/custom_forgejo_git_server/`, `roles/custom_forgejo_restore_check/`, `mmwatchdog_checks/custom_forgejo.yml`, `mmwatchdog_checks/custom_forgejo_restore_check.yml`, and `custom_recipes/forgejo-git-server.md`.
   - Remove `custom.forgejo_git_server` from `mmx_project_settings.yml` and the added software entries from `software_outside_the_distribution.yml`.
   - Remove `git_servers` (`git001`), `private_ip_ranges.git_servers`, the four port-5000 rules in `connections_between_server_pools`, and `custom_forgejo_restore_check.yml` from `inventories/servers.yml`, plus `git001`'s line in `ssh/known_hosts` and `server_management_scripts/list_the_servers_at_the_provider`.
   - Remove the `forgejo_git_server` entry from `monkeymaxxing_stack_checklist.yml` and the custom notes from `AGENTS.md` and `README.md`.
3. **Apply and clean up servers and outside accounts:**
   - Run `mmx validate` and `./server_management_scripts/run_mmx_on_util01 run every_server` (which removes `git001` from WireGuard peers and `ufw`, and removes the `util01` restore check).
   - Remove `/etc/containers/registries.conf.d/custom-git-registry.conf` from remaining servers and `/etc/custom_forgejo_restore_check` and `/usr/local/sbin/custom_forgejo_restore_check` from `util01`.
   - Destroy `git001` at your server provider, delete the Cloudflare Tunnel, Access application, and `git` / `git-http` DNS records, revoke both B2 application keys, and delete the B2 bucket once the 14-day Compliance Object Lock expires.
   - Run `ssh key01-update` on your laptop so your key server matches the cleaned `ssh/known_hosts`.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
