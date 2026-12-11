<p><img src="docs/assets/logo.png" alt="" width="112"></p>

# Monkeymaxxing Recipes

**Ready-made additions for the
[Monkeymaxxing Stack](https://github.com/monkeymaxxing/monkeymaxxing-stack)
(both its 1-server and multi-server setups). Ask your coding agent for a
recipe, and it applies the change to your system after you say yes.**

The Stack starts small on purpose. Every system gets the same core parts -
Debian 13, Postgres 17, Cloudflare Tunnel, WireGuard, MMX, and MMWatchdog - so
you don't have to make setup choices on day one. As a system grows, teams need
extras: one needs a Redis cache, another needs a search engine, and another
wants a server provider the Stack doesn't support out of the box.

Each recipe is a single Markdown file that your coding agent follows. There are
two kinds:

- **Add-ons** add something to your running system, such as a Redis cache or a
  static docs site next to your app. Your coding agent asks for your approval
  before applying one, then keeps a local copy in your systems repository.
- **Guides** walk your coding agent through a specific job: running the Stack
  on another server provider, preparing an app in your framework, or moving an
  app off a platform such as Heroku. The agent reads the guide as it works.

| Folder | Kind | What it does | Works with |
| --- | --- | --- | --- |
| `services/` | Add-on | Add a service, such as a Redis cache or a static site next to your app | Multi-server setup, 1-server setup |
| `watchdog-checks/` | Add-on | Add MMWatchdog checks for an extra service, your domain, or your app's own health | Multi-server setup, 1-server setup |
| `providers/` | Guide | Run the multi-server setup at a server provider other than Hetzner Cloud and OVHcloud | Multi-server setup |
| `frameworks/` | Guide | Get a Rails, Django, Laravel, Next.js, or other app ready to deploy | Multi-server setup, 1-server setup |
| `migrations/` | Guide | Move an app from a platform such as Heroku, Railway, Render, or Vercel | Multi-server setup, 1-server setup |

Recipes only add to the Stack; they never replace Postgres, Cloudflare
Tunnel, MMX, or MMWatchdog. [What stays out](#what-stays-out) explains why.

## How to use a recipe

Ask your coding agent in plain English from your systems repository. You don't
need to clone this repository.

```text
Check monkeymaxxing-recipes for a Redis recipe and add it to my Stack.
```

```text
Is there a recipe that serves our docs site next to the app? Add it to my 1-server setup.
```

```text
Has my Redis recipe changed since I added it?
```

For an add-on, your coding agent works in four steps:

1. **Finds the add-on.** The agent reads the file at one fixed commit of this
   repository, so what you approve is exactly what gets applied.
2. **Checks it and asks you.** The agent checks the recipe against the Stack's
   safety rules: no open web or SSH ports, no secrets in Git, locked backups
   for stored data, and fixed software versions. The agent then tells you what
   the add-on installs, what it costs, how its data is backed up, and when a
   maintainer last checked it, and waits for your yes.
3. **Applies it to your system.** The agent copies the recipe into your systems
   repository, writes the config changes, shows you a preview with
   `mmx dryrun`, applies the changes, and runs the recipe's verification check.
4. **Leaves the copy with you.** That copy belongs to your repository, so later
   updates here never reach your servers on their own. You can edit your copy
   whenever you like, and every add-on ends with steps to remove it cleanly.

For a guide, your coding agent reads it during the job without stopping for
approval, because a guide doesn't change your system on its own. Provider
guides are copied into `provider_guides/` in your systems repository; framework
and migration guides leave no files behind.

The "Using a recipe" section of your systems repository's `AGENTS.md` sets out
the detailed rules your coding agent follows for these steps.

## How far to trust a recipe

> [!IMPORTANT]
> **A maintainer reviews each recipe once, but usually doesn't run it. The
> Stack is tested with every release.**

The Stack is tested on real servers with every release. Recipes work
differently: a maintainer reviews each one once when accepting it, reading for
security problems and checking it against the [Recipe Contract](CONTRACT.md).
The author tested it on their own system. Maintainers only try a recipe on a
test system occasionally - for a widely used add-on, for instance - and the
catalog notes when that happened. Recipes aren't re-tested after review, and
support for the Stack doesn't cover them. A recipe reviewed on an
older release may need small adjustments on a newer one, which your coding
agent works through with you.

A recipe from anywhere else - another website, or an unmerged pull request - is
untrusted. Your coding agent flags it as untrusted and walks you through every
trade-off before changing anything.

## The catalog

The Checked column shows when a maintainer reviewed each recipe, on which
version, and how:

- **Read and reviewed:** a maintainer read and reviewed the recipe without
  running it. Most recipes are checked this way.
- **Scripts tested:** a maintainer also ran the recipe's automated script
  tests. Provider guides are checked this way.
- **Tried on a test system:** a maintainer added the recipe to a test system,
  verified that it works, and removed it again.

<!-- CATALOG:START -->

### Services

| Recipe | What it does | Works with | Checked |
| --- | --- | --- | --- |
| [Add a ClickHouse analytics server](services/clickhouse-analytics-pool.md) | Adds a private ClickHouse server for large volumes of event data, which your apps reach over WireGuard, with nightly backups to a locked Backblaze B2 bucket, a weekly restore drill, and MMWatchdog checks. | Multi-server setup | Not checked yet |
| [Add a self-hosted private Git server, CI runner, and container registry](services/forgejo-git-server.md) | Adds a private Forgejo Git server, isolated Forgejo Actions runners, and a WireGuard-only Zot container registry on git001, behind Cloudflare Tunnel and Access, with nightly encrypted backups to locked Backblaze B2 and weekly restore drills on util01. | Multi-server setup | 2026-12-11, on Multi-server setup v0.1.0: tried on a test system |
| [Add media worker servers for heavy jobs](services/media-worker-pool.md) | Adds a pool of media worker servers that run the app's heavy jobs, such as video transcoding or large image and PDF rendering, apart from the ordinary background jobs, with an optional GPU. The servers keep no data, so they need no backup. | Multi-server setup | Not checked yet |
| [Add a Meilisearch search server](services/meilisearch-search-pool.md) | Adds a private Meilisearch server that your apps reach over WireGuard, with MMWatchdog checks. Postgres stays the only source of truth, so the search index is rebuilt from Postgres and needs no backup. | Multi-server setup | Not checked yet |
| [Add a Redis cache sidecar (1-server setup)](services/one-server-redis-sidecar.md) | Runs Redis as a cache in a locked-down container on server01, on 127.0.0.1 only, with MMWatchdog checks. Redis keeps no data that needs a backup. | 1-server setup | 2026-12-07, on 1-server setup v0.1.0: read and reviewed |
| [Add Plausible web analytics](services/plausible-analytics.md) | Runs Plausible Community Edition on a private analytics server behind your Cloudflare Tunnel, with its accounts in your existing Postgres and its events in ClickHouse, backed up every night to a locked Backblaze B2 bucket, and with MMWatchdog checks. | Multi-server setup | Not checked yet |
| [Add a Redis cache](services/redis-cache-pool.md) | Adds private Redis cache servers that your app reaches over WireGuard, with MMWatchdog checks. Redis keeps no data that needs a backup. | Multi-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Run scheduled app tasks with systemd timers](services/scheduled-tasks.md) | Runs your app's own commands on a schedule, such as a nightly cleanup, in a one-off container of the live release, on one server, with MMWatchdog checks for failed or missed runs. | Multi-server setup, 1-server setup | 2026-12-07, on Multi-server setup v0.1.0 and 1-server setup v0.1.0: read and reviewed |
| [Serve a static site alongside your app](services/static-site.md) | Serves a static site, such as a docs or marketing site, from your existing servers and Cloudflare Tunnel, with MMWatchdog checks. | Multi-server setup, 1-server setup | 2026-12-07, on Multi-server setup v0.1.0 and 1-server setup v0.1.0: read and reviewed |
| [Add a fast AI guardrail for triage playbooks and pre-deploy diffs](services/triage-and-deploy-guardrail.md) | Adds a standalone Cloudflare Worker (using @cf/cloudflare/clef, or OpenRouter Jev as an alternative) that plugs into MMHotline's vendor-neutral review_webhook for custom plain-English triage rules and provides an optional 250 ms pre-deploy git-diff screen. | Multi-server setup, 1-server setup | Not checked yet |
| [Add Umami web analytics](services/umami-analytics.md) | Runs Umami, cookieless web analytics, in a locked-down container behind your Cloudflare Tunnel, with its data in your existing Postgres and its backups, and with MMWatchdog checks. | Multi-server setup, 1-server setup | 2026-12-07, on Multi-server setup v0.1.0 and 1-server setup v0.1.0: read and reviewed |

### Watchdog checks

| Recipe | What it does | Works with | Checked |
| --- | --- | --- | --- |
| [Watch Postgres background job queues](watchdog-checks/background-job-queue.md) | Adds MMWatchdog checks that warn when jobs pile up in a Postgres-backed job queue, such as Solid Queue, GoodJob, Oban, or pg-boss, or wait too long to start. | Multi-server setup, 1-server setup | 2026-12-07, on Multi-server setup v0.1.0 and 1-server setup v0.1.0: read and reviewed |
| [Catch public pages that return HTTP 200 but look broken](watchdog-checks/broken-public-page-check.md) | Adds a separate Cloudflare Worker (using Cloudflare's free Workers AI clef-flash decision model) and an MMWatchdog warning check that catches public pages returning HTTP 200 with a crash screen, wrong site, or unexpected login wall. | Multi-server setup, 1-server setup | Not checked yet |
| [Watch TLS certificates and DNS records](watchdog-checks/domain-and-tls-expiry.md) | Adds MMWatchdog checks that warn before a TLS certificate expires and warn when a public DNS answer changes. | Multi-server setup, 1-server setup | 2026-12-07, on Multi-server setup v0.1.0 and 1-server setup v0.1.0: read and reviewed |
| [Watch the response time of extra web addresses](watchdog-checks/http-endpoint-latency.md) | Adds MMWatchdog checks that warn when extra web addresses, such as an API or an admin status page, answer too slowly, with the wrong HTTP status code, or with a certificate that is not valid. | Multi-server setup, 1-server setup | Not checked yet |
| [Check that outside services answer from your servers](watchdog-checks/outside-service-reachability.md) | Adds MMWatchdog checks that warn when an outside service your app depends on, such as a payment or email provider, stops answering from the servers that run your app. | Multi-server setup, 1-server setup | Not checked yet |
| [Watch Postgres for table bloat and slow queries](watchdog-checks/postgres-bloat-and-slow-queries.md) | Adds MMWatchdog checks that warn when the apps' tables collect too many dead rows and when an app query is slow on average. | Multi-server setup, 1-server setup | 2026-12-07, on Multi-server setup v0.1.0 and 1-server setup v0.1.0: read and reviewed |

### Providers

About these guides: [providers/README.md](providers/README.md).

| Recipe | What it does | Works with | Checked |
| --- | --- | --- | --- |
| [AWS EC2](providers/aws-ec2.md) | Runs the Stack on AWS EC2 instances. | Multi-server setup | 2026-11-21, on Multi-server setup v0.1.0: scripts tested |
| [DigitalOcean](providers/digitalocean.md) | Runs the Stack on DigitalOcean Droplets. | Multi-server setup | 2026-11-21, on Multi-server setup v0.1.0: scripts tested |
| [Google Compute Engine](providers/google-compute-engine.md) | Runs the Stack on Google Compute Engine instances. | Multi-server setup | 2026-11-21, on Multi-server setup v0.1.0: scripts tested |
| [Scaleway Instances](providers/scaleway.md) | Runs the Stack on Scaleway Instances. | Multi-server setup | 2026-11-21, on Multi-server setup v0.1.0: scripts tested |
| [Vultr Cloud Compute](providers/vultr.md) | Runs the Stack on Vultr Cloud Compute instances. | Multi-server setup | 2026-11-21, on Multi-server setup v0.1.0: scripts tested |

### Frameworks

About these guides: [frameworks/README.md](frameworks/README.md).

| Recipe | What it does | Works with | Checked |
| --- | --- | --- | --- |
| [Run Django with PostgreSQL](frameworks/django-pg.md) | Gets a Django app ready to deploy, with Gunicorn as the web server and WhiteNoise serving static files. | Multi-server setup, 1-server setup | 2026-11-25, on Multi-server setup v0.1.0: tried on a test system |
| [Run Express with PostgreSQL](frameworks/express-pg.md) | Gets an Express app ready to deploy, with the Stack's database helper and Node's cluster module. | Multi-server setup, 1-server setup | 2026-11-25, on Multi-server setup v0.1.0: tried on a test system |
| [Run FastAPI with PostgreSQL](frameworks/fastapi-pg.md) | Gets a FastAPI app ready to deploy, with psycopg connection pools and Gunicorn running Uvicorn workers. | Multi-server setup, 1-server setup | 2026-11-25, on Multi-server setup v0.1.0: tried on a test system |
| [Run Go with net/http and pgx](frameworks/go-net-http-pgx.md) | Gets a Go app ready to deploy. pgx reads the database address list as it is and finds the writable database server itself. | Multi-server setup, 1-server setup | 2026-11-25, on Multi-server setup v0.1.0: tried on a test system |
| [Run Laravel with Livewire and Eloquent](frameworks/laravel-livewire-eloquent.md) | Gets a Laravel app with Livewire and Eloquent ready to deploy, served by FrankenPHP. | Multi-server setup, 1-server setup | 2026-11-25, on Multi-server setup v0.1.0: tried on a test system |
| [Run Next.js with PostgreSQL](frameworks/nextjs-prisma-pg.md) | Gets a Next.js app ready to deploy as a standalone Node server. The last release's frontend files stay available, so open pages keep working during a deploy. | Multi-server setup, 1-server setup | 2026-11-25, on Multi-server setup v0.1.0: tried on a test system |
| [Run Nuxt with PostgreSQL](frameworks/nuxt-pg.md) | Gets a Nuxt app ready to deploy on the Nitro Node server. The last release's frontend files stay available, so open pages keep working during a deploy. | Multi-server setup, 1-server setup | 2026-11-25, on Multi-server setup v0.1.0: tried on a test system |
| [Run Rails with PostgreSQL](frameworks/rails-pg.md) | Gets a Rails app ready to deploy, with Puma as the web server and Propshaft for assets. | Multi-server setup, 1-server setup | 2026-11-25, on Multi-server setup v0.1.0: tried on a test system |
| [Run Rust with Axum and tokio-postgres](frameworks/rust-axum-tokio-postgres.md) | Gets a Rust app ready to deploy. The app finds the writable database server itself. | Multi-server setup, 1-server setup | 2026-11-25, on Multi-server setup v0.1.0: tried on a test system |
| [Run SvelteKit with PostgreSQL](frameworks/sveltekit-pg.md) | Gets a SvelteKit app ready to deploy with adapter-node. The last release's frontend files stay available, so open pages keep working during a deploy. | Multi-server setup, 1-server setup | 2026-11-25, on Multi-server setup v0.1.0: tried on a test system |
| [Run TanStack Start with PostgreSQL](frameworks/tanstack-start-pg.md) | Gets a TanStack Start app ready to deploy as a long-running Nitro Node server. | Multi-server setup, 1-server setup | 2026-11-25, on Multi-server setup v0.1.0: tried on a test system |

### Migrations

About these guides: [migrations/README.md](migrations/README.md).

| Recipe | What it does | Works with | Checked |
| --- | --- | --- | --- |
| [Check whether a Base44 app can move](migrations/base44-feasibility.md) | Explains what a Base44 export leaves behind, so you can judge the work before you start. Based on the Base44 documentation only. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from a container platform you run yourself](migrations/from-any-container-platform.md) | Moves an app from a container platform you run yourself. The old database stays in use until the new app works. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Azure App Service to your own system](migrations/from-azure-app-service.md) | Moves an Azure App Service app and its Azure companions (Azure Database for PostgreSQL Flexible Server, Blob Storage, Service Bus and WebJobs, Key Vault, deployment slots, and Front Door or Application Gateway) to the Monkeymaxxing Stack. | Multi-server setup, 1-server setup | Not checked yet |
| [Move from Bolt to your own system](migrations/from-bolt.md) | Moves an app built in Bolt and replaces the services Bolt supplied. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Google Cloud Run to your own system](migrations/from-cloud-run.md) | Moves a Cloud Run app and its Google Cloud companions (Cloud SQL, Cloud Storage, Secret Manager, Cloud Scheduler, Cloud Tasks, Artifact Registry) to the Monkeymaxxing Stack. | Multi-server setup, 1-server setup | Not checked yet |
| [Move from Coolify to your own system](migrations/from-coolify.md) | Moves an app from Coolify, with its settings, database, and stored files. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Docker Compose to your own system](migrations/from-docker-compose.md) | Moves a Docker Compose app, with its user accounts, private uploads, and background jobs. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Dokku to your own system](migrations/from-dokku.md) | Moves a Dokku app with its workers, uploads, and scheduled jobs. The database moves last. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Amazon ECS to your own system](migrations/from-ecs.md) | Moves an app from Amazon ECS and replaces the AWS services the app uses. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from AWS Elastic Beanstalk to your own system](migrations/from-elastic-beanstalk.md) | Moves an Elastic Beanstalk app, its web and worker environments, and its AWS companions (RDS PostgreSQL, S3, SQS, Parameter Store or Secrets Manager, the load balancer, and Route 53) to the Monkeymaxxing Stack. | Multi-server setup, 1-server setup | Not checked yet |
| [Move from Firebase to your own system](migrations/from-firebase.md) | Moves a Firebase app and replaces Firebase login, storage, functions, and database. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Fly.io to your own system](migrations/from-fly.md) | Moves an app from Fly.io, exporting its database, stored files, secrets, and Machine settings one by one. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Heroku to your own system](migrations/from-heroku.md) | Moves a Heroku app, with its database and stored files, and checks that the copy works before you switch. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Kamal to your own system](migrations/from-kamal.md) | Moves a Rails app deployed with Kamal that already uses PostgreSQL and S3-compatible file storage. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Kubernetes to your own system](migrations/from-kubernetes.md) | Moves an app out of Kubernetes. The database moves last. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Lovable to your own system](migrations/from-lovable.md) | Moves a Lovable app. The generated pages stay, and the backend is replaced. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Netlify to your own system](migrations/from-netlify.md) | Moves a Netlify app, including Netlify Identity users. Netlify cannot export their passwords, so those users set new ones. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Railway to your own system](migrations/from-railway.md) | Moves a Railway app, with its database and private stored files. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Render to your own system](migrations/from-render.md) | Moves a Render app, with its database and stored files, after a practice run. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Replit to your own system](migrations/from-replit.md) | Moves a Replit app, with its database and stored files, after a practice run. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Supabase to your own system](migrations/from-supabase.md) | Moves a Supabase app and replaces its login, storage, and other hosted services, not only its database. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |
| [Move from Vercel to your own system](migrations/from-vercel.md) | Moves a Vercel app, including the users, private files, jobs, and settings that a code export leaves behind. | Multi-server setup, 1-server setup | 2026-11-21, on Multi-server setup v0.1.0: read and reviewed |

<!-- CATALOG:END -->

`index.yml` holds the same catalog for coding agents and scripts.
`scripts/build_index.py` generates both from the recipe files, so they always
stay in sync.

## What stays out

Recipes add to the Stack, but never swap out its core parts. Replacing Postgres
with MySQL, or Cloudflare Tunnel with a public web server, breaks the security,
backup, and recovery guarantees that the Stack is tested to keep, so this
repository doesn't accept recipes like that.

You can still make that kind of change on your own system, since the Stack is
open source and plain files. Your coding agent will explain what you give up
first. From that point on, the changed part is your own design, and the Stack
tests and support no longer cover it.

## Contributing

Built something useful on your own Stack? Your coding agent can turn it into a
recipe. [CONTRIBUTING.md](CONTRIBUTING.md) has a prompt you can paste, and the
[backlog](BACKLOG.md) lists the recipes people want most.

| Document | What it covers |
| --- | --- |
| [CONTRACT.md](CONTRACT.md) | The rules every recipe follows: frontmatter fields, required sections, and Stack safety rules |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to submit a recipe, and how a maintainer reviews it |
| [BACKLOG.md](BACKLOG.md) | Most-wanted recipes, prioritized |
| [AGENTS.md](AGENTS.md) | Instructions for a coding agent working in this repository |

## License

Monkeymaxxing Recipes is licensed under the [Apache License 2.0](LICENSE).
