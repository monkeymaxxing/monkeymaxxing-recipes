---
id: triage-and-deploy-guardrail
title: Add a fast AI guardrail for triage playbooks and pre-deploy diffs
category: services
applies_to: [multi-server, one-server]
summary: Adds a standalone Cloudflare Worker (using @cf/cloudflare/clef, or OpenRouter Jev as an alternative) that plugs into MMHotline's vendor-neutral review_webhook for custom plain-English triage rules and provides an optional 250 ms pre-deploy git-diff screen.
author: monkeymaxxing
---

# Add a fast AI guardrail for triage playbooks and pre-deploy diffs

This recipe adds an optional, strictly fail-closed **decision-model guardrail**
in your existing Cloudflare account. It serves two jobs from one tiny stateless
Worker ([guardrail_worker.js](triage-and-deploy-guardrail/guardrail_worker.js)):

1. **Triage playbook gate (`POST /review-playbook`, Stack with MMHotline):**
   Plugs into MMHotline's vendor-neutral `review_webhook` setting. Every
   playbook that MMHotline's rules would run without a person is screened in
   ~250 ms against five built-in safety checks **plus** any plain-English rules
   you list under `review_webhook.custom_rules` (for example, *"Do not restart
   web containers between 18:00 and 22:00 UTC unless the site is down"*). Any
   refusal, timeout, or error fails closed and asks a person.
2. **Pre-deploy git-diff screen (`POST /screen-diff`, multi-server and 1-server setups):**
   Before updating `deployed_image_tags`, a short laptop helper
   ([screen_deploy_diff.sh](triage-and-deploy-guardrail/screen_deploy_diff.sh))
   screens the full `git diff <old_sha>..<new_sha>` (including lockfiles,
   workflows, and `Containerfile`) in ~250 ms. Clean deploys proceed right
   away; anything fishy (or oversized) exits non-zero so your coding agent
   inspects the diff carefully before deploying.

MMHotline's `review_webhook` is vendor-neutral: if you prefer OpenRouter's
**Jev** (`typesafe/jev-1.14`) or an internal policy service instead of
Cloudflare's **Clef** (`@cf/cloudflare/clef`), the recipe shows how to point
the same hook there too.

## When to use this (and when you don't need it)

Use this recipe when:

- You run the Stack's triage agent and want **custom plain-English guardrails**
  or a second-opinion gate against prompt injection from production logs
  **without** paying for and maintaining a second coding agent (`review_agent`)
  and waiting 1–2 minutes per review.
- You work on a multi-developer app repository (or want extra protection
  against a compromised GitHub account sneaking a backdoor, secret leak, or
  malicious CI edit onto `main`) and want a sub-second fast screen before
  deploys that only pulls in your full coding agent when something looks wrong.

**You don't need this recipe if:**

- You trust your coding agent and MMHotline's deterministic playbook rules
  (`rules_for_running_agent_playbooks` and
  `services_whose_changes_a_person_must_approve`) already give you all the
  control you want.
- You already run a full second coding agent as MMHotline's `review_agent` and
  want multi-step reasoning audits of complex custom shell scripts.
- You are a one-person team deploying a commit you just wrote locally and prefer
  simply reading `git log --stat <old_sha>..<new_sha>`.

## What it adds and what it costs

**Cost:** **$0/month within Cloudflare's shared daily free allowance** (every
Cloudflare account includes **10,000 free Workers AI Neurons/day**, resetting
at 00:00 UTC, shared across all Workers AI usage on the account).

- `@cf/cloudflare/clef` (27B dense model, 65,536-token context) consumes
  roughly **21,818 Neurons per 1 million input tokens** and **$0 for output
  tokens** (about **~450 one-kilotoken reviews/day** across both routes inside
  the free tier; a typical 1–4k-token playbook or small PR diff uses ~22–90
  Neurons).
- **Shared quota and overage:** Both `/review-playbook` and `/screen-diff`
  draw from the same 10,000-Neuron daily pool (along with any other Workers AI
  recipes on your account). Heavy diff screening can consume allowance needed
  by playbook reviews. On Cloudflare's Workers Free plan, exhausting the daily
  allowance causes HTTP 503 errors — which fail closed (MMHotline sends
  playbooks to a person; `screen_deploy_diff.sh` exits 3 and asks you to
  inspect before deploying). On Workers Paid, excess usage bills at
  **$0.011 per 1,000 Neurons**.
- **OpenRouter Jev alternative:** If you use OpenRouter (`typesafe/jev-1.14`)
  instead of Cloudflare, pricing is ~$0.042 per 1 million input tokens ($0
  output) on your OpenRouter balance.

It adds no new servers, containers, or Linux packages. It adds:

- **One standalone Cloudflare Worker** uploaded from
  [guardrail_worker.js](triage-and-deploy-guardrail/guardrail_worker.js) with a
  native Workers AI (`AI`) binding and one `CHECK_TOKEN` secret (no Durable
  Object, no `npm`).
- **On the Stack (optional playbook gate):** a `review_webhook:` block in
  `mmhotline_settings.yml` plus its bearer token in the encrypted vault.
- **On your laptop (optional pre-deploy diff screen, multi-server and 1-server setups):**
  [screen_deploy_diff.sh](triage-and-deploy-guardrail/screen_deploy_diff.sh)
  and a mode-`0600` token file (for example `~/.config/guardrail/token`).

## Data, security, and backups

This recipe is stateless and stores no database or persistent files, so it
needs no backup or restore drill.

- **Strictly fail-closed:**
  - On `/review-playbook`, MMHotline runs a playbook without a person **only**
    if the Worker answers `HTTP 200` with `{"decision":"approve"}`. Refusals
    follow MMHotline's 3-refusal-in-a-row escalation rule; any HTTP 503,
    timeout, redirect, invalid JSON, Workers AI quota error, or payload over
    256 KiB immediately waits for a person (`Get permission, then act`).
  - `review_webhook` can **only tighten** MMHotline's deterministic playbook
    rules, never loosen them. Playbooks that already require a person under
    `rules_for_running_agent_playbooks` or
    `services_whose_changes_a_person_must_approve` never call the webhook.
  - On `/screen-diff`, lockfiles (`package-lock.json`, `go.sum`, etc.) are
    **never excluded**, so a supply-chain edit confined to a lockfile cannot
    hide. If the full diff exceeds 180 KiB (or the Worker fails or hits quota),
    `screen_deploy_diff.sh` exits `3` so you or your coding agent inspect
    before deploying — never silent quiet success.
- **Bearer token safety:** MMHotline requires `https://`, blocks redirects and
  private/loopback IPs at connection time, enforces one end-to-end deadline
  covering headers and body read, and scrubs the bearer token
  (`[credential removed]`) from every webhook reason or diagnostic before
  saving or displaying it. `screen_deploy_diff.sh` passes the bearer token via
  a mode-`0600` temporary curl config file so the token never appears in `ps`.
- **What leaves your servers/laptop:** `/review-playbook` sends the playbook
  text, `mmx explain` task summary (never vault secrets), and the triage
  agent's diagnosis to your own Cloudflare account's Workers AI endpoint (the
  same information MMHotline's `review_agent` sends to OpenAI/Anthropic).
  `/screen-diff` sends commit messages and the git diff of your app repository
  to your own Cloudflare account (or OpenRouter if you select `openrouter`).
- **No open ports and no Cloudflare API token on your servers:** Outbound HTTPS
  only from `util01` (for `/review-playbook`) and your laptop (for
  `/screen-diff`). The Worker calls `@cf/cloudflare/clef` through its built-in
  `AI` binding.
- **No MMWatchdog checks needed:** Because both endpoints fail closed on error
  and are called on demand, there is no polling loop or background daemon to
  monitor.

## Apply steps

> [!NOTE]
> **Approval required before applying.** On the Stack, adding `review_webhook`
> stores a bearer token in the encrypted vault and changes
> `mmhotline_settings.yml` (which `review_agent` cannot be combined with — set
> either `review_agent` or `review_webhook`, not both). Deploying the Worker
> creates a new standalone Worker in your Cloudflare account. Stop and ask the
> operator for approval before applying.

Adapt these values to your system:

- Pick a Worker name in your Cloudflare account, such as
  `example-guardrail` (never reuse the 1-server setup's outside-alarm Worker or MMHotline's
  MMHotline-down alarm Worker).
- Decide which plain-English rules (if any) you want under
  `review_webhook.custom_rules` (up to 20 rules, each at most 500 characters).

**1. Generate a random bearer token.**

Generate one 32-byte random hex token (keep it out of Git and shell history):

```sh
mkdir -p ~/.config/guardrail && chmod 700 ~/.config/guardrail
openssl rand -hex 32 > ~/.config/guardrail/token
chmod 600 ~/.config/guardrail/token
```

**2. Deploy the standalone Cloudflare Worker with an `AI` binding.**

Upload [guardrail_worker.js](triage-and-deploy-guardrail/guardrail_worker.js)
using a short-lived Cloudflare API token with **Account > Workers Scripts:
Edit** permission (delete that token afterward — neither the Worker nor your
servers need it at runtime):

```sh
METADATA='{"main_module":"guardrail_worker.js","compatibility_date":"2026-11-01","bindings":[{"type":"ai","name":"AI"}],"keep_bindings":["secret_text"]}'

# Keep the temporary Cloudflare edit token in a mode-0600 curl config file so
# it never appears in process arguments (delete the file and token afterward).
CF_CURL_CFG=$(mktemp)
chmod 600 "$CF_CURL_CFG"
trap 'rm -f "$CF_CURL_CFG"' EXIT
printf 'header = "Authorization: Bearer %s"\n' "${CF_WORKERS_EDIT_TOKEN}" > "$CF_CURL_CFG"

# 1) Upload the Worker module (no npm or wrangler needed).
curl -fsS -K "$CF_CURL_CFG" -X PUT \
  "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}" \
  -F "metadata=${METADATA};type=application/json" \
  -F "guardrail_worker.js=@guardrail_worker.js;type=application/javascript+module"

# 2) Enable its workers.dev route.
curl -fsS -K "$CF_CURL_CFG" -X POST \
  "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}/subdomain" \
  -H "Content-Type: application/json" \
  -d '{"enabled":true}'

# 3) Upload CHECK_TOKEN as a Worker secret from ~/.config/guardrail/token
#    (using --rawfile so the bearer token never enters argv).
jq -n --rawfile token ~/.config/guardrail/token \
  '{name:"CHECK_TOKEN",text:($token | sub("[\r\n]+$";"")),type:"secret_text"}' \
  | curl -fsS -K "$CF_CURL_CFG" -X PUT \
      "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}/secrets" \
      -H "Content-Type: application/json" \
      --data-binary @-
```

Note the Worker's base URL: `https://<WORKER_NAME>.<SUBDOMAIN>.workers.dev`.

**3. Connect MMHotline's `review_webhook` (multi-server setup only; skip on the 1-server setup).**

Store the same bearer token in your encrypted vault (for example via
`ssh key01-secrets`), remove any `review_agent:` block from
`mmhotline_settings.yml` (the two are mutually exclusive; switching is atomic,
so MMHotline keeps the previous reviewer active until the webhook setup test
passes), and add `review_webhook:` to `mmhotline_settings.yml` (rendered from
your systems repository):

```yaml
review_webhook:
  url: https://example-guardrail.example-account.workers.dev/review-playbook
  bearer_token: "{{ .secrets.custom_review_webhook_bearer_token }}"
  custom_rules:
    - Do not restart web containers between 18:00 and 22:00 UTC unless the site is completely down.
    - Never delete or clear /srv/uploads or /var/cache/search_index.
  timeout_seconds: 15
```

Apply the change through your normal Stack workflow (`mmx validate`, commit,
publish, `dryrun`, run `every_server`). During `sudo mmhotline settings apply`,
MMHotline sends `POST {"kind":"setup_test"}` to the webhook and saves the setup
only if it receives `HTTP 200` with `{"ok":true}`.

**4. Install the pre-deploy diff screen helper on your laptop (multi-server and 1-server setups).**

Copy [screen_deploy_diff.sh](triage-and-deploy-guardrail/screen_deploy_diff.sh)
into your systems repository (for example
`server_management_scripts/custom_screen_deploy_diff.sh`, mode `0755`).
Before updating `deployed_image_tags` during a deploy, run it from your app
repository:

```sh
GUARDRAIL_WORKER_URL="https://example-guardrail.example-account.workers.dev" \
GUARDRAIL_TOKEN_FILE="$HOME/.config/guardrail/token" \
  ~/code/example_systems/server_management_scripts/custom_screen_deploy_diff.sh \
  <CURRENT_DEPLOYED_SHA> <NEW_SHA>
```

- Exit `0`: clean — proceed with deploy.
- Exit `2`: flagged — read the flagged check names and have your coding agent
  inspect `git diff <CURRENT_DEPLOYED_SHA>..<NEW_SHA>` before deploying.
- Exit `3`: oversized (>180 KiB) or unreachable — inspect the diff before
  deploying.

**Using OpenRouter Jev instead of Cloudflare Clef (vendor-neutral alternative):**

- For pre-deploy diff screening, skip the Cloudflare Worker and run:

  ```sh
  GUARDRAIL_PROVIDER="openrouter" \
    ~/code/example_systems/server_management_scripts/custom_screen_deploy_diff.sh \
    <CURRENT_DEPLOYED_SHA> <NEW_SHA>
  ```

  with `OPENROUTER_API_KEY` loaded from your mode-`0600` `~/.config/openrouter/env`.
- For MMHotline's `review_webhook`, point `review_webhook.url` at any HTTPS
  wrapper endpoint you control that accepts MMHotline's JSON contract
  (`setup_test` -> `{"ok":true}`, `playbook_review` -> `{"decision":"approve"|"refuse",...}`)
  and calls `https://openrouter.ai/api/alpha/decisions` (`typesafe/jev-1.14`)
  or your own policy engine.

**5. Record the recipe.** Save this recipe as
`custom_recipes/triage-and-deploy-guardrail.md` with `source_url`,
`source_commit`, and `applied_on` at the top, and add an entry under
`custom_extensions:` in `monkeymaxxing_stack_checklist.yml`:

```yaml
custom_extensions:
  - id: triage-and-deploy-guardrail
    title: Add a fast AI guardrail for triage playbooks and pre-deploy diffs
    recipe: services/triage-and-deploy-guardrail.md
    source_url: https://github.com/monkeymaxxing/monkeymaxxing-recipes/blob/<SHA>/services/triage-and-deploy-guardrail.md
    source_commit: "<SHA>"
    applied_on: "2026-12-04"
    state: done
    verification: "guardrail_worker_test.mjs 7/7 passed; MMHotline settings apply passed review_webhook setup_test; screen_deploy_diff.sh exited 0 on clean app diff"
```

## Verification check

1. **Offline Worker unit tests** (from this repository, no Cloudflare account
   needed):

   ```sh
   node --test services/triage-and-deploy-guardrail/guardrail_worker_test.mjs
   ```

   Expect all 7 tests to pass.

2. **Live Worker auth and setup test** (replace with your Worker URL):

   ```sh
   # Unauthenticated request must return 401.
   curl -sS -o /dev/null -w '%{http_code}\n' -X POST \
     "https://example-guardrail.example-account.workers.dev/review-playbook" \
     -H "Content-Type: application/json" -d '{"kind":"setup_test"}'

   # Authenticated setup_test must return 200 and {"ok":true}.
   printf 'header = "Authorization: Bearer %s"\n' "$(tr -d '\r\n' < ~/.config/guardrail/token)" \
     | curl -fsS -K - -X POST \
         "https://example-guardrail.example-account.workers.dev/review-playbook" \
         -H "Content-Type: application/json" -d '{"kind":"setup_test"}'
   echo
   ```

3. **MMHotline check (Stack):** On `util01`, run:

   ```sh
   sudo mmhotline settings show
   ```

   Confirm `review_agent, review_webhook` shows applied with no failure, and
   confirm `https://ops.example.com/triage-agent` displays the read-only
   **Review webhook** panel with your URL and custom rules (and never the
   bearer token).

4. **Pre-deploy diff screen (multi-server and 1-server setups):** In your app repository, run
   `custom_screen_deploy_diff.sh HEAD~1 HEAD` and verify it exits `0` on a
   normal commit (or `3` if the diff is over 180 KiB).

## Clean removal

1. **Stack only:** Remove the `review_webhook:` section from
   `mmhotline_settings.yml` (or restore `review_agent:` if switching back),
   remove `custom_review_webhook_bearer_token` from your vault, and apply with
   `every_server`. MMHotline removes `review_webhook_setup` from `mmhotline.db`.
2. Delete `server_management_scripts/custom_screen_deploy_diff.sh` and
   `custom_recipes/triage-and-deploy-guardrail.md` from your systems
   repository, and remove the `triage-and-deploy-guardrail` entry from
   `custom_extensions:` in your checklist file.
3. Delete your local token file (`~/.config/guardrail/token` — move to the
   dumpster on the lab Mac).
4. Delete the standalone Worker (`example-guardrail`) in the Cloudflare
   dashboard or via
   `DELETE /client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}`.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
