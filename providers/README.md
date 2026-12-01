# Provider guides

These guides let you run the Monkeymaxxing Stack on server providers beyond the
two built into it: Hetzner Cloud and OVHcloud Public Cloud. Because they are
reference documents rather than add-on services, each one follows the structure
of the Stack's own provider guides and starts with the
[recipe frontmatter](../CONTRACT.md#frontmatter) and trust banner.

| Provider | Guide |
| --- | --- |
| DigitalOcean | [digitalocean.md](digitalocean.md) |
| Vultr | [vultr.md](vultr.md) |
| Scaleway | [scaleway.md](scaleway.md) |
| AWS EC2 | [aws-ec2.md](aws-ec2.md) |
| Google Compute Engine | [google-compute-engine.md](google-compute-engine.md) |

## What a provider guide contains

Under the Stack's [provider script contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/server_management_scripts/README.md#write-the-teams-provider-scripts),
a team's coding agent writes five scripts to list servers, create a server,
destroy a server, power a server off, and read monthly pricing. Each guide here
contains the request helper and all five scripts for that provider's API. The
Stack's [provider guides README](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/provider_guides/README.md)
covers the shared rules, including how the operator enters the provider key on
the laptop.

Your coding agent reads the chosen guide from a pinned commit of this
repository - never from `main` - as described in the Stack's
[Using a recipe](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/AGENTS.md#using-a-recipe)
rules. The agent copies the guide into `provider_guides/<provider>.md` in your systems
repository and writes your scripts from that guide. Once copied, any link in the guide
to a Stack template file refers to the matching file in your systems repository.

## Script tests

Each guide includes a test in `providers/<id>/<name>_provider_scripts_test.py`
that extracts the five scripts from the guide's code blocks and runs them
against a fake provider API, so it needs no provider account and costs nothing
to run:

```sh
python3 providers/digitalocean/digitalocean_provider_scripts_test.py
```

CI runs all five tests on every pull request. Whenever you edit a guide's code
blocks, run its test.

## A new provider needs one line in the Stack

A provider whose API accepts a bearer or header token only works after its API
base address is added to `providerGuideAPIAddresses` in the Stack's
[`set_up_outside_services/personal_token.go`](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/set_up_outside_services/personal_token.go).
That allowlist stops a coding agent from sending the operator's provider token
to any other host. The Stack already lists DigitalOcean, Vultr, and Scaleway,
and it signs AWS EC2 and Google Compute Engine requests itself, so all five
guides above work out of the box.

A guide for a **new** header-token provider - such as Netcup, UpCloud, or
Linode - must state this requirement plainly, and its pull request must link to
the matching one-line change in
[monkeymaxxing-stack](https://github.com/monkeymaxxing/monkeymaxxing-stack).
This is rule 10 of the [Recipe Contract](../CONTRACT.md#core-rules-every-recipe-keeps).
