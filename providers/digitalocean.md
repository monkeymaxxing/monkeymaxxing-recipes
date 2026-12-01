---
id: digitalocean
title: DigitalOcean
category: providers
applies_to: [stack]
summary: Runs the Stack on DigitalOcean Droplets.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  stack: v0.3.0
vetted_method: script-tests
---

# DigitalOcean

DigitalOcean calls a server a **Droplet** and a server type a **size**. Follow the shared
[script contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#write-the-teams-provider-scripts),
[enrollment contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#enroll-a-server-before-the-first-mmx-run),
and [initial setup](https://github.com/monkeymaxxing/monkeymaxxing-stack/tree/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup) - accounts in
[chapter 4 (set up your accounts and lock your systems desk)](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/04_set_up_your_accounts_and_lock_your_desk.md)
and servers in [chapter 6 (create your three production servers: app, database, and tools)](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/06_create_your_three_production_servers.md).

## The provider's web console

View and manage servers on the Droplets page in DigitalOcean's control panel:
<https://cloud.digitalocean.com/droplets>.

## Credentials on the systems desk

The account owner holds the provider token, and the coding agent calls the DigitalOcean API through the systems desk's local API proxy, as described in
[Credentials on the systems desk](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/provider_guides/README.md#credentials-on-the-systems-desk).

Set `systems_desk_provider_api_url: https://api.digitalocean.com/v2/` in `mmx_project_settings.yml`, including the trailing slash. The account owner enters the token on the laptop with the laptop key command below, and you move the token to the desk right after bootstrap. To rotate the token later, the owner runs `ssh -t desk01 set-up-outside-services personal-token server-provider --server-listing-path droplets`. Listing servers through the proxy uses `http://127.0.0.1:8081/droplets`.

### The laptop key command

Use these values for [The laptop key command](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/provider_guides/README.md#the-laptop-key-command):

- **Script:** `~/example-setup/enter-the-digitalocean-key`.
- **Values:** one value - the **personal access token** from "The person's token" below.
- **Shape:** `dop_v1_` followed by 64 hexadecimal characters.
- **Read-only call:** `GET https://api.digitalocean.com/v2/droplets?per_page=1` with `Authorization: Bearer TOKEN` (HTTP 200 accepts the token).
- **Key file line:** the token.

The five provider scripts call the DigitalOcean API with `curl`, `jq`, and the request helper below - through the proxy on the systems desk and directly with `util01`'s token on `util01` - so neither machine needs DigitalOcean's `doctl` CLI. Using `curl` directly lets the exact same scripts run in both places and avoids automatic retries on create requests (`doctl` retries requests when a response is lost, which can create a duplicate Droplet).

### The person's token

Create this token in DigitalOcean's control panel under **API -> Generate New Token** with **Custom Scopes**, no expiry, and the name `example_systems: alex's systems desk` (replacing `alex` with the operator's desk account name). Grant every scope from `util01`'s table below, plus `ssh_key:create` and `ssh_key:delete` to register and remove keys and `account:read` to check the account's Droplet limit. Without `ssh_key:delete`, a token can't remove a key it registered (DigitalOcean returns HTTP 403). Keep this personal token off `util01`.

### util01's token

`util01` uses its own account-scoped token to create, list, power off, and delete Droplets during the weekly restore drill (`restore01`), the daily leftover-server check, and automated failed-server replacements by the triage agent. Create it the same way under the name `example_systems: util01 creates and deletes servers` with these exact custom scopes:

| Scope | Why `util01` needs it |
| --- | --- |
| `droplet:create` | Create a server |
| `droplet:read` | List servers and read one |
| `droplet:update` | Power a server off (the `power_off` Droplet action) |
| `droplet:delete` | Delete a server |
| `ssh_key:read` | Find the SSH key the create names |
| `regions:read`, `sizes:read`, `image:read`, `snapshot:read`, `actions:read`, `vpc:read` | DigitalOcean requires these alongside `droplet:create`, `droplet:update`, and `droplet:delete`; `sizes:read` also lets `read_the_monthly_price_at_the_provider` read a size's price |

These requirements come from DigitalOcean's [scopes](https://docs.digitalocean.com/reference/api/scopes/) reference, its [`droplet:create`](https://docs.digitalocean.com/reference/api/scopes/droplet/create/), [`droplet:update`](https://docs.digitalocean.com/reference/api/scopes/droplet/update/), and [`droplet:delete`](https://docs.digitalocean.com/reference/api/scopes/droplet/delete/) scope pages, and the [Droplet actions](https://docs.digitalocean.com/reference/api/reference/droplet-actions/) reference (which requires `droplet:update` for `power_off`; checked 2026-11-12). They are the narrowest custom scopes DigitalOcean offers: scopes apply across every Droplet in the team rather than a single project, so keep unrelated systems in a separate DigitalOcean team. `set-up-outside-services secrets` prompts for the token without echoing it and stores it in the vault as `util01_provider_api_token`; the scripts read it from `SERVER_PROVIDER_API_TOKEN`, requiring no other settings or packages beyond Debian's `curl` and the Stack's `jq`.

Tokens created under older Stack versions for the restore drill alone lack `droplet:update`, so `replace_failed_servers` can't power off a failed server with them. To upgrade or rotate the token after a leak, create a new token with the scopes above, run `set-up-outside-services secrets --replace util01_provider_api_token`, have the coding agent run `every_server`, and delete the old token on the **API** page. When a team member leaves, delete their named personal token; `util01`'s token keeps working unaffected.

## The provider scripts' request function

Place `digitalocean_api_address` and both helper functions at the top of each script right after `#!/bin/bash` and `set -euo pipefail`. When `SERVER_PROVIDER_API_TOKEN` is empty (coding agent runs on the systems desk), requests go through the local API proxy; when it is set (`util01` jobs and the owner's terminal during initial desk bootstrap), the function sends the bearer token directly. Both functions work in Debian's `bash` and macOS's `bash` 3.2.

```bash
digitalocean_api_address=https://api.digitalocean.com/v2/   # systems_desk_provider_api_url

# digitalocean_request METHOD PATH [BODY_FILE]
# Sends one request to PATH under the API address, such as "droplets",
# prints the answer's body, and fails on an answer that is not 2xx,
# without printing the body.
digitalocean_request() {
  local method=$1 path=$2 body_file=${3:-} answer http_status_code
  local -a body_arguments=()
  [ -z "$body_file" ] || body_arguments=(--header 'Content-Type: application/json' --data-binary "@$body_file")
  answer=$(mktemp)
  if [ -z "${SERVER_PROVIDER_API_TOKEN:-}" ]; then
    http_status_code=$(curl --silent --show-error --connect-timeout 10 --max-time 120 \
      --request "$method" ${body_arguments[@]+"${body_arguments[@]}"} --output "$answer" --write-out '%{http_code}' \
      "http://127.0.0.1:8081/$path") || true
  else
    # The token goes through standard input, never the command line, which
    # other accounts on the server can read.
    http_status_code=$(printf 'Authorization: Bearer %s\n' "$SERVER_PROVIDER_API_TOKEN" |
      curl --silent --show-error --connect-timeout 10 --max-time 120 --header @- \
        --request "$method" ${body_arguments[@]+"${body_arguments[@]}"} --output "$answer" --write-out '%{http_code}' \
        "$digitalocean_api_address$path") || true
  fi
  case "$http_status_code" in
    2??) cat -- "$answer"; rm -f -- "$answer" ;;
    *) printf 'DigitalOcean answered %s %s with HTTP %s (body withheld)\n' "$method" "${path%%\?*}" "$http_status_code" >&2
       rm -f -- "$answer"; return 1 ;;
  esac
}

# digitalocean_list PATH KEY
# Prints every page of a listing as one JSON list, such as
# digitalocean_list droplets droplets. A failed page fails the whole listing.
digitalocean_list() {
  local path=$1 key=$2 separator='?' page=1 answer pages=''
  case "$path" in *\?*) separator='&' ;; esac
  while :; do
    answer=$(digitalocean_request GET "$path${separator}per_page=200&page=$page") || return 1
    # Each page is one line; jq joins the lines at the end. A growing list is
    # never a command-line argument: it can pass the 131,072 bytes Linux
    # allows for one.
    pages+=$(jq -c --arg key "$key" '.[$key]' <<< "$answer")$'\n'
    jq -e '.links.pages.next' <<< "$answer" > /dev/null || break
    page=$((page + 1))
  done
  printf '%s' "$pages" | jq -cs 'add'
}
```

Requests time out after 10 seconds to connect and 120 seconds total, which is well above normal Droplet creation times. On non-2xx responses, the helper withholds the response body because DigitalOcean error responses can echo back `user_data`. Never pass the API token or first-boot data as command-line arguments.

## The five provider scripts

Place each script under `server_management_scripts/` using the contract's filename, starting with `#!/bin/bash`, `set -euo pipefail`, and the address and helper functions above, followed by its body below.

`list_the_servers_at_the_provider`:

```bash
# DigitalOcean lists Droplets with GPUs only when asked for them, so two listings.
droplets=$(digitalocean_list droplets droplets)
gpu_droplets=$(digitalocean_list 'droplets?type=gpus' droplets)
printf '%s\n%s\n' "$droplets" "$gpu_droplets" | jq -s '{servers: [.[0] + .[1] | unique_by(.id)[] | {
    id: (.id | tostring), name,
    public_ipv4_address: ([.networks.v4[]? | select(.type == "public") | .ip_address][0] // ""),
    power_state: ({"active": "running", "off": "stopped"}[.status] // .status)}]}'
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
[ "${#ssh_key_names[@]}" -ge 1 ] || { echo "give at least one --ssh-key-name: without a key DigitalOcean emails a root password" >&2; exit 2; }
keys=$(digitalocean_list account/keys ssh_keys)
ssh_key_ids='[]'
for key_name in "${ssh_key_names[@]}"; do
  # A name can repeat at DigitalOcean: accept exactly one key by that name.
  key_id=$(jq -r --arg n "$key_name" '[.[] | select(.name == $n) | .id] | if length == 1 then .[0] else empty end' <<< "$keys")
  [ -n "$key_id" ] || { echo "expected exactly one SSH key named $key_name" >&2; exit 1; }
  ssh_key_ids=$(jq -c --argjson id "$key_id" '. + [$id]' <<< "$ssh_key_ids")
done
jq -n --arg name "$server_name" --arg region "$location" --arg size "$server_type" --arg image "$image" \
  --argjson ssh_keys "$ssh_key_ids" --rawfile user_data "$first_boot_data" \
  '{name: $name, region: $region, size: $size, image: $image, ssh_keys: $ssh_keys, user_data: $user_data,
    ipv6: true, monitoring: false, with_droplet_agent: false}' > "$body_file"
write_receipt() {  # write_receipt JSON: replaces the ownership file in one step
  [ -z "$ownership_file" ] || { printf '%s\n' "$1" > "$ownership_file.new" && mv -- "$ownership_file.new" "$ownership_file"; }
}
# The IDs before the create tell a lost answer's server apart. Never send the POST again.
ids_before=$(digitalocean_list droplets droplets | jq -c '[.[].id]')
if created=$(digitalocean_request POST droplets "$body_file"); then
  server_id=$(jq -r '.droplet.id' <<< "$created")
else
  echo "the create's answer failed; looking for a new server named $server_name" >&2
  sleep 30  # time for DigitalOcean to list a create it accepted
  server_id=$(digitalocean_list droplets droplets | jq -r --argjson before "$ids_before" --arg n "$server_name" \
    '[.[] | select(.name == $n and (.id as $id | $before | index($id) | not)) | .id] | if length == 1 then .[0] else empty end')
  [ -n "$server_id" ] || { echo "no single new server named $server_name appeared; check the listing before any retry" >&2; exit 1; }
fi
write_receipt "$(jq -n --arg id "$server_id" --arg name "$server_name" '{id: $id, name: $name}')"
for _ in $(seq 1 90); do
  detail=$(digitalocean_request GET "droplets/$server_id")
  address=$(jq -r '[.droplet.networks.v4[]? | select(.type == "public") | .ip_address][0] // empty' <<< "$detail")
  if [ "$(jq -r .droplet.status <<< "$detail")" = active ] && [ -n "$address" ]; then
    result=$(jq -n --arg id "$server_id" --arg name "$server_name" --arg a "$address" --arg t "$server_type" --arg l "$location" \
      --arg w "$wireguard_public_key" --arg i "$private_ip" \
      '{id: $id, name: $name, public_ipv4_address: $a, server_type: $t, location: $l, wireguard_public_key: $w, private_ip: $i}')
    write_receipt "$result"
    printf '%s\n' "$result"
    exit 0
  fi
  sleep 10
done
echo "server $server_id is not active with a public IPv4 address after 15 minutes" >&2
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
listing=$(digitalocean_list droplets droplets)
if [ -n "$server_id" ]; then
  # Never fall back from a missing ID to a matching name.
  if ! jq -e --arg i "$server_id" 'any(.[]; (.id | tostring) == $i)' <<< "$listing" > /dev/null; then
    echo "no server with ID $server_id: nothing to destroy" >&2
    jq -n --arg i "$server_id" '{id: $i, deleted: true}'
    exit 0
  fi
elif [ -n "$server_name" ]; then
  server_id=$(jq -r --arg n "$server_name" '[.[] | select(.name == $n) | .id | tostring] | if length == 1 then .[0] else empty end' <<< "$listing")
  [ -n "$server_id" ] || { echo "expected exactly one server named $server_name" >&2; exit 1; }
else
  echo "give --server-id or --server-name" >&2; exit 2
fi
digitalocean_request DELETE "droplets/$server_id" > /dev/null
# Deletion accepted is not deletion finished: wait until a whole listing lacks
# the ID. A failed listing stops the script; it never counts as "gone".
for _ in $(seq 1 60); do
  listing=$(digitalocean_list droplets droplets)
  if ! jq -e --arg i "$server_id" 'any(.[]; (.id | tostring) == $i)' <<< "$listing" > /dev/null; then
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
status_of() {  # status_of: the Droplet's status from a whole listing, or nothing when it is not listed
  digitalocean_list droplets droplets | jq -r --arg i "$server_id" '[.[] | select((.id | tostring) == $i) | .status][0] // empty'
}
status=$(status_of)
[ -n "$status" ] || { echo "no server with ID $server_id" >&2; exit 1; }
body_file=$(mktemp); trap 'rm -f -- "$body_file"' EXIT
printf '{"type": "power_off"}\n' > "$body_file"
# power_off cuts the power, as a power cut does.
[ "$status" = off ] || digitalocean_request POST "droplets/$server_id/actions" "$body_file" > /dev/null
# The contract's 5 minutes; a power-off took seconds on a real account.
for _ in $(seq 1 30); do
  if [ "$(status_of)" = off ]; then
    jq -n --arg i "$server_id" '{id: $i, power_state: "stopped"}'
    exit 0
  fi
  sleep 10
done
echo "server $server_id is not stopped after 5 minutes" >&2
exit 1
```

The list script maps Droplet `status` values `active` to `running` and `off` to `stopped`, passing `new` and `archive` through unchanged, and formats DigitalOcean's numeric Droplet IDs as strings. Because DigitalOcean allows duplicate Droplet names, every lifecycle action operates on IDs. Because a create call takes no ownership label, `create_a_server_at_the_provider` snapshots existing Droplet IDs before sending the `POST`: if the response is lost or fails, it waits 30 seconds, re-lists Droplets, and accepts the result only if exactly one new Droplet has the expected name - otherwise it exits without retrying so it can't create a duplicate server. DigitalOcean's exact error payload for regional capacity exhaustion isn't verified, so the script doesn't auto-retry any error. Create sends the rendered first-boot file verbatim as `user_data` (up to 64 KiB) with `ipv6` enabled, and leaves DigitalOcean's monitoring and Droplet Agent disabled because the Stack supplies its own monitoring and uses the Recovery Console below.

On a real DigitalOcean account (2026-11-12), these four scripts - run via `util01`'s path with `SERVER_PROVIDER_API_TOKEN` set - created an `s-1vcpu-512mb-10gb` Droplet in `ams3` with first-boot data in 38 seconds (with root SSH and first-boot data ready 15 seconds later), powered it off in 12 seconds, and deleted it in 12 seconds. A token lacking `droplet:update` received HTTP 403 on power-off. The Stack's script test suite (`tests/digitalocean_provider_scripts_test.py`) runs these blocks under every `bash` on the test host against a fake DigitalOcean API, covering both proxy and direct-token paths, lost create responses, and multi-page listings.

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
size=$(digitalocean_list sizes sizes | jq -c --arg s "$server_type" '[.[] | select(.slug == $s)] | if length == 1 then .[0] else empty end')
[ -n "$size" ] || { echo "DigitalOcean lists no size $server_type" >&2; exit 1; }
jq -e --arg l "$location" '.regions | index($l)' <<< "$size" > /dev/null || { echo "size $server_type is not offered in region $location" >&2; exit 1; }
echo "DigitalOcean's monthly price, without the tax it adds in some countries; it includes the Droplet's public IPv4 address" >&2
jq --arg l "$location" '{server_type: .slug, location: $l, monthly_price: (.price_monthly | tostring), currency: "USD"}' <<< "$size"
```

The price script reads `price_monthly` in US dollars - the same figure shown in the [Prices](#region-size-and-image) note below. DigitalOcean bills hourly up to the monthly cap within a billing month, Basic sizes include their public IPv4 address, and pricing is uniform across regions as long as the region offers the size.

## Region, size, and image

Use the official [`debian-13-x64` image](https://docs.digitalocean.com/products/droplets/details/images/) (`server_image: debian-13-x64`; passing the slug tracks image refreshes). DigitalOcean's Debian 13 image includes `cloud-init` and installs the chosen SSH keys for `root`. Always choose x86-64 sizes because the Stack's server binaries and container images target x86-64, even if your systems desk is ARM.

**Stock:** DigitalOcean has no unauthenticated stock endpoint; checking availability requires the API key. Before creating servers, query `GET sizes?per_page=200` for each size's `available` flag and `regions` list, and `GET regions` for each region's `available` flag (using the laptop key file in chapter 3, or `http://127.0.0.1:8081/` on the systems desk). Chapter 3 checks stock for the desk and every planned server before presenting the single price approval screen, as described in [the real price, approved once](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/03_make_your_server_account_and_your_systems_desk.md#the-real-price-approved-once). Always use full region slugs such as `ams3`. Basic `s-2vcpu-4gb` meets the shared setup minimums for `app001` and other standard roles, and `s-4vcpu-8gb` is the larger price-screen option for heavier apps.

**Prices:** Run `curl -sS 'http://127.0.0.1:8081/sizes?per_page=200' | jq '.sizes[] | select(.slug == "s-2vcpu-4gb") | {slug, price_monthly, price_hourly, disk, regions}'` to inspect `price_monthly` and `price_hourly` in US dollars before any regional tax (hourly billing caps at `price_monthly` per month). Basic sizes (`s-...`) include a public IPv4 address and outbound transfer allowance ([prices](https://www.digitalocean.com/pricing/droplets), verified 2026-11-12: the API returned `4` and `0.00595` for `s-1vcpu-512mb-10gb`, matching the page's $4.00/month and $0.00595/hour). Compare disk sizes alongside [current prices](https://www.digitalocean.com/pricing/droplets) before picking a plan, since plans with equal RAM can have different disks.

Check `GET http://127.0.0.1:8081/account` for `status: "active"` and `droplet_limit`, because new accounts have account-specific caps; leave headroom for a temporary restore-drill server and a replacement server. DigitalOcean [blocks SMTP ports 25, 465, and 587](https://docs.digitalocean.com/products/droplets/details/limits/), so send application email through an email provider's HTTPS API.

## Network

When no VPC exists in a region, DigitalOcean automatically creates a default VPC with your first Droplet (this is DigitalOcean's private network, separate from WireGuard, and needs no `vpc:create` scope). Check any existing [default VPC](https://docs.digitalocean.com/products/networking/vpc/how-to/set-default-vpc/) before your first create, and afterward read the Droplet's `vpc_uuid` and `GET /vpcs/UUID` to inspect its `ip_range`. If that range overlaps `10.20.0.0/16` or your chosen WireGuard subnet, stop before creating more servers and resolve the address plan in [chapter 3 (make your server account and your systems desk)](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/03_make_your_server_account_and_your_systems_desk.md) - an overlapping provider subnet routes private traffic to the wrong interface.

Don't attach a DigitalOcean Cloud Firewall; UFW enforces the Stack's firewall on each server.

Disable DigitalOcean's metadata-dependent services in `roles/every_server/main.yml` before the first reboot while keeping the Stack's HTTP metadata block (including `169.254.169.254`). If you aren't using VPC peering, stop, disable, and mask `vpc-peering.service`, because DigitalOcean's [route-injection service](https://docs.digitalocean.com/products/networking/vpc/how-to/update-peering-routes/) queries metadata and fails once metadata is blocked. If the unit is a regular file under `/etc/systemd/system`, delete the stopped unit file before masking (systemd won't overwrite a regular local unit with a mask symlink). Keep the VPC interface and its routes intact, inspect `droplet-agent.service` and `do-agent.service` if present for metadata dependencies, and reboot to verify both failed systemd units and private network access (first-boot checks miss the peering service's failure).

## Keys, first boot, and lifecycle

Register an SSH key from the systems desk through the proxy using the owner's token:

```sh
jq -n --arg name 'util01, the mmhotline user' --arg public_key 'ssh-ed25519 AAAA... mmhotline@util01' \
  '{name: $name, public_key: $public_key}' |
  curl -sS --fail-with-body -X POST -H 'Content-Type: application/json' --data-binary @- \
  http://127.0.0.1:8081/account/keys | jq '.ssh_key | {id, name, fingerprint}'
```

Compare the listed `public_key` from `GET /account/keys` against your key before using it, and give every key a unique name because `create_a_server_at_the_provider` requires exactly one key per name. Register `util01`'s key before the first restore drill, since `util01`'s token can read keys but can't create them. Always pass at least one SSH key when creating a Droplet - without one, DigitalOcean emails a root password.

To run a power-failure test, cut power and turn the server back on from the desk:

```sh
./server_management_scripts/power_off_a_server_at_the_provider --server-id SERVER_ID
printf '{"type": "power_on"}' | curl -sS --fail-with-body -X POST -H 'Content-Type: application/json' \
  --data-binary @- http://127.0.0.1:8081/droplets/SERVER_ID/actions | jq '.action | {id, status}'
./server_management_scripts/list_the_servers_at_the_provider | jq '.servers[] | select(.id == "SERVER_ID")'
```

Wait for `power_state` to reach `stopped` after powering off and `running` after powering back on. DigitalOcean's [Droplet actions](https://docs.digitalocean.com/reference/api/reference/droplet-actions/) reference describes `power_off` as a hard power cut ("similar to cutting the power on a server"), so this simulates sudden power loss. Both tokens can run these actions, and remember that a stopped Droplet still incurs charges until it is destroyed.

Follow the shared [replacement](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/replace_a_server.md), [removal](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/remove_a_server.md), and [restore-drill](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/run_the_weekly_database_restore_drill.md) procedures for the remaining lifecycle steps.

## Console and rescue access

DigitalOcean's Recovery Console works out of the box with no extra activation: open the Droplet's **Settings -> Recovery console -> Launch Console** and log in with the shared root console password from your password manager. Unlike the standard Droplet Console (which connects over SSH and can't verify independent recovery), the [Recovery Console](https://docs.digitalocean.com/products/droplets/how-to/recovery/recovery-console/) works without SSH or WireGuard.

If a server won't boot, power it off, select **Settings -> Recovery mode -> Boot from Recovery ISO**, power it back on, and open the Recovery Console to repair the installed disk. Note that the [Recovery ISO](https://docs.digitalocean.com/products/droplets/how-to/recovery/recovery-iso/) turns on networking and SSH automatically outside your disk's UFW rules, so disable rescue SSH from the console before touching backup data. Once finished, switch back to **Boot from Hard Drive** and confirm private access, original host keys, and that public SSH is closed.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack or Solo release and are outside core support.
