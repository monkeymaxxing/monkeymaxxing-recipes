---
id: google-compute-engine
title: Google Compute Engine
category: providers
applies_to: [multi-server]
summary: Runs the Stack on Google Compute Engine instances.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: script-tests
---

# Google Compute Engine

Compute Engine calls a server an **instance**, a server size a **machine type**,
and a location a **zone** (such as `europe-west4-a` in the Netherlands). Follow
the shared
[script contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#write-the-teams-provider-scripts),
[enrollment contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#enroll-a-server-before-the-first-mmx-run),
and [initial setup](https://github.com/monkeymaxxing/monkeymaxxing-stack/tree/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup).
Use a dedicated Google Cloud project for this system so its credentials can't
reach anything else.

## The provider's web console

You can view the servers in the Google Cloud console under VM instances at
<https://console.cloud.google.com/compute/instances>, with this system's
project selected at the top.

## Credentials on the key server

Unlike providers that take a static header token, Google Cloud requires a
short-lived access token generated from a service account key. The key server's
**API proxy** handles that: listening on `http://127.0.0.1:8081/` (the same
local address used for other providers), it mints an access token from the key,
caches it until one minute before expiry, attaches it to each request, and
forwards the request to Compute Engine. Your coding agent uses the proxy
without ever seeing the key.

Set both options in `mmx_project_settings.yml`:

```yaml
key_server_provider_api_url: https://compute.googleapis.com/compute/v1/
key_server_provider_api_authentication: google_cloud_service_account_tokens
```

A Google Cloud credential is a service account **key file** - a JSON file
Google lets you download once. `SERVER_PROVIDER_API_TOKEN` stores that JSON
base64-encoded on a single line. The proxy requests tokens with only two
scopes: Compute Engine (`https://www.googleapis.com/auth/compute`) and read-only
pricing (`https://www.googleapis.com/auth/cloud-billing.readonly`), while the
service account's IAM roles control what the token can actually do. Requests
under `http://127.0.0.1:8081/cloudbilling/` route to
`https://cloudbilling.googleapis.com/`; all other paths route to Compute Engine.

### The person's credential

Complete the one-time project setup in the Google Cloud console using your own
Google login and **Cloud Shell** (the console's browser terminal, which already
includes `gcloud`, so nothing needs to be installed on your laptop):

1. Create the Google Cloud account, save the login and two-step recovery codes
   in your team's password manager, create a dedicated project, link a billing
   account, and give your coding agent the project ID (such as
   `example-systems-123456`). The project ID isn't secret; your agent writes it
   at the top of the provider scripts as `google_project_id`.
2. In Cloud Shell, enable the two APIs the scripts use, create a personal
   service account named after your key server account with the roles Compute
   Instance Admin (v1) and Compute Security Admin, and generate its key file:

   ```sh
   gcloud services enable compute.googleapis.com cloudbilling.googleapis.com --project=PROJECT_ID
   gcloud iam service-accounts create alex-key-server --project=PROJECT_ID --display-name="alex's key server"
   gcloud projects add-iam-policy-binding PROJECT_ID --role=roles/compute.instanceAdmin.v1 \
     --member=serviceAccount:alex-key-server@PROJECT_ID.iam.gserviceaccount.com
   gcloud projects add-iam-policy-binding PROJECT_ID --role=roles/compute.securityAdmin \
     --member=serviceAccount:alex-key-server@PROJECT_ID.iam.gserviceaccount.com
   gcloud iam service-accounts keys create alex-key-server.json --iam-account=alex-key-server@PROJECT_ID.iam.gserviceaccount.com
   ```

   Replace `alex` with your key server account name. Compute Instance Admin (v1)
   covers creating, powering, and deleting servers and disks plus reading
   images; because `compute.instances.delete` applies project-wide, keep this
   project dedicated to one system. Compute Security Admin is required so your
   agent can create and delete the VPC firewall rules for WireGuard
   ([Sizes, network and quotas](#sizes-network-and-quotas)), which Compute
   Instance Admin (v1) can't manage. If your organization policy
   `iam.disableServiceAccountKeyCreation` blocks key creation, an org admin
   must disable it for this project first.
3. Download the key file from Cloud Shell (**More**, **Download**) and pass its
   path to the laptop key command below. You will move the key to the key server
   right after bootstrap.

4. To replace the credential later, run
   `ssh -t key01 set-up-outside-services personal-token server-provider --server-listing-path 'projects/PROJECT_ID/aggregated/instances?maxResults=1'`.
   The command prompts once (hidden) for the full key file JSON: run
   `cat alex-key-server.json` in Cloud Shell and paste everything from `{` to
   `}`. The command verifies the key by listing the project's servers before
   writing `/etc/key-server/provider-api-signing-credential.json` (`root:root`, mode
   `0600`), restarting the API proxy, and re-running the listing through
   `http://127.0.0.1:8081/`. If a check fails, the proxy keeps its previous
   credential. Once it succeeds, delete the key file in Cloud Shell and on your
   laptop (`rm alex-key-server.json`).

### The laptop key command

Values for [The laptop key command](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/provider_guides/README.md#the-laptop-key-command):

- **Script:** `~/example-setup/enter-the-google-key`.
- **Values:** one - the service account **key file**. Because the JSON spans many lines, the script asks for the downloaded file path (such as `~/Downloads/alex-key-server.json`, which isn't secret) instead of a hidden paste, then deletes the downloaded file once saved and confirms it did so.
- **Shape:** JSON containing `"type": "service_account"`, `private_key`, and `client_email`.
- **Read-only call:** list the project's servers using the `google_instances` function below, keeping the key in memory only.
- **Key file line:** the key file text base64-encoded on one line (as `openssl base64 -A` outputs).

The proxy only forwards requests to Compute Engine and the Cloud Billing
catalog. It rejects full URLs or `..` path segments, returns redirects without
following them, sends signed token requests only to
`https://oauth2.googleapis.com/token`, and rejects key files specifying any
other token URL.

### util01's credential

`util01` creates, lists, powers off, and destroys servers using its own
project-level service account rather than a person's account. That account
powers the weekly restore drill (creating and destroying `restore01`), the
daily leftover-server check, and the triage agent's server replacements. Create
a custom role with only the permissions the scripts need, along with the
service account and key, in Cloud Shell:

```sh
gcloud iam roles create util01CreatesAndDestroysServers --project=PROJECT_ID \
  --title="util01 creates and destroys servers" \
  --permissions=compute.instances.create,compute.instances.list,compute.instances.stop,compute.instances.delete,compute.instances.setMetadata,compute.instances.setLabels,compute.disks.create,compute.images.useReadOnly,compute.subnetworks.use,compute.subnetworks.useExternalIp,compute.zoneOperations.get
gcloud iam service-accounts create util01-restore-drill --project=PROJECT_ID --display-name="util01 creates and destroys servers"
gcloud projects add-iam-policy-binding PROJECT_ID --role=projects/PROJECT_ID/roles/util01CreatesAndDestroysServers \
  --member=serviceAccount:util01-restore-drill@PROJECT_ID.iam.gserviceaccount.com
gcloud iam service-accounts keys create util01-restore-drill.json --iam-account=util01-restore-drill@PROJECT_ID.iam.gserviceaccount.com
```

Run `set-up-outside-services secrets` and paste the full JSON at the hidden
prompt (`cat util01-restore-drill.json` in Cloud Shell), then delete the file.
The command saves it base64-encoded in the vault as
`util01_provider_api_token`. Because the restore drill and leftover check
already pass that vault key to the scripts in `SERVER_PROVIDER_API_TOKEN`,
`util01` needs no extra config and no tools beyond Debian's `curl` and
`openssl` plus the Stack's `jq`.

| Permission | Why `util01` needs it |
| --- | --- |
| `compute.instances.list` | List servers across every zone in one call |
| `compute.instances.create`, `compute.disks.create`, `compute.images.useReadOnly` | Create a server and boot disk from the system's image |
| `compute.instances.setMetadata`, `compute.instances.setLabels` | Pass first-boot data, SSH keys, and the `stack-system-id` label |
| `compute.subnetworks.use`, `compute.subnetworks.useExternalIp` | Attach the new server to the network with a public IPv4 address |
| `compute.zoneOperations.get` | Wait for instance creation to finish |
| `compute.instances.stop` | Power off a failed server during triage-agent replacements |
| `compute.instances.delete` | Destroy a server |

These permission names come from Google's
[Create and start a VM instance](https://docs.cloud.google.com/compute/docs/instances/create-start-instance)
("Required permissions") and the
[Compute Engine API reference](https://docs.cloud.google.com/compute/docs/reference/rest/v1/instances).
A custom role is the narrowest scope Compute Engine allows here (`util01` can
still power off or destroy any instance in the project, which is why the
project holds only this system). Reading Google's public price catalog requires
no IAM permission - only enabling the Cloud Billing API in step 2. If your
`util01` service account has an older role, add any missing permissions in IAM
(**Roles**, select the role, **Edit role**); the existing key keeps working.

**Proved at Compute Engine: the weekly restore drill, once.** On 2026-11-13 in
`europe-west4-a`, a `util01` (`e2-small`, booted from the imported Debian 13
image) ran the live weekly restore drill against real Backblaze B2 backups
using `util01`'s service account. The drill created and destroyed `restore01`
on its own and passed: 4 minutes 46 seconds end to end (`restore_duration_seconds`
256), 13 seconds to create, 24 seconds to destroy, and no leftover instance,
disk, or IP address. All four server scripts, the key server API proxy listing, and
the price script against the live catalog have been proved on a real project
(see [Proved on a real project](#proved-on-a-real-project) below). An imported
Debian 13 image built with [The Debian image](#the-debian-image) also booted
cleanly on 2026-11-12 (12 seconds to create, root login with the first-boot
marker 31 seconds later, 24 seconds to power off, 12 seconds to destroy). Note
that cloud-init ignores `root:` entries in `ssh-keys` metadata, so the create
script writes `cloudinit:` lines instead.

**Not yet proved at Compute Engine:** the exact custom role above (the test
service account had wider permissions, though the drill confirmed it couldn't
create firewall rules, which `util01` never needs); the full setup chapters end
to end on a fresh Compute Engine project (the 2026-11-13 drill ran on a copy of
a system created at another provider); Compute Security Admin firewall calls
through the API proxy; and triage-agent server replacement. After setup, have
your coding agent trigger the restore drill once manually following
[Start or stop a drill now](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/run_the_weekly_database_restore_drill.md#start-or-stop-a-drill-now),
verify `passed` in `latest_result.json` and no leftover `restore01` per
[Read the result](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/run_the_weekly_database_restore_drill.md#read-the-result),
and record the outcome in `backups_restore_every_week`. That confirms both
backup restoration and that `restore01` can reach `util01` through the VPC
firewall rule.

### Replacing a credential, and a person who leaves

To rotate your personal key (for example, after losing a laptop), generate a
new key for your service account in Cloud Shell, re-run the `personal-token`
command, and then delete the old key on the service account's **Keys** tab -
the proxy keeps the old key until the new one passes its check. To rotate
`util01`'s key, create a new key for `util01-restore-drill`, run
`set-up-outside-services secrets --replace util01_provider_api_token`, have
your coding agent run `every_server`, and delete the old key. When a team
member leaves, delete their service account; `util01`'s key stays unaffected.

When moving servers off Compute Engine, the key server update that changes
`key_server_provider_api_authentication` removes
`/etc/key-server/provider-api-signing-credential.json` from the key server. Once
the project holds no servers for this system, delete its service accounts or
the entire project (see
[Move the servers to another provider](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_the_servers_to_another_provider.md),
step 6).

## The provider scripts' request function

All provider scripts talk to Compute Engine's REST API with `curl` and `jq`
through one shared function. On a key server (where the coding agent has no
credential), requests go through the local API proxy. Where
`SERVER_PROVIDER_API_TOKEN` is set - on `util01` and in your laptop terminal
during initial bootstrap - the function mints its own access token once per run
using `openssl`. It requires only `bash`, `curl`, `openssl`, and `jq`, works on
both Debian's `bash` and macOS's `bash` 3.2, and avoids pulling in Google's
`gcloud` CLI (a multi-hundred-megabyte download with its own Python runtime to
pin and audit on `util01`, the key server, and laptops).

Place the configuration block and functions below at the top of each script,
right after `#!/bin/bash` and `set -euo pipefail`:

```bash
google_api_address=https://compute.googleapis.com/compute/v1/  # key_server_provider_api_url
google_project_id=example-systems-123456                        # the project's ID
google_network=default                                          # the VPC network the servers use
google_stack_system_id=example_systems                          # every server's stack-system-id label

# google_boot_disk_gib MACHINE_TYPE: the boot disk's size, from chapter 6's
# sizes: 80 GiB for the bigger app server type, 40 GiB for the others.
google_boot_disk_gib() {
  case "$1" in e2-custom-4-8192) echo 80 ;; *) echo 40 ;; esac
}

base64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

# google_access_token_from_the_key: trades a JWT, signed with the private key
# of the key file in SERVER_PROVIDER_API_TOKEN, for an access token that lasts
# an hour. The key and the signed JWT pass only through pipes.
google_access_token_from_the_key() {
  local key_file header claims signature
  key_file=$(printf '%s' "$SERVER_PROVIDER_API_TOKEN" | openssl base64 -d -A)
  header=$(printf '{"alg":"RS256","typ":"JWT"}' | base64url)
  claims=$(printf '%s' "$key_file" | jq -c --argjson now "$(date +%s)" '{iss: .client_email,
    scope: "https://www.googleapis.com/auth/compute https://www.googleapis.com/auth/cloud-billing.readonly",
    aud: "https://oauth2.googleapis.com/token", iat: $now, exp: ($now + 3600)}' | base64url)
  signature=$(printf '%s.%s' "$header" "$claims" |
    openssl dgst -sha256 -sign <(printf '%s' "$key_file" | jq -r .private_key) | base64url)
  printf 'grant_type=urn%%3Aietf%%3Aparams%%3Aoauth%%3Agrant-type%%3Ajwt-bearer&assertion=%s' "$header.$claims.$signature" |
    curl --silent --show-error --fail --connect-timeout 10 --max-time 30 --data-binary @- https://oauth2.googleapis.com/token |
    jq -er .access_token
}
google_access_token=''
[ -z "${SERVER_PROVIDER_API_TOKEN:-}" ] || google_access_token=$(google_access_token_from_the_key)

# google_request METHOD PATH [BODY_FILE]
# Sends one request to PATH under the API address, such as
# "projects/$google_project_id/aggregated/instances", or under the price
# catalog's for a PATH that starts with cloudbilling/, prints the answer's
# body, and fails on an answer that is not 2xx with Google's error status,
# without printing the body.
google_request() {
  local method=$1 path=$2 body_file=${3:-} url answer http_status_code status
  local -a body_arguments=()
  [ -z "$body_file" ] || body_arguments=(--header 'Content-Type: application/json' --data-binary "@$body_file")
  answer=$(mktemp)
  if [ -z "${SERVER_PROVIDER_API_TOKEN:-}" ]; then
    http_status_code=$(curl --silent --show-error --connect-timeout 10 --max-time 120 --request "$method" \
      ${body_arguments[@]+"${body_arguments[@]}"} --output "$answer" --write-out '%{http_code}' "http://127.0.0.1:8081/$path")
  else
    case "$path" in
      cloudbilling/*) url="https://cloudbilling.googleapis.com/${path#cloudbilling/}" ;;
      *) url="$google_api_address$path" ;;
    esac
    # The token goes through standard input, never the command line, which
    # other accounts on the server can read.
    http_status_code=$(printf 'Authorization: Bearer %s\n' "$google_access_token" |
      curl --silent --show-error --connect-timeout 10 --max-time 120 --header @- --request "$method" \
        ${body_arguments[@]+"${body_arguments[@]}"} --output "$answer" --write-out '%{http_code}' "$url")
  fi
  case "$http_status_code" in
    2??) cat -- "$answer"; rm -f -- "$answer" ;;
    *) status=$(jq -r '[.error.status // empty, (.error.errors[]?.reason // empty), (.error.details[]?.reason // empty)] | unique | join(" ")' \
         < "$answer" 2> /dev/null || true)
       printf 'Google answered %s %s with HTTP %s %s (body withheld)\n' "$method" "${path%%\?*}" "$http_status_code" "$status" >&2
       rm -f -- "$answer"; return 1 ;;
  esac
}

# google_instances: every instance of the project, in every zone, as a JSON
# array of Compute Engine's instance objects, from every page of the listing.
# A zone that does not answer fails the listing (returnPartialSuccess is off).
google_instances() {
  local pages='' page next_page_token=''
  while :; do
    page=$(google_request GET "projects/$google_project_id/aggregated/instances?maxResults=500${next_page_token:+&pageToken=$next_page_token}")
    # Each page's instances are one line; jq joins the lines at the end. A
    # growing list is never a command-line argument: a whole project's
    # instances can pass the 131,072 bytes Linux allows for one argument.
    pages+=$(printf '%s' "$page" | jq -c '[.items[]?.instances[]?]')$'\n'
    next_page_token=$(printf '%s' "$page" | jq -r '.nextPageToken // empty')
    [ -n "$next_page_token" ] || break
  done
  printf '%s' "$pages" | jq -cs 'add'
}
```

Your coding agent's ad-hoc read calls use the same proxy paths, such as
`curl -sS http://127.0.0.1:8081/projects/PROJECT_ID/zones/europe-west4-a/machineTypes/e2-custom-2-4096`.

Timeouts default to 10 seconds to connect and 120 seconds for a response. Never
pass credentials or first-boot data as command-line arguments; keep first-boot
files mode `0600` and truncate them after reading, even on failure. See the
[Compute Engine API reference](https://docs.cloud.google.com/compute/docs/reference/rest/v1)
for request fields.

## The provider scripts

Assemble each script in `server_management_scripts/` under the contract's file
names: `#!/bin/bash`, `set -euo pipefail`, the shared values and request
functions above, and its script body below. They follow the
[script contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#write-the-teams-provider-scripts)
for the reasons detailed beneath them.

`list_the_servers_at_the_provider`:

```bash
google_instances | jq '{servers: [.[] | {id, name,
    public_ipv4_address: (.networkInterfaces[0].accessConfigs[0].natIP // ""),
    power_state: ({"RUNNING": "running", "TERMINATED": "stopped"}[.status] // .status)}]}'
```

`create_a_server_at_the_provider`:

```bash
# Compute Engine keeps no SSH keys of its own: each --ssh-key-name is a line
# here, the name, a "|", then the public key, as root_ssh_public_keys has it.
# The create script sends each key in the `ssh-keys` metadata as a line that
# starts with `cloudinit:`: cloud-init's Compute Engine data source installs
# the keys only from lines that start with `cloudinit:` or the default
# user's name, `debian:`. With `disable_root: false` in the first-boot data,
# `root` gets them too.
google_ssh_public_keys='
key01, alex|ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExampleExampl alex@key01
util01, the mmhotline user|ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExampleExampm mmhotline@util01
'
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
body_file=$(mktemp); errors=$(mktemp); chmod 600 "$body_file"
# Clear the first-boot data after reading it, also on failure.
trap ': > "$first_boot_data"; rm -f -- "$body_file" "$errors"' EXIT
[ "${#ssh_key_names[@]}" -ge 1 ] || { echo "give at least one --ssh-key-name" >&2; exit 2; }
ssh_keys=''
for key_name in "${ssh_key_names[@]}"; do
  key=$(printf '%s\n' "$google_ssh_public_keys" | awk -F'|' -v n="$key_name" '$1 == n { print $2; exit }')
  [ -n "$key" ] || { echo "no line for the SSH key $key_name in google_ssh_public_keys" >&2; exit 2; }
  ssh_keys="${ssh_keys}cloudinit:$key"$'\n'
done
z="projects/$google_project_id/zones/$location"
jq -n --arg name "$server_name" --arg zone "$location" --arg type "$server_type" --arg image "$image" \
  --arg network "$google_network" --arg keys "$ssh_keys" --arg system "$google_stack_system_id" \
  --argjson disk "$(google_boot_disk_gib "$server_type")" --rawfile userData "$first_boot_data" \
  '{name: $name, machineType: ("zones/" + $zone + "/machineTypes/" + $type),
    disks: [{boot: true, autoDelete: true, initializeParams: {sourceImage: $image, diskSizeGb: ($disk | tostring),
             diskType: ("zones/" + $zone + "/diskTypes/pd-balanced")}}],
    networkInterfaces: [{network: ("global/networks/" + $network), stackType: "IPV4_ONLY",
                         accessConfigs: [{type: "ONE_TO_ONE_NAT", name: "External NAT"}]}],
    metadata: {items: [{key: "user-data", value: $userData}, {key: "ssh-keys", value: $keys},
                       {key: "block-project-ssh-keys", value: "TRUE"}, {key: "enable-oslogin", value: "FALSE"}]},
    labels: {"stack-system-id": $system}, serviceAccounts: []}' > "$body_file"
: > "$first_boot_data"
write_receipt() {  # write_receipt JSON: replaces the ownership file in one step
  [ -z "$ownership_file" ] || { printf '%s\n' "$1" > "$ownership_file.new" && mv -- "$ownership_file.new" "$ownership_file"; }
}
new_request_id() { od -An -N16 -tx1 /dev/urandom | tr -d ' \n' | sed -E 's/^(.{8})(.{4})(.{4})(.{4})(.{12})$/\1-\2-\3-\4-\5/'; }
# The same requestId makes a repeated create return the first one's
# operation, so a lost answer is sent again with it. A refusal for capacity
# created nothing, so its retry takes a new ID.
request_id=$(new_request_id)
capacity_deadline=$(( $(date +%s) + 300 )) resent_after_a_lost_answer=''
while :; do
  if operation=$(google_request POST "$z/instances?requestId=$request_id" "$body_file" 2> "$errors"); then
    server_id=$(jq -r '.targetId' <<< "$operation")
    write_receipt "$(jq -n --arg id "$server_id" --arg name "$server_name" '{id: $id, name: $name}')"
    operation_name=$(jq -r '.name' <<< "$operation")
    for _ in $(seq 1 60); do
      [ "$(jq -r '.status' <<< "$operation")" = DONE ] && break
      sleep 5
      operation=$(google_request GET "$z/operations/$operation_name")
    done
    # DONE can mean failed: the operation's error names why.
    reasons=$(jq -r '[.error.errors[]?.code] | join(" ")' <<< "$operation")
    [ -z "$reasons" ] && break
    echo "the create failed: $reasons" >&2
  else
    cat -- "$errors" >&2
    reasons=$(cat -- "$errors")
    if grep -qE 'with HTTP (000|5)' "$errors" && [ -z "$resent_after_a_lost_answer" ]; then
      sleep 30; resent_after_a_lost_answer=yes; continue
    fi
  fi
  if [[ "$reasons" =~ ZONE_RESOURCE_POOL_EXHAUSTED ]] && [ "$(date +%s)" -lt "$capacity_deadline" ]; then
    sleep 20; request_id=$(new_request_id); continue
  fi
  exit 1
done
for _ in $(seq 1 90); do
  detail=$(google_instances | jq -c --arg i "$server_id" '[.[] | select(.id == $i)][0] // {}')
  address=$(jq -r '.networkInterfaces[0].accessConfigs[0].natIP // empty' <<< "$detail")
  if [ "$(jq -r '.status // empty' <<< "$detail")" = RUNNING ] && [ -n "$address" ]; then
    result=$(jq -n --arg id "$server_id" --arg name "$server_name" --arg a "$address" --arg t "$server_type" --arg l "$location" \
      --arg w "$wireguard_public_key" --arg i "$private_ip" \
      '{id: $id, name: $name, public_ipv4_address: $a, server_type: $t, location: $l, wireguard_public_key: $w, private_ip: $i}')
    write_receipt "$result"
    printf '%s\n' "$result"
    exit 0
  fi
  sleep 10
done
echo "server $server_id is not RUNNING with a public IPv4 address after 15 minutes" >&2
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
listing=$(google_instances)
if [ -n "$server_id" ]; then
  # Never fall back from a missing ID to a matching name.
  if ! jq -e --arg i "$server_id" 'any(.[]; .id == $i)' <<< "$listing" > /dev/null; then
    echo "no server with ID $server_id: nothing to destroy" >&2
    jq -n --arg i "$server_id" '{id: $i, deleted: true}'
    exit 0
  fi
elif [ -n "$server_name" ]; then
  # Names repeat across zones, so a name must match exactly one server.
  server_id=$(jq -r --arg n "$server_name" '[.[] | select(.name == $n) | .id] | if length == 1 then .[0] else empty end' <<< "$listing")
  [ -n "$server_id" ] || { echo "expected exactly one server named $server_name" >&2; exit 1; }
else
  echo "give --server-id or --server-name" >&2; exit 2
fi
zone=$(jq -r --arg i "$server_id" '[.[] | select(.id == $i) | .zone | split("/") | last][0]' <<< "$listing")
google_request DELETE "projects/$google_project_id/zones/$zone/instances/$server_id" > /dev/null
# Deletion accepted is not deletion finished: wait until a whole listing lacks
# the ID. A failed listing stops the script; it never counts as "gone".
for _ in $(seq 1 60); do
  if ! google_instances | jq -e --arg i "$server_id" 'any(.[]; .id == $i)' > /dev/null; then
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
detail_of() {  # detail_of: "STATUS ZONE" of the server from a whole listing, or nothing when it is not listed
  google_instances | jq -r --arg i "$server_id" '[.[] | select(.id == $i) | "\(.status) \(.zone | split("/") | last)"][0] // empty'
}
detail=$(detail_of)
[ -n "$detail" ] || { echo "no server with ID $server_id" >&2; exit 1; }
# Compute Engine has no power cut: stop shuts the operating system down, and
# noGracefulShutdown skips the instance's own graceful-shutdown wait.
case "${detail%% *}" in TERMINATED|STOPPING) ;; *)
  google_request POST "projects/$google_project_id/zones/${detail#* }/instances/$server_id/stop?noGracefulShutdown=true" > /dev/null ;;
esac
for _ in $(seq 1 30); do
  detail=$(detail_of)
  if [ "${detail%% *}" = TERMINATED ]; then
    jq -n --arg i "$server_id" '{id: $i, power_state: "stopped"}'
    exit 0
  fi
  sleep 10
done
echo "server $server_id is not stopped after 5 minutes" >&2
exit 1
```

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
machine=$(google_request GET "projects/$google_project_id/zones/$location/machineTypes/$server_type")
# A shared-core type bills a fraction of a core that Google's catalog does not
# name; the setup's sizes are whole cores.
[ "$(jq -r '.isSharedCpu // false' <<< "$machine")" = false ] ||
  { echo "$server_type shares a CPU core; price it on Google's page https://cloud.google.com/compute/vm-instance-pricing" >&2; exit 1; }
family=$(printf '%s' "${server_type%%-*}" | tr '[:lower:]' '[:upper:]')
# Compute Engine's SKUs in the public price catalog, every page. Compute
# Engine's service ID in the catalog is 6F81-5844-456A.
# Each page's kept SKUs are one line of $skus, and jq reads the lines from
# standard input: the real catalog keeps about 1.5 MB, more than the 131,072
# bytes Linux allows for one command-line argument.
skus='' next_page_token=''
while :; do
  page=$(google_request GET "cloudbilling/v1/services/6F81-5844-456A/skus?pageSize=5000${next_page_token:+&pageToken=$next_page_token}")
  skus+=$(printf '%s' "$page" | jq -c --arg region "${location%-*}" \
    '[.skus[] | select(.category.usageType == "OnDemand" and ((.serviceRegions | index($region)) or (.serviceRegions | index("global"))))]')$'\n'
  next_page_token=$(printf '%s' "$page" | jq -r '.nextPageToken // empty')
  [ -n "$next_page_token" ] || break
done
printf '%s' "$skus" | jq -s --argjson machine "$machine" --arg family "$family" --argjson disk "$(google_boot_disk_gib "$server_type")" '
  add as $skus |
  def price(prefix): [$skus[] | select(.description | startswith(prefix))] |
    if length == 1 then .[0].pricingInfo[0].pricingExpression.tieredRates[-1].unitPrice
    else error("no single price for \(prefix)") end;
  def amount: (.units | tonumber) + .nanos / 1e9;
  (price($family + " Instance Core running in")) as $core | (price($family + " Instance Ram running in")) as $ram |
  (price("Balanced PD Capacity in")) as $balanced | (price("External IP Charge on a Standard VM")) as $address |
  {monthly_price: (((($core | amount) * $machine.guestCpus + ($ram | amount) * $machine.memoryMb / 1024 + ($address | amount)) * 730
                    + ($balanced | amount) * $disk) * 100 | round / 100),
   currency: $core.currencyCode}'
```

These scripts (using shell-generated access tokens, as on `util01`) have been
proved on a real project, and the price script against Google's live catalog
(see [Proved on a real project](#proved-on-a-real-project) below). The Stack's
test suite (`tests/google_compute_engine_provider_scripts_test.py`) runs these
exact code blocks under every `bash` on the test machine (including macOS 3.2)
against a mock Compute Engine API, price catalog, and token server that
verifies JWT signatures - covering both shell-token and proxy paths, lost
create responses, and capacity refusals.

**Rules.** `list_the_servers_at_the_provider` maps `RUNNING` to `running` and
`TERMINATED` to `stopped`; `PROVISIONING`, `STAGING`, `STOPPING`, `SUSPENDING`,
`SUSPENDED`, and `REPAIRING` pass through unchanged. Server IDs stay strings
because they can exceed `jq`'s exact integer range. Because instance names can
repeat across zones, every subsequent operation uses the ID and looks up its
zone from the full listing. `create_a_server_at_the_provider` writes its
ownership receipt as soon as Compute Engine accepts the request (using the
operation's `targetId`), then waits for `DONE` and inspects `error` because a
`DONE` operation can still have failed. Passing `requestId` makes retrying a
lost response idempotent (Compute Engine returns the original operation instead
of launching a second VM), whereas `ZONE_RESOURCE_POOL_EXHAUSTED` creates
nothing, so the script retries every 20 seconds with a fresh `requestId` for up
to 5 minutes per contract. `destroy_a_server_at_the_provider` treats an ID
absent from a full listing as already deleted. Because Compute Engine has no
hard power cut, `power_off_a_server_at_the_provider` uses
[stop](https://docs.cloud.google.com/compute/docs/instances/stop-start-instance),
so a power-failure test exercises a clean OS shutdown, just like at OVHcloud.

Monthly price estimates sum the machine type's cores and memory, one public
IPv4 address for 730 hours, and one month of boot disk storage before tax,
pulled from the
[Cloud Billing Catalog API](https://docs.cloud.google.com/billing/docs/how-to/get-pricing-information-api)
(which needs no IAM permission beyond enabling the Cloud Billing API). For
example, `read_the_monthly_price_at_the_provider --server-type e2-custom-2-4096 --location europe-west4-a`
outputs `{"monthly_price": ..., "currency": "USD"}`. Outbound internet egress
is billed separately per GB.

## The Debian image

Google's stock Debian 13 image ships without cloud-init and ignores first-boot
data. Import Debian's official
[Debian 13 genericcloud amd64 image](https://cloud.debian.org/images/cloud/trixie/latest/)
once in Cloud Shell, following Google's
[manual import guide](https://docs.cloud.google.com/compute/docs/import/import-existing-image).
Set `PROJECT` to your project ID, `BUCKET` to a new globally unique bucket
name, and `IMAGE` to a dated name such as `debian-13-genericcloud-20261110`:

```sh
base=https://cloud.debian.org/images/cloud/trixie/latest
curl -fLO "$base/SHA512SUMS"
curl -fLO "$base/debian-13-genericcloud-amd64.tar.xz"
expected=$(awk '$2 == "debian-13-genericcloud-amd64.tar.xz" {print $1}' SHA512SUMS)
test -n "$expected"
printf '%s  debian-13-genericcloud-amd64.tar.xz\n' "$expected" | sha512sum -c -
tar -xJf debian-13-genericcloud-amd64.tar.xz
expected=$(awk '$2 == "debian-13-genericcloud-amd64.raw" {print $1}' SHA512SUMS)
test -n "$expected"
printf '%s  disk.raw\n' "$expected" | sha512sum -c -
tar --format=oldgnu -Sczf disk.tar.gz disk.raw
gcloud --project="$PROJECT" storage buckets create "gs://$BUCKET" \
  --location=europe-west4 --uniform-bucket-level-access \
  --public-access-prevention --soft-delete-duration=0
gcloud --project="$PROJECT" storage cp disk.tar.gz "gs://$BUCKET/disk.tar.gz"
gcloud --project="$PROJECT" compute images create "$IMAGE" \
  --source-uri="gs://$BUCKET/disk.tar.gz" --architecture=X86_64 \
  --guest-os-features=UEFI_COMPATIBLE,VIRTIO_SCSI_MULTIQUEUE,GVNIC \
  --licenses=projects/debian-cloud/global/licenses/debian-13-trixie
gcloud --project="$PROJECT" compute images describe "$IMAGE" --format='value(status,selfLink)'
gcloud --project="$PROJECT" storage rm "gs://$BUCKET/disk.tar.gz"
gcloud --project="$PROJECT" storage buckets delete "gs://$BUCKET" --quiet
```

The archive extracts to `disk.raw`, whereas `SHA512SUMS` lists it as
`debian-13-genericcloud-amd64.raw`, so the second checksum line maps the
expected hash to `disk.raw`. Google requires an old-GNU gzip tar containing
only `disk.raw`. Once the image status shows `READY`, set `server_image` in
`mmx_project_settings.yml` to `projects/PROJECT/global/images/IMAGE` (pin a
fixed image rather than an image family so replacements and restore drills boot
the exact same image). Soft delete is disabled on the temporary bucket so
deleting the tarball leaves no billable copy. Because `.../trixie/latest/` is
unversioned, record the download's `Last-Modified` header
(`curl -fsI "$base/debian-13-genericcloud-amd64.tar.xz"`) or image creation
date along with both SHA-512 hashes in your checklist. If importing via the
REST API instead of `gcloud`, pass `https://storage.googleapis.com/BUCKET/disk.tar.gz`
in `rawDisk.source` (rather than `gs://...`).

Debian's genericcloud image runs cloud-init with the
[GCE datasource](https://docs.cloud-init.io/en/latest/reference/datasources/gce.html),
reads `user-data` from instance metadata, and installs keys from `ssh-keys`
only on lines prefixed with `cloudinit:` or `debian:` (the create script writes
`cloudinit:`, and `disable_root: false` in first-boot data installs them for
`root` too). The image ships without Google's guest agent, so nothing else reads
metadata. Debian 13 genericcloud's `ssh.service` orders `After=cloud-init-network.service`
while `ssh.socket` doesn't, so keep socket activation off. Verify first boot
over WireGuard SSH or the serial console, since public SSH is intentionally
closed.

## Sizes, network and quotas

Use x86 E2
[custom machine types](https://docs.cloud.google.com/compute/docs/instances/creating-instance-with-custom-machine-type)
matching the Stack's sizing: `e2-custom-2-4096` with a 40 GiB boot disk for
`app001`, `db01`, `util01`, and `staging01`, and `e2-custom-4-8192` with an 80
GiB boot disk for a heavier app (as `google_boot_disk_gib` sets). `e2-small`
has only 2 GiB RAM and a shared core, and ARM machine families require ARM
images and binaries. Check project
[quotas](https://docs.cloud.google.com/compute/resource-usage) for regional E2
CPUs, instances, disks, external IPs, and a new account's `CPUs (All Regions)`,
leaving headroom for `restore01` and a server replacement.

**Stock:** Compute Engine has no unauthenticated availability endpoint;
authenticated calls to `GET projects/PROJECT/zones/ZONE/machineTypes` list the
machine types offered in a zone (on your laptop in chapter 3 using the key
file, and through `http://127.0.0.1:8081/` on the key server), though real capacity
is confirmed only when creating an instance. Chapter 3 checks zone offerings
for the key server and planned servers before showing the price screen, per
[the real price, approved once](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/03_make_your_server_account_and_your_key_server.md#the-real-price-approved-once).

The `default` VPC network uses
[auto-mode subnets](https://docs.cloud.google.com/vpc/docs/subnets#ip-ranges)
in `10.128.0.0/9`, which don't overlap WireGuard's `10.20.0.0/16`. Because
Compute Engine's
[VPC firewall](https://docs.cloud.google.com/firewall/docs/firewalls) runs in
front of each server's UFW rules and a new project's `default` network allows
SSH, RDP, and ICMP from the internet, your coding agent runs one setup step
before creating the first server: it adds an ingress rule for WireGuard and
deletes the default SSH, RDP, and ICMP rules through the API proxy (using your
service account's Compute Security Admin role, so you don't have to click
anything in the console):

```sh
curl -sS -X POST http://127.0.0.1:8081/projects/PROJECT/global/firewalls -H 'Content-Type: application/json' \
  -d '{"name":"allow-wireguard","network":"global/networks/default","direction":"INGRESS","allowed":[{"IPProtocol":"udp","ports":["443","51820"]}],"sourceRanges":["0.0.0.0/0"]}'
for rule in default-allow-ssh default-allow-rdp default-allow-icmp; do
  curl -sS -X DELETE "http://127.0.0.1:8081/projects/PROJECT/global/firewalls/$rule"
done
sleep 15
curl -sS http://127.0.0.1:8081/projects/PROJECT/global/firewalls | jq -r '.items[].name'
```

Each firewall call returns an async operation that finishes a few seconds
later, so the script sleeps 15 seconds before listing (listing immediately can
still show a deleted rule, as seen on 2026-11-13). Deleting `default-allow-icmp`
blocks public ping, which the Stack doesn't use. `default-allow-internal` stays
by default - it permits traffic only within `10.128.0.0/9` while UFW still
filters every server - though we recommend deleting it too if nothing else
shares the VPC (the Stack works either way). From the internet, the VPC then
admits only WireGuard.

Check that your agent's output lists `allow-wireguard` and omits
`default-allow-ssh`, `default-allow-rdp`, and `default-allow-icmp`; the setup
restore drill confirms it end to end when `restore01` reaches `util01`. Note
that `util01`'s custom role intentionally omits firewall permissions (Google
returned HTTP 403 in a 2026-11-13 test when `allow-wireguard` was missing,
blocking `restore01` until a wider credential added the rule). Any project
missing `allow-wireguard` gets it from your coding agent the same way.

UFW still enforces per-server rules. Created instances receive no service
account (`serviceAccounts: []`) because metadata tokens are blocked by the
Stack, and both `block-project-ssh-keys` and `enable-oslogin=FALSE` keep root
SSH key management strictly in MMX. Boot disks set `autoDelete: true` so
destroying a server leaves no billable disk behind; any reserved static IP
stays billed until deleted explicitly.

For power-cycle checks, your coding agent powers off a server with the script
and starts it back up through the proxy:

```sh
./server_management_scripts/power_off_a_server_at_the_provider --server-id SERVER_ID
curl -sS -X POST http://127.0.0.1:8081/projects/PROJECT_ID/zones/ZONE/instances/SERVER_ID/start
./server_management_scripts/list_the_servers_at_the_provider | jq '.servers[] | select(.id == "SERVER_ID")'
```

Wait for `power_state` to reach `stopped`, then `running`. Because an ephemeral
public IPv4 address can change across a stop/start cycle, update
`public_ipv4_address` in your inventory and run `every_server` so WireGuard
endpoints stay current.

## Proved on a real project

On 2026-11-12 in `europe-west4-a`, these scripts ran against a real project on
the `default` network (using shell-generated access tokens, as on `util01`, and
Ubuntu's `ubuntu-2404-noble-amd64-v20261105` image with cloud-init):

| Step | Result | Seconds |
| --- | --- | --- |
| Create an `e2-micro`, with first-boot data | `STAGING`, then `RUNNING` with a public IPv4 address; the first-boot file was cleared | 12 |
| SSH as `root` with the `ssh-keys` key | read the marker the first-boot data wrote | 40 |
| Power off (`noGracefulShutdown`) | `STOPPING`, then `TERMINATED` (`stopped`); the ephemeral public address went with the stop | 56 |
| Power off again, and a nonexistent ID | done at once; `no server with ID ...`, exit 1 | 2, 0 |
| Destroy | left out of the complete listing | 13 |
| Destroy again | `no server with ID ...: nothing to destroy`, done | 1 |
| Price | refused: the project's Cloud Billing API was off (`SERVICE_DISABLED`) | 1 |

The price script also ran on 2026-11-12 from a Linux host against Google's live
Cloud Billing Catalog using a scoped test key. Because the catalog returns
1,984 SKUs (1.5 MB) for the region - exceeding Linux's 131,072-byte single
command-line argument limit (`jq: Argument list too long`) - the script pipes
pages into `jq` over stdin. It exited 0 with empty stderr and printed
`{"monthly_price": 61.9, "currency": "USD"}` for `e2-standard-2` and
`{"monthly_price": 86.1, "currency": "USD"}` for `n2-standard-2` in
`europe-west4-a`, matching manual calculations from the catalog rates (61.90
and 86.10 USD/month). Those numbers weren't cross-checked against Google's
JavaScript-rendered pricing webpage.

After cleanup, no instances, disks, or addresses remained in the project. The
key server's API proxy also minted a token and listed the project's servers with no
credential in the caller's environment.

## Console and rescue access

Enable serial access by setting instance metadata `serial-port-enable=TRUE`
through the proxy (check that org policy permits it) and enabling
`serial-getty@ttyS0.service` on the imported image via MMX. Open **Connect to
serial console** on port 1 following Google's
[serial-console guide](https://docs.cloud.google.com/compute/docs/troubleshooting/troubleshooting-using-serial-console).
Test root login with the shared root console password while WireGuard is
stopped before checking off `provider_console_and_backup_mmhotline_logins` -
browser SSH and read-only serial output don't prove independent console access.

Compute Engine doesn't offer a rescue boot mode. To recover an unbootable
server, follow Google's
[rescue VM procedure](https://docs.cloud.google.com/compute/docs/troubleshooting/rescue-vm):
snapshot the boot disk, attach a recovery copy to a temporary repair VM, and
verify the disk identity before making changes. Track every recovery resource
ID for cleanup, since snapshots, disks, and repair VMs are all billed
separately.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
