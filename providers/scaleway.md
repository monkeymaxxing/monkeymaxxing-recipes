---
id: scaleway
title: Scaleway Instances
category: providers
applies_to: [multi-server]
summary: Runs the Stack on Scaleway Instances.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: script-tests
---

# Scaleway Instances

Scaleway calls a server an **Instance**, a server size a **commercial type**,
and a location a **zone**. Follow the shared
[script contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#write-the-teams-provider-scripts),
[enrollment contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#enroll-a-server-before-the-first-mmx-run),
and [initial setup](https://github.com/monkeymaxxing/monkeymaxxing-stack/tree/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup)
(accounts in
[chapter 4 (set up your accounts and lock your key server)](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/04_set_up_your_accounts_and_lock_your_key_server.md),
servers in
[chapter 6 (create your three production servers: app, database, and tools)](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/06_create_your_three_production_servers.md)).

## The provider's web console

You can view the servers in the Scaleway console under Instances at
<https://console.scaleway.com/instance/servers>.

## Credentials on the key server

You own the provider token, while your coding agent reaches Scaleway through
the key server's API proxy as described in
[Credentials on the key server](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/provider_guides/README.md#credentials-on-the-key-server).

Set `key_server_provider_api_url: https://api.scaleway.com/` in
`mmx_project_settings.yml` (keep the trailing slash). Enter the secret key on
your laptop with the laptop key command below, then move the key to the key server
right after bootstrap. To rotate the key later, run
`ssh -t key01 set-up-outside-services personal-token server-provider --server-listing-path instance/v1/zones/fr-par-1/servers --token-header X-Auth-Token`.
Through the proxy, server listings hit
`http://127.0.0.1:8081/instance/v1/zones/fr-par-1/servers`.

### The laptop key command

Values for [The laptop key command](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/provider_guides/README.md#the-laptop-key-command):

- **Script:** `~/example-setup/enter-the-scaleway-key`.
- **Values:** one - the API key's **secret key** from "The person's API key" below (the access key isn't needed).
- **Shape:** a UUID (36 characters: 8-4-4-4-12 hexadecimal digits with hyphens).
- **Read-only call:** `GET https://api.scaleway.com/instance/v1/zones/fr-par-1/servers?per_page=1` with `X-Auth-Token: SECRET_KEY` (HTTP 200 confirms the key).
- **Key file line:** the secret key.

Scaleway authenticates with the secret key in `X-Auth-Token` rather than an
`Authorization: Bearer` header. Passing `--token-header X-Auth-Token` tells the
command to test the key with that header and write the root-owned proxy token
file as one line:

```
proxy_set_header X-Auth-Token "TOKEN";
```

See [Scaleway authentication](https://www.scaleway.com/en/developers/api). All
five provider scripts call Scaleway with `curl` and `jq` via the shared request
function below - through the proxy on the key server and with `util01`'s own secret
key on `util01` - so neither machine needs Scaleway's `scw` CLI (which requires
an access key, Organization ID, and default zone that `util01`'s jobs don't
have, whereas REST calls need only the secret key).

### The person's API key

Create an IAM application named `example-systems-alex` (replacing `alex` with
your key server account name), scoped to this system's Project, with the permission
sets `InstancesFullAccess`, `SSHKeysFullAccess`, and `BlockStorageReadOnly`.
Generate an API key for it and load its secret key into the proxy as above.

### util01's API key

`util01` creates, lists, powers off, and deletes Instances using its own API
key for an organization-owned IAM application named `example-systems-util01`
(separate from any person's account). That key powers the weekly restore drill
(`restore01`), the daily leftover check, and the triage agent's server
replacements. Scope its policy to this system's Project only:

| Permission set | Why `util01` needs it |
| --- | --- |
| `InstancesFullAccess` | Create, list, power off, and delete Instances along with their disks, flexible IPs, and first-boot data |
| `SSHKeysReadOnly` | Read the public SSH key named during server creation |

The price script reads Scaleway's public product catalog without a key, so it
needs no permission set.

Scaleway's
[permission sets](https://www.scaleway.com/en/docs/iam/reference-content/permission-sets/)
(checked 2026-11-12 in `pages/iam/reference-content/permission-sets.mdx` in
Scaleway's `docs-content` repo) define `InstancesFullAccess` as "Full access to
create, read, list, edit and delete Instances" and `SSHKeysReadOnly` as "Read
access to SSH keys". While `InstancesServerStop` and `InstancesServerStart`
exist for power actions alone, nothing narrower than `InstancesFullAccess`
creates and deletes Instances, so it is the smallest set that works (and
already includes power-off). Scoping the policy to one Project is the narrowest
boundary Scaleway offers, so keep other systems in separate Projects.

Run `set-up-outside-services secrets` to paste the secret key at a hidden
prompt and save it in the vault as `util01_provider_api_token`; the scripts
read it from `SERVER_PROVIDER_API_TOKEN`, requiring no extra settings or tools
beyond Debian's `curl` and the Stack's `jq`. Keys created on earlier Stack
versions already had these two permission sets, so nothing widens on upgrade.

To rotate a leaked key, create a new API key for `example-systems-util01`, run
`set-up-outside-services secrets --replace util01_provider_api_token`, have
your coding agent run `every_server`, and delete the old key in
**IAM → API keys**.

## The provider scripts' request function

Place the configuration values and helper functions below at the top of each
script, right after `#!/bin/bash` and `set -euo pipefail`, pasting your Project
ID from the Scaleway console's **Project settings** into `scaleway_project_id`.
When `SERVER_PROVIDER_API_TOKEN` is unset (your coding agent on a key server),
requests go through the local API proxy; when it is set (`util01`'s jobs and
your laptop terminal during initial bootstrap), the function sends
`X-Auth-Token` directly. The function works on both Debian's `bash` and macOS's
`bash` 3.2.

```bash
scaleway_api_address=https://api.scaleway.com/   # key_server_provider_api_url
scaleway_project_id=00000000-0000-4000-8000-000000000000   # the Project's ID
# Every zone that has Scaleway Instances (checked 2026-11-12). The list
# script lists all of them, and the create refuses any other zone.
scaleway_zones='fr-par-1 fr-par-2 fr-par-3 nl-ams-1 nl-ams-2 nl-ams-3 pl-waw-1 pl-waw-2 pl-waw-3 it-mil-1'

# scaleway_request METHOD PATH [BODY_FILE [CONTENT_TYPE]]
# Sends one request to PATH under the API address, such as
# "instance/v1/zones/fr-par-1/servers", prints the answer's body, and fails
# on an answer that is not 2xx, without printing the body.
scaleway_request() {
  local method=$1 path=$2 body_file=${3:-} content_type=${4:-application/json} answer http_status_code
  local -a body_arguments=()
  [ -z "$body_file" ] || body_arguments=(--header "Content-Type: $content_type" --data-binary "@$body_file")
  answer=$(mktemp)
  if [ -z "${SERVER_PROVIDER_API_TOKEN:-}" ]; then
    http_status_code=$(curl --silent --show-error --connect-timeout 10 --max-time 120 \
      --request "$method" ${body_arguments[@]+"${body_arguments[@]}"} --output "$answer" --write-out '%{http_code}' \
      "http://127.0.0.1:8081/$path") || true
  else
    # The secret key goes through standard input, never the command line,
    # which other accounts on the server can read.
    http_status_code=$(printf 'X-Auth-Token: %s\n' "$SERVER_PROVIDER_API_TOKEN" |
      curl --silent --show-error --connect-timeout 10 --max-time 120 --header @- \
        --request "$method" ${body_arguments[@]+"${body_arguments[@]}"} --output "$answer" --write-out '%{http_code}' \
        "$scaleway_api_address$path") || true
  fi
  case "$http_status_code" in
    2??) cat -- "$answer"; rm -f -- "$answer" ;;
    *) printf 'Scaleway answered %s %s with HTTP %s (body withheld)\n' "$method" "${path%%\?*}" "$http_status_code" >&2
       rm -f -- "$answer"; return 1 ;;
  esac
}

# scaleway_list PATH KEY
# Prints every page of a listing, such as
# scaleway_list "instance/v1/zones/fr-par-1/servers?project=$scaleway_project_id" servers,
# as one JSON list, or one object for a listing that answers an object.
# A failed page fails the whole listing.
scaleway_list() {
  local path=$1 key=$2 separator='?' page=1 answer pages=''
  case "$path" in *\?*) separator='&' ;; esac
  while :; do
    answer=$(scaleway_request GET "$path${separator}per_page=100&page=$page") || return 1
    # Each page is one line; jq joins the lines at the end. A growing list is
    # never a command-line argument: it can pass the 131,072 bytes Linux
    # allows for one.
    pages+=$(jq -c --arg key "$key" '.[$key]' <<< "$answer")$'\n'
    [ "$(jq --arg key "$key" '.[$key] | length' <<< "$answer")" -eq 100 ] || break
    page=$((page + 1))
  done
  printf '%s' "$pages" | jq -cs 'if (.[0] | type) == "array" then add else .[0] end'
}

# scaleway_servers: every server of the Project, in every zone, as one JSON list.
scaleway_servers() {
  local zone servers all=''
  for zone in $scaleway_zones; do
    servers=$(scaleway_list "instance/v1/zones/$zone/servers?project=$scaleway_project_id" servers) || return 1
    all+=$servers$'\n'
  done
  printf '%s' "$all" | jq -cs 'add'
}
```

Timeouts are 10 seconds to connect and 120 seconds for a response. Error bodies
are withheld because an API error can echo first-boot data. Never pass the
secret key or first-boot data as command-line arguments.

## The five provider scripts

Assemble each script in `server_management_scripts/` under the contract's file
names: `#!/bin/bash`, `set -euo pipefail`, the shared values and functions
above, and its script body below.

`list_the_servers_at_the_provider`:

```bash
scaleway_servers | jq '{servers: [.[] | {id, name,
    public_ipv4_address: ([.public_ips[]? | select(.family == "inet") | .address][0] // .public_ip.address // ""),
    power_state: ({"running": "running", "stopped": "stopped", "stopped in place": "stopped"}[.state] // .state)}]}'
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
body_file=$(mktemp); user_data_file=$(mktemp); chmod 600 "$body_file" "$user_data_file"
# Clear the first-boot data after reading it, also on failure.
trap ': > "$first_boot_data"; rm -f -- "$body_file" "$user_data_file"' EXIT
[ "${#ssh_key_names[@]}" -ge 1 ] || { echo "give at least one --ssh-key-name" >&2; exit 2; }
case " $scaleway_zones " in *" $location "*) ;; *) echo "$location is not in scaleway_zones" >&2; exit 2 ;; esac
z="instance/v1/zones/$location"
# Scaleway's metadata can hand every key of the Project to cloud-init, so
# the first-boot data turns that off and names the keys for root itself.
if grep -Eq '^(users|allow_public_ssh_keys):' "$first_boot_data"; then
  echo "the first-boot data already sets users or allow_public_ssh_keys" >&2; exit 1
fi
{ cat -- "$first_boot_data"; printf 'allow_public_ssh_keys: false\nusers:\n  - name: root\n    ssh_authorized_keys:\n'; } > "$user_data_file"
for key_name in "${ssh_key_names[@]}"; do
  # A name can repeat at Scaleway: accept exactly one key by that name.
  public_key=$(scaleway_request GET "iam/v1alpha1/ssh-keys?project_id=$scaleway_project_id&page_size=100&name=$(jq -rn --arg n "$key_name" '$n | @uri')" |
    jq -r --arg n "$key_name" '[.ssh_keys[] | select(.name == $n) | .public_key] | if length == 1 then .[0] else empty end')
  [ -n "$public_key" ] || { echo "expected exactly one SSH key named $key_name" >&2; exit 1; }
  jq -rn --arg k "$public_key" '"      - \($k | tojson)"' >> "$user_data_file"
done
# The root disk is the commercial type's whole local disk. Types without a
# local disk need block storage, which these scripts do not create.
disk_bytes=$(scaleway_list "$z/products/servers" servers | jq -r --arg t "$server_type" \
  '.[$t] | select(.per_volume_constraint.l_ssd.max_size > 0) | [.volumes_constraint.max_size, .per_volume_constraint.l_ssd.max_size] | min')
[ -n "$disk_bytes" ] || { echo "$server_type in $location has no local disk; choose a type with one" >&2; exit 1; }
jq -n --arg name "$server_name" --arg commercial_type "$server_type" --arg image "$image" --arg project "$scaleway_project_id" \
  --argjson size "$disk_bytes" \
  '{name: $name, commercial_type: $commercial_type, image: $image, project: $project, dynamic_ip_required: false,
    volumes: {"0": {size: $size, volume_type: "l_ssd"}}}' > "$body_file"
write_receipt() {  # write_receipt JSON: replaces the ownership file in one step
  [ -z "$ownership_file" ] || { printf '%s\n' "$1" > "$ownership_file.new" && mv -- "$ownership_file.new" "$ownership_file"; }
}
# The IDs before the create tell a lost answer's server apart. Never send the POST again.
ids_before=$(scaleway_list "$z/servers?project=$scaleway_project_id" servers | jq -c '[.[].id]')
if created=$(scaleway_request POST "$z/servers" "$body_file"); then
  server_id=$(jq -r '.server.id' <<< "$created")
else
  echo "the create's answer failed; looking for a new server named $server_name" >&2
  sleep 30  # time for Scaleway to list a create it accepted
  server_id=$(scaleway_list "$z/servers?project=$scaleway_project_id" servers | jq -r --argjson before "$ids_before" --arg n "$server_name" \
    '[.[] | select(.name == $n and (.id as $id | $before | index($id) | not)) | .id] | if length == 1 then .[0] else empty end')
  [ -n "$server_id" ] || { echo "no single new server named $server_name appeared; check the listing before any retry" >&2; exit 1; }
fi
write_receipt "$(jq -n --arg id "$server_id" --arg name "$server_name" '{id: $id, name: $name}')"
# Scaleway creates the server stopped: the first-boot data and the address
# go on before the first boot.
scaleway_request PATCH "$z/servers/$server_id/user_data/cloud-init" "$user_data_file" text/plain > /dev/null
# The flexible IPv4 address carries the server's ID as a tag, so the destroy
# finds it even when this answer is lost.
jq -n --arg project "$scaleway_project_id" --arg server "$server_id" \
  '{project: $project, type: "routed_ipv4", server: $server, tags: ["server-\($server)"]}' > "$body_file"
scaleway_request POST "$z/ips" "$body_file" > /dev/null
printf '{"action": "poweron"}\n' > "$body_file"
scaleway_request POST "$z/servers/$server_id/action" "$body_file" > /dev/null
for _ in $(seq 1 90); do
  detail=$(scaleway_request GET "$z/servers/$server_id")
  address=$(jq -r '[.server.public_ips[]? | select(.family == "inet") | .address][0] // empty' <<< "$detail")
  if [ "$(jq -r .server.state <<< "$detail")" = running ] && [ -n "$address" ]; then
    result=$(jq -n --arg id "$server_id" --arg name "$server_name" --arg a "$address" --arg t "$server_type" --arg l "$location" \
      --arg w "$wireguard_public_key" --arg i "$private_ip" \
      '{id: $id, name: $name, public_ipv4_address: $a, server_type: $t, location: $l, wireguard_public_key: $w, private_ip: $i}')
    write_receipt "$result"
    printf '%s\n' "$result"
    exit 0
  fi
  sleep 10
done
echo "server $server_id is not running with a public IPv4 address after 15 minutes" >&2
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
listing=$(scaleway_servers)
# Never fall back from a missing ID to a matching name.
if [ -z "$server_id" ]; then
  [ -n "$server_name" ] || { echo "give --server-id or --server-name" >&2; exit 2; }
  server_id=$(jq -r --arg n "$server_name" '[.[] | select(.name == $n) | .id] | if length == 1 then .[0] else empty end' <<< "$listing")
  [ -n "$server_id" ] || { echo "expected exactly one server named $server_name" >&2; exit 1; }
fi
server=$(jq -c --arg i "$server_id" '[.[] | select(.id == $i)][0] // empty' <<< "$listing")
# The server's flexible IPs, by its tag or its attachment, in every zone:
# an IP whose server is already gone still costs money.
ips='[]'
for zone in $scaleway_zones; do
  ips=$(scaleway_list "instance/v1/zones/$zone/ips?project=$scaleway_project_id" ips | jq -c --argjson all "$ips" --arg i "$server_id" --arg zone "$zone" \
    '$all + [.[] | select((.tags | index("server-\($i)")) or .server.id == $i) | {id, zone: $zone}]')
done
if [ -n "$server" ]; then
  zone=$(jq -r .zone <<< "$server"); z="instance/v1/zones/$zone"
  volumes=$(jq -c '[.volumes[]? | .id]' <<< "$server")
  body_file=$(mktemp); trap 'rm -f -- "$body_file"' EXIT
  case "$(jq -r .state <<< "$server")" in
    running | 'stopped in place')
      # terminate deletes the server with its local disks; Scaleway refuses
      # a plain DELETE of a server stopped in place.
      printf '{"action": "terminate"}\n' > "$body_file"
      scaleway_request POST "$z/servers/$server_id/action" "$body_file" > /dev/null ;;
    stopped)
      scaleway_request DELETE "$z/servers/$server_id" > /dev/null ;;
    *) echo "server $server_id is $(jq -r .state <<< "$server"); run the destroy again once it has stopped or started" >&2; exit 1 ;;
  esac
  # Deletion accepted is not deletion finished: wait until a whole listing
  # lacks the ID. A failed listing stops the script; it never counts as "gone".
  for attempt in $(seq 1 61); do
    [ "$attempt" -le 60 ] || { echo "server $server_id is still listed after 10 minutes" >&2; exit 1; }
    scaleway_list "$z/servers?project=$scaleway_project_id" servers | jq -e --arg i "$server_id" 'any(.[]; .id == $i)' > /dev/null || break
    sleep 10
  done
  # A disk a stopped server's delete leaves behind.
  for volume_id in $(jq -r '.[]' <<< "$volumes"); do
    if scaleway_list "$z/volumes?project=$scaleway_project_id" volumes | jq -e --arg v "$volume_id" 'any(.[]; .id == $v)' > /dev/null; then
      scaleway_request DELETE "$z/volumes/$volume_id" > /dev/null
    fi
  done
else
  echo "no server with ID $server_id: nothing to destroy but its addresses" >&2
fi
for ip in $(jq -r '.[] | "\(.zone)/\(.id)"' <<< "$ips"); do
  # terminate can release the address itself: delete only what is still listed.
  if scaleway_list "instance/v1/zones/${ip%%/*}/ips?project=$scaleway_project_id" ips | jq -e --arg i "${ip#*/}" 'any(.[]; .id == $i)' > /dev/null; then
    scaleway_request DELETE "instance/v1/zones/${ip%%/*}/ips/${ip#*/}" > /dev/null
  fi
done
jq -n --arg i "$server_id" '{id: $i, deleted: true}'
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
zone=$(scaleway_servers | jq -r --arg i "$server_id" '[.[] | select(.id == $i) | .zone][0] // empty')
[ -n "$zone" ] || { echo "no server with ID $server_id" >&2; exit 1; }
state_of() {  # the server's state from a whole listing of its zone
  scaleway_list "instance/v1/zones/$zone/servers?project=$scaleway_project_id" servers | jq -r --arg i "$server_id" '[.[] | select(.id == $i) | .state][0] // empty'
}
body_file=$(mktemp); trap 'rm -f -- "$body_file"' EXIT
printf '{"action": "stop_in_place"}\n' > "$body_file"
case "$(state_of)" in
  stopped | 'stopped in place') ;;
  *) scaleway_request POST "instance/v1/zones/$zone/servers/$server_id/action" "$body_file" > /dev/null ;;
esac
# The contract's 5 minutes.
for _ in $(seq 1 30); do
  case "$(state_of)" in
    stopped | 'stopped in place') jq -n --arg i "$server_id" '{id: $i, power_state: "stopped"}'; exit 0 ;;
  esac
  sleep 10
done
echo "server $server_id is not stopped after 5 minutes" >&2
exit 1
```

`list_the_servers_at_the_provider` maps `running` to `running`, and both
`stopped` and `stopped in place` to `stopped`; `starting`, `stopping`, and
`locked` pass through unchanged. Server IDs are Scaleway UUIDs, and each script
looks up the server's zone from the full listing so callers only need the ID.
Because names can repeat, lifecycle scripts always act on IDs. Before calling
`POST /servers`, `create_a_server_at_the_provider` snapshots existing IDs in
the zone: if the response fails or drops, it waits 30 seconds, re-lists, and
adopts the new server only if there is a single new ID with that exact name -
otherwise it stops rather than re-sending the `POST` and risking a duplicate
instance. Because Scaleway's exact out-of-capacity error hasn't been verified,
the script doesn't auto-retry capacity failures.

`create_a_server_at_the_provider` creates the Instance stopped, uploads
first-boot data under the `cloud-init` key, attaches a new flexible IPv4
address tagged `server-ID`, and only then powers the Instance on. Doing it in
that order ensures first boot sees the cloud-init data and keeps a stable
public IP across stops (a dynamic IP would be lost on stop).
`power_off_a_server_at_the_provider` calls `stop_in_place`, keeping the server
and its local disk allocated as required during server replacement.
`destroy_a_server_at_the_provider` runs `terminate` - which deletes both the
server and its local disks (Scaleway rejects a plain `DELETE` on a server
stopped in place) - and then deletes any flexible IP tagged with or attached to
that ID so a retry after an interrupted delete still cleans up stray addresses.

On 2026-11-12, these four scripts ran on a real Project with
`SERVER_PROVIDER_API_TOKEN` set (the `util01` path): creating a `DEV1-S` in
`nl-ams-1` with first-boot data took 24 seconds (root SSH and the first-boot
marker worked 29 seconds later), `stop_in_place` took 24 seconds, and
destroying the server, disk, and IP took 17 seconds. Re-running destroy after
the server was gone also cleaned up a leftover IP. The same create in
`fr-par-1` returned HTTP 403 `quotas_exceeded`, confirming that quotas are
per-zone. Deleting a fully `stopped` server (stopped from the console rather
than by the script) hasn't been live-tested yet.

The Stack's test suite (`tests/scaleway_provider_scripts_test.py`) runs these
exact code blocks under every `bash` on the test machine against a mock
Scaleway API - testing both proxy and direct-token paths, lost create
responses, and multi-page listings.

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
case " $scaleway_zones " in *" $location "*) ;; *) echo "unknown zone $location" >&2; exit 1 ;; esac
# The public catalog needs no key, so it is read without one: util01's key
# then needs no permission set for it.
price='' page=1
while [ -z "$price" ]; do
  answer=$(curl --silent --show-error --fail --connect-timeout 10 --max-time 120 \
    "${scaleway_api_address}product-catalog/v2alpha1/public-catalog/products?product_types=instance&zone=$location&page_size=100&page=$page") ||
    { echo "Scaleway's product catalog did not answer" >&2; exit 1; }
  price=$(jq -c --arg t "$server_type" '[.products[] | select(.product == $t and (.unit_of_measure | tostring | test("hour")))
      | .price.retail_price] | if length == 1 then .[0] else empty end' <<< "$answer")
  [ -n "$price" ] || [ "$(jq '.products | length' <<< "$answer")" -eq 100 ] || break
  page=$((page + 1))
done
[ -n "$price" ] || { echo "Scaleway's catalog has no hourly price for $server_type in $location" >&2; exit 1; }
hourly=$(jq -r '((.units | tonumber) + (.nanos // 0) / 1000000000) | tostring' <<< "$price")
echo "Scaleway's catalog gives an hourly price only: $hourly an hour times 730 hours, an average month; it does not say whether VAT is included, and the flexible IPv4 address is priced apart and left out" >&2
jq --arg t "$server_type" --arg l "$location" \
  '{server_type: $t, location: $l, monthly_price: (((.units | tonumber) + (.nanos // 0) / 1000000000) * 730 * 100 | round / 100 | tostring),
    currency: .currency_code}' <<< "$price"
```

The price script queries the same public catalog described under
[Commercial type, zone, and image](#commercial-type-zone-and-image) below and
multiplies the hourly rate by 730 hours (an average month), per the
[script contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#write-the-teams-provider-scripts).

## Commercial type, zone, and image

Choose x86_64 commercial types with a local disk, since the create script
places the root volume on local SSD: `DEV1-M` (3 vCPUs, 4 GB RAM, 40 GB) for
`app001` and other standard roles, and `DEV1-L` (4 vCPUs, 8 GB RAM, 80 GB) as
the larger option for a heavier app per
[chapter 6 (create your three production servers: app, database, and tools)](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/06_create_your_three_production_servers.md).
`DEV1-S` (2 GB RAM, 20 GB disk) is too small, and ARM types need different
images, tools, and containers.

**Stock:** `GET https://api.scaleway.com/instance/v1/zones/ZONE/products/servers/availability`
(in `nl-ams-1`, `fr-par-1`, or `pl-waw-1`) is public without an API key
(checked 2026-11-18) and reports each type's `availability` (such as
`available` or `shortage`). Chapter 1 plans against it, chapter 3 re-reads it
before showing the price screen per
[the real price, approved once](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/03_make_your_server_account_and_your_key_server.md#the-real-price-approved-once),
and the key server checks it again through `http://127.0.0.1:8081/` right before
creating servers.

**Prices.** Scaleway's public product catalog returns hourly prices with no
credentials needed:

```sh
# On the laptop:
curl -sS --create-dirs -o ~/example-setup/scaleway-catalog-page-1.json 'https://api.scaleway.com/product-catalog/v2alpha1/public-catalog/products?product_types=instance&zone=fr-par-1&page_size=100&page=1'
jq '.products[] | select(.product == "DEV1-M") | {product, description, price: .price.retail_price, unit_of_measure}' ~/example-setup/scaleway-catalog-page-1.json
```

Check `page=2` too if your type isn't on the first page. `retail_price` is
`units` plus `nanos` billionths of `currency_code` (euros) per
`unit_of_measure` (one hour). Because the catalog gives no monthly figure, show
both the hourly rate and `730 * hourly` as a monthly estimate, label it as
Scaleway's catalog price (the API doesn't say whether VAT is included), and
link to Scaleway's [price page](https://www.scaleway.com/en/pricing/virtual-instances/)
for tax details. Flexible IPv4 addresses are billed separately (in the same
catalog, `Zonal Flexible IPv4` without `product_types` returned 0.005 euros
with `unit_of_measure: ip`, without specifying the billing period). Note that
on 2026-11-12 the catalog priced `DEV1-S` in `fr-par-1` at 0.008976 euros/hour
on page 2, while the Instance API's own `hourly_price` and `monthly_price`
fields in `products/servers` returned `0.0` for every type - never show those
zeroed Instance API fields.

Use Debian 13 by setting `server_image: debian_trixie`. The create script
passes that Marketplace label straight through so Scaleway resolves the zone's
current Debian 13 image, which ships with cloud-init and uses
[root for SSH](https://www.scaleway.com/en/docs/instances/how-to/connect-to-instance/).

Check your
[Organization quotas](https://www.scaleway.com/en/docs/organizations-and-projects/organization/organization-quotas/)
for the target commercial type, total Instances, disks, and IPs, leaving room
for both a replacement server and `restore01` at the same time. Complete
identity and payment validation before requesting quota increases, and remember
that quotas don't reserve stock.

## Network and metadata

Don't attach a Scaleway
[Private Network](https://www.scaleway.com/en/docs/vpc/how-to/create-private-network/) -
its custom ranges and auto-generated `/22` subnets can collide with WireGuard's
`10.20.0.0/16`. Leave the default
[security group](https://www.scaleway.com/en/docs/instances/how-to/use-security-groups/)
permissive so UFW remains the single firewall layer; provider-side filters can
block WireGuard or mask broken guest rules.

Scaleway's
[metadata addresses](https://docs.cloud-init.io/en/latest/reference/datasources/scaleway.html)
are `169.254.42.42` and `fd00:42::42`, not the EC2 addresses blocked in the
default template. In your copied
`server_management_scripts/server_first_boot.cloud-config.yml`, swap
`169.254.169.254` for `169.254.42.42` and `fd00:ec2::254` for `fd00:42::42` in
the metadata deny commands, and list both addresses in every applicable UFW
rule list in `roles/every_server/main.yml` (MMX deletes outgoing rules missing
from its managed list). The create script injects `allow_public_ssh_keys: false`
and root's authorized keys into the cloud-init data itself.

After first boot, set `scw-fetch-ssh-keys.service`,
`scw-generate-ssh-keys.service`, and `scw-signal-booted.service` to stopped,
disabled, and masked in `every_server`, and reset only those units' failed
states - blocking metadata causes them to fail on reboot, and MMX already owns
`authorized_keys` (keep existing host keys). Confirm enrollment by checking
that `/etc/cloud/cloud-init.disabled` exists and reading the server's WireGuard
public key (`cloud-init status` reports `disabled` once the Stack writes that
marker).

## Keys and lifecycle

Your coding agent registers SSH keys from the key server through the proxy using your
personal key:

```sh
jq -n --arg name 'util01, the mmhotline user' --arg public_key 'ssh-ed25519 AAAA... mmhotline@util01' \
  --arg project_id PROJECT_ID '{name: $name, public_key: $public_key, project_id: $project_id}' |
  curl -sS --fail-with-body -X POST -H 'Content-Type: application/json' --data-binary @- \
  http://127.0.0.1:8081/iam/v1alpha1/ssh-keys | jq '{id, name, fingerprint}'
```

Verify the returned `public_key` matches your key line before using the key
name, and give every key a unique name (the create script requires an exact
single match per name).
Register `util01`'s key before the first restore drill, because `util01`'s own
API key can only read keys, not create them.

For a power-cycle test, your coding agent stops and starts the Instance from
the key server:

```sh
./server_management_scripts/power_off_a_server_at_the_provider --server-id SERVER_ID
printf '{"action": "poweron"}' | curl -sS --fail-with-body -X POST -H 'Content-Type: application/json' \
  --data-binary @- http://127.0.0.1:8081/instance/v1/zones/ZONE/servers/SERVER_ID/action
./server_management_scripts/list_the_servers_at_the_provider | jq '.servers[] | select(.id == "SERVER_ID")'
```

Wait for `power_state` to show `stopped`, then `running`. Because it isn't
verified whether `stop_in_place` cuts power abruptly or shuts down the OS
cleanly, leave the sudden-power-loss test marked unproved until checked. Note
that a server stopped in place is still billed.

Follow the shared
[replacement](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/replace_a_server.md),
[removal](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/remove_a_server.md),
and [restore-drill](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/run_the_weekly_database_restore_drill.md)
procedures.

## Console and rescue access

Scaleway's
[serial console](https://www.scaleway.com/en/docs/instances/how-to/use-serial-console/)
requires a guest password set in advance. Apply the Stack's shared root console
password, open **CPU & GPU Instances**, select the zone and server, and click
**Console**. Test root login before checking off
`provider_console_and_backup_mmhotline_logins`, because serial access is what
lets you recover when guest networking breaks.

If a server fails to boot, power it off, select
**Advanced settings → Use rescue image**, save, and power it on (see Scaleway's
[boot modes](https://www.scaleway.com/en/docs/instances/how-to/use-boot-modes/)).
Inspect the original disk read-only first, and check rescue network and
firewall settings before touching sensitive data. Once repaired, power off and
switch back to **Use local boot** before starting the server, since rescue
boots a separate OS instead of the installed disk.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
