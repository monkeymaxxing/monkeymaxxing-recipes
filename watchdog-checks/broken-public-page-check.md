---
id: broken-public-page-check
title: Catch public pages that return HTTP 200 but look broken
category: watchdog-checks
applies_to: [multi-server, one-server]
summary: Adds a separate Cloudflare Worker (using Cloudflare's free Workers AI clef-flash decision model) and an MMWatchdog warning check that catches public pages returning HTTP 200 with a crash screen, wrong site, or unexpected login wall.
author: monkeymaxxing
---

# Catch public pages that return HTTP 200 but look broken

This recipe adds an optional check that spots a subtle failure ordinary health
checks miss: your site answers `HTTP 200`, so core checks stay green, yet real
visitors see a stack trace, a default web-server welcome page, a broken
template, or an accidental login wall.

It uses a small, standalone Cloudflare Worker in your existing Cloudflare
account (`broken_public_page_worker.js`) bound to Cloudflare Workers AI's
decision model (`@cf/cloudflare/clef-flash`), polled every 15 minutes by an
MMWatchdog `http` check.

## When to use this (and when you don't need it)

Core checks in the multi-server setup (`public_sites` on `util01`) and the
1-server setup (the outside alarm's edge health checks) verify that `/health`
or your homepage returns an expected HTTP status code. They catch downtime and
`5xx` errors, and they stay fast and deterministic.

They do not notice when a public page returns `HTTP 200` while showing the
wrong content:

- A framework exception page, PHP fatal error, or broken template rendered with
  status `200`.
- A wrong virtual host or hosting placeholder page after a proxy or DNS
  mistake.
- A Cloudflare Access login wall accidentally placed in front of a page meant
  for anonymous visitors.

Use this recipe when you run a **public, server-rendered HTML site** (such as a
marketing homepage, docs site, blog, or storefront) and want an extra calm
warning if visitors see an obviously broken page.

**You don't need this recipe if:**

- **One stable phrase on the page is enough.** If checking that the page body
  contains your brand name or headline already catches the break, use
  MMWatchdog's built-in `http` check with `response_body_contains` instead. It
  is simpler, faster, and needs no Worker or AI model.
- **Your app is a client-rendered SPA, an API, or behind a login.** A single-page
  app whose raw HTML is only `<div id="root"></div>` gives the classifier
  almost no visible text, so it stays silent (`uncertain`). This recipe does
  not run a headless browser.

## What it adds and what it costs

This costs **$0/month** on Cloudflare's Workers Free plan (every Cloudflare
account includes 10,000 free Workers AI Neurons/day, resetting at 00:00 UTC).
One page checked every 15 minutes with up to 4,000 visible characters uses roughly
600–700 Neurons/day (about 6–7% of the free daily allowance per site).

It adds no new servers, packages, containers, or third-party accounts. It adds:

- **One standalone Cloudflare Worker** in your Cloudflare account, uploaded
  from [broken_public_page_worker.js](broken-public-page-check/broken_public_page_worker.js)
  with a native Workers AI (`AI`) binding, a `PAGES_JSON` allowlist of your
  public URLs and one-sentence descriptions, and a `CHECK_TOKEN` secret. No
  Durable Object and no `npm` packages.
- **One vault secret** (`shop_BROKEN_PUBLIC_PAGE_WORKER_TOKEN` on the
  multi-server setup or `custom_broken_public_page_worker_token` on the
  1-server setup) written to
  `/etc/mmwatchdog/secrets/custom-broken-public-page-token` (mode `0600`).
- **One custom stage** inside `# --- Custom extensions ---` that writes that
  token file before MMWatchdog validates its checks.
- **One MMWatchdog check file**, `mmwatchdog_checks/custom_broken_public_page.yml`,
  with check group `custom_broken_public_page` (`alert_severity: warn`).
- **Settings** under `custom.broken_public_page_check:` in
  `mmx_project_settings.yml`.

Ongoing work is small: update `PAGES_JSON` and `mmx_project_settings.yml` when
you add or remove a checked page, and re-upload the Worker if you update its
script.

## Data, security, and backups

This recipe is stateless and stores no data of its own, so it needs no backup
or restore drill.

- **Completely separate from emergency alarms:** The Worker is its own script.
  It has no access to the 1-server setup's outside-alarm Durable Object or
  MMHotline's MMHotline-down alarm, holds no notification credentials, and can
  never delay, mute, or affect an SOS wake-up.
- **Strictly fail-open:** Healthy pages, sparse SPAs (`cannot_tell`), non-200
  responses (which core checks already catch), network errors, timeouts, and
  Workers AI quota or service errors all return `HTTP 200` from the Worker. The
  Worker returns `HTTP 502` **only** when a target page answers `HTTP 200` and
  `clef-flash` classifies it as `application_error`,
  `wrong_site_or_placeholder`, or `unexpected_access_wall` with calibrated
  thresholds (`probability >= 0.85`, `confidence >= 0.70`, and
  `clear_obstruction >= 0.75`).
- **Two consecutive runs before warning:** MMWatchdog polls every 15 minutes
  with `alert_after_failing_for: 20m`, so two back-to-back broken observations
  must agree before a single `warn` alert fires. `alert_severity: warn` never
  wakes anyone at night.
- **Public data only, zero SSRF:** The Worker fetches only anonymous `https://`
  URLs listed in its own `PAGES_JSON` configuration (never URLs from query
  parameters), sends no cookies or `Authorization` headers, caps HTML reads at
  64 KiB, strips `<script>`, `<style>`, `<noscript>`, `<svg>`, `<head>`, and
  HTML comments, and sends at most 4,000 characters of visible text to
  `@cf/cloudflare/clef-flash`. Never list authenticated pages or URLs that
  contain secrets or customer data.
- **Bearer token blast radius:** `CHECK_TOKEN` only authorizes calling
  `GET /check?page=<id>` on your Worker. It carries no Cloudflare API
  permissions. On the multi-server setup, storing it under an app's
  `secrets_from_vault` means `ssh key01-secrets` generates and keeps it hidden
  from the coding agent; the app's container environment also receives the
  unused variable, whose only power is invoking this read-only public-page
  check.
- **No open ports and no new server credentials:** Outbound HTTPS only from the
  server to your `*.workers.dev` URL. The server holds no Cloudflare API token;
  the Worker uses its built-in `AI` binding.
- **Check group name:** `custom_broken_public_page` (underscores only, matching
  `^[a-z0-9_]+$`), so the Stack's triage agent can run
  `sudo mmwatchdog check-now custom_broken_public_page --count-as-scheduled-run`.

## Apply steps

> [!NOTE]
> **Approval required before applying.** This recipe adds a secret to the
> encrypted vault (`ssh key01-secrets` on the multi-server setup, or
> `mmx secrets` on the 1-server setup) and deploys a new standalone Worker in
> your Cloudflare account. Stop and ask the operator for approval before making
> these changes.

Adapt these values to your system:

- Pick a short `id` (lowercase letters, digits, and underscores only, such as
  `homepage` or `pricing`), the public `https://` `url`, and a plain one-sentence
  `purpose` for each public HTML page you want checked.
- Pick a Worker name in your Cloudflare account, such as
  `example-public-page-check` (never reuse the 1-server setup's outside-alarm
  Worker name or MMHotline's down-alarm Worker name).

**1. Generate a bearer token and save it in the encrypted vault.**

- On the **multi-server setup**, add `BROKEN_PUBLIC_PAGE_WORKER_TOKEN` under your main app's
  `secrets_from_vault` list (for example under `shop` in
  `mmx_project_settings.yml`), add
  `shop_BROKEN_PUBLIC_PAGE_WORKER_TOKEN: "{{ .secrets.shop_BROKEN_PUBLIC_PAGE_WORKER_TOKEN }}"`
  under `app_secrets:` in `playbooks/every_server.yml` and
  `playbooks/deploy.yml`, and run `ssh key01-secrets` so the key server generates a
  random secret (or paste the same token you upload to the Worker below).
- On the **1-server setup**, generate a 32-byte random hex token and store it in your
  vault under `custom_broken_public_page_worker_token` (using
  `mmx secrets set custom_broken_public_page_worker_token` at a hidden prompt,
  never in Git or shell history).

**2. Deploy the standalone Cloudflare Worker with an `AI` binding.**

Upload [broken_public_page_worker.js](broken-public-page-check/broken_public_page_worker.js)
directly through Cloudflare's Workers API using a short-lived Cloudflare API
token with **Account > Workers Scripts: Edit** permission (delete that token
after upload — neither the Worker nor your servers need it at runtime).

Prepare `pages.json` locally with your allowlisted public pages:

```json
[
  {
    "id": "homepage",
    "url": "https://example.com/",
    "purpose": "Public homepage for Example Shop, an online store selling ceramic mugs."
  }
]
```

Upload the Worker module with its native `AI` binding and `PAGES_JSON` binding,
enable its `workers.dev` route, and set its `CHECK_TOKEN` secret to the exact
value stored in your vault (replace `ACCOUNT_ID` and `WORKER_NAME`, and pass
tokens from hidden prompts or mode-`0600` files, never committed to Git):

```sh
# 1) Build upload metadata with the native Workers AI binding and PAGES_JSON.
METADATA=$(jq -n --rawfile pages pages.json '{
  main_module: "broken_public_page_worker.js",
  compatibility_date: "2026-11-01",
  bindings: [
    { type: "ai", name: "AI" },
    { type: "plain_text", name: "PAGES_JSON", text: $pages }
  ],
  keep_bindings: ["secret_text"]
}')

# 2) Upload the Worker script (no npm or wrangler needed).
curl -fsS -X PUT \
  "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}" \
  -H "Authorization: Bearer ${CF_WORKERS_EDIT_TOKEN}" \
  -F "metadata=${METADATA};type=application/json" \
  -F "broken_public_page_worker.js=@broken_public_page_worker.js;type=application/javascript+module"

# 3) Enable the Worker's workers.dev route.
curl -fsS -X POST \
  "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}/subdomain" \
  -H "Authorization: Bearer ${CF_WORKERS_EDIT_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"enabled":true}'

# 4) Set the Worker's CHECK_TOKEN secret to match your vault secret.
jq -n --arg token "${CHECK_TOKEN}" '{name:"CHECK_TOKEN",text:$token,type:"secret_text"}' \
  | curl -fsS -X PUT \
      "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}/secrets" \
      -H "Authorization: Bearer ${CF_WORKERS_EDIT_TOKEN}" \
      -H "Content-Type: application/json" \
      --data-binary @-
```

Note the Worker's URL: `https://<WORKER_NAME>.<SUBDOMAIN>.workers.dev`.

**3. Add the settings** under `custom:` in `mmx_project_settings.yml` (inside
the `# --- Custom extensions ---` lines on both setups). Replace
`custom: {}` if empty, or add only `broken_public_page_check:` alongside your
existing keys:

```yaml
  custom:
    broken_public_page_check:
      worker_base_url: https://example-public-page-check.example-account.workers.dev
      pages:
        - id: homepage
          url: https://example.com/
```

| Field | Meaning |
| --- | --- |
| `worker_base_url` | Your deployed Worker's `https://...workers.dev` base URL, with no trailing slash. |
| `pages[].id` | Matches an `id` in the Worker's `PAGES_JSON`. Lowercase letters, digits, and underscores only. |
| `pages[].url` | Shown in comments so operators know which public page each check covers. |

**4. Add the token-file stage inside `# --- Custom extensions ---`.**

On the **Stack**, inside `# --- Custom extensions (start) ---` / `# --- Custom extensions (end) ---`
in `playbooks/every_server.yml` (this runs right before
`mmwatchdog_joins_the_fleet_hub_after_the_roles` validates `app_servers`'s
check files):

```yaml
  - id: custom_broken_public_page_token
    nodes: app_servers
    tasks:
      - id: ensure_mmwatchdog_secrets_dir
        directory:
          path: /etc/mmwatchdog/secrets
          owner: root
          group: root
          permissions_mode: "0700"
      - id: write_broken_public_page_worker_token
        file:
          path: /etc/mmwatchdog/secrets/custom-broken-public-page-token
          content: "{{ .secrets.shop_BROKEN_PUBLIC_PAGE_WORKER_TOKEN }}\n"
          owner: root
          group: root
          permissions_mode: "0600"
```

On the **1-server setup**, inside `# --- Custom extensions (start) ---` / `# --- Custom extensions (end) ---`
in `playbooks/one_server.yml` (this runs right before
`monitoring_and_outside_alarm` validates the server's check files):

```yaml
  - id: custom_broken_public_page_token
    nodes: one_server
    node_tasks:
      - id: ensure_mmwatchdog_secrets_dir
        directory:
          path: /etc/mmwatchdog/secrets
          owner: root
          group: root
          permissions_mode: "0700"
      - id: write_broken_public_page_worker_token
        file:
          path: /etc/mmwatchdog/secrets/custom-broken-public-page-token
          content: "{{ .secrets.custom_broken_public_page_worker_token }}\n"
          owner: root
          group: root
          permissions_mode: "0600"
```

**5. Create `mmwatchdog_checks/custom_broken_public_page.yml`.** MMX renders
this template into `/etc/mmwatchdog/check_groups/custom_broken_public_page.yml`:

```yaml
{{- /*
  MMWatchdog's check group for the supplemental Cloudflare Clef public-page
  check in custom.broken_public_page_check, from the recipe
  broken-public-page-check (custom_recipes/broken-public-page-check.md).
  This file is an MMX template. It reads the role input custom.
*/ -}}
{{- if not (hasKey .inputs.custom "broken_public_page_check") }}{{ fail "custom.broken_public_page_check is missing from mmx_project_settings.yml. Add it, or remove custom_broken_public_page.yml from mmwatchdog_check_files." }}{{ end }}
{{- $settings := .inputs.custom.broken_public_page_check }}
{{- if not $settings.worker_base_url }}{{ fail "custom.broken_public_page_check.worker_base_url is missing in mmx_project_settings.yml." }}{{ end }}
{{- if not $settings.pages }}{{ fail "custom.broken_public_page_check.pages in mmx_project_settings.yml is empty. List at least one page, or remove custom_broken_public_page.yml from mmwatchdog_check_files." }}{{ end }}
# Managed by MMX from mmwatchdog_checks/custom_broken_public_page.yml in the systems repository.
# This check file comes from the recipe broken-public-page-check.
check_groups:
  # check_every 15m: ~96 checks/day per page (~650 Neurons/day, well inside
  # Cloudflare's 10,000 free Neurons/day allowance).
  # time_limit_per_run 20s: covers the Worker's 8s page fetch + 8s AI limit.
  # alert_after_failing_for 20m: requires two consecutive 15-minute broken
  # classifications before sending a single warn.
  # recovered_after_healthy_for 15m: two consecutive healthy or uncertain runs
  # end the warning.
  # Reason for warn: core HTTP checks own hard outages (SOS); this check is a
  # calm advisory for pages that answer HTTP 200 but look broken.
  custom_broken_public_page:
    check_every: 15m
    time_limit_per_run: 20s
    alert_after_failing_for: 20m
    recovered_after_healthy_for: 15m
    checks:
{{- range $page := $settings.pages }}
{{- if not (regexMatch `^[a-z0-9_]+$` (toString $page.id)) }}{{ fail (printf "custom.broken_public_page_check.pages has id %q. Use lowercase letters, digits, and underscores only." (toString $page.id)) }}{{ end }}
      # Public page: {{ $page.url }}
      # What to do: open the page in a private browser window to see what
      # visitors see. The Worker returns HTTP 502 only when the page answered
      # HTTP 200 but looked like an error, placeholder, or unexpected login wall.
      {{ $page.id }}_public_page_looks_sane:
        http:
          url: {{ printf "%s/check?page=%s" (trimSuffix "/" (toString $settings.worker_base_url)) (toString $page.id) | toJson }}
          bearer_token_file: /etc/mmwatchdog/secrets/custom-broken-public-page-token
          expected_http_status_codes: [200]
        alert_severity: warn
{{- end }}
```

**6. Register the check file.**

On the **Stack**, in `inventories/servers.yml`, add
`custom_broken_public_page.yml` at the end of `app_servers`'s
`mmwatchdog_check_files` (if you run several app servers and want only one
server polling the Worker, run it on a single app server or keep `app_servers`
while you have 1–3 nodes, which still stays well inside the free tier):

```yaml
  app_servers:
    nodes: [app001]
    vars:
      is_app_server: true
      mmwatchdog_check_files: [every_server.yml, app_servers.yml, custom_broken_public_page.yml]
```

On the **1-server setup**, in `mmx_project_settings.yml`, add `custom_broken_public_page.yml`
at the end of `mmwatchdog_check_files`:

```yaml
  mmwatchdog_check_files: [every_server.yml, postgres_and_backups.yml, apps_and_tunnel.yml, custom_broken_public_page.yml]
```

**7. Record the recipe.** Save this recipe as
`custom_recipes/broken-public-page-check.md`, with `source_url`,
`source_commit`, and `applied_on` at the top, and add an entry under
`custom_extensions:` in `monkeymaxxing_stack_checklist.yml`:

```yaml
custom_extensions:
  - id: broken-public-page-check
    title: Catch public pages that return HTTP 200 but look broken
    recipe: watchdog-checks/broken-public-page-check.md
    source_url: https://github.com/monkeymaxxing/monkeymaxxing-recipes/blob/<SHA>/watchdog-checks/broken-public-page-check.md
    source_commit: "<SHA>"
    applied_on: "2026-12-03"
    state: done
    verification: "Worker returned verdict=ok (plausible_page) for https://example.com/ and mmwatchdog check-now custom_broken_public_page exited 0"
```

**8. Validate and apply.** Run `mmx validate every_server` (multi-server setup) or
`mmx validate one_server` (1-server setup), commit, publish, preview with `dryrun`, and
run `every_server` or `one_server`.

## Verification check

First, verify the Worker directly from your server (reading the token from the
root-owned file so it stays out of shell history):

```sh
sudo curl -fsS \
  -H "Authorization: Bearer $(sudo tr -d '\n' < /etc/mmwatchdog/secrets/custom-broken-public-page-token)" \
  "https://example-public-page-check.example-account.workers.dev/check?page=homepage"
echo
```

Expect `HTTP 200` and JSON showing `"verdict":"ok"` and
`"page_state":"plausible_page"` (or `"verdict":"uncertain"` for a sparse page).
Also confirm an unauthenticated request fails with `HTTP 401`:

```sh
curl -sS -o /dev/null -w '%{http_code}\n' \
  "https://example-public-page-check.example-account.workers.dev/check?page=homepage"
```

Then run MMWatchdog's check directly on `app001` (multi-server setup) or `server01` (1-server setup):

```sh
sudo mmwatchdog check-now custom_broken_public_page --count-as-scheduled-run --json
echo $?
sudo mmwatchdog status custom_broken_public_page --json
```

`check-now` must exit `0` and `status` must show every page check healthy. You
can also run the Worker's offline unit tests from this repository with zero
Cloudflare credentials:

```sh
node --test watchdog-checks/broken-public-page-check/broken_public_page_worker_test.mjs
```

## Clean removal

Remove everything cleanly in one commit plus one Cloudflare Worker deletion:

1. Remove `custom_broken_public_page.yml` from `mmwatchdog_check_files` in
   `inventories/servers.yml` (multi-server setup) or `mmx_project_settings.yml` (1-server setup).
2. Delete `mmwatchdog_checks/custom_broken_public_page.yml` and
   `custom_recipes/broken-public-page-check.md`.
3. Remove the `custom_broken_public_page_token` stage from `# --- Custom extensions ---`
   in `playbooks/every_server.yml` (multi-server setup) or `playbooks/one_server.yml` (1-server setup).
4. Remove only `broken_public_page_check:` from `custom:` in
   `mmx_project_settings.yml` (restoring `custom: {}` only if no other keys
   remain), and remove the `broken-public-page-check` entry from
   `custom_extensions:` in your checklist file.
5. Remove the vault secret (`BROKEN_PUBLIC_PAGE_WORKER_TOKEN` from
   `secrets_from_vault` / `app_secrets:` on the multi-server setup, or
   `custom_broken_public_page_worker_token` on the 1-server setup) and delete
   `/etc/mmwatchdog/secrets/custom-broken-public-page-token` on the server.
6. Run `mmx validate` and apply with `every_server` (multi-server setup) or `one_server`
   (1-server setup). MMX removes `custom_broken_public_page.yml` from
   `/etc/mmwatchdog/check_groups/`.
7. Delete the standalone Worker (`example-public-page-check`) in the Cloudflare
   dashboard or with
   `DELETE /client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}`.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
