---
id: aws-ec2
title: AWS EC2
category: providers
applies_to: [multi-server]
summary: Runs the Stack on AWS EC2 instances.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: script-tests
---

# AWS EC2

In AWS EC2, a server is an **instance**, a plan size is an **instance type**,
and a boot image is an **AMI**. Follow the Stack's shared
[script contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#write-the-teams-provider-scripts),
[enrollment contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#enroll-a-server-before-the-first-mmx-run),
and [initial setup](https://github.com/monkeymaxxing/monkeymaxxing-stack/tree/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup).
Use a dedicated AWS account for this system so its access keys can't reach
anything else.

## The provider's web console

View your servers in the EC2 console (<https://console.aws.amazon.com/ec2/>) by
picking the system's region in the top bar and opening **Instances**.

## Credentials on the key server

Instead of a header bearer token, AWS signs every request with your secret
access key (Signature Version 4). The key server's **API proxy** handles that
signing: it listens on `http://127.0.0.1:8081/` just like at the other
providers, signs each request with the person's access key, and forwards it to
EC2 in your region. That way the coding agent can call EC2 without ever reading
the credential.

Add both settings to `mmx_project_settings.yml`, putting your region in the URL:

```yaml
key_server_provider_api_url: https://ec2.eu-north-1.amazonaws.com/
key_server_provider_api_authentication: aws_signed_requests
```

The proxy extracts both the region and service name from that URL
(`ec2.eu-north-1.amazonaws.com` signs for EC2 in Stockholm), and
`set-up-outside-services` only sends credentials to URLs matching
`https://ec2.REGION.amazonaws.com/`. An AWS credential consists of two values -
an **Access key ID** and a **Secret access key** (shown once by AWS) - which
`SERVER_PROVIDER_API_TOKEN` stores joined by a colon:
`ACCESS_KEY_ID:SECRET_ACCESS_KEY`.

### The person's credential

1. The person creates the dedicated AWS account, turns on two-step sign-in for
   the root user, and saves the root login and recovery codes in the team's
   password manager.
2. In the IAM console (`https://console.aws.amazon.com/iam/home#/users`), the
   person creates a user named after themselves (such as `alex`) with no console
   access and attaches the AWS managed policy `AmazonEC2FullAccess`. This broad
   EC2 scope is fine because the credential also creates the network, security
   group, and key pairs below, and the account holds only this system.
3. Under the user's **Security credentials** tab, click **Create access key**
   and choose **Command Line Interface (CLI)**. AWS displays the Secret access
   key only once.
4. Immediately paste both values into the laptop key command below; you'll move
   them onto the key server right after bootstrap.
5. To replace the credential later, the person runs
   `ssh -t key01 set-up-outside-services personal-token server-provider --server-listing-path '?Action=DescribeInstances&Version=2016-11-15'`.
   It prompts privately for both values, verifies them with a signed server
   listing, writes `/etc/key-server/provider-api-signing-credential.json`
   (`root:root`, mode `0600`), restarts the signing proxy, and re-tests the
   listing via `http://127.0.0.1:8081/`. If any check fails, the proxy keeps its
   previous credential.

### The laptop key command

Parameters for [The laptop key command](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/provider_guides/README.md#the-laptop-key-command):

- **Script:** `~/example-setup/enter-the-aws-key`.
- **Values:** two, in order: **Access key ID**, then **Secret access key**.
- **Shape:** `AKIA` followed by 16 uppercase letters or digits, then 40 characters of letters, digits, `/` and `+`.
- **Read-only call:** a signed `DescribeInstances` call in the system's region using the `aws_ec2_request` function below, keeping both values in script memory only.
- **Key file line:** `ACCESS_KEY_ID:SECRET_ACCESS_KEY`.

The proxy forwards requests only to the URL in the credential file, rejects full
URLs or `..` segments in request paths, and returns redirects without following
them.

### util01's credential

`util01` needs its own account-owned credential (not tied to a person) to
create, list, power off, and destroy servers for the weekly restore drill
(`restore01`), the daily leftover check, and the triage agent's server
replacements. The person creates a second IAM user, `util01-restore-drill`, with
no console access, attaches the inline policy below as
`util01-creates-and-destroys-this-systems-servers` (substituting the region, the
12-digit AWS account ID, and your `stack-system-id`), and creates its access
key. Running `set-up-outside-services secrets` prompts privately for both values
and stores the joined `ACCESS_KEY_ID:SECRET_ACCESS_KEY` string in the vault as
`util01_provider_api_token`. The restore drill and leftover check already pass
that key as `SERVER_PROVIDER_API_TOKEN`, so `util01` needs no extra config or
packages beyond Debian's `curl`, `awk`, `openssl`, and the Stack's `jq`.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListServersAndImages",
      "Effect": "Allow",
      "Action": ["ec2:DescribeInstances", "ec2:DescribeImages"],
      "Resource": "*"
    },
    {
      "Sid": "LaunchFromTheseResources",
      "Effect": "Allow",
      "Action": "ec2:RunInstances",
      "Resource": [
        "arn:aws:ec2:eu-north-1::image/*",
        "arn:aws:ec2:eu-north-1:111122223333:subnet/*",
        "arn:aws:ec2:eu-north-1:111122223333:network-interface/*",
        "arn:aws:ec2:eu-north-1:111122223333:security-group/*",
        "arn:aws:ec2:eu-north-1:111122223333:key-pair/*"
      ]
    },
    {
      "Sid": "LaunchOnlyThisSystemsServers",
      "Effect": "Allow",
      "Action": "ec2:RunInstances",
      "Resource": [
        "arn:aws:ec2:eu-north-1:111122223333:instance/*",
        "arn:aws:ec2:eu-north-1:111122223333:volume/*"
      ],
      "Condition": {"StringEquals": {"aws:RequestTag/stack-system-id": "example_systems"}}
    },
    {
      "Sid": "TagOnlyWhileLaunching",
      "Effect": "Allow",
      "Action": "ec2:CreateTags",
      "Resource": "arn:aws:ec2:eu-north-1:111122223333:*/*",
      "Condition": {"StringEquals": {"ec2:CreateAction": "RunInstances"}}
    },
    {
      "Sid": "PowerOffAndDestroyOnlyThisSystemsServers",
      "Effect": "Allow",
      "Action": ["ec2:StopInstances", "ec2:TerminateInstances"],
      "Resource": "arn:aws:ec2:eu-north-1:111122223333:instance/*",
      "Condition": {"StringEquals": {"aws:ResourceTag/stack-system-id": "example_systems"}}
    }
  ]
}
```

| Permission | Why `util01` needs it |
| --- | --- |
| `ec2:DescribeInstances` | List servers |
| `ec2:DescribeImages` | Look up the AMI's root device name before creating a server |
| `ec2:RunInstances`, restricted to the `stack-system-id` tag on the new instance and disk | Create a server |
| `ec2:CreateTags`, only inside `RunInstances` | Tag the new server and its disk |
| `ec2:StopInstances`, only on servers tagged `stack-system-id` | Power off a failed server during triage-agent replacements |
| `ec2:TerminateInstances`, only on servers tagged `stack-system-id` | Destroy a server |

These statements follow AWS's
[example policies](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ExamplePolicies_EC2.html)
("Tag instances and volumes on creation with specific tags" and "Describe all
instances, and stop, start, and terminate only particular instances"). The tag
condition is the tightest scope EC2 supports here: `util01` can power off and
destroy servers belonging to this system, and nothing else in the account.
`util01` can't import SSH keys - the coding agent imports `util01`'s key from
the key server before the first drill, as described in
[Keys](#keys-first-boot-and-the-network). Price lookups read AWS's public price
list and need no credential. If your existing `util01` policy predates this
Stack version, swap in this updated policy in IAM; the access key itself stays
unchanged.

**Verified on EC2: one full weekly restore drill.** On 2026-11-13 in
`eu-north-1`, a `t3.small` `util01` ran the real weekly restore drill against
live Backblaze B2 backups using a scoped IAM user and tagged security group. The
drill created and destroyed `restore01` automatically and passed in 3 minutes 13
seconds total (`restore_duration_seconds`: 167; create: 11 seconds; destroy: 21
seconds), leaving behind zero running or stopped instances, volumes, network
interfaces, IP addresses, or snapshots.

**Not yet verified on EC2:** running the setup chapters end to end on a fresh
EC2 account (the 2026-11-13 drill ran on a copy of a system originally set up at
another provider), and testing the exact narrow IAM policy above (the test user
had broader `ec2:RunInstances` rights). All five scripts have been verified on a
real AWS account with shell-signed IAM requests, and the key server API proxy
has been verified with signed listings (see
[Proved on a real account](#proved-on-a-real-account)). The narrow credential's
power-off scope was also verified on 2026-11-12: with the tag-scoped
`ec2:StopInstances` statement above, the power-off script stopped a tagged
server in 11 seconds (a repeat call returned in 1 second, and a nonexistent ID
was rejected), while EC2 blocked the same call on an untagged instance with HTTP
403 `UnauthorizedOperation` ("no identity-based policy allows the
ec2:StopInstances action"). Create took 12 seconds and destroy 11 seconds with
that same user. After initial setup, the coding agent runs the restore drill
once manually (see
[Start or stop a drill now](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/run_the_weekly_database_restore_drill.md#start-or-stop-a-drill-now)),
checks for `passed` in `latest_result.json` and no leftover `restore01` in the
server list ([Read the result](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/run_the_weekly_database_restore_drill.md#read-the-result)),
and marks `backups_restore_every_week` done in the checklist so the first real
restore gets watched.

### Replacing a credential, and a person who leaves

To rotate the person's access key (for example after a lost laptop), create a
second access key on the same IAM user, re-run the `personal-token` command,
and delete the old key under **Security credentials**; the proxy keeps the old
key until the new one passes its check. To rotate `util01`'s key, create a new
key on `util01-restore-drill`, run
`set-up-outside-services secrets --replace util01_provider_api_token`, have the
coding agent run `every_server`, and delete the old key. When someone leaves the
team, delete their IAM user; `util01`'s key keeps working.

If you later move off EC2, the key server update that changes
`key_server_provider_api_authentication` removes
`/etc/key-server/provider-api-signing-credential.json`. Once no system servers
remain in EC2, delete every IAM user created for this system
([Move the servers to another provider](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_the_servers_to_another_provider.md), step 6).

## The provider scripts' request function

EC2's query API returns XML, so these scripts call it with `curl` and convert
XML responses to JSON with a small `awk` helper for `jq`. On a key server
(where the agent has no credential), the request helper sends traffic through
the local API proxy; where `SERVER_PROVIDER_API_TOKEN` is set (`util01` jobs and
your laptop during initial bootstrap), it signs requests directly with
`curl --aws-sigv4`. It requires only `bash` (including Debian's `bash` and
macOS's `bash` 3.2), `curl` 7.75+, `awk`, `openssl`, and `jq` - skipping the
AWS CLI avoids pinning and reviewing a separate ~60 MB download on `util01`, the
key server, and laptops when `curl` already signs requests everywhere.

Include these configuration variables and helper functions at the top of each
script, right after `#!/bin/bash` and `set -euo pipefail`:

```bash
aws_ec2_address=https://ec2.eu-north-1.amazonaws.com/  # key_server_provider_api_url
aws_region=eu-north-1                                  # the region in that address
aws_subnet_id=subnet-0123456789abcdef0                 # the subnet the servers use
aws_security_group_id=sg-0123456789abcdef0             # the group that admits UDP 443 and 51820 only
aws_stack_system_id=example_systems                    # every server's stack-system-id tag

# aws_root_disk_gib SERVER_TYPE: the root disk's size, from chapter 6's sizes:
# 80 GiB for the bigger app server type, 40 GiB for the others.
aws_root_disk_gib() {
  case "$1" in t3.xlarge) echo 80 ;; *) echo 40 ;; esac
}

# ec2_xml_to_json: reads one EC2 answer's XML on standard input and prints it as
# JSON. An element with children is an object, one whose children are all
# <item> is an array, and any other element is a string.
ec2_xml_to_json() {
  awk '
    function replace_all(text, from, to,   out, i) {
      out = ""
      while ((i = index(text, from)) > 0) { out = out substr(text, 1, i - 1) to; text = substr(text, i + length(from)) }
      return out text
    }
    function json_string(text) {
      text = replace_all(text, "&lt;", "<"); text = replace_all(text, "&gt;", ">")
      text = replace_all(text, "&quot;", "\""); text = replace_all(text, "&apos;", "\047")
      text = replace_all(text, "&amp;", "&"); text = replace_all(text, "\\", "\\\\")
      text = replace_all(text, "\"", "\\\""); text = replace_all(text, "\n", "\\n")
      text = replace_all(text, "\r", "\\r"); text = replace_all(text, "\t", "\\t")
      return "\"" text "\""
    }
    function close_element(   value, piece) {
      if (kind[depth] == "array") value = "[" buffer[depth] "]"
      else if (kind[depth] == "object") value = "{" buffer[depth] "}"
      else value = json_string(texts[depth])
      piece = (kind[depth - 1] == "array") ? value : json_string(names[depth]) ":" value
      depth--
      buffer[depth] = buffer[depth] (buffer[depth] == "" ? "" : ",") piece
    }
    BEGIN { RS = "<"; depth = 0; kind[0] = "object"; buffer[0] = "" }
    NR == 1 { next }
    {
      end = index($0, ">"); tag = substr($0, 1, end - 1); text = substr($0, end + 1)
      if (tag ~ /^[?!]/) next
      if (tag ~ /^\//) { close_element(); next }
      empty = (tag ~ /\/$/); sub(/\/$/, "", tag); split(tag, words, /[ \t\r\n]/)
      if (depth > 0 && kind[depth] == "") kind[depth] = (words[1] == "item") ? "array" : "object"
      depth++; names[depth] = words[1]; kind[depth] = ""; buffer[depth] = ""; texts[depth] = empty ? "" : text
      if (empty) close_element()
    }
    END { print "{" buffer[0] "}" }'
}

# aws_ec2_request ACTION [NAME=VALUE ...]
# Sends one EC2 action with its parameters, prints the answer as JSON, and
# fails on an answer that is not 2xx with EC2's error code, without printing
# the answer.
aws_ec2_request() {
  local action=$1 pair body answer http_status_code code
  shift
  body=$(mktemp); answer=$(mktemp); chmod 600 "$body" "$answer"
  printf 'Action=%s&Version=2016-11-15' "$action" > "$body"
  # Values reach jq through standard input, never a command line, which other
  # accounts on the server can read: a create's UserData holds a private key.
  for pair in "$@"; do
    printf '&%s=%s' "${pair%%=*}" "$(printf '%s' "${pair#*=}" | jq -sRr @uri)" >> "$body"
  done
  if [ -z "${SERVER_PROVIDER_API_TOKEN:-}" ]; then
    http_status_code=$(curl --silent --show-error --connect-timeout 10 --max-time 120 \
      --header 'Content-Type: application/x-www-form-urlencoded' --data-binary "@$body" \
      --output "$answer" --write-out '%{http_code}' http://127.0.0.1:8081/)
  else
    # The access key goes through standard input, never the command line.
    http_status_code=$(printf 'user = "%s"\n' "$SERVER_PROVIDER_API_TOKEN" |
      curl --config - --aws-sigv4 "aws:amz:$aws_region:ec2" --silent --show-error --connect-timeout 10 --max-time 120 \
        --header 'Content-Type: application/x-www-form-urlencoded' --data-binary "@$body" \
        --output "$answer" --write-out '%{http_code}' "$aws_ec2_address")
  fi
  rm -f -- "$body"
  case "$http_status_code" in
    2??) ec2_xml_to_json < "$answer"; rm -f -- "$answer" ;;
    *) code=$(ec2_xml_to_json < "$answer" | jq -r '.Response.Errors.Error.Code? // empty' 2> /dev/null || true)
       printf 'EC2 answered %s with HTTP %s %s (body withheld)\n' "$action" "$http_status_code" "$code" >&2
       rm -f -- "$answer"; return 1 ;;
  esac
}

# aws_instances: every instance of the region that is not terminated, as a
# JSON array of EC2's instance objects, from every page of the listing.
aws_instances() {
  local pages='' page next_token=''
  while :; do
    page=$(aws_ec2_request DescribeInstances MaxResults=1000 ${next_token:+"NextToken=$next_token"})
    # Each page's instances are one line; jq joins the lines at the end. A
    # growing list is never a command-line argument: a region's instances can
    # pass the 131,072 bytes Linux allows for one argument.
    pages+=$(printf '%s' "$page" | jq -c \
      '[.DescribeInstancesResponse.reservationSet[]?.instancesSet[]? | select(.instanceState.name != "terminated")]')$'\n'
    next_token=$(printf '%s' "$page" | jq -r '.DescribeInstancesResponse.nextToken? // empty')
    [ -n "$next_token" ] || break
  done
  printf '%s' "$pages" | jq -cs 'add'
}
```

The coding agent can send read-only queries through the proxy the same way - for
example,
`curl -sS http://127.0.0.1:8081/ --data 'Action=DescribeInstanceTypeOfferings&Version=2016-11-15&LocationType=region'`
(which returns XML).

Default timeouts are 10 seconds to connect and 120 seconds for a response. Never
pass credentials or first-boot user data on the command line, keep first-boot
files mode `0600`, and truncate them after reading (even on failure). See the
[EC2 API reference](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/) for
request parameters.

## The provider scripts

Place each script under `server_management_scripts/` using the contract's
filenames, starting with `#!/bin/bash`, `set -euo pipefail`, and the shared
variables and helper functions above, followed by its body below. They implement
the [script contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#write-the-teams-provider-scripts);
the notes afterward explain the EC2-specific behaviors.

`list_the_servers_at_the_provider`:

```bash
aws_instances | jq '{servers: [.[] | {id: .instanceId,
    name: ([.tagSet[]? | select(.key == "Name") | .value][0] // ""),
    public_ipv4_address: (.ipAddress // ""),
    power_state: ({"running": "running", "stopped": "stopped"}[.instanceState.name] // .instanceState.name)}]}'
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
errors=$(mktemp)
# Clear the first-boot data after reading it, also on failure.
trap ': > "$first_boot_data"; rm -f -- "$errors"' EXIT
# EC2's create takes one key pair. Reason: the first MMX run writes root's
# whole key list from root_ssh_public_keys.
[ "${#ssh_key_names[@]}" -eq 1 ] || { echo "give exactly one --ssh-key-name: EC2's create takes one key pair" >&2; exit 2; }
[ "$location" = "$aws_region" ] || { echo "--location must be $aws_region, the region of $aws_ec2_address" >&2; exit 2; }
user_data=$(openssl base64 -A < "$first_boot_data")
root_device=$(aws_ec2_request DescribeImages ImageId.1="$image" | jq -r '.DescribeImagesResponse.imagesSet[0].rootDeviceName // empty')
[ -n "$root_device" ] || { echo "no AMI $image in $aws_region" >&2; exit 1; }
credit_arguments=()
case "$server_type" in t*) credit_arguments=(CreditSpecification.CpuCredits=standard) ;; esac
launch() {  # launch CLIENT_TOKEN: one RunInstances; prints the new instance's ID
  aws_ec2_request RunInstances ClientToken="$1" ImageId="$image" InstanceType="$server_type" MinCount=1 MaxCount=1 \
    KeyName="${ssh_key_names[0]}" UserData="$user_data" MetadataOptions.HttpTokens=required \
    NetworkInterface.1.DeviceIndex=0 NetworkInterface.1.SubnetId="$aws_subnet_id" \
    NetworkInterface.1.SecurityGroupId.1="$aws_security_group_id" NetworkInterface.1.AssociatePublicIpAddress=true \
    NetworkInterface.1.DeleteOnTermination=true \
    BlockDeviceMapping.1.DeviceName="$root_device" BlockDeviceMapping.1.Ebs.VolumeSize="$(aws_root_disk_gib "$server_type")" \
    BlockDeviceMapping.1.Ebs.VolumeType=gp3 BlockDeviceMapping.1.Ebs.Encrypted=true BlockDeviceMapping.1.Ebs.DeleteOnTermination=true \
    TagSpecification.1.ResourceType=instance TagSpecification.1.Tag.1.Key=Name TagSpecification.1.Tag.1.Value="$server_name" \
    TagSpecification.1.Tag.2.Key=stack-system-id TagSpecification.1.Tag.2.Value="$aws_stack_system_id" \
    TagSpecification.2.ResourceType=volume TagSpecification.2.Tag.1.Key=Name TagSpecification.2.Tag.1.Value="$server_name" \
    TagSpecification.2.Tag.2.Key=stack-system-id TagSpecification.2.Tag.2.Value="$aws_stack_system_id" \
    ${credit_arguments[@]+"${credit_arguments[@]}"} |
    jq -r '.RunInstancesResponse.instancesSet[0].instanceId'
}
write_receipt() {  # write_receipt JSON: replaces the ownership file in one step
  [ -z "$ownership_file" ] || { printf '%s\n' "$1" > "$ownership_file.new" && mv -- "$ownership_file.new" "$ownership_file"; }
}
# The same ClientToken makes a repeated create return the first one's
# instance, so a lost answer is sent again with it. A refusal for capacity
# created nothing, so its retry takes a new token.
client_token="$server_name-$(date +%s)-$RANDOM"
capacity_deadline=$(( $(date +%s) + 300 )) resent_after_a_lost_answer=''
until server_id=$(launch "$client_token" 2> "$errors"); do
  cat -- "$errors" >&2
  if grep -q 'InsufficientInstanceCapacity' "$errors" && [ "$(date +%s)" -lt "$capacity_deadline" ]; then
    sleep 20; client_token="$server_name-$(date +%s)-$RANDOM"
  elif grep -qE 'with HTTP (000|5)' "$errors" && [ -z "$resent_after_a_lost_answer" ]; then
    sleep 30; resent_after_a_lost_answer=yes
  else
    exit 1
  fi
done
write_receipt "$(jq -n --arg id "$server_id" --arg name "$server_name" '{id: $id, name: $name}')"
for _ in $(seq 1 90); do
  detail=$(aws_instances | jq -c --arg i "$server_id" '[.[] | select(.instanceId == $i)][0] // {}')
  address=$(jq -r '.ipAddress // empty' <<< "$detail")
  if [ "$(jq -r '.instanceState.name // empty' <<< "$detail")" = running ] && [ -n "$address" ]; then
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
listing=$(aws_instances)
if [ -n "$server_id" ]; then
  # Never fall back from a missing ID to a matching name.
  if ! jq -e --arg i "$server_id" 'any(.[]; .instanceId == $i)' <<< "$listing" > /dev/null; then
    echo "no server with ID $server_id: nothing to destroy" >&2
    jq -n --arg i "$server_id" '{id: $i, deleted: true}'
    exit 0
  fi
elif [ -n "$server_name" ]; then
  server_id=$(jq -r --arg n "$server_name" '[.[] | select(any(.tagSet[]?; .key == "Name" and .value == $n)) | .instanceId]
    | if length == 1 then .[0] else empty end' <<< "$listing")
  [ -n "$server_id" ] || { echo "expected exactly one server named $server_name" >&2; exit 1; }
else
  echo "give --server-id or --server-name" >&2; exit 2
fi
aws_ec2_request TerminateInstances InstanceId.1="$server_id" > /dev/null
# Termination accepted is not termination finished: wait until a whole listing
# shows the ID terminated, which the listing leaves out. A failed listing stops
# the script; it never counts as "gone".
for _ in $(seq 1 60); do
  if ! aws_instances | jq -e --arg i "$server_id" 'any(.[]; .instanceId == $i)' > /dev/null; then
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
state_of() {  # state_of: the server's EC2 state from a whole listing, or nothing when it is not listed
  aws_instances | jq -r --arg i "$server_id" '[.[] | select(.instanceId == $i) | .instanceState.name][0] // empty'
}
state=$(state_of)
[ -n "$state" ] || { echo "no server with ID $server_id" >&2; exit 1; }
# SkipOsShutdown cuts the power without asking the operating system to shut down.
case "$state" in stopped|stopping) ;; *)
  aws_ec2_request StopInstances InstanceId.1="$server_id" Force=true SkipOsShutdown=true > /dev/null ;;
esac
for _ in $(seq 1 30); do
  if [ "$(state_of)" = stopped ]; then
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
offers=https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws
# price_rows OFFER TEXT...: the region's public price list for OFFER, only its
# header and the rows that contain one of the quoted TEXTs, as one JSON object
# per row. The lists need no credential; EC2's is about 180 MB, read as it arrives.
price_rows() {
  local offer=$1 pattern
  local -a patterns=(-e '"SKU",')
  shift
  for pattern in "$@"; do patterns+=(-e "\"$pattern\""); done
  curl --silent --show-error --fail --connect-timeout 10 --max-time 900 "$offers/$offer/current/$location/index.csv" |
    { grep -F "${patterns[@]}" || true; } |
    awk '
      function field_list(line,   n, i, c, value, quoted) {
        n = 0; value = ""; quoted = 0
        for (i = 1; i <= length(line); i++) {
          c = substr(line, i, 1)
          if (quoted && c == "\"" && substr(line, i + 1, 1) == "\"") { value = value c; i++ }
          else if (c == "\"") quoted = !quoted
          else if (c == "," && !quoted) { fields[++n] = value; value = "" }
          else value = value c
        }
        fields[++n] = value
        return n
      }
      function replace_all(text, from, to,   out, i) {
        out = ""
        while ((i = index(text, from)) > 0) { out = out substr(text, 1, i - 1) to; text = substr(text, i + length(from)) }
        return out text
      }
      function json_string(text) {
        return "\"" replace_all(replace_all(text, "\\", "\\\\"), "\"", "\\\"") "\""
      }
      { sub(/\r$/, "") }
      /^"SKU",/ { columns = field_list($0); for (i = 1; i <= columns; i++) name[i] = fields[i]; next }
      columns {
        field_list($0); row = ""
        for (i = 1; i <= columns; i++) row = row (i > 1 ? "," : "") json_string(name[i]) ":" json_string(fields[i])
        print "{" row "}"
      }'
}
ec2_rows=$(price_rows AmazonEC2 "$server_type" gp3)
on_demand='select(.TermType == "OnDemand")'
instance_hourly=$(printf '%s\n' "$ec2_rows" | jq -rs --arg t "$server_type" "[.[] | $on_demand | select(.[\"Instance Type\"] == \$t
  and .Tenancy == \"Shared\" and .[\"Operating System\"] == \"Linux\" and .[\"Pre Installed S/W\"] == \"NA\"
  and .CapacityStatus == \"Used\" and .operation == \"RunInstances\" and .Unit == \"Hrs\")] | if length == 1 then .[0].PricePerUnit else empty end")
disk_monthly_per_gib=$(printf '%s\n' "$ec2_rows" | jq -rs "[.[] | $on_demand | select(.[\"Volume API Name\"] == \"gp3\" and .Unit == \"GB-Mo\")]
  | if length == 1 then .[0].PricePerUnit else empty end")
ipv4_hourly=$(price_rows AmazonVPC 'Hourly charge for In-use Public IPv4 Addresses' | jq -rs "[.[] | $on_demand] | if length == 1 then .[0].PricePerUnit else empty end")
for v in instance_hourly disk_monthly_per_gib ipv4_hourly; do
  [ -n "${!v}" ] || { echo "no single on-demand price for $v of $server_type in $location" >&2; exit 1; }
done
# AWS counts 730 hours in a month. The price is the server, its root disk as
# the create script makes it, and its public IPv4 address, before any tax.
jq -n --argjson h "$instance_hourly" --argjson d "$disk_monthly_per_gib" --argjson i "$ipv4_hourly" \
  --argjson g "$(aws_root_disk_gib "$server_type")" \
  '{monthly_price: ((($h + $i) * 730 + $d * $g) * 100 | round / 100), currency: "USD"}'
```

All five scripts (shell-signed as on `util01`) and the key server API proxy have been
verified on a real AWS account; see
[Proved on a real account](#proved-on-a-real-account) for steps and timings. The
test suite (`tests/aws_ec2_provider_scripts_test.py`) also runs these blocks
under every `bash` on the test machine - including macOS `bash` 3.2 - against a
local EC2 mock that verifies Signature Version 4 (both direct and via the
proxy), lost create responses, and capacity refusals.

**Behavior rules:**

- **Listing:** `power_state` maps `running` to `running` and `stopped` to
  `stopped`, passes `pending`, `stopping`, and `shutting-down` through as-is,
  and excludes `terminated` records (which EC2 keeps visible for about an hour).
  Listings request 1,000 instances per page and follow `nextToken` to the end.
- **Destroying:** An instance ID missing from the listing counts as already
  destroyed.
- **Creating:** Returns once the instance is `running` with a public IPv4
  address (note that `running` doesn't mean cloud-init and WireGuard are done
  yet). Because EC2's `Name` tag isn't unique or immutable, every later script
  targets the instance ID. Passing `ClientToken` makes retrying a lost response
  safe, since EC2 returns the original instance instead of launching a duplicate
  ([idempotency](https://docs.aws.amazon.com/ec2/latest/devguide/ec2-api-idempotency.html)).
  On `InsufficientInstanceCapacity` (which launches nothing), the script retries
  every 20 seconds with a fresh token for up to 5 minutes.
- **Powering off:** Calls `StopInstances` with `SkipOsShutdown` to cut power
  immediately without waiting for OS shutdown
  ([stop methods](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/instance-stop-methods.html)),
  and skips the call if the server is already `stopped` or `stopping`.

## Region, image, sizes and prices

Pass an AWS region (such as Stockholm `eu-north-1`) as `--location`; it must
match `aws_ec2_address`. Debian publishes official Debian 13 AMIs from account
`136693071363` ([Debian's page](https://wiki.debian.org/Cloud/AmazonEC2Image/Trixie)).
Because AMI IDs vary by region and release, the coding agent looks up the newest
Debian 13 AMI through the proxy and saves it as `server_image` in
`mmx_project_settings.yml`:

```sh
curl -sS http://127.0.0.1:8081/ --data 'Action=DescribeImages&Version=2016-11-15&Owner.1=136693071363&Filter.1.Name=name&Filter.1.Value.1=debian-13-amd64-*'
```

Pick the AMI with the latest `creationDate`. Debian's AMI includes cloud-init
and defaults to user `admin`, so the first-boot data sets `disable_root: false`
to install the SSH key for `root` too. Confirm `cloud-init-network.service`
orders before `ssh.service` and `ssh.socket` on the image, since Debian 13
renamed the network stage.

In the [T3](https://aws.amazon.com/ec2/instance-types/t3/) family, `t3.medium`
(2 vCPUs, 4 GiB RAM) fits the app, database, utility, and staging servers, while
`t3.xlarge` (4 vCPUs, 16 GiB RAM) is the larger option for heavier apps, paired
with 40 GiB and 80 GiB `gp3` root disks (`aws_root_disk_gib`). Smaller T3 sizes
fall below the Stack's minimum requirements, and EC2 bills EBS disks separately.
T3 is x86; Graviton (`t4g`) requires ARM images and binaries everywhere. The
create script sets `CpuCredits=standard` on T3 instances so AWS never bills
extra for burst credits (the instance simply throttles back to baseline if its
credits run dry).

Running `read_the_monthly_price_at_the_provider --server-type t3.medium --location eu-north-1`
outputs, for example, `{"monthly_price": 41.04, "currency": "USD"}` - covering
the instance, root disk, and public IPv4 address over 730 hours before tax,
pulled from AWS's public [price list files](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-the-aws-price-list-bulk-api.html)
(internet egress is billed separately per GB). Reading the public CSV files
avoids adding `pricing:GetProducts` permissions and a second API host that AWS's
Price List Query API requires.

[Standard On-Demand quotas](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-on-demand-instances.html)
are counted in vCPUs, and new AWS accounts can start as low as 5 vCPUs. The
layout above needs 12 vCPUs with staging and `restore01` plus room for a
replacement, so request an increase under **Service Quotas** before
provisioning. Note that quota doesn't guarantee stock in a given Availability
Zone.

**Stock:** AWS doesn't expose instance-type availability without credentials,
and only confirms live capacity when you launch. Before ordering, check which
Availability Zones offer your instance types with
`Action=DescribeInstanceTypeOfferings&LocationType=availability-zone` - from the
laptop during chapter 3 using the signed request helper and key file, and via
`http://127.0.0.1:8081/` on the key server. Chapter 3 runs this check for the key server and
every planned server before showing the price screen (see
[the real price, approved once](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/initial_setup/03_make_your_server_account_and_your_key_server.md#the-real-price-approved-once)).

## Keys, first boot and the network

Every EC2 server launches into a VPC subnet. AWS's
[default VPC](https://docs.aws.amazon.com/vpc/latest/userguide/default-vpc-components.html)
(`172.31.0.0/16`) doesn't overlap WireGuard's default `10.20.0.0/16` (if you use
a custom VPC, check for overlaps). AWS private IPs are separate from the
inventory's `private_ip`. Choose a default-VPC subnet whose route table sends
`0.0.0.0/0` to an internet gateway and doesn't auto-assign IPv6 addresses, and
save its ID as `aws_subnet_id`.

EC2 requires every instance to attach a
[security group](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html)
(an exception to the Stack's usual no-provider-firewall rule; UFW and the early
SSH guard still enforce the Stack's host filtering). Once at setup, before
creating any server, the coding agent uses the person's credential through the
proxy (`AmazonEC2FullAccess` covers both calls; `util01` needs no security-group
permission) to create a group allowing only UDP 443 and UDP 51820 inbound from
anywhere (servers and key servers connect to 51820 directly) and sets its ID as
`aws_security_group_id`. The agent reports the group's name
(`example_systems-wireguard`) and ID, verifies the two UDP rules with
`DescribeSecurityGroups`, and the setup restore drill later confirms connectivity
to `restore01`:

```sh
curl -sS http://127.0.0.1:8081/ --data 'Action=CreateSecurityGroup&Version=2016-11-15&GroupName=example_systems-wireguard&GroupDescription=WireGuard+UDP+443+and+51820+only&VpcId=VPC_ID'
curl -sS http://127.0.0.1:8081/ --data 'Action=AuthorizeSecurityGroupIngress&Version=2016-11-15&GroupId=GROUP_ID&IpPermissions.1.IpProtocol=udp&IpPermissions.1.FromPort=443&IpPermissions.1.ToPort=443&IpPermissions.1.IpRanges.1.CidrIp=0.0.0.0/0&IpPermissions.2.IpProtocol=udp&IpPermissions.2.FromPort=51820&IpPermissions.2.ToPort=51820&IpPermissions.2.IpRanges.1.CidrIp=0.0.0.0/0'
```

New security groups allow all outbound traffic by default. Next, the coding
agent imports each SSH key pair from the key server via the proxy - such as `util01`'s
`mmhotline` key from `root_ssh_public_keys` - base64-encoded:

```sh
key=$(printf '%s' 'ssh-ed25519 AAAA... mmhotline@util01' | openssl base64 -A | jq -sRr @uri)
curl -sS http://127.0.0.1:8081/ --data "Action=ImportKeyPair&Version=2016-11-15&KeyName=util01-mmhotline&PublicKeyMaterial=$key"
curl -sS http://127.0.0.1:8081/ --data 'Action=DescribeKeyPairs&Version=2016-11-15&KeyName.1=util01-mmhotline&IncludePublicKey=true'
```

Verify the returned key type and base64 material against your original key line
before using the key name (EC2 may append a newline or strip the comment).
Because EC2 accepts only one key pair per launch, the create script takes
exactly one `--ssh-key-name` - the key of the host that runs the first MMX run.
Re-import `util01`'s key if you ever rebuild `util01`.

The create script passes the rendered first-boot file as base64-encoded
`UserData` (EC2 caps raw user data at
[16 KB](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/user-data.html)
before encoding) and enforces IMDSv2 token authentication during boot; the Stack
firewall blocks the metadata endpoint afterward because user data contains the
WireGuard private key. If your AMI includes
[`amazon-ssm-agent`](https://docs.aws.amazon.com/systems-manager/latest/userguide/ssm-agent-technical-details.html#imds),
disable it through MMX. Both the root disk and network interface delete
automatically when an instance is terminated (`DeleteOnTermination`). Because
public SSH is intentionally closed, verify first boot over WireGuard SSH or the
serial console (for a disposable check, `GetConsoleOutput` with `Latest=true`
shows boot logs - never print rendered user data or private keys).

To test a power cycle, the coding agent powers off the instance with the script
and starts it back up through the proxy:

```sh
./server_management_scripts/power_off_a_server_at_the_provider --server-id SERVER_ID
curl -sS http://127.0.0.1:8081/ --data 'Action=StartInstances&Version=2016-11-15&InstanceId.1=SERVER_ID'
./server_management_scripts/list_the_servers_at_the_provider | jq '.servers[] | select(.id == "SERVER_ID")'
```

Wait for `power_state` to reach `stopped` after powering off and `running` after
starting. Because stopping and starting an EC2 instance changes its
[auto-assigned public IP](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/Stop_Start.html),
update `public_ipv4_address` in the inventory and run `every_server` so
WireGuard endpoints update to match.

## Proved on a real account

On 2026-11-12 in `eu-north-1`, these scripts were tested with shell-signed
`curl --aws-sigv4` requests (matching `util01`) in a default-VPC subnet with a
security group allowing UDP 443 and SSH from the test host:

| Step | Result | Seconds |
| --- | --- | --- |
| Create a `t3.nano` from Debian's `debian-13-amd64-20261111-2659` with first-boot data | Reached `running` with a public IPv4 address; first-boot file truncated | 12 |
| SSH as `root` with the imported key | Read the marker written by first-boot data | 15 |
| Power off (`SkipOsShutdown`) | Reached `stopped`; auto-assigned public IP released | 21 |
| Repeat power off, plus nonexistent ID | Returned immediately; `no server with ID ...`, exit 1 | 0 |
| Destroy | Entered `shutting-down`, then disappeared from listings | 21, 11 |
| Repeat destroy | `no server with ID ...: nothing to destroy`, exit 0 | 0 |
| Price lookup for `t3.nano` | `{"monthly_price": 10.94, "currency": "USD"}` from public price files | 3 |

Afterward, no volumes, network interfaces, elastic IPs, or active instances
remained (only two `terminated` records). The key server API proxy also completed
signed `DescribeRegions` and `DescribeInstances` calls with no credentials in
the caller's environment.

## Console and rescue access

Enable the [EC2 Serial Console](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configure-access-to-serial-console.html)
for the account and region from the AWS console (T3 is a
[supported Nitro type](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-serial-console-prerequisites.html)).
Verify `serial-getty@ttyS0` and the Stack's shared root console password, then
open **Connect** -> **EC2 Serial Console** on a running instance and test an
interactive root login before marking
`provider_console_and_backup_mmhotline_logins` done (console log output alone
doesn't verify password login, and serial access bypasses the network).

To recover an unbootable root disk, stop the instance before
[detaching the root volume](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-detaching-volume.html)
and attach it to a temporary rescue instance in the
[same Availability Zone](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-attaching-volume.html).
Back up data before repairing, then unmount and reattach the repaired volume
under its original root device name. Check `DeleteOnTermination` before
terminating rescue resources so an attached disk isn't deleted with them.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
