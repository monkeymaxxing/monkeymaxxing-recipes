---
id: http-endpoint-latency
title: Watch the response time of extra web addresses
category: watchdog-checks
applies_to: [stack, solo]
summary: Adds MMWatchdog checks that warn when extra web addresses, such as an API or an admin status page, answer too slowly, with the wrong HTTP status code, or with a certificate that is not valid.
author: monkeymaxxing
---

# Watch the response time of extra web addresses

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack or Solo release and are outside core support.

This recipe adds one MMWatchdog check file with one `http` check for each web
address you list. Each check sends one request a minute and warns when the
answer is slow, has an unexpected HTTP status code, or comes with a
certificate that is not valid.

## When to use this (and when you don't need it)

The core already watches each app's health page at its public host name. On
the Stack, the `public_sites` check group on `util01` asks every app's
`health_url_path` every 15 seconds. The group sends an `sos` when an answer
fails or takes longer than 5 seconds for 30 seconds. On Solo, the
`apps_and_tunnel` check group asks each app's health page through Caddy on
`solo01`. So you do not need this recipe to learn that a site is down.

Use this recipe when you want:

- **A warning while a page is slow, before it is down.** A health page that
  takes 4 seconds passes the Stack's 5-second limit, but your users already
  feel the delay. The default limit here is 2 seconds. You change the limit
  with `response_time_limit` under `custom:`.
- **Checks of addresses that the core does not ask.** Examples are a separate
  API host such as `api.example.com`, a search page that queries the
  database, or a status page of an admin area.

Three limits to know:

- **MMWatchdog measures no response time as a number.** The `http` check
  passes or fails. The limit is the check group's `time_limit_per_run`, and a
  request that has no full answer within that time fails. So one limit applies
  to every address in the list, because MMWatchdog sets the time limit for a
  whole check group.
- **Each run opens a new connection.** The time of a run includes the DNS
  lookup, the TCP connection, the TLS handshake, and the answer. That time is
  close to what a new visitor waits for the first page.
- **A page behind Cloudflare Access answers with a redirect to its sign-in
  page.** A check of that page measures Cloudflare, not your app. Choose an
  address that answers without a login, such as a health path.

The `http` check verifies the server's certificate on every HTTPS request, so
an expired or wrong certificate also fails the check. For a warning days
before a certificate expires, use the recipe
[domain-and-tls-expiry](domain-and-tls-expiry.md).

## What it adds and what it costs

It costs $0. It adds no server, no package, no container, and no role.

It adds:

- One file, `mmwatchdog_checks/custom_http_endpoint_latency.yml`, with one
  check group, `custom_http_endpoint_latency`. Each address you list gets one
  check, such as `api_health_answers_in_time`.
- One entry, `custom_http_endpoint_latency.yml`, in `mmwatchdog_check_files`:
  in the `util_server` group of `inventories/servers.yml` on the Stack (the
  checks run on `util01`), and in `mmx_project_settings.yml` on Solo (the
  checks run on `solo01`).
- Settings under `custom.http_endpoint_latency:` in
  `mmx_project_settings.yml`.

Each address gets one request a minute. The ongoing work is small: edit the
list when you add or remove an address, and raise `response_time_limit` if
the warning fires for a page that is slow on purpose.

## Data, security, and backups

The recipe is stateless. It stores no data of its own, so it needs no backup
and no restore proof. MMWatchdog keeps its normal check readings, as it does
for every check.

- **Network:** each run makes one outgoing HTTPS request to each address. The
  recipe opens no port, so it adds no firewall rule and no WireGuard
  connection.
- **Secrets:** none. The checks need no token, key, or password. List only
  addresses that answer without a login. Never put a key or a token in a URL:
  MMWatchdog prints the configuration, and the URL is in the check file. An
  address that needs a login is outside this recipe.
- **Certificate verification is never skipped.** The check trusts the
  system's certificate authorities. The template has no setting that turns
  verification off.
- **Check group name:** `custom_http_endpoint_latency`. It uses underscores
  only and matches `^[a-z0-9_]+$`, so on the Stack the triage agent can run
  `sudo mmwatchdog check-now custom_http_endpoint_latency --count-as-scheduled-run`.
- **Alerts:** every check has `alert_severity: warn`. A warn wakes nobody. On
  the Stack, MMHotline first gives the triage agent 15 minutes to handle the
  warning, then sends it to the team's contact methods. A slow page is no
  reason to wake someone, and a page that stops answering is already an `sos`
  from the core's `public_sites` check. When an address in this list is on
  the same host as a core check, an outage sends both the core `sos` and this
  recipe's `warn`.

## Apply steps

The recipe touches no vault key, `sudoers`, `ssh/`, or file that the Stack's
systems desk update (`ssh desk01-update`) watches, and changes no core file.
The coding agent does not need to stop for any of them.

The coding agent adapts these values to the team's system:

- `endpoints`: the team's addresses. Use `https://` addresses at the team's
  public host names, so the check sees what users see.
- `expected_http_status_codes`, only for an address that does not answer
  `200` when healthy. MMWatchdog does not follow redirects, so an address
  that redirects on purpose lists the redirect code, such as `[301]`.
- `response_body_contains`, only for an address whose healthy answer always
  holds a known text, such as `ok`.
- `response_time_limit`, if the team wants another limit.

**1. Add the settings** under `custom:` in `mmx_project_settings.yml`. On both
the Stack and Solo, `custom:` is inside the `# --- Custom extensions ---`
lines. When `custom:` is still `custom: {}`, replace that line with the block
below. When it already has other keys, add only the `http_endpoint_latency:`
key and keep the rest:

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

Each endpoint has these fields:

| Field | Meaning |
| --- | --- |
| `name` | Lowercase letters, digits, and underscores only. It starts the check name, such as `api_health_answers_in_time`. Unique in the list. Keep it short: an alert title holds at most 120 characters, and MMWatchdog shortens a longer one. |
| `url` | The address to ask, starting with `https://` or `http://`. No user name, password, key, or token in it. |
| `expected_http_status_codes` | Optional. A list of the codes that count as healthy, such as `[200, 204]`. Without it: `[200]`. |
| `response_body_contains` | Optional. A text that a healthy answer always holds. MMWatchdog reads at most 1 MiB of the answer. |

**2. Create `mmwatchdog_checks/custom_http_endpoint_latency.yml`.** MMX renders
this template on the server into
`/etc/mmwatchdog/check_groups/custom_http_endpoint_latency.yml`. The template
refuses a wrong name or time limit before anything reaches a server.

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

On the **Stack**, in `inventories/servers.yml`, add the file at the end of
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

On **Solo**, in `mmx_project_settings.yml`, add the file at the end of
`mmwatchdog_check_files`. The checks then run on `solo01`:

```yaml
  mmwatchdog_check_files: [every_server.yml, postgres_and_backups.yml, apps_and_tunnel.yml, custom_http_endpoint_latency.yml]
```

**4. Record the recipe.** Save this recipe as
`custom_recipes/http-endpoint-latency.md`, with `source_url`,
`source_commit`, and `applied_on` at the top. Then add this entry to
`custom_extensions:` in `monkeymaxxing_stack_checklist.yml` (Stack) or
`monkeymaxxing_solo_checklist.yml` (Solo), with the result of the
verification check below:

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
applying commit, and write `solo01` instead of `util01` on Solo.

**5. Validate and apply.** Run `mmx validate every_server` on the Stack, or
`mmx validate solo_server` on Solo. Then follow the system's normal change
steps in `AGENTS.md`: commit, publish, preview with `dryrun`, and run
`every_server` (Stack) or `solo_server` (Solo). MMX renders the file into a
candidate directory, has `mmwatchdog validate` check it, and only then
installs it into `/etc/mmwatchdog/check_groups/`.

## Verification check

Run these on `util01` (Stack) or `solo01` (Solo):

```sh
sudo mmwatchdog check-now custom_http_endpoint_latency --count-as-scheduled-run --json
echo $?
sudo mmwatchdog status custom_http_endpoint_latency --json
```

`check-now` must exit with status 0, and each address's check must be `ok`
with the message `HTTP 200 and configured content match`. The message names
the status code that arrived, so an address with `[301]` shows `HTTP 301`.
Each check's `duration_ns` is how long its request took, in nanoseconds:
`184000000` means 0.18 seconds. The `duration_ns` of a healthy address should
be well below `response_time_limit`. If it is close to the limit, raise the
limit or make the page faster before the warning fires. `status` must show
every check of the group healthy.

A slow address fails with a message such as:

```text
Get "https://api.example.com/health": no answer within 2s (time_limit_per_run)
```

A wrong status code fails with `expected HTTP 200, received 503`. A missing
text fails with
`HTTP response body does not contain the text in response_body_contains`.

To see the warning work, on a test system only: set `response_time_limit` to
`1ms`, apply, and run `check-now` again. No request over the internet
finishes in 1 millisecond, so each check fails with
`no answer within 1ms (time_limit_per_run)`. Put the limit back and apply.

## Clean removal

Take these steps in one commit, so the system is the same as before:

1. Remove `custom_http_endpoint_latency.yml` from `mmwatchdog_check_files`,
   and keep the other entries: in the `util_server` group of
   `inventories/servers.yml` (Stack), or in `mmx_project_settings.yml` (Solo).
2. Delete `mmwatchdog_checks/custom_http_endpoint_latency.yml` and
   `custom_recipes/http-endpoint-latency.md`.
3. Remove only the `http_endpoint_latency:` key from `custom:` in
   `mmx_project_settings.yml`. Leave every other custom setting in place.
   Leave `custom: {}` only when no other custom settings remain.
4. Remove the `http-endpoint-latency` entry from `custom_extensions:` in the
   checklist file.
5. Run `mmx validate`, then apply the commit with `every_server` (Stack) or
   `solo_server` (Solo).

The run deletes `custom_http_endpoint_latency.yml` from both the candidate
directory and the live `/etc/mmwatchdog/check_groups/`, because the file is no
longer in `mmwatchdog_check_files`. MMWatchdog then stops the checks. The
recipe kept no data, opened no port, and added no secret, so nothing else
needs undoing.
