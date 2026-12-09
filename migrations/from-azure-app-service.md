---
id: from-azure-app-service
title: Move from Azure App Service to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves an Azure App Service app and its Azure companions (Azure Database for PostgreSQL Flexible Server, Blob Storage, Service Bus and WebJobs, Key Vault, deployment slots, and Front Door or Application Gateway) to the Monkeymaxxing Stack.
author: monkeymaxxing
---

# Move from Azure App Service to your own system

This guide moves an app running on Azure App Service - along with its companion Azure services - onto the Monkeymaxxing Stack (its multi-server or 1-server setup). App Service runs your code or container on Azure-managed servers sized by an **App Service plan**. Most of the migration work lands in four areas: turning the platform's build into a container image, moving the Flexible Server database, rewriting Blob Storage calls for R2, and replacing WebJobs and Service Bus with a job queue in Postgres.

Unlike the [Amazon ECS](from-ecs.md) and [Fly.io](from-fly.md) guides, this guide has **no example app and no recorded test run**. It is written from Microsoft's documentation, the [shared container procedure](from-any-container-platform.md), and the Stack's [Move a database into the Stack](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_a_database_into_the_stack.md) guide, which covers Azure explicitly. Rehearse every step on copies before moving production.

**Windows apps.** An app on a Windows App Service plan using .NET Framework 4.x (rather than .NET 5 or newer) can't run in a Linux container as-is. Port it to current .NET on Linux and verify it on a Linux App Service plan first; that port is outside this guide. An ASP.NET Core app on a Windows plan usually runs on Linux unchanged, though you should check for Windows-only libraries and file paths.

## What moves directly and what needs adapting

| On Azure | On the Monkeymaxxing Stack | Work |
| --- | --- | --- |
| A custom container from Azure Container Registry | The same `Dockerfile` (or `Containerfile`), built by GitHub Actions and pulled from GitHub's container registry | Little |
| Code deployed to a built-in stack (Node.js, Python, .NET, PHP, Java), built by App Service's Oryx build | A `Containerfile` that builds the same app | Write the `Containerfile` ([Adapt the app](#adapt-the-app-before-the-move)) |
| The startup command | The app's web command | Copy it into the image's `CMD` |
| App settings | The app's `env:` (plain settings) and `secrets_from_vault` (secrets) | Sort each setting: setting or secret |
| Connection strings (`POSTGRESQLCONNSTR_...`, `CUSTOMCONNSTR_...`) | `DATABASE_URL` and the app's own settings | Read the new names |
| Key Vault, and Key Vault references (`@Microsoft.KeyVault(...)`) in app settings | The encrypted vault in the systems repository | The person types each kept value at a hidden prompt. Make new values where you can. |
| Deployment slots and slot swaps | Multi-server setup: `staging01`, and `deploy`, which starts the new release beside the old one and switches when its health check passes. 1-server setup: the same switch on one server, with no staging server. | A slot setting sticks to its own slot: production's values go in `env:` or `secrets_from_vault`, and a staging slot's overrides go in `staging_env:` on the multi-server setup |
| Azure Database for PostgreSQL Flexible Server | PostgreSQL 17 on your own servers, with locked backups | Multi-server setup: logical replication through a temporary relay VM. 1-server setup: `pg_dump` and `pg_restore` in a short downtime. |
| Azure Blob Storage | Cloudflare R2, which speaks the S3 API, not the Blob API | Replace the Blob client with an S3 client, and copy the files with `rclone` |
| WebJobs (continuous and triggered), and Azure Functions timer triggers | The app's jobs command, and the app's scheduler or the [scheduled tasks recipe](../services/scheduled-tasks.md) | Same code, new trigger |
| Service Bus queues, Storage queues | A job queue in Postgres, run by the app's jobs command | Each message handler becomes a job function |
| Managed identity (`DefaultAzureCredential`) | No server login to Azure | Every Azure API the app calls needs a replacement or a stated key (see below) |
| Front Door, Application Gateway, and their web application firewall | Cloudflare, with its own firewall rules, and Cloudflare Tunnel | Move each custom rule that the team still needs |
| Azure DNS, App Service domains, and App Service managed certificates | Cloudflare DNS and Cloudflare's certificate | Move the nameservers before the cutover |
| Scale-out rules on the plan | Always-on app servers, sized for the busiest hour | Size from Azure Monitor's busiest hour |
| Azure Cache for Redis | The [Redis cache recipe](../services/redis-cache-pool.md) (multi-server setup) or the [Redis sidecar recipe](../services/one-server-redis-sidecar.md) (1-server setup) | Only if the app really needs Redis |
| Application Insights, Log Analytics, Azure Monitor alerts | The server's journal, MMWatchdog, and MMHotline | Keep an outside error tracker if the team reads it |

### Things that do not carry over

- **Requests longer than 100 seconds.** App Service's front end ends a
  request after 230 seconds. Cloudflare, which carries every request to the
  Stack, ends a request after 100 seconds on its Free and Pro
  plans and shows error 524. Turn each long request into a job, and let the
  page poll for the result.
- **Uploads larger than 100 MB in one request.** Cloudflare's Free and Pro
  plans refuse them. Send large files straight from the browser to R2 with
  a presigned URL, as the app may already do with Blob Storage SAS URLs.
- **Azure's automatic login for Azure APIs.** On App Service, Azure SDKs
  log in as the app's managed identity. That identity does not exist off
  Azure, so every Azure SDK call fails. List each Azure SDK in the code:
  Blob Storage becomes R2, Service Bus becomes a Postgres queue, and Key
  Vault becomes the Stack's vault. A service the team keeps, such
  as Azure OpenAI or Communication Services email, needs a stated key in
  the vault. A kept Azure service is not a complete exit.
- **The `/home` share.** On Linux App Service, `/home` is network storage
  shared by every instance, and some apps keep uploads there. The Stack's
  containers have read-only file systems, so an app that writes
  to its own disk fails at once, with "read-only file system". Copy those
  files to R2 like the blobs, and change the code to use R2.
- **Microsoft Entra ID logins to the database.** Flexible Server can let
  apps log in with Entra ID tokens through its `pgaadauth` extension. The
  Stack uses a password login for each app's role, which the setup
  makes.
- **Code that reads App Service's own settings,** such as
  `WEBSITE_SITE_NAME`, `WEBSITE_INSTANCE_ID`, or `WEBSITE_HOSTNAME`, or
  that writes logs only to App Service's log stream. Remove those checks,
  and log to standard output.
- **The `x-ms-` request headers** that App Service and Front Door add,
  such as `X-ARR-SSL` or `X-Azure-FDID`. The Stack sends
  `X-Forwarded-Proto` and `X-Forwarded-For` through Caddy.

## What it costs, before and after

Microsoft bills each service separately by the hour. Because Azure's public pricing pages didn't display live rates when this guide was written, the figures below are approximate US list prices. Verify every number in the [Azure pricing calculator](https://azure.microsoft.com/pricing/calculator/) for your region and sizes, and check Cost Management on your own bill to see what you actually run.

A typical small production app on Azure:

| Part | Example | Monthly list price |
| --- | --- | --- |
| App Service plan | Premium v3 `P1v3` on Linux (2 vCPU, 8 GB), which deployment slots and VNet integration need | about $100 to $130 |
| Flexible Server | General Purpose `D2ds_v5` (2 vCores, 8 GB), with zone-redundant high availability (a standby in a second zone, billed as a second server) | about $250 and up |
| Flexible Server storage and backups | 64 GB, with backups beyond the free allowance | about $10 to $20 |
| Front Door, Application Gateway, or a NAT Gateway | Each has an hourly charge and a charge per GB | from about $35 each, and up with traffic |
| **Total** | | **about $350 a month and up** |

The same app on the multi-server setup, at Hetzner list prices from the Stack's
README: an app server, a database server, the utility server, and a key server,
at €5.99 each, about **€24 a month**. A second database server for failover,
like the high-availability standby, adds €5.99. Backups at Backblaze B2 and
files in R2 cost cents for a small app. On the 1-server setup, the app and its
database share one server, **from about $6 a month**, with no standby.

Be honest about the other side:

- **A small app on a Basic plan and a Burstable database can be cheap on
  Azure,** tens of dollars a month, if it needs no slots, no private
  network, and no high availability. Compare against your own bill.
- **Credits and agreements change the picture.** Startup credits or an
  enterprise agreement can make Azure cost less than its list price for a
  while. Plan for the day they end.
- **Sudden spikes are slower to scale.** App Service adds instances
  directly from scale-out rules. On the Stack, when your team enables
  server work for the triage agent, the triage agent can add and remove
  app servers within limits you set (after a 15-minute high-load warning
  window that anyone can stop); without server work, your coding agent
  adds servers when you approve. On the 1-server setup, one server handles the
  load. Size for your busiest hour, with 30% to spare.
- **You run the database.** The Stack sets up the backups, the
  restore drills, and the alerts, but the servers are in your account. On
  the multi-server setup with two database servers, automatic weekly maintenance
  handles routine database updates with a brief switchover; a lone
  database server waits for a person (with a 30-day reminder).

## Collect the source facts

Before you change anything, save what Azure runs, in a protected inventory
directory outside Git. Sign in with `az login`, choose the subscription,
and set `RG` to the resource group, `WEBAPP` to the app's name, `PLAN` to
its plan, and `PG_SERVER` to the Flexible Server's name:

```sh
umask 077
mkdir -p /secure/azure-app-service-inventory && cd /secure/azure-app-service-inventory
az resource list --resource-group "$RG" --output json > resources.json
az webapp show --resource-group "$RG" --name "$WEBAPP" --output json > webapp.json
az webapp config show --resource-group "$RG" --name "$WEBAPP" --output json > webapp-config.json
az appservice plan show --resource-group "$RG" --name "$PLAN" --output json > plan.json
# App setting and connection string NAMES only. The plain list commands print their values, so never save or print them:
az webapp config appsettings list --resource-group "$RG" --name "$WEBAPP" --query "[].{name:name, slot_setting:slotSetting}" --output json > app-setting-names.json
az webapp config connection-string list --resource-group "$RG" --name "$WEBAPP" --query "[].{name:name, type:type}" --output json > connection-string-names.json
az webapp deployment slot list --resource-group "$RG" --name "$WEBAPP" --query "[].name" --output json > slots.json
az webapp webjob continuous list --resource-group "$RG" --name "$WEBAPP" --output json > webjobs-continuous.json
az webapp webjob triggered list --resource-group "$RG" --name "$WEBAPP" --output json > webjobs-triggered.json
az webapp config hostname list --resource-group "$RG" --webapp-name "$WEBAPP" --output json > hostnames.json
az postgres flexible-server show --resource-group "$RG" --name "$PG_SERVER" --output json > postgres-server.json
az postgres flexible-server parameter show --resource-group "$RG" --server-name "$PG_SERVER" --name azure.extensions --output json > postgres-allowed-extensions.json
az postgres flexible-server firewall-rule list --resource-group "$RG" --name "$PG_SERVER" --output json > postgres-firewall-rules.json
az storage account list --resource-group "$RG" --output json > storage-accounts.json
az servicebus namespace list --resource-group "$RG" --output json > servicebus-namespaces.json
az keyvault list --resource-group "$RG" --output json > key-vaults.json
az network dns zone list --resource-group "$RG" --output json > dns-zones.json
```

For each Service Bus namespace, save its queues with
`az servicebus queue list --resource-group "$RG" --namespace-name NAMESPACE`.
For each key vault, save the secret names with
`az keyvault secret list --vault-name VAULT --query "[].name"`, which lists
names only. Repeat for each slot (`--slot NAME`) and each resource group
the app uses. These commands save names and settings, never secret values.

From the saved files and the code, record:

- **App:** the runtime stack and version (`linuxFxVersion` in
  `webapp-config.json`), or the container image; the startup command; the
  health check path; the plan's size and instance count; every app setting
  and connection string name, marked **setting** or **secret**, and
  whether it is a slot setting; and each Key Vault reference.
- **Peak load:** in Azure Monitor, the busiest hour of the last month for
  the plan's instance count and CPU percentage. Peak vCPUs in use are
  instance count × vCPUs per instance × CPU use. Give the app servers at
  least that many vCPUs, plus 30%.
- **Database:** the PostgreSQL version, the network mode (**public access**
  with firewall rules, or **private access** inside a virtual network),
  every database, every extension (`select extname, extversion from
  pg_extension;` in each database), the roles, and the size. The Stack
  runs PostgreSQL 17. A server on PostgreSQL 18 needs a compatibility
  check first. Azure-only extensions, such as `azure`, `pgaadauth`, and
  `azure_storage`, do not exist on Debian: decide about each before you
  copy anything. Leave out Azure's own databases, such as
  `azure_maintenance` and `azure_sys`.
- **Files:** each storage account and container, its size, whether any
  container allows anonymous reads, and how the app links to files (SAS
  URLs, public URLs, or through the app). Also any files the app keeps
  under `/home`.
- **Background work:** each WebJob (continuous or triggered, and the
  schedule in its `settings.job`, which uses six fields with seconds first,
  in UTC unless `WEBSITE_TIME_ZONE` is set), each Functions timer trigger,
  each Service Bus or Storage queue with its dead-letter queue, and what
  sends to each.
- **Azure APIs:** each Azure SDK in the code, and the managed identity's
  role assignments.
- **Domains:** where each domain's DNS is today (Azure DNS, an App Service
  domain, a registrar, or Cloudflare), and how it reaches the app (a
  `CNAME` to `*.azurewebsites.net`, Front Door, or Application Gateway).

Mark each item **move**, **replace**, **keep**, or **retire**, with the
reason, as the [shared procedure](from-any-container-platform.md#define-the-boundary)
says.

## Adapt the app before the move

Do this in the app's repository. Where you can, deploy each change to App
Service first, so it is proven before the move.

1. **The app contract.** Read the framework guide for your app in
   [frameworks/](../frameworks/README.md). The app needs separate web,
   migration, and jobs commands, a health URL, logs on standard output, and
   `WEB_CONCURRENCY` for the number of web workers.
2. **The `Containerfile`.** For a custom container, start from the
   existing `Dockerfile`. For a built-in stack, write one that does what
   Oryx did: install the language at the stack's version and the app's
   dependencies, then run the startup command as a user that is not root.
   For example, for a Python app whose startup command is
   `gunicorn --bind 0.0.0.0:8000 shop.wsgi`:

   ```dockerfile
   # Containerfile
   FROM docker.io/library/python:3.12-slim-bookworm
   WORKDIR /app
   COPY requirements.txt ./
   RUN pip install --no-cache-dir -r requirements.txt
   COPY . .
   RUN useradd --system --uid 10001 app
   USER app
   # The Stack sets PORT and WEB_CONCURRENCY; the web command reads them.
   CMD ["sh", "-c", "exec gunicorn --bind 0.0.0.0:${PORT} --workers ${WEB_CONCURRENCY:-2} shop.wsgi"]
   ```

   Use the framework guide's `Containerfile` where one exists: it already
   meets the app contract. Pin the base image to the stack's language
   version, such as Python 3.12 for `PYTHON|3.12`.
3. **The database connection.** Read `DATABASE_URL` from the environment.
   Remove code that reads `POSTGRESQLCONNSTR_...` or `AZURE_POSTGRESQL_...`
   settings, and code that fetches an Entra ID token for the database. On
   the Stack, `DATABASE_URL` names several database servers, and new
   connections must find the writable one; the framework guide shows how.
4. **Files.** Replace the Blob Storage client with an S3 client that reads
   the R2 settings the Stack writes: R2's endpoint,
   `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET`, with the
   region `auto`. This is a real code change: the Blob API is not the S3
   API. Map each container to a key prefix in one bucket, such as
   `avatars/` for the container `avatars`, and keep each blob's name after
   the prefix, so the database's file references need only the prefix.
   Replace SAS URLs with S3 presigned URLs.
5. **Background work.** Add a job queue in Postgres, with your framework's
   own tool where it has one (Solid Queue, GoodJob, Oban, Procrastinate,
   pg-boss, Hangfire with a PostgreSQL storage for .NET, or
   `FOR UPDATE SKIP LOCKED` by hand). Each continuous WebJob becomes part
   of the jobs command. Each Service Bus or Storage queue handler becomes a
   job function. Each triggered WebJob and timer trigger becomes a schedule
   in the app's scheduler or in the
   [scheduled tasks recipe](../services/scheduled-tasks.md), converted from
   six-field NCRONTAB to the scheduler's own format. Make each job safe to
   run twice.
6. **Long requests and large uploads.** Move work over 100 seconds into
   jobs, and uploads over 100 MB to presigned R2 uploads, as described
   above.

## Set up the destination beside Azure

Build the Stack (multi-server or 1-server setup) with its own setup, in your
own accounts, while the app still runs on App Service. Keep the destination's
workers and schedules paused.

- **Secrets.** Make new values wherever you can: session-signing keys
  (which sign everyone out once), API tokens you can reissue, and the new
  R2 keys, which the setup makes. Keep an old value only when existing data
  depends on it, such as an ASP.NET Core data protection key that encrypts
  columns, or a key that encrypts files. For each kept value, list it in
  the app's `secrets_from_vault` with
  `where_the_value_comes_from: an_outside_service` and the
  `steps_to_get_it` for where it lives:
  - an app setting: in the Azure portal, open the app, then **Settings >
    Environment variables**, choose the setting, and select
    **Show value**;
  - Key Vault: open the vault, then **Objects > Secrets**, choose the
    secret and its current version, and select **Show Secret Value**.

  The person pastes it at the hidden prompt (`ssh key01-secrets` on the
  multi-server setup, `set-up-single-server secrets set` on the 1-server
  setup). Never run
  `az webapp config appsettings list` without the names-only `--query` of
  the inventory, or `az keyvault secret show`, where the coding agent reads
  the output: the values would land in the agent's log.
- **Slots and staging.** A setting marked as a slot setting sticks to its
  own slot during a swap, so the production app's slot settings hold
  production's values - keep them in `env:` or `secrets_from_vault` on both
  the multi-server and 1-server setups. If the app also has a staging slot,
  read its setting names with `--slot <staging-slot>`, put its overrides in
  the app's `staging_env:` on the multi-server setup when the team has
  `staging01`, and omit only those staging-slot overrides on the 1-server
  setup.
- **Domain.** The Stack needs the domain's DNS on Cloudflare. If
  it is in Azure DNS, an App Service domain, or at a registrar, move the
  domain's nameservers to Cloudflare days before the cutover. Cloudflare
  copies the existing records. Keep the records that point at Azure (the
  `CNAME` to `*.azurewebsites.net` or to Front Door, and the `asuid` `TXT`
  record that proves the domain to App Service) as they are, and the
  `CNAME` as **DNS only**, the grey cloud, so App Service's or Front Door's
  certificate keeps renewing until the cutover. Check that the site still
  works on Azure after the nameserver change.
- **Fill a staging copy.** Test the adapted app on the destination with a
  copy of the data before the real move. The rehearsal below does this.

## Rehearse

Do the whole move once on copies, and time each step:

1. Copy the files to the R2 bucket (see [Copy the files](#copy-the-files-from-blob-storage-to-r2)).
2. Copy the database: on the multi-server setup, rehearse the Stack guide's
   [Rehearse the move first](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_a_database_into_the_stack.md#rehearse-the-move-first);
   on the 1-server setup, run the dump and restore below into the app's
   database.
3. Start the app on the destination without public traffic, with workers
   and schedules paused, and check returning users, their records, and
   their files.
4. Write down the time each step took. The 1-server dump and restore time is
   the downtime of the real move.

Then empty the destination's database and bucket again for the real move,
or restore over them, as the database route below says.

## Freeze Azure's background work

Right before the real move, stop all work that writes, so exactly one
place runs jobs and schedules:

```sh
# Stop every WebJob of the app, continuous and triggered, with App Service's own switch:
az webapp config appsettings set --resource-group "$RG" --name "$WEBAPP" --settings WEBJOBS_STOPPED=1
az webapp webjob continuous list --resource-group "$RG" --name "$WEBAPP" --query "[].{name:name, status:status}"

# Disable each Functions timer trigger, in the function app that holds it:
az functionapp config appsettings set --resource-group "$RG" --name "$FUNCTION_APP" --settings "AzureWebJobs.$FUNCTION_NAME.Disabled=true"

# Read what is left in each Service Bus queue, and its dead-letter queue:
az servicebus queue show --resource-group "$RG" --namespace-name "$SERVICEBUS_NAMESPACE" --name "$QUEUE" \
  --query "countDetails"
```

Setting an app setting restarts the app, which is fine at this point. The
continuous WebJobs then report `Stopped`.

Messages still in a queue did not run. For each kind, either let them run
first (remove `WEBJOBS_STOPPED` until the counts reach zero, while nothing
sends new messages), or add the same work as jobs in the destination's
Postgres queue after the move. Read the dead-letter count too: those
messages are jobs that failed on Azure, and the team decides about each
kind.

Then turn on the app's maintenance mode, so App Service refuses writes
from customers while the data moves. If the app has none, add a setting
that makes it answer writes with "Down for maintenance" before the move.

## Move the database

Flexible Server differs from plain PostgreSQL in three ways that matter
here:

- **The admin login is not a superuser.** It is a member of
  `azure_pg_admin`, which may create roles and databases but not
  everything a superuser may. Azure's own roles, such as `azure_pg_admin`
  and `azuresu`, do not exist on the Stack, so every dump below
  uses `--no-owner --no-acl`, and the restore gives every object to the
  app's own role. Errors that name `azure_pg_admin` or `azuresu` mean a
  command left those options out.
- **TLS is required.** `require_secure_transport` is on by default.
  Connect with `sslmode=verify-full` and the root certificates that
  Microsoft's "Networking overview with SSL and TLS" page for Flexible
  Server lists (DigiCert Global Root G2 and Microsoft RSA Root Certificate
  Authority 2017 at the time of writing), joined into one file. Use the
  server's host name, `PG_SERVER.postgres.database.azure.com`, never its
  address, so the name in the certificate matches.
- **Extensions are allow-listed.** `azure.extensions` lists the extensions
  the server allows. This matters only for what the source uses: the
  destination is Debian's PostgreSQL 17, with its own packages.

### On the multi-server setup: logical replication through a relay VM

Follow [Move a database into the Stack](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_a_database_into_the_stack.md),
row "A managed database without WireGuard access: RDS, Cloud SQL, or
Azure", with `through_relay: true`. That procedure owns the copy, the
switch, the short write pause, and the cleanup. Do not replace it with a
separate dump and restore. Supply these Flexible Server facts:

- **Logical replication:** set the server parameter `wal_level` to
  `logical`, and `wal_sender_timeout` to `4000`, as the procedure says.
  Changing `wal_level` restarts the server, so do it in an agreed
  maintenance window:
  `az postgres flexible-server parameter set --resource-group "$RG" --server-name "$PG_SERVER" --name wal_level --value logical`,
  then `az postgres flexible-server restart`.
- **The replication login:** from the admin login, create
  `database_moving_in_replication` with `LOGIN REPLICATION`, and the
  grants the procedure lists. Flexible Server lets the admin give
  `REPLICATION`. If any source table uses row security, the procedure
  needs `BYPASSRLS` too; prove in the rehearsal that Azure allows it, and
  stop and ask the person if it does not.
- **The source administrator login:** the procedure's helper logs in as
  `postgres`. Check whether a role named `postgres` exists (`\du postgres`
  in `psql`). If it does not, create it from the admin login and give it
  the permissions the procedure lists. If Azure refuses the name or a
  permission, stop and ask the person.
- **The relay VM:** a temporary Debian 13 Azure VM. For a server with
  **private access**, put the VM in the same virtual network, in a subnet
  that may reach the server's delegated subnet. For a server with **public
  access**, add one firewall rule for the VM's public address only. Never
  open the server to `0.0.0.0` or to "all Azure services".
- **TLS from the relay:** save the root certificates above, in one file,
  as the relay's provider CA bundle.

The app moves first, to the Stack, while it still uses Flexible Server
through the relay. Every query then crosses from your servers to Azure, so
put the new servers in a nearby region and measure the page times, as the
[shared procedure](from-any-container-platform.md#prepare-the-destination-beside-the-source)
says. The relay's outbound traffic to the Stack is billed as Azure data
transfer for the weeks it runs.

### On the 1-server setup: dump and restore during a short downtime

The 1-server setup has one plain Postgres, so the move is a dump and a restore,
with the app in maintenance mode for the whole time. The rehearsal measured how
long that is.

1. From the admin login, create a temporary login for the dump, such as
   `migration_reader`. Give it read access to every table, sequence, and
   large object of the app's database.
2. Let `server01` reach the server for the dump, and nothing else. For a
   server with **public access**, add one firewall rule for `server01`'s
   public IPv4 address:

   ```sh
   az postgres flexible-server firewall-rule create --resource-group "$RG" --name "$PG_SERVER" \
     --rule-name server01-dump --start-ip-address 203.0.113.10 --end-ip-address 203.0.113.10
   ```

   Replace `203.0.113.10` with `server01`'s address. A server with **private
   access** has no public address: run the dump on a temporary VM in its
   virtual network instead, and bring the file to `server01` through a
   private R2 bucket that you empty afterwards.
3. Put the root certificates above on `server01`, in one file, as
   `/root/azure-postgres-roots.pem`.
4. Run the dump on `server01` itself, so the data never passes through a
   laptop. `server01`'s `pg_dump` is PostgreSQL 17's, which reads Flexible
   Server versions up to 17. The person types the temporary password at a
   hidden prompt:

   ```sh
   # On server01, as root, in a session the person opens:
   read -rs PGPASSWORD && export PGPASSWORD
   umask 077
   pg_dump --format=custom --no-owner --no-acl \
     "host=shop-db.postgres.database.azure.com dbname=shop user=migration_reader sslmode=verify-full sslrootcert=/root/azure-postgres-roots.pem" \
     --file=/root/azure-shop.dump
   unset PGPASSWORD
   ```

   Replace the host with your server's host name.
5. Restore into the app's database, which must be empty. If the app's
   migrations already created tables there, the coding agent empties it
   first, after the person agrees.

   ```sh
   # On server01, as root:
   runuser -u postgres -- pg_restore --no-owner --no-acl --role=shop --exit-on-error \
     --dbname=shop < /root/azure-shop.dump
   ```

   `--role=shop` makes the app's own role the owner of every restored
   table. Stop on any error; never ignore one. An Azure-only extension in
   the dump, such as `pgaadauth`, stops the restore: decide about it in
   the inventory, before the real move.
6. Compare row counts of every table on both sides, and check the
   sequences: `select last_value from` each sequence must be at least the
   highest ID in its table.
7. Delete the firewall rule
   (`az postgres flexible-server firewall-rule delete ... --rule-name server01-dump`),
   delete the `migration_reader` login, and move `/root/azure-shop.dump` to
   the protected place the team agreed for the recovery period. It holds
   every customer's data.

## Copy the files from Blob Storage to R2

Run the copy on a temporary Azure VM in the same region (on the Stack, the
relay VM is fine). Give the VM a managed identity with the role **Storage
Blob Data Reader** on the source storage account only. For R2, the person
creates a temporary R2 API token in the Cloudflare dashboard, with
**Object Read & Write** on the destination bucket only, and types it at
hidden prompts on the VM. Install a pinned `rclone` release of v1.61 or
newer on the VM (such as the release in `stack_software.rclone` in
`mmx_project_settings.yml`, checked by its SHA-256) - Debian 13's `rclone`
package is 1.60.1, which predates Azure Blob `env_auth`.

```sh
# On the temporary VM, once for each container, with its prefix from step 4 of "Adapt the app":
read -rs R2_ACCESS_KEY_ID && read -rs R2_SECRET_ACCESS_KEY
export RCLONE_CONFIG_AZ_TYPE=azureblob RCLONE_CONFIG_AZ_ACCOUNT="$STORAGE_ACCOUNT" RCLONE_CONFIG_AZ_ENV_AUTH=true
export RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_ENDPOINT="https://$CLOUDFLARE_ACCOUNT_ID.r2.cloudflarestorage.com"
export RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
rclone copy "az:$CONTAINER" "r2:$DESTINATION_BUCKET/$CONTAINER" --checksum --transfers 16
rclone check "az:$CONTAINER" "r2:$DESTINATION_BUCKET/$CONTAINER" --one-way
```

`RCLONE_CONFIG_AZ_ENV_AUTH=true` makes rclone log in as the VM's managed
identity, so no storage key is typed or saved. Copy once while App Service
still serves traffic, then again after the freeze: the second pass copies
only new and changed files. `rclone check` must report `0 differences
found`. A blob uploaded in blocks may have no MD5 hash, and `rclone check`
then compares it by size only; add `--download` to compare its bytes.
Files deleted on Azure after the first pass stay in R2: compare the final
lists, and delete them in R2 only when the database no longer references
them.

Files under the app's `/home` share are not blobs, and only the app's
instances can read them. Copy them from inside App Service, so they never
pass through a laptop: add a one-off command to the adapted app that
uploads each file under its `/home` folder to R2, with the same key layout
the new code reads. Put the temporary R2 token in two app settings, run the
command once from the app's SSH console (**Development Tools > SSH** in the
portal), and run it again after the freeze. Then remove the two settings.

Delete the temporary R2 token and the VM's role assignment after the final
pass. Azure bills data sent to the internet per GB after a small monthly
free allowance, so a large account has a one-time copy cost; the pricing
calculator shows it.

## Cut over

1. Confirm the freeze: WebJobs stopped, timer triggers disabled, queues
   handled, maintenance mode on.
2. Finish the database move: the multi-server guide's switch, or the 1-server
   setup's restore and checks.
3. Make the final file pass, and `rclone check`.
4. Start the destination app, then its jobs and schedules.
5. Point the hostname at the destination. The Stack's Cloudflare
   setup routes the hostname through the Cloudflare Tunnel; it replaces the
   old record that pointed at Azure. Because Cloudflare answers for the
   hostname, visitors reach the new servers within seconds, with no wait
   for DNS caches.
6. Stop the App Service app, but keep it for rollback:

   ```sh
   az webapp stop --resource-group "$RG" --name "$WEBAPP"
   ```

   A stopped app answers `403` with "This web app is stopped" at its
   `azurewebsites.net` address, so no old link or bookmark can write to the
   old database. Stop each slot the same way, with `--slot NAME`. The plan
   still bills while its apps are stopped, until the cleanup. If Front Door
   or Application Gateway sits in front, it then has no working backend.

## Verify

Check on the live hostname, as a customer would:

- Two returning users log in with their existing passwords, and see their
  own records and files, and only theirs.
- A new record, an edit, an upload, and a download work.
- A job runs: trigger work that used to go through a WebJob or Service
  Bus, and see its result.
- Each schedule runs once at its next time, on the destination only.
- The Stack's checks are green: MMWatchdog, the first backup
  after the move, and the restore drill with the moved data.

## Roll back

- **Before the destination accepts writes:** run
  `az webapp start --resource-group "$RG" --name "$WEBAPP"`, point the
  hostname back at Azure (restore the old DNS record), remove
  `WEBJOBS_STOPPED`, enable the timer triggers again, and turn maintenance
  mode off.
- **After the destination accepts writes:** Flexible Server no longer has
  the newest data. Freeze the destination, copy the new rows and files
  back, and check them before you send traffic to Azure again. The Stack's
  database move is one way; it has no automatic way back.

Agree how long the app, the plan, the database server, and the storage
accounts stay in place for rollback, such as two weeks, before you delete
them.

## Clean up Azure

After the agreed recovery period, delete only what the inventory lists,
and list each kind again to prove it is gone:

1. **Take your own final copy of the database first.** Flexible Server's
   automatic backups go with the server. Keep the final `pg_dump` in the
   protected place the team agreed, for the agreed time.
2. **If the resource group holds only this app,** deleting it deletes
   everything in it at once:
   `az group delete --name "$RG"`. Read `resources.json` first, and check
   with the team that nothing else lives there. Otherwise, delete each
   resource in the steps below.
3. Delete the app and its slots, the WebJobs with them, and **the App
   Service plan**: a plan with no apps still bills.
4. Delete the Flexible Server, after the final dump. Azure can restore a
   deleted server for a few days; do not rely on it.
5. Delete the storage accounts, after a final `rclone check`. With soft
   delete on, deleted blobs and containers stay for the retention period;
   that is expected.
6. Delete the Service Bus namespaces, the Function apps whose only job
   moved, the container registry, Application Insights, and the Log
   Analytics workspace.
7. Delete Front Door or Application Gateway, their web application
   firewall policies, any NAT Gateway, and their public IP addresses.
8. Delete the key vaults. Key Vault keeps a deleted vault for its
   soft-delete period (90 days by default) and refuses an early purge when
   purge protection is on; that is expected and costs nothing.
9. Delete the managed identities and role assignments that only this app
   used, and the Azure DNS zone if the domain moved to Cloudflare. An App
   Service domain stays registered until its renewal; move it to another
   registrar or turn off its auto-renewal.
10. Check the next month's invoice in **Cost Management**: it shows $0 for
    these services, or only the Azure services you chose to keep.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
