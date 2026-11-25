---
id: meilisearch-search-pool
title: Add a Meilisearch search server
category: services
applies_to: [stack]
summary: Adds a private Meilisearch server that your apps reach over WireGuard, with MMWatchdog checks. Postgres stays the only source of truth, so the search index is rebuilt from Postgres and needs no backup.
author: monkeymaxxing
---

# Add a Meilisearch search server

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack or Solo release and are outside core support.

This recipe adds one new server, `search001`, that runs
[Meilisearch](https://www.meilisearch.com/), a search engine for
search-as-you-type. Your app copies the rows it wants to search, such as
products or articles, from Postgres into Meilisearch, and asks Meilisearch
when a person searches. Postgres keeps every row. Meilisearch keeps only a
search index that the app can build again from Postgres at any time.

## When to use this (and when you don't need it)

**Most small and medium apps do not need this recipe.** Postgres, which
the Stack already runs, has two good kinds of search built in, with no
extra server:

- **Full-text search** finds rows by their words. Add a `tsvector`
  column (a list of the row's words in a form Postgres can search), give it
  a GIN index, and query it with `websearch_to_tsquery`. Postgres ranks the
  results with `ts_rank`. For example:

  ```sql
  alter table products add column search_words tsvector
    generated always as (to_tsvector('english', coalesce(name, '') || ' ' || coalesce(description, ''))) stored;
  create index products_search_words on products using gin (search_words);

  select id, name from products
  where search_words @@ websearch_to_tsquery('english', 'red wool scarf')
  order by ts_rank(search_words, websearch_to_tsquery('english', 'red wool scarf')) desc
  limit 20;
  ```

- **The `pg_trgm` extension** finds near matches by groups of three
  letters, so a search for `scraf` still finds `scarf`. A GIN index with
  `gin_trgm_ops` makes `name % 'scraf'` and `name ilike '%scar%'` fast.

Both run inside the database that already has your rows, so the results
are never out of date, and there is nothing new to monitor or pay for.

Add Meilisearch only when you have a **measurement or a product need**
that Postgres does not meet. For example:

- Search must update with every key press, forgive typos across many
  words, and rank well, across a large catalog (hundreds of thousands of
  rows or more), and Postgres's answers are too slow or rank poorly even
  with the indexes above.
- The search page shows **facets**: counts beside each filter, such as
  "Color: red (124), blue (87)", which update with every search. Postgres
  can count these, but each count is another query on the database
  servers, and the database servers' CPU is the part that is full.
- The team wants to tune ranking, synonyms, and stop words without
  writing SQL.

**Postgres stays the source of truth.** Never keep data only in
Meilisearch. Every document in Meilisearch is a copy of rows in Postgres,
and the app can write all of them again from Postgres. If the app stores
something only in Meilisearch, such as a review that exists nowhere else,
then losing `search001` loses it for good. Keep that data in Postgres. A
Meilisearch that holds the only copy of data is a different design: it
needs locked backups and a restore drill, and this recipe does not provide
them.

## What it adds and what it costs

| Part | What it is |
| --- | --- |
| A new server pool | `search_servers`, with one server, `search001`, at `10.20.6.1`, in the address block `10.20.6.0/24` |
| Software | Meilisearch's own Community edition program, `meilisearch-linux-amd64`, downloaded at a pinned release and checked against its SHA-256 before use. Debian has no Meilisearch package. |
| Network | WireGuard peers between `search001` and the app servers (and the jobs servers), and a firewall rule on `search001` that opens TCP port `7700` to those servers only, through `connections_between_server_pools` |
| One vault secret | `shop_MEILISEARCH_MASTER_KEY` (named for your app: `<app>_MEILISEARCH_MASTER_KEY`), a random 64-character key that nobody sees |
| A role | `roles/custom_meilisearch_server/main.yml`, with a hardened systemd service |
| A fleet stage | `custom_meilisearch_search_server` in `playbooks/every_server.yml`, inside the `# --- Custom extensions ---` lines |
| Three edits outside the extension block | One `shop_MEILISEARCH_MASTER_KEY` line in each `app_secrets:` of `playbooks/every_server.yml` (the `jobs_server`, `app_server`, and `app_server_on_staging01` stages), so the key reaches the apps. Step 3 explains why. |
| One inventory entry | `meilisearch` in `software_outside_the_distribution.yml`, so the scheduled software review reads Meilisearch's security advisories |
| Settings | `custom.meilisearch_search` in `mmx_project_settings.yml`: the pinned release and the indexing memory limit |
| An MMWatchdog check file | `mmwatchdog_checks/custom_meilisearch.yml`, with the check groups `custom_meilisearch_search` and `custom_meilisearch_search_capacity` |
| App code | A command that rebuilds the index from Postgres, and a job that copies each changed row. Step 8 describes both. |
| Records | `custom_recipes/meilisearch-search-pool.md` and an entry under `custom_extensions:` in `monkeymaxxing_stack_checklist.yml` |

**Cost:** about €6 a month for one small server (a Hetzner Cloud `cx23`,
2 vCPU and 4 GB of memory, or a similar size). That size suits a catalog
of up to a few hundred thousand short documents. Meilisearch keeps its
index on disk and in memory, and the index is often several times larger
than the documents themselves, so a large catalog needs a server with more
memory and disk. Check your provider's current price before you add it:
the pool has no entry in `growth_limits`, so the coding agent must ask you,
with the price, before it creates the server.

**Ongoing work:**

- **Nobody updates Meilisearch for you.** It is a downloaded program, not a
  Debian package, so Debian's security updates do not cover it. Update it
  for a reason: a security advisory, or a feature the app needs. The
  scheduled software review, when the team turns it on, reads
  Meilisearch's security advisories through the entry in
  `software_outside_the_distribution.yml`. An update is a change of the pin
  under `custom.meilisearch_search.release`, then a rebuild of the index
  (step 4 explains why).
- **Reboots wait for a person.** Debian security updates for the
  operating system install by themselves. A new kernel needs a reboot.
  Because `search001` is the only server of its pool, the Stack's automatic
  weekly maintenance never reboots it: it reboots only the servers of a
  pool of two or more. MMWatchdog's `no_reboot_waits` check warns after 30
  days that a reboot waits on `search001`. Then the coding agent runs
  `./server_management_scripts/run_mmx_on_util01 run reboot_servers_after_updates`
  inside the maintenance window (`maintenance_window` in
  `mmx_project_settings.yml`, Wednesday 03:00 UTC for 120 minutes by
  default). Outside the window, the run skips `search001` and says when
  the window opens. To reboot it outside the window, add
  `--var reboot_the_only_server_of_a_pool_outside_the_maintenance_window=true`
  to the same command. The index is on disk, so it survives a reboot.
  Search is down for a minute or two while the server restarts.
- The first `every_server` run after you add the new env settings and the
  key restarts the app containers on each app server (and jobs server), one
  server at a time, as any change to an app's settings does.
- **One server, one index.** With a second server (`search002`), each
  server would hold its own index, and the app would have to write to both
  and choose one to ask. This recipe covers one server. A bigger pool needs
  changes in the app, and it is a different recipe.

## Data, security, and backups

**Stateless, because Postgres keeps every row.** `search001` keeps an
index on disk, under `/var/lib/meilisearch/index/`, but nothing in it is
the only copy of anything. The app can delete the whole index and write it
again from Postgres. So this recipe has no backup and no restore drill.
The index is rebuilt in three cases:

- after `search001` is replaced or rebuilt,
- after a Meilisearch release change (the role starts the new release with
  an empty index, step 4),
- whenever the index and Postgres disagree, as a repair.

Step 8 shows the rebuild command. Run it once after the first apply, and
time it: that time is how long search stays empty after a replacement.
The app should keep working while the index is empty or `search001` is
down, for example by falling back to Postgres search, or by showing
"Search is updating, try again in a few minutes".

**Never put a value that exists only in Meilisearch into this index.** If
the app needs that, keep it in Postgres first.

Replace a lost `search001` by adding a new server with
[Add a server](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/add_a_server.md)
(your systems repository has its own copy under `operating_procedures/`),
then run the rebuild command. The triage agent's replacement playbooks
replace only app, jobs, and load-balancer servers, so a person replaces a
failed `search001`.

**Network.** Meilisearch listens on one address only. This recipe sets it
to `search001`'s WireGuard address (`private_ip`, `10.20.6.1`), port
`7700`. It never listens on `0.0.0.0` or on the public address, and the
recipe opens no public port. Because Meilisearch cannot also listen on
`127.0.0.1`, MMWatchdog on `search001` checks `http://10.20.6.1:7700/health`.
That request never leaves the server: Linux delivers a request to the
server's own address over the loopback interface, which the firewall
allows.

| Connection | Where it comes from |
| --- | --- |
| WireGuard peers between `app_servers` and `search_servers` | One line in `connections_between_server_pools` |
| UFW: TCP `7700` on `search001`, from every app server | The same line |
| The same for `jobs_servers` | A second line, when the team has jobs servers. The job that copies changed rows runs in the app's job container. |
| MMWatchdog on `search001` to Meilisearch | Inside `search001`, over the loopback interface, so it needs no rule |

The pools talk over WireGuard, which already encrypts the traffic, so
Meilisearch itself runs plain HTTP, with no TLS.

**Master key.** Meilisearch refuses every request but `/health` without a
key, when it runs with `MEILI_ENV=production`. Its master key is one vault
key, `shop_MEILISEARCH_MASTER_KEY`, which the person's
`set-up-outside-services secrets` command (run as `ssh desk01-secrets`)
makes at random, without showing it to anyone. It reaches two places and
never Git:

- `search001`'s Meilisearch settings, `/etc/meilisearch/meilisearch.env`
  (mode `0600`, owner `root`). systemd reads the file as root before it
  starts Meilisearch as the `meilisearch` account.
- The app's own secrets file, `/etc/shop/shop.env`, as
  `MEILISEARCH_MASTER_KEY`, which the Stack already writes for every secret
  in `secrets_from_vault`.

The app uses the master key directly. Only the app's servers can reach
Meilisearch, and no browser talks to it: every search goes through the app.
If the app later sends a key to browsers, it creates a search-only key
with Meilisearch's `/keys` route and never sends the master key.

> [!NOTE]
> **Why the vault key is `shop_MEILISEARCH_MASTER_KEY` and not a `custom_`
> name.** The person's command, `set-up-outside-services secrets`, makes
> only the keys that the apps list under `secrets_from_vault`. It refuses
> a key that no app lists, so a key such as `custom_meilisearch_master_key`
> would have no way into the vault without the coding agent seeing the
> value. Listing the key under the app that uses the search server is the
> way the Stack supports. The cost: one app owns the key. This recipe
> covers one app.

**The program.** The role downloads Meilisearch's release file from
GitHub at the pinned version, and MMX checks its SHA-256 before it
installs the file. MMX refuses a file whose SHA-256 differs. Nothing is
piped from the internet into a shell. The coding agent reads the SHA-256
from Meilisearch's GitHub release and checks it against the downloaded
file before committing the pin (step 2).

**The service.** Meilisearch runs as its own `meilisearch` account, with no
login shell, under a hardened systemd unit: no new privileges, no Linux
capabilities, a read-only view of the system except
`/var/lib/meilisearch`, no access to home directories or devices, and only
internet sockets. Analytics that Meilisearch would otherwise send to its
makers are turned off (`MEILI_NO_ANALYTICS=true`).

**MMWatchdog.** One new file, `mmwatchdog_checks/custom_meilisearch.yml`,
with two check groups. Both names use underscores only, so they match
`^[a-z0-9_]+$` and the triage agent may run `mmwatchdog check-now` on them:

- `custom_meilisearch_search`: `meilisearch.service` is active, and
  `GET http://10.20.6.1:7700/health` answers `200` with `available` in the
  body. Both are `warn`: a search outage hurts the search page, but the app
  keeps working and no data is lost. MMHotline gives the triage agent 15
  minutes (`warn_waits_for_the_triage_agent_minutes`) to look before a
  warning reaches a person.
- `custom_meilisearch_search_capacity`: CPU below 70% and memory below 75%,
  copied from the jobs servers' limits.

Disk space is already checked on every server by `every_server.yml`.

**Files that stay as they are.** The recipe touches no vault key but its
own, no `sudoers`, no `ssh/`, and no file that the systems desk update
(`ssh desk01-update`) watches, so the coding agent has no reason to stop
and ask for those. It does change three things that the team owns, outside
the extension block: the app's entry under `apps:` in
`mmx_project_settings.yml`, three lines in the `app_secrets:` lists of
`playbooks/every_server.yml` (step 3), and one entry in
`software_outside_the_distribution.yml` (step 2). A later Stack upgrade
merges these files with `--3way`, so those lines survive unless upstream
changes the same lines. Record them under `## Custom extensions` in your
systems repository's `AGENTS.md`.

## Apply steps

> [!WARNING]
> **This recipe adds a new server and a vault key**, and changes three
> team-owned files outside the extension block: the app's `apps:` entry in
> `mmx_project_settings.yml`, `app_secrets:` lines in
> `playbooks/every_server.yml`, and `software_outside_the_distribution.yml`.
> The coding agent tells the person all of this, with the new server's
> monthly price, and waits for yes before it starts. It touches no
> `sudoers`, no `ssh/`, and no file that the Stack's systems desk update
> (`ssh desk01-update`) watches.

Read the [Add a new kind of server pool](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/add_a_new_kind_of_server_pool.md)
procedure in your systems repository first: this recipe is its six
decisions, written out for Meilisearch. Then follow it, section by section.
Each step says what the coding agent adapts to your system.

**The coding agent adapts these values:** the app's name (`shop` below),
the next free address block (`10.20.6.0/24`, if `10.20.6.x` is taken; then
change `10.20.6.1` everywhere below, including the check file), the
server's `server_type` and `location` (use the same `location` as the app
servers'), the Meilisearch release and its SHA-256, and
`max_indexing_memory`.

### 1. The pool, in `inventories/servers.yml`

Add the address block under `vars.private_ip_ranges`:

```yaml
# inventories/servers.yml, under vars.private_ip_ranges
    search_servers: 10.20.6.0/24
```

Add the connections under `vars.connections_between_server_pools`. Add the
second line only when the team has jobs servers:

```yaml
# inventories/servers.yml, under vars.connections_between_server_pools
    - from_pool: app_servers
      to_pool: search_servers
      tcp_ports: [7700]
      why: The apps search the Meilisearch index on the search servers.
    - from_pool: jobs_servers
      to_pool: search_servers
      tcp_ports: [7700]
      why: The apps' job containers copy changed rows into the Meilisearch index.
```

Add the flag among the other `is_..._server` flags in the top-level `vars`.
No role reads this flag today. It records what kind of pool this is, for
later playbooks and for the next coding agent, as the pool procedure asks:

```yaml
# inventories/servers.yml, in vars, beside the other is_..._server flags
  is_search_server: false
```

Add the group at the end of `groups:`, with no server yet:

```yaml
# inventories/servers.yml, under groups
  # Meilisearch, from the meilisearch-search-pool recipe. search001 is added
  # with operating_procedures/add_a_server.md after mmx validate passes.
  search_servers:
    nodes: []
    vars:
      is_search_server: true
      mmwatchdog_check_files: [every_server.yml, custom_meilisearch.yml]
```

Add the pool's row to the table "Server names and private addresses" in
your systems repository's `AGENTS.md`: `search001` | `search_servers` |
`10.20.6.N`.

### 2. The pinned release and the setting, in `mmx_project_settings.yml`

**First choose the release and verify its SHA-256.** Use the newest stable
release on [Meilisearch's releases page](https://github.com/meilisearch/meilisearch/releases),
and the Community edition file, `meilisearch-linux-amd64` (or
`meilisearch-linux-aarch64` for an Arm server). Never use the files whose
names start with `meilisearch-enterprise-`: they are under a different
license. On the systems desk, in the coding agent's checkout, with the
release's tag in place of `v1.58.0`:

```sh
# GitHub's record of the file's SHA-256, taken when Meilisearch uploaded it:
curl -fsSL https://api.github.com/repos/meilisearch/meilisearch/releases/tags/v1.58.0 \
  | python3 -c 'import json,sys; print([a["digest"] for a in json.load(sys.stdin)["assets"] if a["name"] == "meilisearch-linux-amd64"][0])'
# The SHA-256 of the file as it downloads today:
curl -fsSL -o /tmp/meilisearch-linux-amd64 https://github.com/meilisearch/meilisearch/releases/download/v1.58.0/meilisearch-linux-amd64
sha256sum /tmp/meilisearch-linux-amd64
```

**Check:** the first command prints `sha256:` and 64 hex digits, and
`sha256sum` prints the same 64 digits. If they differ, stop and tell the
person: do not commit the pin. Copy the 64 digits into `sha256` below.
Then remove `/tmp/meilisearch-linux-amd64`.

Put the settings between the `# --- Custom extensions ---` lines. Replace
`custom: {}` with the first form below. If `custom:` already has other
keys, add only the `meilisearch_search:` key under it:

```yaml
# mmx_project_settings.yml, between the Custom extensions lines
  custom:
    meilisearch_search:
      # The Meilisearch release that search001 runs, from
      # https://github.com/meilisearch/meilisearch/releases. Change it only for
      # a reason: a security advisory, or a feature the app needs. A change
      # starts the new release with an empty index; then run the app's rebuild
      # command (recipe meilisearch-search-pool, step 4).
      release:
        version: v1.58.0
        download_url: https://github.com/meilisearch/meilisearch/releases/download/v1.58.0/meilisearch-linux-amd64
        # The 64 hex digits the coding agent verified in step 2 of the recipe.
        sha256: "REPLACE_WITH_THE_VERIFIED_SHA256_OF_meilisearch-linux-amd64"
      # The most memory Meilisearch may use while it indexes new documents.
      # Reason for 1024Mb: on a 4 GB server it leaves room for the index's
      # own memory use and the operating system, under the 75% memory check.
      # Without a limit, Meilisearch uses up to two thirds of the server's
      # memory. Raise it on a bigger server when indexing is slow.
      max_indexing_memory: 1024Mb
```

The placeholder is not a SHA-256, so the run's download step fails on it
and nothing installs until the verified digits replace it.

Add the program to `software_outside_the_distribution.yml`, under
`software_outside_the_distribution:`, so the scheduled software review and
the triage agent can read Meilisearch's advisories. Its pin lives under
`custom:` rather than `stack_software`, because it comes from a recipe:

```yaml
# software_outside_the_distribution.yml, under software_outside_the_distribution
  meilisearch:
    # From the meilisearch-search-pool recipe; pinned under
    # custom.meilisearch_search.release in mmx_project_settings.yml.
    installed_on_server_groups: [search_servers]
    installed_from: downloaded_binary
    installed_version_command: meilisearch --version
    releases_page: https://github.com/meilisearch/meilisearch/releases
    security_advisories_page: https://github.com/meilisearch/meilisearch/security/advisories
```

### 3. The master key, through the app's `secrets_from_vault`

Add the connection setting and the secret to the app's entry under `apps:`
in `mmx_project_settings.yml`. Add each line under the key that already
exists (`env:` and `secrets_from_vault:`):

```yaml
# mmx_project_settings.yml, in apps.shop.env
        MEILISEARCH_URL: http://10.20.6.1:7700
```

```yaml
# mmx_project_settings.yml, in apps.shop.secrets_from_vault
        MEILISEARCH_MASTER_KEY:
          where_the_value_comes_from: generated_by_the_setup
```

The Stack writes `MEILISEARCH_URL` to the app's plain settings file, and
`MEILISEARCH_MASTER_KEY` to its secrets file, on every server that runs the
app. The key is only letters and digits, and 64 characters long, which is
more than the 16 bytes Meilisearch requires in production.

**Staging.** `staging01`, if the team has it, has no connection to
`search001` in this recipe, so it must never try production's `10.20.6.1`.
The app's `env:` applies to staging too, unless `staging_env:` replaces a
name. Replace it with an empty value, under the app's existing
`staging_env:` key:

```yaml
# mmx_project_settings.yml, in apps.shop.staging_env
        MEILISEARCH_URL: ""
```

The app must then treat an empty `MEILISEARCH_URL` as "no search server"
and use Postgres search. If staging needs a real search server, the person
decides to add a small one for it. Ask the person.

**Pass the secret to the servers.** The Stack gives each server only the
secrets that `app_secrets:` names in `playbooks/every_server.yml`. Without
a line there, `MEILISEARCH_MASTER_KEY` never reaches `/etc/shop/shop.env`.
Add one line to each of the three `app_secrets:` lists, in the stages
`jobs_server`, `app_server`, and `app_server_on_staging01`, beside the
app's other secrets. Staging reads its own key, which the app ignores
because `MEILISEARCH_URL` is empty there:

```yaml
# playbooks/every_server.yml, in the app_secrets of jobs_server and app_server
            shop_MEILISEARCH_MASTER_KEY: "{{ .secrets.shop_MEILISEARCH_MASTER_KEY }}"
```

```yaml
# playbooks/every_server.yml, in the app_secrets of app_server_on_staging01
            shop_MEILISEARCH_MASTER_KEY: "{{ .secrets.staging_shop_MEILISEARCH_MASTER_KEY }}"
```

These three lines are outside the `# --- Custom extensions ---` lines.
Keep them in the same place as the app's other `shop_...` secrets.

Commit and push. Then the person makes the key on the laptop:

```sh
ssh desk01-secrets
```

The command makes `shop_MEILISEARCH_MASTER_KEY` at random and pushes the
vault. The coding agent never opens it. If the team has staging01, the
command also makes `staging_shop_MEILISEARCH_MASTER_KEY`.

**Check:** the key exists. On the laptop, run
`ssh desk01-agent sudo -n -u servers-mmx run-mmx-on-the-servers secrets usage`
and read that `shop_MEILISEARCH_MASTER_KEY` is listed and not `not defined`.

### 4. The role, `roles/custom_meilisearch_server/main.yml`

The index lives in a folder named for the release, such as
`/var/lib/meilisearch/index/v1.58.0`. A new release therefore starts with
an empty index, and the role then deletes the earlier release's folder.
Reason: Meilisearch can refuse an index that an older release wrote, and
an index rebuilt from Postgres is always right. So after a release change,
run the app's rebuild command (step 8).

```yaml
# roles/custom_meilisearch_server/main.yml
# Meilisearch on the search servers, from the meilisearch-search-pool recipe.
# Meilisearch comes from its own GitHub release, pinned by version and
# SHA-256 under custom.meilisearch_search.release in mmx_project_settings.yml.
# MMX checks the SHA-256 before it installs the file.
#
# Meilisearch listens only on the server's WireGuard address, never on
# 0.0.0.0. The apps reach it over WireGuard at private_ip:7700 (the firewall
# lines come from connections_between_server_pools).
#
# Postgres keeps every row; the index is a copy that the app rebuilds from
# Postgres. Each release gets its own empty index folder, and the earlier
# release's folder is deleted, so losing this server loses no data.
inputs:
  private_ip:                               # vars.private_ip: this server's WireGuard address
    type: string
    required: true
  release:                                  # vars.custom.meilisearch_search.release: version, download_url, and sha256
    type: mapping
    required: true
  max_indexing_memory:                      # vars.custom.meilisearch_search.max_indexing_memory, such as 1024Mb
    type: string
    required: true
  meilisearch_master_key:                   # the vault key <app>_MEILISEARCH_MASTER_KEY
    type: string
    required: true
    secret: true

node_tasks:
  - id: create_the_meilisearch_group
    group:
      name: meilisearch
      system: true
  - id: create_the_meilisearch_account
    user:
      name: meilisearch
      system: true
      primary_group: meilisearch
      home: /var/lib/meilisearch
      shell: /usr/sbin/nologin
      create_home_directory: false

  - id: create_the_meilisearch_program_directory
    directory:
      path: /usr/local/lib/meilisearch
      owner: root
      group: root
      permissions_mode: "0755"
  - id: create_the_meilisearch_releases_directory
    directory:
      path: /usr/local/lib/meilisearch/releases
      owner: root
      group: root
      permissions_mode: "0755"
  - id: create_the_directory_of_this_release
    directory:
      path: "/usr/local/lib/meilisearch/releases/{{ .inputs.release.version }}"
      owner: root
      group: root
      permissions_mode: "0755"
  - id: create_the_meilisearch_data_directory
    directory:
      path: /var/lib/meilisearch
      owner: meilisearch
      group: meilisearch
      permissions_mode: "0750"
  - id: create_the_meilisearch_index_directory
    directory:
      path: /var/lib/meilisearch/index
      owner: meilisearch
      group: meilisearch
      permissions_mode: "0750"
  - id: create_the_index_directory_of_this_release
    directory:
      path: "/var/lib/meilisearch/index/{{ .inputs.release.version }}"
      owner: meilisearch
      group: meilisearch
      permissions_mode: "0750"
  # Meilisearch writes large temporary files while it indexes. Debian 13's
  # /tmp is in memory, so the temporary files go to disk here instead.
  - id: create_the_meilisearch_temporary_directory
    directory:
      path: /var/lib/meilisearch/tmp
      owner: meilisearch
      group: meilisearch
      permissions_mode: "0750"
  - id: create_the_meilisearch_settings_directory
    directory:
      path: /etc/meilisearch
      owner: root
      group: root
      permissions_mode: "0700"

  - task_block:
      id: meilisearch
      changes:
        - id: download_the_meilisearch_release
          download:
            url: "{{ .inputs.release.download_url }}"
            sha256: "{{ .inputs.release.sha256 }}"
            path: "/usr/local/lib/meilisearch/releases/{{ .inputs.release.version }}/meilisearch"
            owner: root
            group: root
            permissions_mode: "0755"
        - id: use_the_meilisearch_release_program
          symlink:
            path: /usr/local/bin/meilisearch
            target: "/usr/local/lib/meilisearch/releases/{{ .inputs.release.version }}/meilisearch"
        - id: write_the_meilisearch_settings
          file:
            path: /etc/meilisearch/meilisearch.env
            # The file holds the master key. systemd reads it as root before
            # it starts Meilisearch, so only root reads it.
            owner: root
            group: root
            permissions_mode: "0600"
            content: |
              # Managed by MMX from roles/custom_meilisearch_server/main.yml in the systems repository.
              # production refuses to start without a master key of 16 bytes or more.
              MEILI_ENV=production
              # Only the WireGuard address: never 0.0.0.0.
              MEILI_HTTP_ADDR={{ .inputs.private_ip }}:7700
              MEILI_MASTER_KEY={{ .inputs.meilisearch_master_key }}
              MEILI_DB_PATH=/var/lib/meilisearch/index/{{ .inputs.release.version }}/data.ms
              MEILI_DUMP_DIR=/var/lib/meilisearch/index/{{ .inputs.release.version }}/dumps
              MEILI_SNAPSHOT_DIR=/var/lib/meilisearch/index/{{ .inputs.release.version }}/snapshots
              MEILI_MAX_INDEXING_MEMORY={{ .inputs.max_indexing_memory }}
              MEILI_NO_ANALYTICS=true
              TMPDIR=/var/lib/meilisearch/tmp
        - id: write_the_meilisearch_unit
          systemd_unit:
            name: meilisearch.service
            content: |
              # Managed by MMX from roles/custom_meilisearch_server/main.yml in the systems repository.
              [Unit]
              Description=Meilisearch search engine (meilisearch-search-pool recipe)
              # Meilisearch listens on this server's WireGuard address, which wg0 holds.
              After=network-online.target wg-quick@wg0.service
              Wants=network-online.target wg-quick@wg0.service

              [Service]
              Type=simple
              User=meilisearch
              Group=meilisearch
              EnvironmentFile=/etc/meilisearch/meilisearch.env
              WorkingDirectory=/var/lib/meilisearch
              ExecStart=/usr/local/bin/meilisearch
              Restart=on-failure
              RestartSec=5s
              LimitNOFILE=65536
              UMask=0077
              # Hardening: Meilisearch writes only under /var/lib/meilisearch.
              NoNewPrivileges=yes
              CapabilityBoundingSet=
              AmbientCapabilities=
              ProtectSystem=strict
              ReadWritePaths=/var/lib/meilisearch
              ProtectHome=yes
              PrivateTmp=yes
              PrivateDevices=yes
              ProtectKernelTunables=yes
              ProtectKernelModules=yes
              ProtectKernelLogs=yes
              ProtectControlGroups=yes
              ProtectClock=yes
              ProtectHostname=yes
              RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
              RestrictNamespaces=yes
              RestrictRealtime=yes
              RestrictSUIDSGID=yes
              LockPersonality=yes
              SystemCallArchitectures=native

              [Install]
              WantedBy=multi-user.target
      activate:
        - id: run_meilisearch
          systemd_service:
            name: meilisearch
            state: running
            start_at_boot: true
            refresh: restart
      verify:
        - id: wait_until_meilisearch_answers_on_the_wireguard_address
          wait_for:
            url_responds: "http://{{ .inputs.private_ip }}:7700/health"
            response_body_contains: available
            wait_at_most: 60s

  # After the restart, so the running release never loses its folder.
  - id: remove_the_index_of_earlier_releases
    directory:
      path: /var/lib/meilisearch/index
      delete_everything_inside_except: ["{{ .inputs.release.version }}"]
  - id: remove_earlier_meilisearch_releases
    directory:
      path: /usr/local/lib/meilisearch/releases
      delete_everything_inside_except: ["{{ .inputs.release.version }}"]
```

If Meilisearch fails to start after a release change, read
`journalctl -u meilisearch -n 50` on `search001`. A new release can need
something one hardening line blocks. Remove only the line the error names,
with a comment that says why, and never the `ProtectSystem`,
`NoNewPrivileges`, or `CapabilityBoundingSet` lines.

### 5. The fleet stage, in `playbooks/every_server.yml`

Put the stage between the `# --- Custom extensions (start) ---` and
`# --- Custom extensions (end) ---` lines, which sit before the stage
`mmwatchdog_joins_the_fleet_hub_after_the_roles`, so the checks find
Meilisearch running. Keep the boundary comments intact.

```yaml
# playbooks/every_server.yml, between the Custom extensions lines
  - id: custom_meilisearch_search_server
    nodes: search_servers
    skip_when_no_nodes_are_selected: true     # a system with no search server yet
    max_nodes_at_once: 1
    on_node_failure: stop_fleet_stage
    node_tasks:
      - role: custom_meilisearch_server
        inputs:
          private_ip: "{{ .vars.private_ip }}"
          release: "{{ .vars.custom.meilisearch_search.release }}"
          max_indexing_memory: "{{ .vars.custom.meilisearch_search.max_indexing_memory }}"
          meilisearch_master_key: "{{ .secrets.shop_MEILISEARCH_MASTER_KEY }}"
```

### 6. The check file, `mmwatchdog_checks/custom_meilisearch.yml`

```yaml
# mmwatchdog_checks/custom_meilisearch.yml
# Managed by MMX from mmwatchdog_checks/custom_meilisearch.yml in the systems repository.
# Meilisearch on the search servers, from the meilisearch-search-pool recipe.
# A search outage hurts the search page but loses no data, because Postgres
# keeps every row and the app falls back while the index is away. So every
# check here is warn. To be woken for a check, set that check's
# alert_severity to sos. Each value has its reason beside it; change a value
# only with a reason of your own.
check_groups:
  # Group names use underscores only, so triage's mmwatchdog check-now can run them.
  custom_meilisearch_search:
    check_every: 1m
    time_limit_per_run: 10s
    # 3 minutes ignores a restart in progress, such as a release change.
    alert_after_failing_for: 3m
    recovered_after_healthy_for: 1m
    checks:
      # Reason for warn: systemd restarts Meilisearch after a crash; the warning means it did not stay up.
      meilisearch_runs:
        systemd_unit_state:
          systemd_unit: meilisearch.service
          fail_when: the_unit_is_not_active
        alert_severity: warn
      # /health needs no key. Reason for 10.20.6.1 and not 127.0.0.1:
      # Meilisearch listens on one address, the WireGuard address, and a
      # request from the server to its own address stays on the loopback
      # interface, so it needs no firewall rule. Change the address with the
      # pool's address block.
      meilisearch_answers_health:
        http:
          url: http://10.20.6.1:7700/health
          expected_http_status_codes: [200]
          response_body_contains: available
        alert_severity: warn

  # Each reading covers the 5 minutes since the previous reading. A warning
  # goes out after 15 minutes past a limit.
  custom_meilisearch_search_capacity:
    check_every: 5m
    time_limit_per_run: 10s
    alert_after_failing_for: 15m
    recovered_after_healthy_for: 5m
    checks:
      # Reason for 70%: the same limit as the jobs servers, so a pool keeps 30% of CPU as headroom.
      # A long rebuild can pass it for a while; a steady reading above it means a bigger server.
      cpu_is_below_70_percent:
        node_resource: cpu
        fail_when_measurement_above:
          cpu_used_percent: 70
        alert_severity: warn
      # Reason for 75%: above it, searches slow down and indexing may fail.
      # Lower max_indexing_memory, or move to a server with more memory.
      memory_is_below_75_percent:
        node_resource: memory
        fail_when_measurement_above:
          memory_used_percent: 75
        alert_severity: warn
```

### 7. Add the server, then apply

1. Run `mmx validate`, commit, and push.
   **Check:** `mmx validate` passes.
2. Add `search001` with `operating_procedures/add_a_server.md`: name
   `search001`, group `search_servers`, `private_ip: 10.20.6.1`, and the
   `server_type` and `location` that the provider script's receipt
   records. Ask the person first, with the monthly price.
   **Check:** the checks of `add_a_server.md`. The run applies
   `custom_meilisearch_search_server` and joins MMWatchdog to the fleet hub.
3. Preview and run `every_server`, as the Stack's "Making a change" says:
   push, `dryrun`, then run.
   **Check:** the dryrun proposes only `search001`'s changes, the changes
   to the firewall and WireGuard of the app servers (and the jobs
   servers), and the new `MEILISEARCH_` settings in the app's settings and
   secrets files, which restart the app containers.

### 8. Let the app use it: sync and rebuild from Postgres

The app needs two pieces of code. Use Meilisearch's official client
library for the app's language, with `MEILISEARCH_URL` and
`MEILISEARCH_MASTER_KEY`.

**A. Copy each change through a job, after the database commit.** In the
same database transaction that inserts, updates, or deletes a searchable
row, add a job to the app's own Postgres job queue, such as "update the
search document of product 42". The job runs in the app's job container,
reads the row's current state from Postgres, and sends it to Meilisearch
(`POST /indexes/products/documents`), or deletes the document when the row
is gone. Reasons:

- The job reads the row when it runs, so a retried or late job always
  sends the newest state.
- A failed request to Meilisearch never rolls back the customer's change,
  and the job retries it.
- Never send to Meilisearch inside the database transaction: if the
  transaction rolls back, Meilisearch would keep a row that does not exist.

**B. A rebuild command that writes the whole index from Postgres,** such
as `bin/rebuild-search-index`. It builds a fresh index beside the live one
and swaps them in one step, so searches keep working during a repair:

1. Create the index `products` if it does not exist, and create
   `products_rebuild` with the same settings (searchable, filterable, and
   sortable attributes, synonyms, ranking rules), from the app's code.
2. Read the rows from Postgres in batches of a few thousand, ordered by
   primary key (`where id > $last_id order by id limit 5000`), and send
   each batch to `POST /indexes/products_rebuild/documents?primaryKey=id`.
3. Wait until Meilisearch reports every task of the rebuild as
   `succeeded` (`GET /tasks?indexUids=products_rebuild`). Stop with an
   error on any `failed` task.
4. Check that the document count of `products_rebuild`
   (`GET /indexes/products_rebuild/stats`) equals the row count in
   Postgres.
5. Swap them in one step:
   `POST /swap-indexes` with `[{"indexes": ["products", "products_rebuild"]}]`.
6. Delete `products_rebuild`, which now holds the old index.

Jobs from part A that run during the rebuild write to `products`, the
old index, and the swap throws those writes away. After the swap, the
command re-reads the rows that changed since it started
(`where updated_at >= $started_at`) and sends them again. That closes
the gap.

Deploy the app as the Stack says. The app must keep working when
Meilisearch is empty or down, because Postgres is the source of truth.

Then run the rebuild once, in the app's job container, on the server that
runs it (`jobs001`, or `app001` when the job containers run on the app
servers), and note how long it took:

```sh
./server_management_scripts/run_mmx_on_util01 run-command --nodes jobs001 -- podman exec shop-jobs bin/rebuild-search-index
```

**Check:** the command ends with exit code 0, and its last line reports
equal counts in Postgres and Meilisearch.

Run the same command after a Meilisearch release change, after
`search001` is replaced, and whenever a search result disagrees with
Postgres. If the team wants a regular repair, run it weekly with the
app's scheduler, or with the
[scheduled tasks recipe](scheduled-tasks.md).

### 9. The records

Copy this recipe to `custom_recipes/meilisearch-search-pool.md` in your
systems repository, with `source_url`, `source_commit` (the commit you
read), and `applied_on` (the UTC date of the applying commit) at the top,
as the Stack's "Using a recipe" says. Then add the entry to
`custom_extensions:` in `monkeymaxxing_stack_checklist.yml`:

```yaml
# monkeymaxxing_stack_checklist.yml, in custom_extensions
  - id: meilisearch-search-pool
    title: Add a Meilisearch search server
    recipe: services/meilisearch-search-pool.md
    source_url: https://github.com/monkeymaxxing/monkeymaxxing-recipes/blob/<SHA>/services/meilisearch-search-pool.md
    source_commit: "<SHA>"
    applied_on: "2026-11-25"
    state: done
    verification: "Meilisearch listens only on 10.20.6.1:7700; refuses requests without the key; custom_meilisearch_search is healthy; a rebuild of 120,000 products took 4 minutes."
```

Replace `<SHA>` with the full commit you read, the date with the UTC date
of the applying commit, and the `verification` text with what you
measured. Also add one line about the pool, and the time a rebuild takes,
under `## Custom extensions` in your systems repository's `AGENTS.md`, and
`search001` to the README's list of servers.

## Verification check

Run these on the laptop, after the apply steps. They only read. The laptop
reaches only the systems desk, so each command goes through
`ssh desk01-agent`. It runs in the desk's checkout of your systems
repository, where `ssh -F ssh/config` reaches the servers. The coding agent
never reads the master key, so none of these commands shows it.

**1. The firewall and WireGuard on `search001`:**

```sh
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.6.1 "ufw status verbose; ufw show added; wg show wg0 allowed-ips"'
```

Expect the default `deny (incoming)`. Port `7700/tcp` is allowed from the
app servers' addresses only, such as `10.20.1.1` (and the jobs servers'
addresses, if you added the second line). No rule opens `7700` to
`Anywhere`. `wg show wg0 allowed-ips` lists the app servers (and jobs
servers), `util01`, and the systems desks, and no other peer.

**2. Meilisearch listens only where it should, and runs the pinned release:**

```sh
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.6.1 "ss -tlnp | grep 7700; meilisearch --version; systemctl show meilisearch -p User -p NoNewPrivileges"'
```

Expect exactly one listening line, `10.20.6.1:7700`, from `meilisearch`.
The output must have no `0.0.0.0:7700`, no `*:7700`, no `[::]:7700`, and no
public address. `meilisearch --version` prints the version in
`custom.meilisearch_search.release.version`. The unit shows
`User=meilisearch` and `NoNewPrivileges=yes`.

**3. The app server reaches Meilisearch, and Meilisearch refuses a request
with no key.** This sends two requests without a key, so no secret is used.
The lines between the two `EOF` lines run on the app server. The quotes in
`<<'EOF'` stop the laptop and the desk from changing them:

```sh
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.1.1 bash -s' <<'EOF'
timeout 5 bash -c 'exec 3<>/dev/tcp/10.20.6.1/7700 && printf "GET /health HTTP/1.0\r\nHost: 10.20.6.1\r\n\r\n" >&3 && head -n 1 <&3'
timeout 5 bash -c 'exec 3<>/dev/tcp/10.20.6.1/7700 && printf "GET /indexes HTTP/1.0\r\nHost: 10.20.6.1\r\n\r\n" >&3 && head -n 1 <&3'
EOF
```

Expect `HTTP/1.1 200 OK` for `/health`, then `HTTP/1.1 401 Unauthorized`
for `/indexes`. That proves the app server reaches `search001` over
WireGuard and that Meilisearch asks for the key. Run the same lines with
`root@10.20.2.1` (`db01`, a server outside the app pool) in place of
`root@10.20.1.1`. There both requests must fail (for example with `No
route to host`, or by timing out) and must never print `HTTP/1.1`.

**4. The key reached the app server.** This counts the lines that start
with `MEILISEARCH_MASTER_KEY=` and never prints the value:

```sh
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.1.1 "grep -c ^MEILISEARCH_MASTER_KEY= /etc/shop/shop.env"'
```

Expect `1`. A `0` means the `app_secrets` line of step 3 is missing from
the `app_server` stage (or from the `jobs_server` stage, when you run this
on a jobs server).

**5. MMWatchdog sees it healthy:**

```sh
ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.6.1 "mmwatchdog check-now custom_meilisearch_search --json && mmwatchdog status custom_meilisearch_search --json"'
```

Expect both checks, `meilisearch_runs` and `meilisearch_answers_health`,
healthy. The message of `meilisearch_answers_health` reads
`HTTP 200 and configured content match`. Also run
`mmwatchdog status custom_meilisearch_search_capacity --json` the same way
and expect healthy.

**6. The index matches Postgres, and the app searches it.** Run the
rebuild command of step 8 and read its last line: the counts in Postgres
and Meilisearch are equal. Then search for a known product on the live
site, change its name in the app, and search for the new name a few
seconds later: the job of step 8 has copied it. Record in the
`verification` field of the checklist entry what you measured, including
the rebuild's time.

## Clean removal

Take everything out in this order, so no app points at a search server
that is gone. Each step is a commit, pushed and applied as the Stack's
"Making a change" says.

1. **Stop the apps from using it.** Change the app to search with Postgres
   only, remove the sync job and the rebuild command, and deploy. Remove
   `MEILISEARCH_URL` from `apps.shop.env` (and its empty line from
   `apps.shop.staging_env`) and `MEILISEARCH_MASTER_KEY` from
   `apps.shop.secrets_from_vault` in `mmx_project_settings.yml`. Remove the
   three `shop_MEILISEARCH_MASTER_KEY` lines from the `app_secrets:` lists
   of the `jobs_server`, `app_server`, and `app_server_on_staging01` stages
   in `playbooks/every_server.yml`, and take the note about them out of
   `AGENTS.md`. Run `every_server`.
   **Check:** the app's search works, and `/etc/shop/shop.env` has no
   `MEILISEARCH_MASTER_KEY` (the Stack removes it when the key leaves
   `secrets_from_vault`).
2. **Remove `search001`** with `operating_procedures/remove_a_server.md`
   (`server_name: search001`), which takes the server out of service, out
   of the inventory, and out of the peers and firewall rules, and then
   destroys it at the provider. The person agrees to the destroy. The
   index goes with the server. It was only a copy of Postgres rows.
3. **In one commit, remove the rest:**
   - the fleet stage `custom_meilisearch_search_server` from
     `playbooks/every_server.yml` (keep the boundary comments);
   - `roles/custom_meilisearch_server/`;
   - `mmwatchdog_checks/custom_meilisearch.yml`;
   - from `inventories/servers.yml`: the `search_servers` group, the
     `is_search_server` flag, the `search_servers` line in
     `private_ip_ranges`, and the `connections_between_server_pools` lines
     that name `search_servers` (the run refuses a line for a pool that no
     longer exists);
   - `custom.meilisearch_search` from `mmx_project_settings.yml` (leave
     `custom: {}` when nothing else is there);
   - the `meilisearch` entry from `software_outside_the_distribution.yml`;
   - the `custom_extensions:` entry in `monkeymaxxing_stack_checklist.yml`,
     `custom_recipes/meilisearch-search-pool.md`, and the pool's row and
     note in `AGENTS.md` and the README.
4. **Leave the vault key.** `mmx secrets` has no command that deletes a
   key, and the coding agent never opens the vault. Step 1 took
   `MEILISEARCH_MASTER_KEY` out of `secrets_from_vault`, so nothing reads
   or asks for `shop_MEILISEARCH_MASTER_KEY` any more. It stays in
   `secrets_vault.age` as a random key for a server that no longer exists,
   and `mmx secrets list-keys` still lists it. This is the one thing
   removal leaves behind.
5. **Run `every_server`.**
   **Check:** `mmx validate` passes, and the dryrun of `every_server`
   proposes no change. The firewall rules and WireGuard peers for
   `search_servers` are gone from the app servers
   (`ssh desk01-agent 'cd systems_repository && ssh -F ssh/config root@10.20.1.1 "ufw show added; wg show wg0 allowed-ips"'`
   shows no `10.20.6.` address). MMWatchdog on the remaining servers has
   no `custom_meilisearch_search` group (`mmwatchdog status --json`).
