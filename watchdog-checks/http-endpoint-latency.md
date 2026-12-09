---
id: http-endpoint-latency
title: Watch the response time of extra web addresses
category: watchdog-checks
applies_to: [multi-server, one-server]
summary: Adds MMWatchdog checks that warn when extra web addresses, such as an API or an admin status page, answer too slowly, with the wrong HTTP status code, or with a certificate that is not valid.
author: monkeymaxxing
---

# Watch the response time of extra web addresses

This recipe adds one MMWatchdog check file with an `http` check for each web address you list. Every minute, each check sends one request and warns if the response is slow, returns an unexpected HTTP status code, or has an invalid TLS certificate.

## When to use this (and when you don't need it)

The core already monitors each app's health page at its public hostname. On the multi-server setup, the `public_sites` check group on `util01` checks every app's `health_url_path` every 15 seconds and fires an `sos` if a request fails or takes longer than 5 seconds for 30 seconds straight. On the 1-server setup, `apps_and_tunnel` checks each app's health page through Caddy on `server01`. You don't need this recipe just to know when a site is down.

Use this recipe when you want:

- **An early warning for slow pages before they go down.** A health page taking 4 seconds still passes the Stack's 5-second limit even though users already feel the lag. This recipe defaults to 2 seconds, configurable via `response_time_limit` under `custom:`.
- **Checks on addresses the core doesn't poll**, such as a separate API host (`api.example.com`), a search page that hits the database, or an admin status page.

Three limits to know:

- **MMWatchdog doesn't record response times as numbers.** Each `http` check is pass/fail against the group's `time_limit_per_run`, so any request that doesn't finish in time fails. Because `time_limit_per_run` applies to the whole check group, every listed address shares the same threshold.
- **Every run opens a fresh connection.** Measured time includes DNS lookup, TCP connect, TLS handshake, and response body - roughly what a cold visitor waits for their first page load.
- **Pages behind Cloudflare Access redirect to a sign-in page.** Checking a protected URL measures Cloudflare's login redirect, not your app - pick an unauthenticated endpoint like a health path instead.

Because `http` checks verify the server's TLS certificate on every HTTPS request, an expired or mismatched certificate fails the check immediately. If you want advance warnings days before a certificate expires, use [domain-and-tls-expiry](domain-and-tls-expiry.md).

## What it adds and what it costs

Cost is $0 - this recipe adds no server, package, container, or role.

What it adds:

- One file, `mmwatchdog_checks/custom_http_endpoint_latency.yml`, defining check group `custom_http_endpoint_latency` with one check per listed address (such as `api_health_answers_in_time`).
- One entry, `custom_http_endpoint_latency.yml`, in `mmwatchdog_check_files` - inside the `util_server` group of `inventories/servers.yml` on the multi-server setup (so checks run on `util01`), or in `mmx_project_settings.yml` on the 1-server setup (so checks run on `server01`).
- Settings under `custom.http_endpoint_latency:` in `mmx_project_settings.yml`.

Each listed address receives one request per minute. Ongoing maintenance is light: update the list when endpoints change, and bump `response_time_limit` if a page is legitimately slower.

## Data, security, and backups

This recipe is stateless and stores no data of its own, so it needs no backup or restore proof beyond MMWatchdog's normal check history.

- **Network:** each run makes one outbound HTTPS request per listed address. This recipe opens no ports and needs no firewall or WireGuard changes.
- **Secrets:** none. Only list addresses that respond without authentication, and never put tokens or keys in a URL (MMWatchdog prints its config and the URL lives in the check file). Authenticated URLs are outside this recipe.
- **TLS verification stays on.** Checks trust the system's certificate authorities, with no option to skip verification.
- **Check group name:** `custom_http_endpoint_latency` uses underscores only (`^[a-z0-9_]+$`), so on the Stack the triage agent can run `sudo mmwatchdog check-now custom_http_endpoint_latency --count-as-scheduled-run`.
- **Alerts:** every check uses `alert_severity: warn`, which never wakes anyone up. On the Stack, MMHotline gives the triage agent 15 minutes to handle warnings before forwarding them to your team's contact methods. A slow page shouldn't page someone at night, and a full outage already triggers an `sos` from the core `public_sites` check (if a listed URL shares a host with a core check, an outage triggers both the core `sos` and this `warn`).

## Apply steps

This recipe touches no vault keys, `sudoers`, `ssh/`, core files, or anything watched by `ssh key01-update`, so your coding agent doesn't need to pause for approval on those.

Values your coding agent adapts to your system:

- `endpoints`: your public `https://` URLs, so checks test the same path users hit.
- `expected_http_status_codes`: only for URLs that don't return `200` when healthy (MMWatchdog doesn't follow redirects, so an intentional redirect needs e.g. `[301]`).
- `response_body_contains`: only for URLs whose healthy response always includes a fixed string like `ok`.
- `response_time_limit`: adjust if 2 seconds doesn't fit your endpoints.

**1. Add the settings** under `custom:` in `mmx_project_settings.yml` (inside `# --- Custom extensions ---` on both multi-server and 1-server setups). If `custom:` is currently `custom: {}`, replace it with the block below; if it already has other keys, add only `http_endpoint_latency:` and keep the rest:

```yaml
  custom:
    http_endpoint_latency:
      # How long one request may take before the check counts it as failed.
      # Reason for 2s: on test servers, the slowest healthy answer through a
      # Cloudflare tunnel took 0.4 seconds, so an answer that needs 2 seconds
      # is five times slower than normal, and users notice it.
      # Use seconds or milliseconds below one minute, such as 2s or 1500ms.
      # mmwatchdog validate refuses a limit longer than check_every (1m).
      response_time_limit: 2s
      endpoints:
        - name: api_health
          url: https://api.example.com/health
          response_body_contains: ok
        # Optional second example: a page that redirects on purpose.
        # - name: shop_old_pricing
        #   url: https://shop.example.com/pricing-2025
        #   expected_http_status_codes: [301]
```

Each endpoint supports these fields:

| Field | Meaning |
| --- | --- |
| `name` | Unique slug using lowercase letters, digits, and underscores only; becomes the prefix of `<name>_answers_in_time`. Keep it short, since MMWatchdog truncates alert titles past 120 characters. |
| `url` | Address to probe (`https://` or `http://`) with no username, password, key, or token embedded. |
| `expected_http_status_codes` | Optional list of healthy status codes, such as `[200, 204]` (defaults to `[200]`). |
| `response_body_contains` | Optional fixed substring that a healthy response must contain (MMWatchdog inspects up to 1 MiB of the body). |

**2. Create `mmwatchdog_checks/custom_http_endpoint_latency.yml`.** MMX renders this template to `/etc/mmwatchdog/check_groups/custom_http_endpoint_latency.yml` on the server and fails early if a name or time limit is invalid:

```yaml
{{- /*
  MMWatchdog's check group for the web addresses in
  custom.http_endpoint_latency, from the recipe http-endpoint-latency
  (custom_recipes/http-endpoint-latency.md). This file is an MMX template.
  It reads the role input custom.
*/ -}}
{{- if not (hasKey .inputs.custom "http_endpoint_latency") }}{{ fail "custom.http_endpoint_latency is missing from mmx_project_settings.yml. Add it, or remove custom_http_endpoint_latency.yml from mmwatchdog_check_files." }}{{ end }}
{{- $settings := .inputs.custom.http_endpoint_latency }}
{{- if not $settings.endpoints }}{{ fail "custom.http_endpoint_latency.endpoints in mmx_project_settings.yml is empty. List at least one endpoint, or remove custom_http_endpoint_latency.yml from mmwatchdog_check_files." }}{{ end }}
{{- if not (regexMatch `^[1-9][0-9]*(ms|s)$` (toString $settings.response_time_limit)) }}{{ fail (printf "custom.http_endpoint_latency.response_time_limit is %q. Use seconds or milliseconds below one minute, such as 2s or 1500ms." (toString $settings.response_time_limit)) }}{{ end }}
# Managed by MMX from mmwatchdog_checks/custom_http_endpoint_latency.yml in the systems repository.
# This check file comes from the recipe http-endpoint-latency.
# To be woken for a check, set that check's alert_severity to sos.
check_groups:
  # check_every 1m: one request a minute to each address.
  # time_limit_per_run: the response time limit. A request without a full
  # answer within that time fails with "no answer within ...".
  # alert_after_failing_for 10m and recovered_after_healthy_for 3m: the
  # warning goes out when the address has been slow at least once every
  # 3 minutes for 10 minutes. One slow request during a deploy or a backup
  # sends nothing.
  # Reason for warn: the address still answers; it answers slowly.
  custom_http_endpoint_latency:
    check_every: 1m
    time_limit_per_run: {{ $settings.response_time_limit }}
    alert_after_failing_for: 10m
    recovered_after_healthy_for: 3m
    checks:
{{- range $endpoint := $settings.endpoints }}
{{- if not (regexMatch `^[a-z0-9_]+$` (toString $endpoint.name)) }}{{ fail (printf "custom.http_endpoint_latency.endpoints has the name %q. Use lowercase letters, digits, and underscores only, such as api_health." (toString $endpoint.name)) }}{{ end }}
{{- /* index gives nothing for an optional field that the endpoint leaves out; $endpoint.field would fail. */}}
{{- $expected_http_status_codes := index $endpoint "expected_http_status_codes" }}
{{- $response_body_contains := index $endpoint "response_body_contains" }}
      # What to do: open the address in a browser, then look at the app's
      # log and the database's slow queries for the time of the warning.
      {{ $endpoint.name }}_answers_in_time:
        http:
          url: {{ toString $endpoint.url | toJson }}
{{- if $expected_http_status_codes }}
          expected_http_status_codes: {{ $expected_http_status_codes | toJson }}
{{- end }}
{{- if $response_body_contains }}
          response_body_contains: {{ toString $response_body_contains | toJson }}
{{- end }}
        alert_severity: warn
{{- end }}
```

**3. Register the check file.**

On the **multi-server setup**, in `inventories/servers.yml`, add the file at the end of
the `util_server` group's list. The checks then run on `util01`, outside the
app servers, so each request goes through Cloudflare as a user's request
does:

```yaml
  util_server:
    nodes: [util01]
    vars:
      is_util_server: true
      mmwatchdog_check_files: [every_server.yml, util_server.yml, custom_http_endpoint_latency.yml]
```

On the **1-server setup**, in `mmx_project_settings.yml`, add the file at the end of
`mmwatchdog_check_files`. The checks then run on `server01`:

```yaml
  mmwatchdog_check_files: [every_server.yml, postgres_and_backups.yml, apps_and_tunnel.yml, custom_http_endpoint_latency.yml]
```

**4. Record the recipe.** Save this recipe as
`custom_recipes/http-endpoint-latency.md`, with `source_url`,
`source_commit`, and `applied_on` at the top. Then add this entry to
`custom_extensions:` in `monkeymaxxing_stack_checklist.yml`, with the result of
the verification check below:

```yaml
custom_extensions:
  - id: http-endpoint-latency
    title: Watch the response time of extra web addresses
    recipe: watchdog-checks/http-endpoint-latency.md
    source_url: https://github.com/monkeymaxxing/monkeymaxxing-recipes/blob/<SHA>/watchdog-checks/http-endpoint-latency.md
    source_commit: "<SHA>"
    applied_on: "2026-11-25"
    state: done
    verification: "mmwatchdog check-now custom_http_endpoint_latency exited 0 on util01: api_health HTTP 200 in 0.18 s"
```

Replace `<SHA>` with the full commit you read, use the UTC date of the
applying commit, and write `server01` instead of `util01` on the 1-server setup.

**5. Validate and apply.** Run `mmx validate every_server` on the multi-server
setup, or `mmx validate one_server` on the 1-server setup. Then follow the
system's normal change steps in `AGENTS.md`: commit, publish, preview with
`dryrun`, and run `every_server` (multi-server setup) or `one_server` (1-server
setup). MMX renders the file into a candidate directory, has
`mmwatchdog validate` check it, and only then installs it into
`/etc/mmwatchdog/check_groups/`.

## Verification check

Run these on `util01` (multi-server setup) or `server01` (1-server setup):

```sh
sudo mmwatchdog check-now custom_http_endpoint_latency --count-as-scheduled-run --json
echo $?
sudo mmwatchdog status custom_http_endpoint_latency --json
```

`check-now` must exit 0, with every check reporting `ok` and `HTTP 200 and configured content match` (or the configured status code, such as `HTTP 301`). `duration_ns` gives request time in nanoseconds (`184000000` is 0.18 seconds) and should sit comfortably below `response_time_limit` - if it's close, raise the limit or speed up the endpoint before warnings fire. `status` must show every check in the group as healthy.

A slow endpoint fails with a message like:

```text
Get "https://api.example.com/health": no answer within 2s (time_limit_per_run)
```

An unexpected status code fails with `expected HTTP 200, received 503`, and missing body text fails with `HTTP response body does not contain the text in response_body_contains`.

To test the warning path on a test system only: temporarily set `response_time_limit` to `1ms`, apply, and rerun `check-now`. Because no internet request finishes in 1 ms, every check fails with `no answer within 1ms (time_limit_per_run)`. Restore your normal limit and apply again afterward.

## Clean removal

Make these changes in one commit to return the system to its original state:

1. Remove `custom_http_endpoint_latency.yml` from `mmwatchdog_check_files` while keeping the remaining entries - in the `util_server` group of `inventories/servers.yml` (multi-server setup) or in `mmx_project_settings.yml` (1-server setup).
2. Delete `mmwatchdog_checks/custom_http_endpoint_latency.yml` and `custom_recipes/http-endpoint-latency.md`.
3. Remove only `http_endpoint_latency:` from `custom:` in `mmx_project_settings.yml`, leaving any other custom settings intact (use `custom: {}` only if nothing else remains).
4. Delete the `http-endpoint-latency` entry from `custom_extensions:` in your checklist file.
5. Run `mmx validate`, then apply the commit with `every_server` (multi-server setup) or `one_server` (1-server setup).

MMX removes `custom_http_endpoint_latency.yml` from both the candidate directory and `/etc/mmwatchdog/check_groups/`, and MMWatchdog stops running the checks. Because the recipe stores no data, opens no ports, and adds no secrets, nothing else needs cleanup.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
