---
id: from-elastic-beanstalk
title: Move from AWS Elastic Beanstalk to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves an Elastic Beanstalk app, its web and worker environments, and its AWS companions (RDS PostgreSQL, S3, SQS, Parameter Store or Secrets Manager, the load balancer, and Route 53) to the Monkeymaxxing Stack.
author: monkeymaxxing
---

# Move from AWS Elastic Beanstalk to your own system

This guide moves an AWS Elastic Beanstalk app - along with the AWS services that usually surround it - to the Monkeymaxxing Stack (its multi-server or 1-server setup). Elastic Beanstalk sits on top of EC2 instances, an Auto Scaling group, and a load balancer, running your code on an AWS-managed platform such as Node.js, Python, Ruby, PHP, Java, Go, .NET, or Docker. Most of the migration work lands in three places: turning the managed platform build into a container image, moving the RDS database, and replacing the worker environment's SQS daemon.

Unlike the [Amazon ECS](from-ecs.md) or [Fly.io](from-fly.md) guides, this guide has **no example app and no recorded test run**. It draws from AWS's documentation, the [shared container procedure](from-any-container-platform.md), the ECS guide's tested RDS route, and the Stack's [Move a database into the Stack](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_a_database_into_the_stack.md) guide (which explicitly covers RDS). Rehearse every step on copies before the real move.

## What moves directly and what needs adapting

| On Elastic Beanstalk | On the Monkeymaxxing Stack | Work |
| --- | --- | --- |
| The Docker platform, with a `Dockerfile` | The same `Dockerfile` (or `Containerfile`), built by GitHub Actions and pulled from GitHub's container registry | Very little; if you use `docker-compose.yml` on the Docker platform, follow the [Docker Compose guide](from-docker-compose.md). |
| A language platform (Node.js, Python, Ruby, PHP, Java, Go, .NET) with a `Procfile` | A `Containerfile` that builds the same app | Write the `Containerfile` ([Adapt the app](#adapt-the-app-before-the-move)) |
| `Procfile` lines: `web:` and other processes | The app's web command, `jobs_command`, and `migration_command` in `mmx_project_settings.yml` | Map each line |
| `.ebextensions/*.config`: `packages`, `commands`, `files`, `container_commands` | Build steps in the `Containerfile`; settings in the app's `env:`; migrations in `migration_command` | Read each file and move each part. A `container_commands` migration with `leader_only: true` becomes `migration_command`. |
| `.platform/hooks/` and `.platform/nginx/` | The `Containerfile`, and Caddy, which the Stack sets up | Move build hooks into the image. Drop nginx changes, except a raised `client_max_body_size` (see [Things that do not carry over](#things-that-do-not-carry-over)). |
| Environment properties | The app's `env:` (plain settings) and `secrets_from_vault` (secrets) | Sort each property as a plain setting or a secret |
| Secrets Manager or Parameter Store values | The encrypted vault in the systems repository | Enter each kept value at a hidden prompt, and regenerate values wherever you can. |
| RDS for PostgreSQL | PostgreSQL 17 on your own servers, with locked backups | Multi-server setup: logical replication through a temporary relay VM. 1-server setup: `pg_dump` and `pg_restore` during a short maintenance window. |
| S3 buckets | Cloudflare R2, which speaks the S3 API | Change the endpoint and keys, and copy the files with `rclone` |
| The worker environment: SQS, the SQS daemon (`sqsd`) that posts each message to the app, and `cron.yaml` | A job queue in Postgres, run by the app's jobs command, and the app's scheduler or the [scheduled tasks recipe](../services/scheduled-tasks.md) | Handlers that `sqsd` called over HTTP become job functions |
| The Application Load Balancer and its ACM certificate | Cloudflare Tunnel and Cloudflare's certificate | None in the app |
| Route 53 | Cloudflare DNS | Move the nameservers before cutover |
| Auto Scaling by CPU or requests | Always-on app servers, sized for the busiest hour | Size from CloudWatch's busiest hour |
| ElastiCache for Redis | The [Redis cache recipe](../services/redis-cache-pool.md) (multi-server setup) or the [Redis sidecar recipe](../services/one-server-redis-sidecar.md) (1-server setup) | Only if the app really needs Redis |
| CloudWatch Logs and alarms, enhanced health | The server's journal, MMWatchdog, and MMHotline | Keep an outside error tracker if the team reads it |
| The instance profile (`aws-elasticbeanstalk-ec2-role`) | No server login to AWS | Every AWS API the app calls needs a replacement or an explicit key (see below) |

### Things that do not carry over

- **Requests longer than 100 seconds.** The load balancer's idle timeout defaults to 60 seconds and can be raised, whereas Cloudflare (which proxies every request to the Stack) terminates requests after 100 seconds on Free and Pro plans with error 524. Turn long requests into background jobs and let the page poll for the result.
- **Uploads larger than 100 MB in one request.** Cloudflare's Free and Pro plans reject them regardless of `client_max_body_size`. Upload large files straight from the browser to R2 using a presigned URL.
- **AWS's automatic login for AWS APIs.** On Elastic Beanstalk, AWS SDKs authenticate as the instance profile through the instance metadata service. That service doesn't exist off AWS, so every AWS SDK call will fail until updated. List every AWS SDK call in the code: S3 becomes R2 (same S3 SDK, pointing at R2's endpoint and keys), SQS becomes a Postgres queue, and SES (email) can either stay as an explicit AWS dependency with an access key in the vault or move to another email provider. Keep in mind that keeping an AWS service means it isn't a complete AWS exit.
- **Files written to the instance's disk.** Elastic Beanstalk replaces instances on scaling events and platform updates, so a well-behaved app already avoids storing state locally. Stack containers use read-only root filesystems, so any app that writes to its own directory fails immediately with a read-only filesystem error. Move those files to R2.
- **Code that reads Elastic Beanstalk's own files,** such as `/opt/elasticbeanstalk/deployment/env` or the `get-config` command in hooks. Read settings from standard environment variables instead.
- **Rolling, immutable, and blue/green deployments, and swapping CNAMEs.** Stack deploys start the new release alongside the old one and switch traffic only once its health check passes.

## What it costs, before and after

Elastic Beanstalk itself is free; you pay for the AWS resources it creates. The figures below are AWS US East (N. Virginia) list prices (with NAT Gateway pricing checked in November 2026). Check your own region and sizes in the [AWS Pricing Calculator](https://calculator.aws/), and read your current AWS bill - it's the most accurate inventory of what you're paying for.

A typical small production app on Elastic Beanstalk:

| Part | Example | Monthly list price |
| --- | --- | --- |
| Web environment | Two `t3.small` instances, kept for availability | about $30 |
| Worker environment | One `t3.small` instance, and an SQS queue | about $15, and cents for SQS |
| Application Load Balancer | One, at about $0.0225 an hour, plus capacity units | about $20 and up |
| NAT Gateway | One, for instances in private subnets, at $0.045 an hour plus $0.045 per GB it carries | about $33, plus traffic |
| Public IPv4 addresses | Each at $0.005 an hour, on the load balancer and any public instance | a few dollars |
| RDS for PostgreSQL | `db.t4g.medium` (2 vCPU, 4 GB), Multi-AZ (a standby in a second zone), and 50 GB of storage | about $110 and up, plus backups beyond the free allowance |
| **Total** | | **about $210 a month and up** |

The same app on the multi-server setup, at Hetzner list prices from the Stack's
README: an app server, a database server, the utility server, and a key server,
at €5.99 each, about **€24 a month**. A second database server for failover,
like RDS's Multi-AZ standby, adds €5.99. Backups at Backblaze B2 and files in
R2 cost cents for a small app. On the 1-server setup, the app and its database
share one server, **from about $6 a month**, with no standby.

Trade-offs to weigh honestly:

- **A very small app on the AWS free tier is cheap** during its first year. The NAT Gateway, load balancer, and Multi-AZ RDS are what usually push AWS bills up, and many teams pay for all three without needing them.
- **Sudden spikes scale more slowly.** Elastic Beanstalk's Auto Scaling group reacts directly to CloudWatch alarms. On the multi-server setup, if your team enables server work for the triage agent, the triage agent can add and remove app servers within your limits (after a 15-minute high-load warning window anyone can cancel); otherwise, your coding agent adds servers when you approve. On the 1-server setup, one server handles everything, so size for your busiest hour with 30% headroom.
- **You own the database servers.** The Stack automates backups, restore drills, and alerts, but the servers run in your account. On the multi-server setup with two database servers, automatic weekly maintenance handles routine updates with a brief switchover; a single database server waits for a person to approve reboots (with a 30-day reminder).

## Collect the source facts

Before you change anything, save what AWS runs, in a protected inventory
directory outside Git. Set `APP` to the Elastic Beanstalk application's
name, `WEB_ENV` and `WORKER_ENV` to its environments' names, and `REGION`:

```sh
umask 077
mkdir -p /secure/elastic-beanstalk-inventory && cd /secure/elastic-beanstalk-inventory
aws elasticbeanstalk describe-applications --application-names "$APP" --region "$REGION" > application.json
aws elasticbeanstalk describe-environments --application-name "$APP" --region "$REGION" > environments.json
aws elasticbeanstalk describe-application-versions --application-name "$APP" --region "$REGION" --max-items 5 > recent-versions.json
aws elasticbeanstalk describe-environment-resources --environment-name "$WEB_ENV" --region "$REGION" > resources-"$WEB_ENV".json
aws elasticbeanstalk describe-environment-resources --environment-name "$WORKER_ENV" --region "$REGION" > resources-"$WORKER_ENV".json
# Environment property NAMES only. The full configuration holds their values, so never save or print it:
aws elasticbeanstalk describe-configuration-settings --application-name "$APP" --environment-name "$WEB_ENV" --region "$REGION" \
  --query "ConfigurationSettings[0].OptionSettings[?Namespace=='aws:elasticbeanstalk:application:environment'].OptionName" > property-names-"$WEB_ENV".json
aws rds describe-db-instances --region "$REGION" > rds-instances.json
aws sqs list-queues --region "$REGION" > sqs-queues.json
aws s3api list-buckets > s3-buckets.json
aws secretsmanager list-secrets --region "$REGION" --query 'SecretList[].Name' > secret-names.json
aws ssm describe-parameters --region "$REGION" --query 'Parameters[].Name' > parameter-names.json
aws route53 list-hosted-zones > route53-zones.json
aws ec2 describe-nat-gateways --region "$REGION" > nat-gateways.json
aws ec2 describe-addresses --region "$REGION" > elastic-ips.json
```

Repeat the two `WORKER_ENV` commands for any additional environments. These
commands capture names and configuration metadata, never secret values. Do not
run `eb printenv` or save the full `describe-configuration-settings` output,
because both print every environment property's value and would expose secrets
in your coding agent's log.

From the saved files and the app's repository, record:

- **App:** the platform and its version (`SolutionStackName` in
  `environments.json`), the `Procfile`, every file in `.ebextensions/` and
  `.platform/`, the instance type, the health check URL, and every
  environment property name, marked **setting** or **secret**.
- **Peak load:** in CloudWatch, the busiest hour of the last month for the
  web environment's instance count and CPU use. Peak vCPUs in use are
  instance count × vCPUs per instance × CPU use. Give the app servers at
  least that many vCPUs, plus 30%.
- **Database:** the PostgreSQL version, every database, every extension
  (`select extname, extversion from pg_extension;` in each database), the
  roles, the size, the parameter group, and whether the instance was
  created **inside** the Elastic Beanstalk environment (it then appears in
  `resources-*.json` and in the environment's configuration). An instance
  inside the environment is deleted with the environment, so it needs care
  at cleanup. The Stack runs PostgreSQL 17. An RDS instance on
  PostgreSQL 18 needs a compatibility check first, and an extension that
  Debian's PostgreSQL 17 lacks needs a decision before you copy anything.
- **Files:** each bucket, its size, whether any object is public, and how
  the app links to files (presigned URLs, public URLs, or through the app).
  Leave out the `elasticbeanstalk-<region>-<account>` bucket: it holds
  Elastic Beanstalk's own application versions and logs.
- **Background work:** the worker environment's queue, its HTTP path
  (`aws:elasticbeanstalk:sqsd`, `HttpPath`, `/` by default), its dead-letter
  queue, and each `cron.yaml` task with its schedule (in UTC) and URL.
- **AWS APIs:** each AWS SDK call in the code, and the instance profile's
  policies.
- **Domains:** where each domain's DNS is today (Route 53, a registrar, or
  Cloudflare), and the record that points at the environment's
  `*.elasticbeanstalk.com` name or the load balancer.

Mark each item **move**, **replace**, **keep**, or **retire**, with the
reason, as the [shared procedure](from-any-container-platform.md#define-the-boundary)
says.

## Adapt the app before the move

Do this in the app's repository. Where you can, deploy each change to
Elastic Beanstalk first, so it is proven before the move.

1. **The app contract.** Read the framework guide for your app in
   [frameworks/](../frameworks/README.md). The app needs separate web,
   migration, and jobs commands, a health URL, logs on standard output,
   and `WEB_CONCURRENCY` for the number of web workers.
2. **The `Containerfile`.** On the Docker platform, start from the
   existing `Dockerfile`. On a language platform, write one that does what
   the platform did: install the language at the platform's version, the
   system packages from `.ebextensions` `packages:`, and the app's
   dependencies, then run as a user that is not root. For example, for a
   Node.js app whose `Procfile` says `web: node server.js`:

   ```dockerfile
   # Containerfile
   FROM docker.io/library/node:22-bookworm-slim
   WORKDIR /app
   COPY package.json package-lock.json ./
   RUN npm ci --omit=dev
   COPY . .
   USER node
   ENV NODE_ENV=production
   # The Stack sets PORT; the web command listens on it.
   CMD ["node", "server.js"]
   ```

   Use the framework guide's `Containerfile` where one exists: it already
   meets the app contract. Pin the base image to the platform's language
   version, such as Node.js 22 for "Node.js 22 running on 64bit Amazon
   Linux 2023".
3. **The database connection.** Read `DATABASE_URL` from the environment.
   Elastic Beanstalk gives an app inside the environment `RDS_HOSTNAME`,
   `RDS_PORT`, `RDS_DB_NAME`, `RDS_USERNAME`, and `RDS_PASSWORD`; remove
   the code that builds a URL from them. On the Stack, `DATABASE_URL` names
   several database servers, and new connections must find the writable
   one; the framework guide shows how.
4. **Files.** Point the S3 client at R2 with the settings the Stack
   writes: R2's endpoint, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and
   `R2_BUCKET`, with the region `auto`. Keep the same object keys, so the
   database's file references stay right.
5. **Background work.** Add a job queue in Postgres, with your framework's
   own tool where it has one (Solid Queue, GoodJob, Procrastinate, Oban,
   pg-boss, or `FOR UPDATE SKIP LOCKED` by hand).
   Each `sqsd` handler, an HTTP route that received a message body, becomes
   a job function with the same body as its argument. Each `cron.yaml` task
   becomes a schedule in the app's scheduler or in the
   [scheduled tasks recipe](../services/scheduled-tasks.md). Make each job
   safe to run twice: SQS delivered each message at least once, and so does
   a Postgres queue after a crash.
6. **Long requests and large uploads.** Move work over 100 seconds into
   jobs, and uploads over 100 MB to presigned R2 uploads, as described
   above.

## Set up the destination beside AWS

Build the Stack (multi-server or 1-server setup) with its own setup, in your
own accounts, while the app still runs on Elastic Beanstalk. Keep the
destination's workers and schedules paused.

- **Secrets.** Make new values wherever you can: session-signing keys
  (which sign everyone out once), API tokens you can reissue, and the new
  R2 keys, which the setup makes. Keep an old value only when existing data
  depends on it, such as a key that encrypts columns in the database. For
  each kept value, list it in the app's `secrets_from_vault` with
  `where_the_value_comes_from: an_outside_service` and the
  `steps_to_get_it` for where it lives:
  - an environment property: in the Elastic Beanstalk console, open the
    environment, then **Configuration**, then **Updates, monitoring, and
    logging**, and copy the value under **Environment properties**;
  - Secrets Manager: open the secret in the console and choose
    **Retrieve secret value**;
  - Parameter Store: open the parameter in the Systems Manager console and
    choose **Show decrypted value**.

  The person pastes it at the hidden prompt (`ssh key01-secrets` on the
  multi-server setup, `set-up-single-server secrets set` on the 1-server
  setup). Never run
  `aws secretsmanager get-secret-value` or
  `aws ssm get-parameter --with-decryption` where the coding agent reads
  the output: the value would land in the agent's log.
- **Domain.** The Stack needs the domain's DNS on Cloudflare. If
  it is in Route 53 or at a registrar, move the domain's nameservers to
  Cloudflare days before the cutover. Cloudflare copies the existing
  records. Keep the record that points at Elastic Beanstalk (the `CNAME` to
  `*.elasticbeanstalk.com`, or the alias to the load balancer, which
  becomes a `CNAME` to the load balancer's DNS name) as **DNS only**, the
  grey cloud, so the load balancer's ACM certificate keeps serving until
  the cutover. A Route 53 alias record has no meaning outside Route 53, so
  check each one Cloudflare copied. Check that the site still works on
  Elastic Beanstalk after the nameserver change.
- **Fill a staging copy.** Test the adapted app on the destination with a
  copy of the data before the real move. The rehearsal below does this.

## Rehearse

Do the whole move once on copies, and time each step:

1. Copy the files to the R2 bucket (see [Copy the files](#copy-the-files-from-s3-to-r2)).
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

## Freeze Elastic Beanstalk's background work

Right before the real move, stop all work that writes, so exactly one
place runs jobs and schedules. Scale the worker environment to zero
instances. With no instance, `sqsd` posts nothing, and no `cron.yaml` task
runs. Messages wait in the queue:

```sh
aws elasticbeanstalk update-environment --environment-name "$WORKER_ENV" --region "$REGION" \
  --option-settings Namespace=aws:autoscaling:asg,OptionName=MinSize,Value=0 \
                    Namespace=aws:autoscaling:asg,OptionName=MaxSize,Value=0
# Wait until the environment reports Ready with no instances:
aws elasticbeanstalk describe-environment-health --environment-name "$WORKER_ENV" --region "$REGION" --attribute-names Status InstancesHealth
# Read what is left in the queue and its dead-letter queue:
aws sqs get-queue-attributes --queue-url "$WORKER_QUEUE_URL" --region "$REGION" \
  --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible ApproximateNumberOfMessagesDelayed
```

Write down the worker environment's `MinSize` and `MaxSize` first, from
the environment's configuration, for the rollback.

Messages still in the queue did not run. For each kind, either let them run
first (scale the worker back to one instance until the counts reach zero,
while nothing adds new messages), or add the same work as jobs in the
destination's Postgres queue after the move. The counts are approximate:
an app whose only record of a job is the SQS message needs its own check,
as the [ECS guide](from-ecs.md#freeze-and-export) explains. Read the
dead-letter queue too: its messages are jobs that failed on Elastic
Beanstalk, and the team decides about each kind.

Then turn on the app's maintenance mode, so Elastic Beanstalk refuses
writes from customers while the data moves. If the app has none, add a
setting that makes it answer writes with "Down for maintenance" before the
move.

## Move the database

### On the multi-server setup: logical replication through a relay VM

Follow [Move a database into the Stack](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_a_database_into_the_stack.md),
row "A managed database without WireGuard access: RDS, Cloud SQL, or
Azure", with `through_relay: true`. That procedure owns the copy, the
switch, the short write pause, and the cleanup. Do not replace it with a
separate dump and restore. The [ECS guide](from-ecs.md#database-order-and-replication)
records a tested run of this route with RDS. Supply these facts:

- **Logical replication:** set `rds.logical_replication` to `1` in the
  instance's DB parameter group, then reboot the instance in an agreed
  maintenance window. You can't edit the **default** parameter group directly:
  create a custom parameter group for the same PostgreSQL family, copy any
  changed values, attach it, and reboot. Elastic Beanstalk doesn't manage the
  parameter group, so this change won't trigger an environment update.
- **The replication login:** create `database_moving_in_replication` with
  `LOGIN`, and grant it `rds_replication`, as the Stack procedure says.
- **The source administrator login:** the procedure's helper logs in as
  `postgres`. On RDS, the master user is often named something else, such
  as `ebroot` for an instance created by Elastic Beanstalk. Create
  `postgres` if it is missing, and give it the permissions the procedure
  lists, from the master user.
- **The relay VM:** a temporary Debian 13 EC2 instance in the same VPC as
  the RDS instance. Allow TCP 5432 from the relay's security group to the
  RDS instance's security group only, keeping RDS private.
- **TLS from the relay to RDS:** save AWS's
  [certificate bundle](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html)
  as the relay's provider CA bundle, and use the RDS endpoint's host name,
  never its IP address.

The app moves to the Stack first while still talking to RDS through the
relay. Because every query crosses from your servers to AWS during that phase,
put the new servers in a nearby region and measure real page times as described
in the [shared procedure](from-any-container-platform.md#prepare-the-destination-beside-the-source).
The relay's outbound traffic to the Stack is billed as AWS data transfer for as
long as it runs.

### On the 1-server setup: dump and restore during a short downtime

The 1-server setup runs a single PostgreSQL server, so you move the database
with `pg_dump` and `pg_restore` while the app stays in maintenance mode (for
the duration you measured during rehearsal).

1. On RDS, create a temporary login for the dump, such as
   `migration_reader`, from the master user. Give it read access to every
   table, sequence, and large object of the app's database.
2. Let `server01` reach RDS for the dump, and nothing else. If the
   instance's DB subnet group has public subnets, turn on **Publicly
   accessible** for the dump, and add one inbound rule to the instance's
   security group: TCP 5432 from `server01`'s public IPv4 address only. If
   it has only private subnets, run the dump on a temporary EC2 instance in
   the VPC instead, and bring the file to `server01` through a private R2
   bucket that you empty afterwards.
3. Download AWS's global certificate bundle to `server01` as
   `/root/rds-global-bundle.pem`, from
   `https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem`.
4. Run the dump on `server01` itself, so the data never passes through a
   laptop. `server01`'s `pg_dump` is PostgreSQL 17's, which reads RDS
   versions up to 17. The person types the temporary password at a hidden
   prompt:

   ```sh
   # On server01, as root, in a session the person opens:
   read -rs PGPASSWORD && export PGPASSWORD
   umask 077
   pg_dump --format=custom --no-owner --no-acl \
     "host=shop-db.abcdefghijkl.us-east-1.rds.amazonaws.com dbname=shop user=migration_reader sslmode=verify-full sslrootcert=/root/rds-global-bundle.pem" \
     --file=/root/rds-shop.dump
   unset PGPASSWORD
   ```

   Replace the host with your RDS endpoint. `--no-owner --no-acl` leaves
   out RDS's own roles, such as `rdsadmin` and `rds_superuser`, which do
   not exist on the 1-server setup.
5. Restore into the app's database, which must be empty. If the app's
   migrations already created tables there, the coding agent empties it
   first, after the person agrees.

   ```sh
   # On server01, as root:
   runuser -u postgres -- pg_restore --no-owner --no-acl --role=shop --exit-on-error \
     --dbname=shop < /root/rds-shop.dump
   ```

   `--role=shop` makes the app's own role the owner of every restored
   table. Stop on any error; never ignore one. An extension that RDS
   provides but Debian does not, such as `aws_s3` or `aws_commons`, stops
   the restore: decide about it in the inventory, before the real move.
6. Compare row counts of every table on both sides, and check the
   sequences: `select last_value from` each sequence must be at least the
   highest ID in its table.
7. Turn **Publicly accessible** off again, remove the inbound rule, delete
   the `migration_reader` login, and move `/root/rds-shop.dump` to the
   protected place the team agreed for the recovery period. It holds every
   customer's data.

## Copy the files from S3 to R2

Run the copy on a temporary EC2 instance in the same region (on the Stack,
the relay VM is fine). Give the instance an IAM role that may only read the
source bucket (`s3:ListBucket` and `s3:GetObject` on that bucket). For R2,
the person creates a temporary R2 API token in the Cloudflare dashboard,
with **Object Read & Write** on the destination bucket only, and types it
at hidden prompts on the instance. Install Debian's `rclone` package on the
instance.

```sh
# On the temporary EC2 instance:
read -rs R2_ACCESS_KEY_ID && read -rs R2_SECRET_ACCESS_KEY
export RCLONE_CONFIG_S3_TYPE=s3 RCLONE_CONFIG_S3_PROVIDER=AWS RCLONE_CONFIG_S3_ENV_AUTH=true RCLONE_CONFIG_S3_REGION="$REGION"
export RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_ENDPOINT="https://$CLOUDFLARE_ACCOUNT_ID.r2.cloudflarestorage.com"
export RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
rclone copy "s3:$SOURCE_BUCKET" "r2:$DESTINATION_BUCKET" --checksum --transfers 16
rclone check "s3:$SOURCE_BUCKET" "r2:$DESTINATION_BUCKET" --one-way
```

Copy once while Elastic Beanstalk still serves traffic, then again after
the freeze so the second pass transfers only new and changed files. `rclone
check` must report `0 differences found`. Multipart S3 uploads have an ETag
that isn't an MD5 hash, so `rclone check` compares them by size only; add
`--download` if you want a full byte comparison. Files deleted on S3 after
the first pass remain in R2 - compare the final object lists and delete them
in R2 only once the database no longer references them.

Delete the temporary R2 token and the instance's role after the final pass.
AWS bills data sent from S3 to the internet per GB after a small monthly
free allowance, so a large bucket has a one-time copy cost; the Pricing
Calculator shows it.

## Cut over

1. Confirm the freeze: the worker environment has no instances, the queue
   is handled, and maintenance mode is on.
2. Finish the database move: the multi-server guide's switch, or the 1-server
   setup's restore and checks.
3. Make the final file pass, and `rclone check`.
4. Start the destination app, then its jobs and schedules.
5. Point the hostname at the destination. The Stack's Cloudflare
   setup routes the hostname through the Cloudflare Tunnel; it replaces the
   old record that pointed at Elastic Beanstalk. Because Cloudflare answers
   for the hostname, visitors reach the new servers within seconds, with no
   wait for DNS caches.
6. Stop the web environment, but keep it for rollback. Write down its
   `MinSize` and `MaxSize`, then scale it to zero:

   ```sh
   aws elasticbeanstalk update-environment --environment-name "$WEB_ENV" --region "$REGION" \
     --option-settings Namespace=aws:autoscaling:asg,OptionName=MinSize,Value=0 \
                       Namespace=aws:autoscaling:asg,OptionName=MaxSize,Value=0
   ```

   With no instance, the `*.elasticbeanstalk.com` address answers `503`,
   so no old link or bookmark can write to the old database. The load
   balancer and NAT Gateway still bill by the hour until the cleanup.

## Verify

Check on the live hostname, as a customer would:

- Two returning users log in with their existing passwords, and see their
  own records and files, and only theirs.
- A new record, an edit, an upload, and a download work.
- A job runs: trigger work that used to go through the worker environment,
  and see its result.
- Each schedule runs once at its next time, on the destination only.
- The Stack's checks are green: MMWatchdog, the first backup
  after the move, and the restore drill with the moved data.

## Roll back

- **Before the destination accepts writes:** set the web and worker
  environments' `MinSize` and `MaxSize` back to their recorded values, wait
  until both report healthy, point the hostname back at Elastic Beanstalk
  (restore the old DNS record), and turn maintenance mode off. Starting
  instances takes several minutes.
- **After the destination accepts writes:** RDS no longer has the newest
  data. Freeze the destination, copy the new rows and files back, and check
  them before you send traffic to Elastic Beanstalk again. The Stack's
  database move is one way; it has no automatic way back.

Agree how long the environments, RDS, and the buckets stay in place for
rollback, such as two weeks, before you delete them.

## Clean up AWS

After the agreed recovery period, delete only the resources in your inventory,
then re-list each service to confirm they're gone:

1. **Take your own final copy of the database first.** If the RDS
   instance was created inside an Elastic Beanstalk environment,
   terminating the environment deletes the instance too (with or without a
   final snapshot, by the environment's setting). RDS's automatic backups
   are deleted with the instance. Keep the final `pg_dump` in the protected
   place the team agreed, for the agreed time.
2. Terminate the worker and web environments
   (`aws elasticbeanstalk terminate-environment`). This deletes their
   instances, Auto Scaling groups, the load balancer, and the security
   groups Elastic Beanstalk created. Then delete the application with its
   versions (`aws elasticbeanstalk delete-application --application-name "$APP" --terminate-env-by-force`),
   and empty and delete the `elasticbeanstalk-<region>-<account>` bucket if
   no other application uses it.
3. Delete the RDS instance if it was outside the environment. Turn off its
   deletion protection first, if it is on. Delete its manual snapshots:
   they keep billing after the instance is gone. Delete the custom
   parameter group and the relay or copy instances.
4. Delete the SQS queues and their dead-letter queues, after a final
   look at their counts.
5. Delete the S3 buckets, after a final `rclone check`. A bucket with
   versioning keeps old versions; delete those too.
6. Delete the NAT Gateways, and **release** their Elastic IP addresses: an
   address left allocated keeps billing. Delete the VPC if Elastic
   Beanstalk or the team created it only for this app.
7. Schedule the Secrets Manager secrets for deletion (AWS keeps them 7 to
   30 days first), and delete the Parameter Store parameters, the CloudWatch
   log groups, any ECR repositories, and the IAM roles and instance
   profiles that only this app used, such as `aws-elasticbeanstalk-ec2-role`.
8. Delete the Route 53 hosted zone if the domain moved to Cloudflare. A
   hosted zone bills every month.
9. Check next month's bill in **Billing and Cost Management** to confirm these
   services show $0 (leaving only any AWS services you chose to keep).

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
