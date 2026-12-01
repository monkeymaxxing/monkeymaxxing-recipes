# App platform migrations

These guides walk through moving app code, user accounts, database rows, private files, and background work onto the Monkeymaxxing Stack. Start with the guide that matches the services your app actually uses: downloading your source code doesn't bring over database rows or private file bytes, so every migration requires separate service exports, ownership checks, and a full rehearsal before production cutover.

- [Lovable](from-lovable.md): keep generated TanStack pages while replacing Lovable Cloud accounts, data, storage, and scheduling.
- [Replit](from-replit.md): move a development portal's PostgreSQL data, custom accounts, App Storage files, jobs, and schedules.
- [v0/Vercel](from-vercel.md): rehearse replacing Vercel hosting, Neon Auth, private Blob, Functions, and Cron from a handwritten source.
- [Railway](from-railway.md): export PostgreSQL and bucket objects, then move web, worker, and cron execution through verified cutover steps.
- [Fly.io](from-fly.md): move app-owned accounts, unmanaged PostgreSQL, Tigris files, process groups, and scheduled Machines.
- [Render](from-render.md): replace web, worker, and cron services, PostgreSQL, and private files stored on a persistent disk.
- [Supabase](from-supabase.md): replace Auth, database APIs and permissions, private Storage, an Edge Function, and a mapped cron task.
- [Firebase](from-firebase.md): replace Auth, Firestore, Storage rules, callable reports, and scheduled functions with PostgreSQL and private S3 storage.
- [Heroku](from-heroku.md): keep the app schema and accounts while moving web, worker, clock, and separate object storage.
- [Netlify](from-netlify.md): keep React pages and account IDs while replacing Identity, Database, Blobs, Functions, schedules, and reset mail.
- [Bolt](from-bolt.md): identify which backend and host the app actually uses, then follow the matching Supabase or Netlify route.
- [Base44 feasibility](base44-feasibility.md): review what Base44 exports and what backend work is needed for an independent app (no live migration has been proved yet).

### Leaving a platform you run yourself

These guides move the app first while it still talks to the old database over WireGuard, then move PostgreSQL last via logical replication using the Stack's [Move a database into the Stack](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_procedures/move_a_database_into_the_stack.md) procedure. The final write pause is short; its exact length depends on replication lag and large-object data, so each rehearsal measures it. Start with the [shared container guide](from-any-container-platform.md).

- [Docker Compose](from-docker-compose.md): resolve production overrides and secret files, convert local uploads, and move a PostgreSQL 15 volume onto the Stack's PostgreSQL 17.
- [Coolify](from-coolify.md): recover settings Coolify stores outside Git via its API, stop its scheduler and webhooks, and expose the database on WireGuard only.
- [Kubernetes](from-kubernetes.md): stop controllers so nothing restarts the old app, reach the in-cluster database over WireGuard, and exit the cluster (EKS, GKE, and DigitalOcean variations are documented but not live-tested).
- [Kamal](from-kamal.md): move a Rails app on PostgreSQL along with its accessories, destination secrets, worker, and schedule (SQLite apps aren't covered).
- [Dokku](from-dokku.md): export host-held config, the PostgreSQL plugin's database, cron, and a private upload mount; one external schedule becomes an MMX timer.
- [Amazon ECS](from-ecs.md): move a Fargate app off ECS with RDS, S3, Secrets Manager, EventBridge, and SQS; RDS reaches the Stack through a temporary relay, and SQS becomes a PostgreSQL queue.

## What moves and what stays

Each row reflects the source setup tested in that guide - your app may use different services or auth methods. Keeping passwords means returning users can sign in with their existing password; active browser sessions are a separate migration concern. The last column separates ongoing destination dependencies from source services you keep around only for rehearsal or rollback.

| Guide | What moves or is replaced | Do users keep passwords? | What remains on the platform? |
| --- | --- | --- | --- |
| [Lovable](from-lovable.md) | Pages, accounts, records, private bytes, reports, schedule metadata, and source migration history | Yes for tested bcrypt accounts; unsupported account states block conversion | No Lovable backend URL in the converted server; source stays through the rollback window |
| [Replit](from-replit.md) | Code, PostgreSQL schema and rows, custom identities, App Storage bytes, queue, and schedule state | Yes for tested custom bcrypt accounts; exiting managed Replit Auth is untested | Phase 1 leaves the source running; the destination replaces Replit database and storage calls |
| [v0/Vercel](from-vercel.md) | App, Neon database and Auth credentials, Blob bytes, reports, Cron, and runtime settings | Yes for tested Neon Auth credentials; users sign in again | Rehearsal leaves source services untouched; real cutover must prove the app runs with source services unreachable |
| [Railway](from-railway.md) | Code, database, bucket bytes, accounts, reports, cron schedule, and receipts | Yes, using unchanged app bcrypt hashes | Full exit needs independent runtime addresses; source project deletion has a grace period |
| [Fly.io](from-fly.md) | Code, schema, accounts, Tigris bytes, worker state, and hourly schedule | Yes for app-owned bcrypt accounts; external identity providers need separate review | No Fly runtime dependency; source Machines, Volumes, and Tigris need separate cleanup after acceptance |
| [Render](from-render.md) | Code, PostgreSQL accounts and rows, disk bytes, queue, and daily cron work | Yes for tested app bcrypt accounts; external identity providers need separate review | Destination uses independent PostgreSQL and S3; a live source stays for the agreed rollback window |
| [Supabase](from-supabase.md) | Frontend service calls, Auth accounts, tables, permissions, private bytes, reports, and mapped schedule | Yes for tested confirmed email/bcrypt accounts; other auth features need extra design | Destination replaces Supabase services; the source project and any separately hosted frontend await retention decisions |
| [Firebase](from-firebase.md) | Accounts, Firestore documents, ownership rules, private bytes, reports, and daily scheduled work | Yes, using modified-scrypt verifiers, salts, and private project hash settings; active browser sessions end | Destination calls no Firebase services; retire the source after production checks and retention approval |
| [Heroku](from-heroku.md) | Code, app schema, accounts, separate S3 bytes, report queue, and code-defined clock | Yes, using unchanged app bcrypt hashes | Provider diagnostics stay out of the portable schema; delete the app, add-ons, and source storage after acceptance |
| [Netlify](from-netlify.md) | React UI, account IDs and metadata, rows, Blobs bytes, jobs, schedule history, and mail delivery | No via the normal customer route; returning users set a new password through a one-time email link | Tested source was deleted after rehearsal and replay; destination uses app-owned accounts, PostgreSQL, S3, and SMTP |
| [Bolt](from-bolt.md) | Code download plus separate backend exports via the matching Supabase or Netlify guide | Not established by a code export alone; follow your actual auth service's guide | Source stays until data and rollback checks pass; no hosted Bolt migration has been proved |
| [Base44 feasibility](base44-feasibility.md) | Documented code export, record CSVs, and user profiles; private files need live testing and backend services need replacement | No portable credential export documented; plan for password resets or identity-provider reconnection unless proved otherwise | Hosting exported code elsewhere still relies on Base44 for data, login, functions, and integrations until the backend is replaced |
| [Docker Compose](from-docker-compose.md) | Code, PostgreSQL via logical replication, accounts, private uploads, worker queue, and host timer | Yes, using unchanged app bcrypt hashes | Nothing once the old server is powered off; keep the old database for the agreed recovery window |
| [Coolify](from-coolify.md) | Code, Coolify-held settings, PostgreSQL via logical replication, mounted files, and scheduled task | Yes, using unchanged app bcrypt hashes | Nothing once Coolify and its server are stopped |
| [Kubernetes](from-kubernetes.md) | Deployments, CronJob, Secrets, ConfigMaps, persistent uploads, and in-cluster PostgreSQL | Yes, using unchanged app bcrypt hashes | Nothing on k3s; managed clusters keep their own storage and identity services until removed |
| [Kamal](from-kamal.md) | Rails app, accessories, destination secrets, worker, schedule, and PostgreSQL | Yes, using unchanged app bcrypt hashes | Nothing once the old hosts are stopped |
| [Dokku](from-dokku.md) | App, host-held config, PostgreSQL plugin database, cron, and private upload mount | Yes, using unchanged app bcrypt hashes | Nothing once the Dokku host is stopped |
| [Amazon ECS](from-ecs.md) | Fargate app, RDS PostgreSQL via logical replication through a relay, S3 bytes, secrets, schedule, and SQS replaced by a PostgreSQL queue | Yes, using unchanged app bcrypt hashes | Nothing in AWS once the source stack is deleted |

Password results above cover the tested account types only - OAuth, MFA, account recovery, and external identity providers may take extra work. Always preserve stable user IDs, record ownership, and identity issuer/subject mappings rather than matching accounts by email alone, and keep password verifiers, credentials, database dumps, and private files out of Git. Before final cutover, freeze source writes and make sure jobs and schedules run in only one place. Once the destination accepts writes, rolling back to the source means reconciling the new data first.

A rehearsal proves the exported copy works against the checks recorded in its guide; live Stack deployment, real bucket permissions, database switchover, and backup recovery still need their own proof. Bolt is a routing guide and Base44 is a documentation assessment - neither proves a completed platform exit.
