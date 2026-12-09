---
id: static-site
title: Serve a static site alongside your app
category: services
applies_to: [multi-server, one-server]
summary: Serves a static site, such as a docs or marketing site, from your existing servers and Cloudflare Tunnel, with MMWatchdog checks.
author: monkeymaxxing
vetted_on: 2026-12-07
vetted_against:
  multi-server: v0.1.0
  one-server: v0.1.0
vetted_method: review-only
---

# Serve a static site alongside your app

## When to use this (and when you don't need it)

Use this recipe when you want a plain static site - such as docs or a marketing
site - served at its own host name (like `docs.example.com`) alongside your
app. The site's files live in Git inside your systems repository, and this
recipe needs no extra server, package, or account.

You may not need it if:

- **Your app can serve its own pages.** Adding a marketing or docs route (or a
  static folder) directly inside your app is usually simpler and deploys with
  the app.
- **Cloudflare Pages fits better.** Cloudflare Pages builds from Git, keeps
  past versions, and serves from Cloudflare's edge. Pick it if the site is
  large, changes many times a day, or needs a build pipeline on every edit (it
  uses a separate Cloudflare Pages project outside your Stack servers).

Choose this recipe when the site is small, changes occasionally, and you'd
rather host it on the servers and tunnel you already run.

## What it adds and what it costs

- **Servers:** none. The site runs on whichever servers already run Caddy and
  the tunnel connector: the app servers (and load-balancer servers, once added)
  on the multi-server setup, or `server01` on the 1-server setup.
- **Packages:** `caddy`, installed from the same apt repository and signing key
  the core uses so a fresh or rebuilt server serves the site on its first run
  without conflicting with core configuration. MMX prevents the package from
  starting its default `caddy.service`; the site runs as its own separate Caddy
  process.
- **Services:** one systemd unit, `custom-static-site.service`, serving
  `/srv/custom_static_site` on `127.0.0.1:8090` only.
- **Files:** a role under `roles/custom_static_site/`, one check file
  (`mmwatchdog_checks/custom_static_site.yml`), one fleet stage, and
  `custom.static_site` in project settings.
- **One edit to a core file:** because the core manages Cloudflare Tunnel
  routes from Git rather than the Cloudflare dashboard, this recipe adds one
  route to `cloudflared_config.yml` above the catch-all line.
  `cloudflared_config.yml` is the only core file touched. Multi-server upgrades
  merge with `--3way`, so the route survives unless an upgrade edits the same
  lines; a 1-server upgrade (or a colliding multi-server upgrade) can drop it or
  create a conflict, which the third MMWatchdog check below catches. Note this
  edit under `## Custom extensions` in your systems repository's `AGENTS.md` so
  future coding agents know the file differs from core.
- **A brief tunnel restart:** editing `cloudflared_config.yml` restarts
  `cloudflared`. With a single tunnel connector (the 1-server setup or a
  single-app-server multi-server setup), traffic drops for a few seconds; with
  multiple servers, the others keep serving. Apply the route change during a
  quiet hour.
- **Cost:** $0 a month. The extra Caddy process has a small footprint - check
  memory use with `systemctl status custom-static-site.service`.
- **Ongoing work:** Caddy security updates arrive with core package updates,
  though this service keeps running the old binary until a reboot or
  `systemctl restart custom-static-site.service`. Publishing new site content
  is just a commit and running one fleet stage (updating files alone doesn't
  restart Caddy; only Caddyfile or unit changes do).
- **Site size:** MMX syncs files from Git to each server on every run, which
  works well for a few megabytes of docs or marketing pages. For hundreds of
  megabytes (such as video-heavy sites), use Cloudflare Pages or object storage
  instead.
- **Caching:** Cloudflare caches common static assets (images, scripts,
  stylesheets) at the edge by default, but won't cache HTML unless you add a
  Cloudflare Cache Rule for the host name.

## Data, security, and backups

- **Stateless.** Nothing is stored on the server beyond the synced files from
  your systems repository, so rebuilt servers pick them up automatically with
  no separate backup or restore drill required.
- **No open port.** Caddy binds only to `127.0.0.1:8090`, and the existing
  `cloudflared` tunnel forwards public requests from Cloudflare. No firewall
  rule or WireGuard link is added.
- **Hardened service.** `custom-static-site.service` runs under
  `DynamicUser=yes` (no dedicated user account, writable only to its own state
  directory) with `NoNewPrivileges=yes`, `ProtectSystem=strict`,
  `ReadOnlyPaths=/srv/custom_static_site`, Caddy's admin API disabled, and
  every Linux capability dropped except `CAP_NET_BIND_SERVICE` (carried by
  Caddy's packaged binary, though unused on ports above 1024). Site files are
  owned by `root`, so the service can't modify them.
- **No secrets.** Nothing is added to the vault, and nothing inside the site
  folder should be secret since the whole directory is public.
- **MMWatchdog checks added** under `custom_static_site` (underscores only so
  the triage agent can run it):
  1. `static_site_file_server_runs`: verifies the systemd unit is active.
  2. `static_site_answers_on_loopback`: verifies `http://127.0.0.1:8090/`
     returns HTTP 200.
  3. `static_site_public_address_answers`: verifies the public HTTPS URL
     returns HTTP 200 through Cloudflare and includes expected text from
     `index.html` (`response_body_contains`), catching empty 200 responses,
     missing DNS records, or dropped tunnel routes after an upgrade.

  All three send `warn` alerts by default; change `alert_severity` to `sos` if
  you want to be woken for them.

## Apply steps

This recipe doesn't touch vault keys, `sudoers`, `ssh/`, or files watched by the
Stack's key server update (`ssh key01-update`). Because it edits one core
file (`cloudflared_config.yml`), the coding agent tells the person before
starting.

Values the coding agent adapts to the team's system:

- `docs.example.com`: a host name in a domain already on Cloudflare that isn't
  used by an existing app.
- `8090`: the loopback port on `127.0.0.1`. Pick another port above 1024 if
  something already uses 8090 or overlaps the app ports (8001, 8002, and up).
- On the Stack, the stage mirrors the core's tunnel stage: it runs on
  `app_servers` while `tunnel_connector_and_caddy_run_only_on_the_load_balancer_servers`
  is `false`, and always on `load_balancer_servers`. During a transition to
  load balancers, both pools serve the site, and each serving pool needs
  `custom_static_site.yml` in its `mmwatchdog_check_files` (step 5).

Make these changes in the systems repository.

**1. The settings.** In `mmx_project_settings.yml`, replace `custom: {}` with
the block below (or add only `static_site:` if `custom:` already has other
entries).

```yaml
  custom:
    static_site:
      host_name: docs.example.com
      listen_port: 8090
```

**2. The role.** Create `roles/custom_static_site/main.yml`:

```yaml
# Serves one static site from this server, for the recipe
# custom_recipes/static-site.md. A second Caddy process serves the folder
# /srv/custom_static_site on 127.0.0.1 only. The tunnel connector that the
# core runs (cloudflared) sends the site's host name to that port, by the
# route in the core's cloudflared_config.yml.
#
# The role installs Caddy itself, from the same apt repository and with the
# same signing key file as the core's role, so a new or rebuilt server serves
# the site on its first run. The core installs the same package later in the
# run, which changes nothing. MMX keeps the package from starting its own
# caddy.service while it installs.
inputs:
  listen_port:                              # custom.static_site.listen_port: above 1024, on 127.0.0.1 only
    type: integer
    required: true

node_tasks:
  - id: add_the_caddy_apt_repository
    apt_repository:
      name: caddy
      uris: [https://dl.cloudsmith.io/public/caddy/stable/deb/debian]
      suites: [any-version]
      components: [main]
      # The core's own key file, so there is only one copy. On the 1-server setup, write
      # ../../roles/apps_and_tunnel/files/caddy_apt_signing_key.asc instead.
      # MMX refuses a path with .. in a role input, so the path is written
      # here and not passed in.
      signing_key_source: ../../roles/tunnel_connector_and_caddy/files/caddy_apt_signing_key.asc
  - id: install_caddy
    apt_package:
      packages:
        - {name: caddy, version: newest_when_first_installed}

  # The site's files are copied from roles/custom_static_site/files/site/ in
  # the systems repository. A file that is no longer there is deleted from
  # the server. root owns them, so the service cannot change them. This task
  # stays outside the block below, so a new version of the site never
  # restarts Caddy: Caddy reads the files from the disk on each request.
  - id: copy_the_site_files
    directory:
      path: /srv/custom_static_site
      source: files/site
      also_delete_entries_not_in_source: true
      owner: root
      group: root
      permissions_mode: "0755"
      file_permissions_mode: "0644"

  - task_block:
      id: custom_static_site
      changes:
        - id: create_the_settings_directory
          directory:
            path: /etc/custom_static_site
            owner: root
            group: root
            permissions_mode: "0755"
        # The admin interface is off, so nothing listens on Caddy's usual
        # admin port, and nothing on 127.0.0.1 can change this server's
        # configuration. default_bind 127.0.0.1 binds only the loopback
        # address. The site address http://:PORT has no host name, so Caddy
        # answers any Host header on that port: docs.example.com, as
        # cloudflared passes it on, and 127.0.0.1, for the local checks. The
        # port is reachable only from this server, so no other name can reach
        # it.
        - id: write_the_caddyfile
          file:
            path: /etc/custom_static_site/Caddyfile
            content: |
              # Managed by MMX from roles/custom_static_site/main.yml in the systems repository.
              {
                  admin off
                  auto_https off
                  persist_config off
                  default_bind 127.0.0.1
              }
              http://:{{ .inputs.listen_port }} {
                  root * /srv/custom_static_site
                  encode zstd gzip
                  header X-Content-Type-Options nosniff
                  file_server
              }
            owner: root
            group: root
            permissions_mode: "0644"
            check_new_file:
              shell:
                script: caddy validate --adapter caddyfile --config "$NEW_FILE"
                dryrun: caddy validate --adapter caddyfile --config "$NEW_FILE"
                env:
                  NEW_FILE: "{{ .new_file.path }}"
        # CapabilityBoundingSet keeps CAP_NET_BIND_SERVICE only because
        # Caddy's packaged binary carries that file capability. An empty
        # set would make systemd refuse to start the program. The service
        # uses no capability: it listens above port 1024.
        - id: install_the_unit
          systemd_unit:
            name: custom-static-site.service
            content: |
              # Managed by MMX from roles/custom_static_site/main.yml in the systems repository.
              [Unit]
              Description=Static site file server (Caddy, loopback only)
              After=network-online.target
              Wants=network-online.target

              [Service]
              Type=notify
              DynamicUser=yes
              StateDirectory=custom-static-site
              Environment=XDG_DATA_HOME=/var/lib/custom-static-site XDG_CONFIG_HOME=/var/lib/custom-static-site
              ExecStart=/usr/bin/caddy run --config /etc/custom_static_site/Caddyfile --adapter caddyfile
              Restart=on-failure
              RestartSec=5s
              NoNewPrivileges=yes
              CapabilityBoundingSet=CAP_NET_BIND_SERVICE
              AmbientCapabilities=
              ProtectSystem=strict
              ReadOnlyPaths=/srv/custom_static_site
              ProtectHome=yes
              PrivateTmp=yes
              PrivateDevices=yes
              ProtectKernelTunables=yes
              ProtectKernelModules=yes
              ProtectControlGroups=yes
              RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
              RestrictNamespaces=yes
              LockPersonality=yes
              SystemCallArchitectures=native

              [Install]
              WantedBy=multi-user.target
      activate:
        - id: run_the_file_server
          systemd_service:
            name: custom-static-site
            state: running
            start_at_boot: true
            refresh: restart
      verify:
        - id: wait_until_the_file_server_accepts_connections
          wait_for:
            tcp_port_accepts_connections: "{{ .inputs.listen_port }}"
            wait_at_most: 10s
```

**3. The site.** Put the site's files in `roles/custom_static_site/files/site/`.
Use the site generator's output folder, such as `dist/` or `_site/`. Start with
this page, so the first run has something to serve. Create
`roles/custom_static_site/files/site/index.html`:

```html
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Docs</title></head>
<body><h1>Docs</h1><p>This page is served by the static-site recipe.</p></body>
</html>
```

**4. The fleet stage.** Put this stage between the `# --- Custom extensions ---`
lines of the playbook, above its last "Keep these three boundary comment
lines" line, with its own id.

On the multi-server setup, in `playbooks/every_server.yml`. The `nodes:` and `when:` lines
are the same as the core's `tunnel_connector_and_caddy` stage, so the site
runs where the tunnel connector runs:

```yaml
  - id: custom_static_site
    nodes: [app_servers, load_balancer_servers]
    when:
      any:
        - "{{ .vars.is_load_balancer_server }}"
        - not: "{{ .vars.tunnel_connector_and_caddy_run_only_on_the_load_balancer_servers }}"
    max_nodes_at_once: 1
    on_node_failure: stop_fleet_stage
    node_tasks:
      - role: custom_static_site
        inputs:
          listen_port: "{{ .vars.custom.static_site.listen_port }}"
```

On the 1-server setup, in `playbooks/one_server.yml`:

```yaml
  - id: custom_static_site
    nodes: one_server
    on_node_failure: stop_run
    node_tasks:
      - role: custom_static_site
        inputs:
          listen_port: "{{ .vars.custom.static_site.listen_port }}"
```

**Moving the Stack to load-balancer servers:** While
`tunnel_connector_and_caddy_run_only_on_the_load_balancer_servers` is `false`,
this stage serves the site on `app_servers`. When you add load-balancer
servers, both pools serve it during the transition. Once you flip that flag to
`true`, the stage stops targeting `app_servers`, leaving the old service idle
there - run the removal stage from "Clean removal" once with
`nodes: app_servers`, delete that removal stage, and move
`custom_static_site.yml` from `app_servers`'s check list to
`load_balancer_servers`'s check list in the same commit.

**5. The checks.** Create `mmwatchdog_checks/custom_static_site.yml`, then
append `custom_static_site.yml` to your existing `mmwatchdog_check_files` list
without replacing other entries:

- **Multi-server setup:** in `inventories/servers.yml`, under `app_servers` (and
  `load_balancer_servers`, once added), so a default list becomes
  `mmwatchdog_check_files: [every_server.yml, app_servers.yml, custom_static_site.yml]`.
- **1-server setup:** in `mmx_project_settings.yml`, so a default list becomes
  `mmwatchdog_check_files: [every_server.yml, postgres_and_backups.yml, apps_and_tunnel.yml, custom_static_site.yml]`.

```yaml
# Managed by MMX from mmwatchdog_checks/custom_static_site.yml in the systems repository.
# To be woken for a check, set that check's alert_severity to sos.
# Reason for warn: a static site is not your app. The check says what failed.
check_groups:
  custom_static_site:
    check_every: 1m
    time_limit_per_run: 10s
    alert_after_failing_for: 5m
    recovered_after_healthy_for: 1m
    checks:
      static_site_file_server_runs:
        systemd_unit_state:
          systemd_unit: custom-static-site.service
          fail_when: the_unit_is_not_active
        alert_severity: warn
      static_site_answers_on_loopback:
        http:
          url: "http://127.0.0.1:{{ .inputs.custom.static_site.listen_port }}/"
          expected_http_status_codes: [200]
        alert_severity: warn
      # Asks through Cloudflare and the tunnel. It also fails when the route
      # in cloudflared_config.yml or the DNS record is missing.
      # response_body_contains is text from your index.html. Change it with
      # the page, or an empty 200 from the tunnel's catch-all could pass.
      static_site_public_address_answers:
        http:
          url: "https://{{ .inputs.custom.static_site.host_name }}/"
          expected_http_status_codes: [200]
          response_body_contains: This page is served by the static-site recipe.
        alert_severity: warn
```

**6. The route in the tunnel.** Open the core's tunnel routes and add one
route above the catch-all line `- service: http_status:404`:

- Multi-server setup: `roles/tunnel_connector_and_caddy/files/cloudflared_config.yml`
- 1-server setup: `roles/apps_and_tunnel/files/cloudflared_config.yml`

```yaml
  # custom_recipes/static-site.md: the static site, served on this server's loopback.
  - hostname: docs.example.com
    service: http://127.0.0.1:8090
```

Match `hostname` and the port in `service` to `host_name` and `listen_port`
from step 1, or the third check will fail. Because requests travel through the
same tunnel as your apps, visitors never see a server IP. On the Stack, this
same file also configures `staging01`'s tunnel, where nothing listens on port
8090 - with no DNS record pointing there, that unused route is harmless.

**7. The DNS record at Cloudflare.** Add a proxied CNAME record pointing the
host name at your app's tunnel (`docs` -> `TUNNEL_ID.cfargotunnel.com`, with
"Proxied" enabled), the same way setup created your app's DNS record. Never
point it directly at a server IP, and tell the person before adding a new
public hostname (it won't resolve to the site until the next step runs).

**8. Record it.** Save this recipe as `custom_recipes/static-site.md` with
`source_url`, `source_commit`, and `applied_on` at the top, and add an entry
under `custom_extensions:` in your checklist file:

```yaml
custom_extensions:
  - id: static-site
    title: Serve a static site alongside your app
    recipe: services/static-site.md
    source_url: https://github.com/monkeymaxxing/monkeymaxxing-recipes/blob/<SHA>/services/static-site.md
    source_commit: "<SHA>"
    applied_on: "2026-11-21"
    state: done
    verification: "The four steps of the Verification check section passed."
```

Replace `<SHA>` with the full commit you read and set `applied_on` to the UTC
date of your applying commit. Also note under `## Custom extensions` in your
systems repository's `AGENTS.md` that this recipe edits the core
`cloudflared_config.yml` file.

Next, follow your `AGENTS.md`: run `mmx validate`, commit, push, run
`mmx dryrun`, and apply (`./server_management_scripts/run_mmx_on_util01 run every_server`
on the multi-server setup, or `mmx run one_server` on the 1-server setup). To
publish site updates later, edit files in `roles/custom_static_site/files/site/`,
commit, push, and run
`./server_management_scripts/run_mmx_on_util01 run every_server --only-fleet-stages custom_static_site`
(or `mmx run one_server --only-fleet-stages custom_static_site` on the 1-server
setup); changing site files alone doesn't restart Caddy.

## Verification check

Run these checks on a server hosting the site (`app_servers` on the multi-server
setup via `./server_management_scripts/run_mmx_on_util01 run-command --nodes app_servers -- COMMAND`,
or `server01` on the 1-server setup via `mmx run-command --nodes one_server -- COMMAND`).

1. **Only the loopback address listens:**

   ```sh
   ss -tlnp | grep ':8090'
   ```

   Expected: exactly one line, with `127.0.0.1:8090` and `caddy` in the
   process column. A line with `0.0.0.0:8090`, `*:8090`, or `[::]:8090` means
   the recipe is wrong: stop and fix it.

2. **The server answers on the loopback address:**

   ```sh
   curl -fsS http://127.0.0.1:8090/
   ```

   Expected: the text of your site's `index.html`, and exit code 0. Check that
   the text is there: an empty page with exit code 0 is a failure. To see that
   the site also answers for its public host name, run
   `curl -fsS -H 'Host: docs.example.com' http://127.0.0.1:8090/` and expect the
   same text.

3. **The public address answers through Cloudflare**, from any computer:

   ```sh
   curl -fsS https://docs.example.com/
   ```

   Expected: the same text, not an empty page. A `404` from Cloudflare means
   the route in step 6 is missing or does not match. A DNS error means step 7
   is not done.

4. **MMWatchdog is happy:**

   ```sh
   sudo mmwatchdog check-now custom_static_site
   sudo mmwatchdog status custom_static_site --json
   ```

   Expected: `check-now` exits with 0, and `status` lists the three checks
   `static_site_file_server_runs`, `static_site_answers_on_loopback`, and
   `static_site_public_address_answers`, with none of them failing.

## Clean removal

Remove each piece in this order so no alert fires mid-removal:

1. **Remove the public side first.** Delete the proxied CNAME record at
   Cloudflare, then remove the `hostname:` and `service:` route lines (and
   their comment) from `cloudflared_config.yml` (which restarts `cloudflared`,
   just like adding the route did).
2. **Swap the stage for a removal stage.** In `# --- Custom extensions ---`,
   replace `custom_static_site` with the stage below (use `nodes: one_server`
   and `on_node_failure: stop_run` on the 1-server setup, or `nodes: app_servers` if you're
   only cleaning up app servers after moving to load balancers).

   ```yaml
     - id: remove_the_custom_static_site
       nodes: [app_servers, load_balancer_servers]
       on_node_failure: stop_fleet_stage
       node_tasks:
         - id: stop_the_file_server
           when: {path_exists: /etc/systemd/system/custom-static-site.service}
           systemd_service:
             name: custom-static-site
             state: stopped
             start_at_boot: false
         # StateDirectory belongs to the unit. This deletes its folders,
         # /var/lib/private/custom-static-site and /var/lib/custom-static-site,
         # and it needs the unit file, so it runs before the unit is removed.
         - id: remove_the_state_of_the_file_server
           when: {path_exists: /etc/systemd/system/custom-static-site.service}
           shell:
             script: systemctl clean --what=state custom-static-site.service
         - id: remove_the_unit
           systemd_unit:
             name: custom-static-site.service
             state: absent
         - id: remove_the_site_files
           directory:
             path: /srv/custom_static_site
             state: absent
             also_delete_everything_inside: true
         - id: remove_the_settings_directory
           directory:
             path: /etc/custom_static_site
             state: absent
             also_delete_everything_inside: true
   ```

   This stage leaves the `caddy` package and its apt repository in place since
   the core uses both on these servers.
3. **Remove the checks.** Remove `custom_static_site.yml` from every
   `mmwatchdog_check_files` list where you added it in step 5 (keeping all
   other entries), then delete `mmwatchdog_checks/custom_static_site.yml`. MMX
   removes the check group on the next run.
4. **Remove the settings.** Delete `static_site:` under `custom:`, restoring
   `custom: {}` if it was the only key.
5. **Apply and verify.** Commit, push, and run `every_server` (or `one_server`
   on the 1-server setup). Confirm `systemctl status custom-static-site.service` reports the
   unit wasn't found and `ls /srv/custom_static_site /var/lib/custom-static-site /var/lib/private/custom-static-site`
   fails on every server.
6. **Clean up the remaining files in a second commit.** Remove the
   `remove_the_custom_static_site` stage, `roles/custom_static_site/`,
   `custom_recipes/static-site.md`, the `static-site` entry in
   `custom_extensions:`, and the `cloudflared_config.yml` note under
   `## Custom extensions` in `AGENTS.md`. Run `mmx validate`, commit, and push
   - the system is now back to its original state.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
