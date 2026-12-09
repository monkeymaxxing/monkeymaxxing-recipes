---
id: outside-service-reachability
title: Check that outside services answer from your servers
category: watchdog-checks
applies_to: [multi-server, one-server]
summary: Adds MMWatchdog checks that warn when an outside service your app depends on, such as a payment or email provider, stops answering from the servers that run your app.
author: monkeymaxxing
---

# Check that outside services answer from your servers

This recipe adds an MMWatchdog check file with one check per outside service
you configure. Each check runs on your app servers (and jobs servers if you use
them), sending an unauthenticated HTTP request to the service's API or opening
a TCP connection to its port, and warns if that server loses reachability.

## When to use this (and when you don't need it)

Most apps depend on outside services - payment gateways, email providers, file
storage APIs, or maps APIs. If one of your servers loses its path to an outside
service, your app's `/healthz` page still returns 200 and core checks stay
green, so users only discover the break when a checkout fails or a sign-up
email never arrives.

A server can lose reachability to an outside service in several ways:

- DNS lookups on the server fail or return a bad address.
- A network route breaks in your server provider's region.
- The outside service blocks your server's IP address (for example, after a
  burst of failed requests).
- Your server provider blocks an outbound port (many providers block mail ports
  25 and 465 on new accounts, so an SMTP relay on those ports never answers).
- The outside service itself is down.

Add checks for external dependencies whose failure breaks user-visible flows,
and skip services your app only touches occasionally (such as a weekly report
export).

You don't need this recipe if your app calls no outside services or already
alerts your team via an error tracker whenever an outbound call fails. When the
outside provider itself is down, the warning explains why part of your app is
failing, though the fix sits on the provider's side - check their status page
and update your users if needed.

## What it adds and what it costs

This costs $0 and adds no new servers, packages, containers, or roles. It only
adds:

- One file, `mmwatchdog_checks/custom_outside_service_reachability.yml`, with
  one check group (`custom_outside_service_reachability`) and one check per
  listed service (such as `payments_api_is_reachable`).
- One entry, `custom_outside_service_reachability.yml`, appended to
  `mmwatchdog_check_files` - in the `app_servers` group (and `jobs_servers` if
  present) of `inventories/servers.yml` on the multi-server setup, or in
  `mmx_project_settings.yml` on the 1-server setup so the checks run on
  `server01`.
- Settings under `custom.outside_service_reachability:` in
  `mmx_project_settings.yml`.

Each server sends one HTTP request or opens one TCP connection per service
every 2 minutes. Ongoing maintenance is just updating the list when your app
adds or drops a dependency.

## Data, security, and backups

This recipe is stateless and stores no data of its own, so it needs no backup
or restore drill; MMWatchdog stores check readings as usual.

- **Secrets:** none. Checks send no API keys, tokens, or passwords. Most APIs
  answer an unauthenticated request with a predictable status code such as
  `401` or `404`, which is enough to confirm reachability. Never put a key or
  token in a URL - MMWatchdog logs its configuration and the URL sits in plain
  text in the check file.
- **What it sends:** an `http` check sends a single empty `GET` with no
  credentials; a `tcp` check opens a connection and closes it right away
  without sending bytes. No customer data leaves the server.
- **Network:** outbound connections only. No inbound port opens, and both the
  multi-server and 1-server setups already allow outbound traffic, so no
  firewall or WireGuard changes are needed.
- **Where it runs:** directly on the host, outside app containers, exercising
  the same DNS resolution and network route your containers use.
- **TLS verification stays on:** `http` checks against `https://` URLs always
  verify the server certificate against the system trust store, with no option
  to disable verification.
- **Check group name:** `custom_outside_service_reachability` (underscores
  only, matching `^[a-z0-9_]+$`), so the Stack's triage agent can run
  `sudo mmwatchdog check-now custom_outside_service_reachability --count-as-scheduled-run`.
- **Alerts:** every check defaults to `alert_severity: warn`, which doesn't
  wake anyone up. On the Stack, MMHotline gives the triage agent 15 minutes
  first before notifying your team's contact methods. Because each server runs
  the checks independently, an outage triggers one warning per app and jobs
  server. If checkout depends on a single payment provider, you can raise that
  check to `sos`.

## Apply steps

This recipe doesn't touch vault keys, `sudoers`, `ssh/`, core files, or
anything watched by the Stack's key server update (`ssh key01-update`), so
the coding agent doesn't need to stop for approval.

Adapt these values to your system:

- Add one entry under `services` for each outside dependency whose failure
  affects users (find API host names in your app code, settings, or client
  library base URLs).
- For an `http` service, configure its `url` and `expected_http_status_codes`.
  Probe the URL once without a key from any machine to see what status code it
  returns:

  ```sh
  curl -sS -o /dev/null -w '%{http_code}\n' https://api.payments.example.com/v1/
  ```

  If that prints `401`, set `expected_http_status_codes: [401]`. List every
  normal status code the endpoint can return, and never include a `5xx` code
  since `5xx` indicates a server fault.
- For non-HTTP services such as an SMTP relay, configure `tcp_address` as
  `host:port`.

**1. Add the settings** under `custom:` in `mmx_project_settings.yml` (inside
the `# --- Custom extensions ---` lines on both setups). If `custom:`
is still `custom: {}`, replace it with the block below; otherwise add only the
`outside_service_reachability:` key and keep your existing keys:

```yaml
  custom:
    outside_service_reachability:
      services:
        # A payment API that answers 401 to a request without a key.
        - name: payments_api
          url: https://api.payments.example.com/v1/
          expected_http_status_codes: [401]
        # A mail relay that takes mail on port 587.
        - name: mail_relay
          tcp_address: smtp.mail.example.com:587
```

Each service has these fields:

| Field | Meaning |
| --- | --- |
| `name` | Lowercase letters, digits, and underscores only. It starts the check name, such as `payments_api_is_reachable`. Unique in the list. Keep it short: an alert title holds at most 120 characters, and MMWatchdog shortens a longer one. |
| `url` | For an `http` check: the address to ask, starting with `https://`. No user name, password, key, or token in it. Write either `url` or `tcp_address`, not both. |
| `expected_http_status_codes` | Required with `url`. A list of the codes that the address gives when the service works, such as `[401]` or `[200, 404]`. MMWatchdog does not follow redirects, so a redirect code such as `301` is the code that the check compares. |
| `tcp_address` | For a `tcp` check: the service's host name and port, as `host:port`, such as `smtp.mail.example.com:587`. The check passes when the connection opens. |

**2. Create `mmwatchdog_checks/custom_outside_service_reachability.yml`.** MMX
renders this template on each server into
`/etc/mmwatchdog/check_groups/custom_outside_service_reachability.yml`. The
template refuses a wrong name or a service without `url` or `tcp_address`
before anything reaches a server.

```yaml
{{- /*
  MMWatchdog's check group for the outside services in
  custom.outside_service_reachability, from the recipe
  outside-service-reachability (custom_recipes/outside-service-reachability.md).
  This file is an MMX template. It reads the role input custom.
*/ -}}
{{- if not (hasKey .inputs.custom "outside_service_reachability") }}{{ fail "custom.outside_service_reachability is missing from mmx_project_settings.yml. Add it, or remove custom_outside_service_reachability.yml from mmwatchdog_check_files." }}{{ end }}
{{- $settings := .inputs.custom.outside_service_reachability }}
{{- if not $settings.services }}{{ fail "custom.outside_service_reachability.services in mmx_project_settings.yml is empty. List at least one service, or remove custom_outside_service_reachability.yml from mmwatchdog_check_files." }}{{ end }}
# Managed by MMX from mmwatchdog_checks/custom_outside_service_reachability.yml in the systems repository.
# This check file comes from the recipe outside-service-reachability.
# To be woken for a check, set that check's alert_severity to sos.
check_groups:
  # check_every 2m: one request or connection to each service every two
  # minutes, a small load on the provider.
  # time_limit_per_run 10s: a service that gives no answer within 10 seconds
  # also makes the app's own calls fail or hang.
  # alert_after_failing_for 10m: a provider's short blip, or a deploy on the
  # provider's side, ends within minutes and sends nothing.
  # recovered_after_healthy_for 4m: three healthy runs in a row, over
  # 4 minutes, end the warning, and one good answer between failures does not.
  # Reason for warn: the site still serves pages; one part of the app fails.
  custom_outside_service_reachability:
    check_every: 2m
    time_limit_per_run: 10s
    alert_after_failing_for: 10m
    recovered_after_healthy_for: 4m
    checks:
{{- range $service := $settings.services }}
{{- if not (regexMatch `^[a-z0-9_]+$` (toString $service.name)) }}{{ fail (printf "custom.outside_service_reachability.services has the name %q. Use lowercase letters, digits, and underscores only, such as payments_api." (toString $service.name)) }}{{ end }}
{{- /* index gives nothing for an optional field that the service leaves out; $service.field would fail. */}}
{{- $url := index $service "url" }}
{{- $expected_http_status_codes := index $service "expected_http_status_codes" }}
{{- $tcp_address := index $service "tcp_address" }}
{{- if and $url $tcp_address }}{{ fail (printf "custom.outside_service_reachability.services %s has both url and tcp_address. Keep one." $service.name) }}{{ end }}
{{- if not (or $url $tcp_address) }}{{ fail (printf "custom.outside_service_reachability.services %s has neither url nor tcp_address. Add one." $service.name) }}{{ end }}
{{- if and $url (not $expected_http_status_codes) }}{{ fail (printf "custom.outside_service_reachability.services %s has no expected_http_status_codes. Ask the url once without a key and list the code it gives, such as [401]." $service.name) }}{{ end }}
      # What to do: run the check again with check-now, then look at the
      # provider's status page. When only this server fails, check its DNS
      # lookups and whether the provider blocks the server's IP address.
      {{ $service.name }}_is_reachable:
{{- if $url }}
        http:
          url: {{ toString $url | toJson }}
          expected_http_status_codes: {{ $expected_http_status_codes | toJson }}
{{- else }}
        tcp: {{ toString $tcp_address | toJson }}
{{- end }}
        alert_severity: warn
{{- end }}
```

**3. Register the check file.**

On the **Stack**, in `inventories/servers.yml`, add the file at the end of
the `app_servers` group's list. The checks then run on every app server:

```yaml
  app_servers:
    nodes: [app001]
    vars:
      is_app_server: true
      mmwatchdog_check_files: [every_server.yml, app_servers.yml, custom_outside_service_reachability.yml]
```

When the team has jobs servers, add the file to the `jobs_servers` group's
list too, because the app's job containers there call the same services:

```yaml
  jobs_servers:
    nodes: [jobs001]
    vars:
      is_jobs_server: true
      mmwatchdog_check_files: [every_server.yml, jobs_servers.yml, custom_outside_service_reachability.yml]
```

On the **1-server setup**, in `mmx_project_settings.yml`, add the file at the end of
`mmwatchdog_check_files`. The checks then run on `server01`:

```yaml
  mmwatchdog_check_files: [every_server.yml, postgres_and_backups.yml, apps_and_tunnel.yml, custom_outside_service_reachability.yml]
```

**4. Record the recipe.** Save this recipe as
`custom_recipes/outside-service-reachability.md`, with `source_url`,
`source_commit`, and `applied_on` at the top. Then add this entry to
`custom_extensions:` in `monkeymaxxing_stack_checklist.yml`, with the result of
the verification check below:

```yaml
custom_extensions:
  - id: outside-service-reachability
    title: Check that outside services answer from your servers
    recipe: watchdog-checks/outside-service-reachability.md
    source_url: https://github.com/monkeymaxxing/monkeymaxxing-recipes/blob/<SHA>/watchdog-checks/outside-service-reachability.md
    source_commit: "<SHA>"
    applied_on: "2026-11-25"
    state: done
    verification: "mmwatchdog check-now custom_outside_service_reachability exited 0 on app001: payments_api HTTP 401, mail_relay TCP connection accepted"
```

Replace `<SHA>` with the full commit you read, use the UTC date of the
applying commit, and write `server01` instead of `app001` on the 1-server setup.

**5. Validate and apply.** Run `mmx validate every_server` on the multi-server
setup, or `mmx validate one_server` on the 1-server setup. Then follow the
system's normal change steps in `AGENTS.md`: commit, publish, preview with
`dryrun`, and run `every_server` (multi-server setup) or `one_server` (1-server
setup). MMX renders the file into a candidate directory, has
`mmwatchdog validate` check it, and only then installs it into
`/etc/mmwatchdog/check_groups/`.

## Verification check

Run these on each app server and jobs server (multi-server setup), or on
`server01` (1-server setup):

```sh
sudo mmwatchdog check-now custom_outside_service_reachability --count-as-scheduled-run --json
echo $?
sudo mmwatchdog status custom_outside_service_reachability --json
```

`check-now` should exit with status 0 and report `ok` for every service: an
`http` check reports the received code (such as
`HTTP 401 and configured content match`), a `tcp` check reports
`TCP connection accepted`, and `status` shows every check in the group as
healthy.

If a service returns an unexpected status code, the check fails with a message
such as `expected HTTP 401, received 503`. If it doesn't answer within the
timeout, the check fails with:

```text
Get "https://api.payments.example.com/v1/": no answer within 10s (time_limit_per_run)
```

A TCP port that doesn't open fails with
`the connection to smtp.mail.example.com:587 did not open within 10s (time_limit_per_run)`,
or an OS error such as `connect: connection refused`.

To test a failing warning on a non-production system, add a service with
`tcp_address: 203.0.113.10:443` (a documentation-reserved IP that never
answers), apply, and run `check-now` again - the check fails with
`did not open within 10s`. Remove the test entry and re-apply afterward.

## Clean removal

Remove everything in a single commit to return the system to its previous state:

1. Remove `custom_outside_service_reachability.yml` from
   `mmwatchdog_check_files` while keeping the remaining entries - in
   `app_servers` (and `jobs_servers` if added there) inside
   `inventories/servers.yml` on the multi-server setup, or in
   `mmx_project_settings.yml` on the 1-server setup.
2. Delete `mmwatchdog_checks/custom_outside_service_reachability.yml` and
   `custom_recipes/outside-service-reachability.md`.
3. Remove only the `outside_service_reachability:` key from `custom:` in
   `mmx_project_settings.yml`, leaving any other custom settings intact (and
   restoring `custom: {}` only if no other keys remain).
4. Remove the `outside-service-reachability` entry from `custom_extensions:`
   in your checklist file.
5. Run `mmx validate`, then apply the commit with `every_server` (multi-server
   setup) or `one_server` (1-server setup).

Because `custom_outside_service_reachability.yml` is no longer listed in
`mmwatchdog_check_files`, the run removes it from both the candidate directory
and `/etc/mmwatchdog/check_groups/`, and MMWatchdog stops running those checks.
Since the recipe stores no data, opens no ports, and adds no secrets, nothing
else needs cleanup.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
