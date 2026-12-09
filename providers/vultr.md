---
id: vultr
title: Vultr Cloud Compute
category: providers
applies_to: [multi-server]
summary: Runs the Stack on Vultr Cloud Compute instances.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: script-tests
---

# Vultr Cloud Compute

Vultr calls a server an **instance** and a server size a **plan**. Follow the shared [script contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#write-the-teams-provider-scripts), [enrollment contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#enroll-a-server-before-the-first-mmx-run), and [initial setup](https://github.com/monkeymaxxing/monkeymaxxing-stack/tree/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup) - specifically [chapter 4 (set up your accounts and lock your key server)](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/04_set_up_your_accounts_and_lock_your_key_server.md) for accounts and [chapter 6 (create your three production servers: app, database, and tools)](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/06_create_your_three_production_servers.md) for servers.

## The provider's web console

View your servers in Vultr's customer portal at <https://my.vultr.com/> under **Compute**.

## Credentials on the key server

You own the provider token, and your coding agent calls Vultr through the key server's API proxy as described in [Credentials on the key server](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/provider_guides/README.md#credentials-on-the-key-server).

Set `key_server_provider_api_url: https://api.vultr.com/v2/` in `mmx_project_settings.yml` (keep the trailing slash). Enter the key on your laptop using the laptop key command below, then move the key to the key server right after bootstrap. To rotate the key later, run `ssh -t key01 set-up-outside-services personal-token server-provider --server-listing-path instances`. Server listings hit `http://127.0.0.1:8081/instances`.

### The laptop key command

Values for [The laptop key command](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/provider_guides/README.md#the-laptop-key-command):

- **Script:** `~/example-setup/enter-the-vultr-key`
- **Values:** one value - the account's **API key**
- **Shape:** 36 uppercase letters and digits
- **Read-only check:** `GET https://api.vultr.com/v2/instances?per_page=1` with `Authorization: Bearer KEY` (HTTP 200 confirms the key)
- **Key file line:** the key itself

If Vultr's IP access list is enabled for the key, it must include your laptop's IP during bootstrap and the key server's IP afterward (see [Vultr's address list for API keys](#vultrs-address-list-for-api-keys)). An `Unauthorized IP address` error points to that list.

The five provider scripts talk to Vultr with `curl` and `jq` using the helper function below - going through the API proxy on the key server and using `util01`'s own key on `util01` - so neither machine needs `vultr-cli`. `vultr-cli`'s underlying library retries requests automatically with no way to turn retries off, which can create duplicate servers if a create response is dropped; `curl` sends each request once.

### The person's API key

Your personal API key is the account-level key under **Account -> API**. Because it has full account permissions, keep it in your protected key server files only.

### util01's API key

`util01` needs its own API key - attached to an [API-only service user](https://docs.vultr.com/platform/iam/service-user/how-to-create-a-service-user), not a personal account - to create and delete `restore01` during weekly restore drills, run the daily leftover-server check, and let the triage agent power off, replace, and delete a failed server. Create the service user `example-systems-util01` with an IAM policy granting only these [IAM actions](https://docs.vultr.com/platform/iam/policies/iam-policy-actions-map/compute-actions) on resources `*`:

| IAM action | Why `util01` needs it, and which script's call |
| --- | --- |
| `compute.instance.Create` | Create a server: `create_a_server_at_the_provider`, `POST /v2/instances` |
| `compute.instance.List` | List servers: every script except the price script, `GET /v2/instances` |
| `compute.instance.Read` | Poll a server while it boots: `create_a_server_at_the_provider`, `GET /v2/instances/ID` |
| `compute.instance.Update` | Power off a server for triage replacements: `power_off_a_server_at_the_provider`, `POST /v2/instances/ID/halt` |
| `compute.instance.Delete` | Delete a server: `destroy_a_server_at_the_provider`, `DELETE /v2/instances/ID` |
| `compute.sshkey.List` | Look up the named SSH key during create: `create_a_server_at_the_provider`, `GET /v2/ssh-keys` |
| `compute.sshkey.Read` | Read the SSH keys returned by that listing: `create_a_server_at_the_provider`, `GET /v2/ssh-keys` |

Vultr's action map (checked 2026-11-12) has no separate action for halt, start, or reboot; live testing confirmed `compute.instance.Update` covers `/halt`, and key lookup during create requires both `compute.sshkey.List` and `compute.sshkey.Read`. The price and OS endpoints are public and need no API key or IAM action. Resources stay `*` because future instance IDs aren't known ahead of time - since that lets the key delete any instance in the account, keep unrelated systems in a separate Vultr account. `set-up-outside-services secrets` prompts for the service user's key at a hidden prompt and stores it in the vault as `util01_provider_api_token`, which the scripts read via `SERVER_PROVIDER_API_TOKEN`. `util01` needs nothing beyond Debian's `curl`, `coreutils`, and the Stack's `jq`.

Older policies built only for restore drills lack `compute.instance.Update` (blocking `replace_failed_servers` from powering off a failed server) and may also lack `compute.sshkey.Read`. Add both actions to the service user's IAM policy in Vultr - the API key itself doesn't change, so the vault needs no update. If the key leaks, create a new key for the service user, run `set-up-outside-services secrets --replace util01_provider_api_token`, have your coding agent run `every_server`, and delete the old key.

### Vultr's address list for API keys

In the service user's **API Access -> Access Control List**, add `util01`'s public IPv4 address as `/32` and its IPv6 address as `/128` (if you turn on the access list for `util01`, include both addresses, since a dual-stack server can call over either and a missing family causes intermittent `Unauthorized IP address` errors). Apply the same restriction to your personal key using the key server's public IP, then reopen the saved list and test from each host. Remember to update `util01`'s entry after replacing `util01`, before its scheduled provider jobs run.

A refused IP returns HTTP 401 (`Unauthorized IP address`) without creating anything; note that a key server with multiple outbound IPs will alternate between succeeding and failing if only one IP is listed. Live testing on 2026-11-12 also showed that Vultr returns the exact same HTTP 401 `Unauthorized IP address` error when a service user lacks a required IAM action (such as SSH-key listing or halt), so check both the IAM policy table above and the IP access list whenever you see that error.

## The provider scripts' request function

Place these helpers right after `#!/bin/bash` and `set -euo pipefail` at the top of each script. When `SERVER_PROVIDER_API_TOKEN` is empty (your coding agent on the key server), requests go through the local API proxy; when it's set (`util01`'s jobs and your laptop during initial key server bootstrap), the script sends the bearer token itself. The code runs on both Debian's `bash` and macOS's `bash` 3.2.

```bash
vultr_api_address=https://api.vultr.com/v2/   # key_server_provider_api_url

# vultr_request METHOD PATH [BODY_FILE]
# Sends one request to PATH under the API address, such as "instances",
# prints the answer's body, and fails on an answer that is not 2xx,
# without printing the body.
vultr_request() {
  local method=$1 path=$2 body_file=${3:-} answer http_status_code
  local -a body_arguments=()
  [ -z "$body_file" ] || body_arguments=(--header 'Content-Type: application/json' --data-binary "@$body_file")
  answer=$(mktemp)
  if [ -z "${SERVER_PROVIDER_API_TOKEN:-}" ]; then
    http_status_code=$(curl --silent --show-error --connect-timeout 10 --max-time 120 \
      --request "$method" ${body_arguments[@]+"${body_arguments[@]}"} --output "$answer" --write-out '%{http_code}' \
      "http://127.0.0.1:8081/$path") || true
  else
    # The key goes through standard input, never the command line, which
    # other accounts on the server can read.
    http_status_code=$(printf 'Authorization: Bearer %s\n' "$SERVER_PROVIDER_API_TOKEN" |
      curl --silent --show-error --connect-timeout 10 --max-time 120 --header @- \
        --request "$method" ${body_arguments[@]+"${body_arguments[@]}"} --output "$answer" --write-out '%{http_code}' \
        "$vultr_api_address$path") || true
  fi
  case "$http_status_code" in
    2??) cat -- "$answer"; rm -f -- "$answer" ;;
    *) printf 'Vultr answered %s %s with HTTP %s (body withheld)\n' "$method" "${path%%\?*}" "$http_status_code" >&2
       rm -f -- "$answer"; return 1 ;;
  esac
}

# vultr_list PATH KEY
# Prints every page of a listing as one JSON list, such as
# vultr_list instances instances. A failed page fails the whole listing.
vultr_list() {
  local path=$1 key=$2 cursor='' answer pages=''
  while :; do
    answer=$(vultr_request GET "$path?per_page=500${cursor:+&cursor=$cursor}") || return 1
    # Each page is one line; jq joins the lines at the end. A growing list is
    # never a command-line argument: it can pass the 131,072 bytes Linux
    # allows for one.
    pages+=$(jq -c --arg key "$key" '.[$key]' <<< "$answer")$'\n'
    cursor=$(jq -r '.meta.links.next // empty | @uri' <<< "$answer")
    [ -n "$cursor" ] || break
  done
  printf '%s' "$pages" | jq -cs 'add'
}
```

Timeouts are 10 seconds to connect and 120 seconds total. `vultr_request` withholds error response bodies and the scripts output only selected fields because Vultr's instance payload includes `default_password`. Never pass the API key or first-boot user data on the command line.

## The five provider scripts

Build each script in `server_management_scripts/` under its contract filename by starting with `#!/bin/bash`, `set -euo pipefail`, and the helpers above, then appending the script body below.

`read_the_monthly_price_at_the_provider`:

```bash
server_type='' location=''
while [ $# -gt 0 ]; do
  case "$1" in
    --server-type) server_type=$2 ;; --location) location=$2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift 2
done
[ -n "$server_type" ] && [ -n "$location" ] || { echo "give --server-type and --location" >&2; exit 2; }
# Vultr's plan listing needs no key, so it is read without one: util01's
# key then needs no right for it, and its address list does not apply.
# Each page's plans are one line of $pages, joined by jq: the whole listing is
# over the 131,072 bytes Linux allows for one command-line argument.
pages='' cursor=''
while :; do
  page=$(curl --silent --show-error --fail --connect-timeout 10 --max-time 120 \
    "${vultr_api_address}plans?type=all&per_page=500${cursor:+&cursor=$cursor}") || { echo "Vultr's plan listing did not answer" >&2; exit 1; }
  pages+=$(jq -c '.plans' <<< "$page")$'\n'
  cursor=$(jq -r '.meta.links.next // empty | @uri' <<< "$page")
  [ -n "$cursor" ] || break
done
plan=$(printf '%s' "$pages" | jq -cs --arg p "$server_type" 'add | [.[] | select(.id == $p)] | if length == 1 then .[0] else empty end')
[ -n "$plan" ] || { echo "Vultr lists no plan $server_type" >&2; exit 1; }
jq -e --arg l "$location" '.locations | index($l)' <<< "$plan" > /dev/null || { echo "plan $server_type is not offered in region $location" >&2; exit 1; }
echo "Vultr's plan price; Vultr's answer does not say whether tax or the public IPv4 address is included" >&2
jq --arg l "$location" '{server_type: .id, location: $l, monthly_price: (.monthly_cost | tostring), currency: "USD"}' <<< "$plan"
```

`list_the_servers_at_the_provider`:

```bash
vultr_list instances instances | jq '{servers: [.[] | {id, name: .label,
    public_ipv4_address: (if .main_ip == "0.0.0.0" then "" else .main_ip end),
    power_state: .power_status}]}'
```

`create_a_server_at_the_provider`:

```bash
server_name='' server_type='' location='' image='' first_boot_data='' wireguard_public_key='' private_ip='' ownership_file=''
ssh_key_names=()
while [ $# -gt 0 ]; do
  case "$1" in
    --server-name) server_name=$2 ;; --server-type) server_type=$2 ;; --location) location=$2 ;;
    --image) image=$2 ;; --ssh-key-name) ssh_key_names+=("$2") ;; --first-boot-data) first_boot_data=$2 ;;
    --wireguard-public-key) wireguard_public_key=$2 ;; --wireguard-private-ip) private_ip=$2 ;;
    --ownership-file) ownership_file=$2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift 2
done
body_file=$(mktemp); chmod 600 "$body_file"
# Clear the first-boot data after reading it, also on failure.
trap ': > "$first_boot_data"; rm -f -- "$body_file"' EXIT
[ "${#ssh_key_names[@]}" -ge 1 ] || { echo "give at least one --ssh-key-name" >&2; exit 2; }
keys=$(vultr_list ssh-keys ssh_keys)
ssh_key_ids='[]'
for key_name in "${ssh_key_names[@]}"; do
  # A name can repeat at Vultr: accept exactly one key by that name.
  key_id=$(jq -r --arg n "$key_name" '[.[] | select(.name == $n) | .id] | if length == 1 then .[0] else empty end' <<< "$keys")
  [ -n "$key_id" ] || { echo "expected exactly one SSH key named $key_name" >&2; exit 1; }
  ssh_key_ids=$(jq -c --arg id "$key_id" '. + [$id]' <<< "$ssh_key_ids")
done
# The image is the operating system's exact name, such as "Debian 13 x64 (trixie)":
# Vultr's numeric OS IDs are not release aliases.
os_id=$(vultr_list os os | jq -r --arg n "$image" '[.[] | select(.name == $n) | .id] | if length == 1 then .[0] else empty end')
[ -n "$os_id" ] || { echo "expected exactly one operating system named $image" >&2; exit 1; }
# Vultr takes the first-boot data base64-encoded, read from the file, never an argument.
base64 < "$first_boot_data" | tr -d '\n' |
  jq -Rs --arg label "$server_name" --arg region "$location" --arg plan "$server_type" --argjson os_id "$os_id" \
    --argjson sshkey_id "$ssh_key_ids" \
    '{label: $label, hostname: $label, region: $region, plan: $plan, os_id: $os_id, sshkey_id: $sshkey_id,
      user_data: ., enable_ipv6: true, backups: "disabled", enable_vpc: false}' > "$body_file"
write_receipt() {  # write_receipt JSON: replaces the ownership file in one step
  [ -z "$ownership_file" ] || { printf '%s\n' "$1" > "$ownership_file.new" && mv -- "$ownership_file.new" "$ownership_file"; }
}
# The IDs before the create tell a lost answer's server apart. Never send the POST again.
ids_before=$(vultr_list instances instances | jq -c '[.[].id]')
if created=$(vultr_request POST instances "$body_file"); then
  server_id=$(jq -r '.instance.id' <<< "$created")
else
  echo "the create's answer failed; looking for a new server named $server_name" >&2
  sleep 30  # time for Vultr to list a create it accepted
  server_id=$(vultr_list instances instances | jq -r --argjson before "$ids_before" --arg n "$server_name" \
    '[.[] | select(.label == $n and (.id as $id | $before | index($id) | not)) | .id] | if length == 1 then .[0] else empty end')
  [ -n "$server_id" ] || { echo "no single new server named $server_name appeared; check the listing before any retry" >&2; exit 1; }
fi
write_receipt "$(jq -n --arg id "$server_id" --arg name "$server_name" '{id: $id, name: $name}')"
for _ in $(seq 1 90); do
  detail=$(vultr_request GET "instances/$server_id" | jq -c '.instance | {status, power_status, main_ip}')
  address=$(jq -r 'select(.main_ip != "0.0.0.0") | .main_ip // empty' <<< "$detail")
  if [ "$(jq -r '"\(.status) \(.power_status)"' <<< "$detail")" = "active running" ] && [ -n "$address" ]; then
    result=$(jq -n --arg id "$server_id" --arg name "$server_name" --arg a "$address" --arg t "$server_type" --arg l "$location" \
      --arg w "$wireguard_public_key" --arg i "$private_ip" \
      '{id: $id, name: $name, public_ipv4_address: $a, server_type: $t, location: $l, wireguard_public_key: $w, private_ip: $i}')
    write_receipt "$result"
    printf '%s\n' "$result"
    exit 0
  fi
  sleep 10
done
echo "server $server_id is not active and running with a public IPv4 address after 15 minutes" >&2
exit 1
```

`destroy_a_server_at_the_provider`:

```bash
server_id='' server_name=''
while [ $# -gt 0 ]; do
  case "$1" in
    --server-id) server_id=$2 ;; --server-name) server_name=$2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift 2
done
listing=$(vultr_list instances instances)
if [ -n "$server_id" ]; then
  # Never fall back from a missing ID to a matching name.
  if ! jq -e --arg i "$server_id" 'any(.[]; .id == $i)' <<< "$listing" > /dev/null; then
    echo "no server with ID $server_id: nothing to destroy" >&2
    jq -n --arg i "$server_id" '{id: $i, deleted: true}'
    exit 0
  fi
elif [ -n "$server_name" ]; then
  server_id=$(jq -r --arg n "$server_name" '[.[] | select(.label == $n) | .id] | if length == 1 then .[0] else empty end' <<< "$listing")
  [ -n "$server_id" ] || { echo "expected exactly one server named $server_name" >&2; exit 1; }
else
  echo "give --server-id or --server-name" >&2; exit 2
fi
vultr_request DELETE "instances/$server_id" > /dev/null
# Deletion accepted is not deletion finished: wait until a whole listing lacks
# the ID. A failed listing stops the script; it never counts as "gone".
for _ in $(seq 1 60); do
  listing=$(vultr_list instances instances)
  if ! jq -e --arg i "$server_id" 'any(.[]; .id == $i)' <<< "$listing" > /dev/null; then
    jq -n --arg i "$server_id" '{id: $i, deleted: true}'
    exit 0
  fi
  sleep 10
done
echo "server $server_id is still listed after 10 minutes" >&2
exit 1
```

`power_off_a_server_at_the_provider`:

```bash
server_id=''
while [ $# -gt 0 ]; do
  case "$1" in
    --server-id) server_id=$2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift 2
done
[ -n "$server_id" ] || { echo "give --server-id" >&2; exit 2; }
power_status_of() {  # the instance's power_status from a whole listing, or nothing when it is not listed
  vultr_list instances instances | jq -r --arg i "$server_id" '[.[] | select(.id == $i) | .power_status][0] // empty'
}
power_status=$(power_status_of)
[ -n "$power_status" ] || { echo "no server with ID $server_id" >&2; exit 1; }
[ "$power_status" = stopped ] || vultr_request POST "instances/$server_id/halt" > /dev/null
# The contract's 5 minutes; a halt took seconds on a real account.
for _ in $(seq 1 30); do
  if [ "$(power_status_of)" = stopped ]; then
    jq -n --arg i "$server_id" '{id: $i, power_state: "stopped"}'
    exit 0
  fi
  sleep 10
done
echo "server $server_id is not stopped after 5 minutes" >&2
exit 1
```

`list_the_servers_at_the_provider` maps Vultr's `label` to `name`, `main_ip` to `public_ipv4_address` (turning `0.0.0.0` into an empty string before an IP is assigned), and `power_status` to `power_state` (`running` and `stopped` already match the contract). Instance IDs are UUIDs. Because Vultr allows duplicate labels, every lifecycle action targets the ID, and `create_a_server_at_the_provider` snapshots existing IDs before sending the `POST`: if the response is lost or refused, it waits 30 seconds, re-lists instances, and accepts a single new ID with that exact label - otherwise it stops without retrying, so a second `POST` can't create a duplicate server. Because Vultr's exact error payload for an out-of-stock plan hasn't been verified, the script doesn't automatically retry capacity errors either. Each instance is created with public networking and IPv6, no VPC (`enable_vpc: false`), no automatic backups, and no firewall group; the script exits once the instance reports `active` and `running` with a public IPv4 address (cloud-init and WireGuard may still be finishing).

In a live test on 2026-11-12 using `util01`'s path (`SERVER_PROVIDER_API_TOKEN` set) and a service user with exactly the seven IAM actions above, the scripts created a Debian 13 `vc2-1c-1gb` instance in `ams` with first-boot data in 46 seconds (root SSH with the named key and first-boot setup became ready about 40 seconds later), listed it as `running` and then `stopped`, powered it off in 3 seconds (and instantaneously when already stopped), and deleted it in 1 second, with a second destroy call for the deleted ID returning success. Before the service user had all seven actions, the same key got HTTP 401 `Unauthorized IP address` on SSH-key listing and halt. The price endpoint returned `monthly_cost: 5` for `vc2-1c-1gb` in USD (the API omits a currency field).

The Stack's automated suite (`tests/vultr_provider_scripts_test.py`) runs these script blocks under each `bash` on the test machine against a fake Vultr API - both through the proxy and with a direct token - covering dropped create responses and multi-page listings.

## Plan, region, and image

For [chapter 6 (create your three production servers: app, database, and tools)](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/06_create_your_three_production_servers.md), the smallest matching regular plan is `vc2-2c-4gb` (2 vCPUs, 4 GB RAM, 80 GB disk) for `app001`, `db01`, `util01`, and `staging01`; `vc2-4c-8gb` (4 vCPUs, 8 GB RAM, 160 GB disk) is the larger option for heavier apps. Vultr's 1 GB and 2 GB plans sit below the Stack's minimums. Stick to x64 plans because the Stack downloads AMD64 binaries. Amsterdam is `ams`.

**Stock:** `GET https://api.vultr.com/v2/regions/REGION/availability?type=vc2` works without an API key (checked 2026-11-18) and returns `available_plans` currently in stock for that region. Chapter 1 checks it for planning, and chapter 3 rechecks it before the price confirmation screen in [the real price, approved once](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/03_make_your_server_account_and_your_key_server.md#the-real-price-approved-once). Recheck through `http://127.0.0.1:8081/` on the key server right before creating a server, since listed availability isn't a reservation.

**Prices:** `curl -sS 'http://127.0.0.1:8081/plans?type=vc2&per_page=500' | jq '.plans[] | select(.id == "vc2-2c-4gb") | {id, monthly_cost, hourly_cost, disk, locations}'` prints `monthly_cost` and `hourly_cost` in USD (as of 2026-11-12, `5` and `0.007` for `vc2-1c-1gb`; the plan listing is also public). Vultr bills Cloud Compute servers hourly up to 672 hours per month. Because neither the API nor the billing docs state whether tax or the public IPv4 address is included, present these figures as Vultr's plan price and link Vultr's pricing page for tax. Always check the current price before creating a server. Vultr's minimum [billing unit](https://docs.vultr.com/support/platform/billing/how-am-i-billed-for-my-servers) is one hour even for brief tests, and [stopped servers stay billed](https://docs.vultr.com/support/platform/billing/are-stopped-instances-still-billed-on-vultr) until destroyed.

Use Debian 13 x64 (`server_image: Debian 13 x64 (trixie)`, matching `GET http://127.0.0.1:8081/os`), which ships with cloud-init and allows the initial `root` key login. The create script resolves that name to Vultr's numeric `os_id` on every run because numeric OS IDs aren't stable release aliases, then sends the rendered cloud-config base64-encoded as `user_data` (see [cloud-init on Vultr](https://docs.vultr.com/how-to-deploy-a-vultr-server-with-cloudinit-userdata)).

Check [Account -> Billing -> Limits](https://docs.vultr.com/platform/billing/manage-account-limits/) to make sure your account's instance and spending limits leave room for both a server replacement and `restore01` at the same time (limits vary per account).

## First boot

In your copied `server_management_scripts/server_first_boot.cloud-config.yml`, add these lines right before `ufw default deny incoming`:

```sh
ufw --force delete allow 22
ufw --force delete allow 22/tcp
ufw --force delete allow OpenSSH
```

Move `systemctl enable --now wg-quick@wg0` ahead of the two commands that drop the early `INPUT` guards, and verify that neither `ufw-user-input` nor `ufw6-user-input` keeps an inherited public SSH allow rule before dropping those guards (Vultr's Debian image can leave blanket SSH allows in place even with UFW's default-deny policy):

```sh
for rules_command in iptables-save ip6tables-save; do
  if "$rules_command" | grep -E -- '-A ufw6?-user-input' |
    grep -- '--dport 22' | grep -- '-j ACCEPT' | grep -v -- '-i wg0'; then
    echo 'Unrestricted SSH rule remains' >&2
    exit 1
  fi
done
```

Keep the early guards in place until WireGuard is up and both chains block public SSH. Because `util01` renders this same template when creating servers, restore drills and automated replacements inherit the fix too - pass the rendered output straight to `create_a_server_at_the_provider` without editing it.

After boot, connect over WireGuard and verify `timeout 5m cloud-init status --wait --long`, the expected WireGuard public key and address, and `/etc/cloud/cloud-init.disabled` (that marker can make cloud-init report `disabled`, so status alone doesn't prove first boot succeeded). Probe public TCP 22 from outside to confirm it's closed, and inspect first-boot service ordering over WireGuard without printing the private key or cloud-init user data.

Run the first MMX configuration before attempting any reboot or power test; if an earlier reboot leaves private SSH refused, destroy and recreate the instance (the root cause wasn't isolated, and the failure didn't recur once MMX ran).

Vultr's [VPC ranges](https://docs.vultr.com/support/products/network/can-i-specify-a-custom-network-address-range-for-my-vpc-network) are configurable and can overlap `10.20.0.0/16`, so check any existing VPC attachments before keeping the default WireGuard subnet so provider routes don't collide with WireGuard. The [Vultr cloud-init datasource](https://docs.cloud-init.io/en/latest/reference/datasources/vultr.html) reads HTTP from `169.254.169.254`, which stores first-boot secrets - keep cloud-init disabled after enrollment and keep the metadata HTTP block in place. No other metadata-dependent agent appeared on the tested Debian image; recheck failed units after a reboot whenever you change OS images.

## Keys and lifecycle

Your coding agent registers an SSH key from the key server through the proxy using your personal key:

```sh
jq -n --arg name 'util01, the mmhotline user' --arg ssh_key 'ssh-ed25519 AAAA... mmhotline@util01' \
  '{name: $name, ssh_key: $ssh_key}' |
  curl -sS --fail-with-body -X POST -H 'Content-Type: application/json' --data-binary @- \
  http://127.0.0.1:8081/ssh-keys | jq '.ssh_key | {id, name}'
```

Compare the listed `ssh_key` from `GET /ssh-keys` against your key line before referencing it, and give every key a unique name (`create_a_server_at_the_provider` requires an exact single match). Register `util01`'s key before the first restore drill, since `util01`'s IAM policy can list SSH keys but not add new ones.

To run a power test, your coding agent halts and starts the instance from the key server:

```sh
./server_management_scripts/power_off_a_server_at_the_provider --server-id SERVER_ID
curl -sS --fail-with-body -X POST http://127.0.0.1:8081/instances/SERVER_ID/start
./server_management_scripts/list_the_servers_at_the_provider | jq '.servers[] | select(.id == "SERVER_ID")'
```

Wait for `power_state` to reach `stopped` after the halt and `running` after the start. Note that Vultr's [CLI reference](https://docs.vultr.com/reference/vultr-cli/instance/stop) describes `/halt` as a graceful shutdown, so verify abrupt-cut behavior separately before treating stop-and-start as a sudden-power-loss test. Before halting, record the enabled and active states of `ssh.service` and `ssh.socket` over WireGuard and check whether each active SSH unit starts after `cloud-init-network.service`. After booting back up, require a fresh key-verified SSH login over WireGuard, zero failed systemd units, an active `wg0`, and `/etc/cloud/cloud-init.disabled` - `power_status: running` alone isn't enough.

Keep using the shared [replacement](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/replace_a_server.md), [removal](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/remove_a_server.md), and [restore-drill](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/run_the_weekly_database_restore_drill.md) procedures.

## Console and rescue access

Open **Products -> the instance -> View Console** (no separate console activation is needed) and test logging in as `root` with the shared root console password from your password manager. Because the [web console](https://docs.vultr.com/vultr-web-console-faq) works without SSH or WireGuard, you can use it to fix broken networking.

If a server won't boot, select **Settings -> Custom ISO -> SystemRescue x64 -> Attach ISO and Reboot** and follow [Vultr's rescue guide](https://docs.vultr.com/troubleshoot-your-vps-with-bootable-isos) through View Console to repair the disk. The rescue image runs its own firewall and starts SSH, so stop rescue SSH before mounting sensitive data, then detach the ISO and reboot from disk when finished.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
