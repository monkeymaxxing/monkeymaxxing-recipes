---
id: outside-service-reachability
title: Check that outside services answer from your servers
category: watchdog-checks
applies_to: [stack, solo]
summary: Adds MMWatchdog checks that warn when an outside service your app depends on, such as a payment or email provider, stops answering from the servers that run your app.
author: monkeymaxxing
---

# Check that outside services answer from your servers

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack or Solo release and are outside core support.

This recipe adds one MMWatchdog check file with one check for each outside
service you list. Each check runs on the servers that run your app. The check
asks the service's API address without a key, or opens a TCP connection to
the service's port, and warns when the service stops answering from that
server.

## When to use this (and when you don't need it)

Most apps call outside services: a payment provider, an email provider, a
file storage API, or a maps API. When a server cannot reach one of these
services, your health page still answers, so the core's checks stay green.
Users see the fault only at the step that needs the service, such as a
checkout that fails or a sign-up email that never arrives.

A server can lose its path to an outside service for several reasons:

- The server's DNS lookups fail or return a wrong address.
- A route on the provider's network breaks for your server's region.
- The outside service blocks your server's IP address, for example after
  too many failed requests.
- A server provider blocks an outgoing port. Some providers block the mail
  ports 25 and 465 on new accounts, so a mail relay on those ports never
  answers.
- The outside service itself is down.

Use this recipe for the outside services whose failure breaks something your
users notice. Leave out a service that the app only calls now and then, such
as a weekly report export.

You don't need it when your app calls no outside service, or when the app
already reports each failed call to the team, for example through an error
tracker that alerts. When the outside service itself is down, the warning
tells you why a part of your app fails, but the fix is on the provider's
side. Check the provider's status page, then tell your users if needed.

## What it adds and what it costs

It costs $0. It adds no server, no package, no container, and no role.

It adds:

- One file, `mmwatchdog_checks/custom_outside_service_reachability.yml`, with
  one check group, `custom_outside_service_reachability`. Each service you
  list gets one check, such as `payments_api_is_reachable`.
- One entry, `custom_outside_service_reachability.yml`, in
  `mmwatchdog_check_files`. On the Stack, the entry goes in the
  `app_servers` group of `inventories/servers.yml`, and also in the
  `jobs_servers` group when the team has jobs servers. On Solo, the entry
  goes in `mmx_project_settings.yml`, and the checks run on `solo01`.
- Settings under `custom.outside_service_reachability:` in
  `mmx_project_settings.yml`.

Each server sends one request, or opens one connection, to each service
every 2 minutes. The ongoing work is small: edit the list when the app starts
or stops using an outside service.

## Data, security, and backups

The recipe is stateless. It stores no data of its own, so it needs no backup
and no restore proof. MMWatchdog keeps its normal check readings, as it does
for every check.

- **Secrets:** none. The checks send no API key, token, or password. A
  request without a key still proves that the service answers, because most
  APIs answer such a request with a code such as `401` (no key) or `404`.
  The check counts that answer as healthy. Never put a key or a token in a
  URL: MMWatchdog prints the configuration, and the URL is in the check file.
- **What it sends:** an `http` check sends one `GET` request with no body and
  no key. A `tcp` check opens a connection and closes it without sending
  anything. No customer data leaves the server.
- **Network:** outgoing connections only. The recipe opens no port, so it
  adds no firewall rule and no WireGuard connection. Stack and Solo servers
  allow outgoing connections, so no firewall change is needed.
- **Where it runs:** on the server, outside the app's containers. The check
  proves that the server's DNS lookups and network route to the service work.
  The app's containers use the same lookups and route.
- **Certificate verification is never skipped.** An `http` check of an
  `https://` address verifies the service's certificate against the system's
  certificate authorities. The template has no setting that turns
  verification off.
- **Check group name:** `custom_outside_service_reachability`. It uses
  underscores only and matches `^[a-z0-9_]+$`, so on the Stack the triage
  agent can run
  `sudo mmwatchdog check-now custom_outside_service_reachability --count-as-scheduled-run`.
- **Alerts:** every check has `alert_severity: warn`. A warn wakes nobody. On
  the Stack, MMHotline first gives the triage agent 15 minutes to handle the
  warning, then sends it to the team's contact methods. Each server runs its
  own checks, so an outage of a service sends one warning for each app server
  and jobs server. A team whose checkout depends on one payment provider may
  raise that check to `sos`.

## Apply steps

The recipe touches no vault key, `sudoers`, `ssh/`, or file that the Stack's
systems desk update (`ssh desk01-update`) watches, and changes no core file.
The coding agent does not need to stop for any of them.

The coding agent adapts these values to the team's system:

- One entry in `services` for each outside service whose failure users
  notice. Find the API host names in the app's code and in its settings, such
  as the base URL of a provider's client library.
- For an `http` service: the API address and its `expected_http_status_codes`.
  Ask the address once, without a key, from any machine. The status code does
  not depend on where the request comes from:

  ```sh
  curl -sS -o /dev/null -w '%{http_code}\n' https://api.payments.example.com/v1/
  ```

  When the command prints `401`, write `expected_http_status_codes: [401]`.
  List every code that the address gives when the service works. Never list a
  `5xx` code, because a `5xx` code means the service has a fault.
- For a service that does not speak HTTP, such as a mail relay: its host and
  port as `tcp_address`.

**1. Add the settings** under `custom:` in `mmx_project_settings.yml`. On both
the Stack and Solo, `custom:` is inside the `# --- Custom extensions ---`
lines. When `custom:` is still `custom: {}`, replace that line with the block
below. When it already has other keys, add only the
`outside_service_reachability:` key and keep the rest:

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

On **Solo**, in `mmx_project_settings.yml`, add the file at the end of
`mmwatchdog_check_files`. The checks then run on `solo01`:

```yaml
  mmwatchdog_check_files: [every_server.yml, postgres_and_backups.yml, apps_and_tunnel.yml, custom_outside_service_reachability.yml]
```

**4. Record the recipe.** Save this recipe as
`custom_recipes/outside-service-reachability.md`, with `source_url`,
`source_commit`, and `applied_on` at the top. Then add this entry to
`custom_extensions:` in `monkeymaxxing_stack_checklist.yml` (Stack) or
`monkeymaxxing_solo_checklist.yml` (Solo), with the result of the
verification check below:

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
applying commit, and write `solo01` instead of `app001` on Solo.

**5. Validate and apply.** Run `mmx validate every_server` on the Stack, or
`mmx validate solo_server` on Solo. Then follow the system's normal change
steps in `AGENTS.md`: commit, publish, preview with `dryrun`, and run
`every_server` (Stack) or `solo_server` (Solo). MMX renders the file into a
candidate directory, has `mmwatchdog validate` check it, and only then
installs it into `/etc/mmwatchdog/check_groups/`.

## Verification check

Run these on each app server and jobs server (Stack), or on `solo01` (Solo):

```sh
sudo mmwatchdog check-now custom_outside_service_reachability --count-as-scheduled-run --json
echo $?
sudo mmwatchdog status custom_outside_service_reachability --json
```

`check-now` must exit with status 0, and each service's check must be `ok`.
An `http` check reports the code that arrived, such as
`HTTP 401 and configured content match`. A `tcp` check reports
`TCP connection accepted`. `status` must show every check of the group
healthy.

A service that answers with an unexpected code fails with a message such as
`expected HTTP 401, received 503`. A service that gives no answer fails with
a message such as:

```text
Get "https://api.payments.example.com/v1/": no answer within 10s (time_limit_per_run)
```

A port that does not open fails with
`the connection to smtp.mail.example.com:587 did not open within 10s (time_limit_per_run)`,
or with the system's words, such as `connect: connection refused`.

To see the warning work, on a test system only: add a service with
`tcp_address: 203.0.113.10:443`. The address `203.0.113.10` is reserved for
documentation, so no server answers there. Apply, and run `check-now` again.
The new check fails with `did not open within 10s`. Remove the service and
apply.

## Clean removal

Take these steps in one commit, so the system is the same as before:

1. Remove `custom_outside_service_reachability.yml` from
   `mmwatchdog_check_files`, and keep the other entries: in the `app_servers`
   group, and in the `jobs_servers` group if you added it there, of
   `inventories/servers.yml` (Stack), or in `mmx_project_settings.yml` (Solo).
2. Delete `mmwatchdog_checks/custom_outside_service_reachability.yml` and
   `custom_recipes/outside-service-reachability.md`.
3. Remove only the `outside_service_reachability:` key from `custom:` in
   `mmx_project_settings.yml`. Leave every other custom setting in place.
   Leave `custom: {}` only when no other custom settings remain.
4. Remove the `outside-service-reachability` entry from `custom_extensions:`
   in the checklist file.
5. Run `mmx validate`, then apply the commit with `every_server` (Stack) or
   `solo_server` (Solo).

The run deletes `custom_outside_service_reachability.yml` from both the
candidate directory and the live `/etc/mmwatchdog/check_groups/`, because the
file is no longer in `mmwatchdog_check_files`. MMWatchdog then stops the
checks. The recipe kept no data, opened no port, and added no secret, so
nothing else needs undoing.
