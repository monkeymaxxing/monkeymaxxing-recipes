---
id: from-kubernetes
title: Move from Kubernetes to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves an app out of Kubernetes. The database moves last.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Kubernetes to your own system

## Variances and guidance needs

This guide moves an application out of Kubernetes while moving PostgreSQL last. Pair it with the [shared container migration procedure](from-any-container-platform.md) for the app contract, file transfer, routing, and operational acceptance. The Kubernetes-specific steps below cover resource ownership, stopping controllers from recreating workloads, persistent volumes, and private access to an in-cluster database.

| Source behavior | Guidance and tested boundary |
| --- | --- |
| Deployments recreate Pods | Scale desired replicas to zero; deleting individual Pods doesn't stop execution. |
| CronJobs start independent Jobs | Suspend the CronJob, then drain active Jobs separately, because suspension leaves running Jobs alone. |
| GitOps, HPA, operators, and external deploy hooks | Find and pause the real owner before changing desired state. The example fixture has none of these owners. |
| PostgreSQL lives inside k3s | Keep the database StatefulSet running during the app move, exposing it only over WireGuard through a transition Service. |
| Secret files and ConfigMaps | Export live values through an authorized, protected route, because Git and image archives don't contain runtime values. |
| Private uploads live on a PVC | Export files from the owning node separately, keeping object keys and owner links intact when importing into object storage. |
| PostgreSQL inside a dedicated source cluster | The Stack copies data through logical replication with schema changes frozen, then transfers sequences and large objects during the switch. |
| Managed Kubernetes storage and identity | EKS, GKE, and DigitalOcean Kubernetes variations are documented below, not live-tested. |
| Stack-generated database URLs | `database_moving_in` lists the old address first and keeps destination app logins read-only until the switch. |

## What the example proves

The [example](from-kubernetes/README.md) runs a handwritten Node customer portal on a single k3s node. It includes web and worker Deployments, a Service, Ingress, CronJob, ConfigMap, mounted Secret, PostgreSQL StatefulSet, and persistent uploads, with accounts backed by application-owned bcrypt verifiers and UUIDs.

The handoff first moves the web process, file storage, workers, and schedule ownership onto standalone Linux containers that connect back to PostgreSQL inside k3s over WireGuard. Once that works, the Stack's copy and switch playbooks migrate PostgreSQL through logical replication before you shut down the source cluster. See the [test record](from-kubernetes/test_record.md) for measured timings and limits.

The [Stack database-move procedure][database-move] owns database setup, copying, switching, and failure recovery. The fixture ran the real copy and switch playbooks against a Stack-shaped destination, migrating from PostgreSQL 15.19 inside k3s to PostgreSQL 17.11 with a 1.14-second reported pause and all 76 acknowledged load-test writes preserved on both the primary and replica. The destination kept serving customer actions after the entire source machine powered off; the [test record](from-kubernetes/test_record.md) covers timing definitions, checks, and boundaries. Full initial setup, formation failover, backups, real R2 authorization, public TLS, and tunnel cutover still require separate acceptance.

## Inventory the source facts

Before changing anything, record the source commit, dependency lockfile, image digests, Kubernetes distribution and version, PostgreSQL version, extensions, and external service dependencies. Separately list accounts, password-verifier formats, sessions, record owners, document keys, hashes, queued work, schedules, and migration ledgers.

Start with the example's [inventory command](from-kubernetes/scripts/inventory-source.sh). Select the right kubeconfig and record the current context before collecting live objects, keeping all inventory output outside Git because Secrets, annotations, and Pod specs can hold credentials:

```sh
umask 077
kubectl config current-context
bash scripts/inventory-source.sh /secure/portal-source-inventory
```

Inspect `ownerReferences`, deployment managers, Helm releases, admission controllers, and any custom resources returned by `kubectl api-resources`. Track down Argo CD, Flux, operators, HPA or KEDA autoscalers, CI deploy hooks, external schedules, and direct database writers if present - `kubectl get all` in a namespace misses many of these.

For each PVC, record its bound PV, storage class, reclaim policy, owning node, CSI driver, snapshots, and actual filesystem path. A Kubernetes manifest or volume snapshot doesn't export application rows or private file bytes on its own. Also inventory every cluster-internal service DNS name the app calls so you can replace them at the destination.

Classify each dependency as **move**, **replace**, **retain**, or **retire**, and write down why. Keeping RDS, Cloud SQL, an identity provider, or an existing bucket means retaining that cloud dependency even after the cluster is gone.

## Freeze source execution and export

Rehearse on a disposable copy before freezing production. For the final app handoff, pause external reconciliation and new writes, suspend schedules, and drain active work while keeping PostgreSQL running.

In the example, pause writes and worker claims through the existing PostgreSQL administrative connection:

```sql
UPDATE controls SET maintenance=true, jobs_paused=true WHERE id=1;
```

Those flags block new HTTP mutations and prevent workers from claiming new reports, though any report transaction already running must finish or roll back before export. Inventory and drain active native Jobs as well:

```sh
kubectl -n portal patch cronjob/session-cleanup --type=merge \
  -p '{"spec":{"suspend":true}}'
kubectl -n portal get jobs,pods
kubectl -n portal scale deployment/worker --replicas=0
kubectl -n portal wait --for=delete pod -l app=worker --timeout=60s
```

The source worker catches SIGTERM and exits after finishing its current report transaction, committing the database lock, report output, and completion state together. If shutdown interrupts a transaction, PostgreSQL rolls it back and leaves the report pending. The fixture's 30-second Pod grace period covers the worker's bounded transaction time; longer jobs need a measured drain period or an explicit checkpoint.

Once source execution is paused, export exact rows and upload bytes through the read-only web Pod:

```sh
kubectl -n portal exec deployment/web -- sh -c \
  'umask 077; mkdir /tmp/export; EXPORT_DIR=/tmp/export node scripts/audit-database.mjs export; EXPORT_DIR=/tmp/export node scripts/transfer-files.mjs export'
pod=$(kubectl -n portal get pods -l app=web -o jsonpath='{.items[0].metadata.name}')
kubectl -n portal cp "$pod:/tmp/export/." /secure/portal-export/
kubectl -n portal exec postgres-0 -- pg_dump -U portal -d portal -Fc \
  > /secure/portal-export/database.dump
kubectl -n portal scale deployment/web --replicas=0
kubectl -n portal wait --for=delete pod -l app=web --timeout=60s
kubectl -n portal get deployments,cronjobs,jobs,pods
```

Create `/secure/portal-export/` with mode 700 before copying. These commands rely on the example's local in-Pod PostgreSQL auth; use a protected passfile or service config if your cluster requires credentials.

In the export directory, `table-audit.json` captures all eight application tables (including password hashes and active session hashes), `files.json` records every local file key, size, and SHA-256 (even files missing from document metadata), and `objects/` stores the checksummed file bytes. The export scripts fail if any referenced file is missing or mismatched, and because all writers stay frozen during collection, the SQL dump and row audit match.

Export live Secrets and ConfigMaps into the protected inventory, keeping any encryption or signing keys that existing data or cookies depend on. Archive the source revision separately with its container recipe, lockfile, SQL migrations, and deployment manifests; a code archive never includes runtime Secrets or PVC data.

After freezing, confirm zero web Pods, zero worker Pods, and zero active source Jobs remain, and verify that external reconciliation owners can't scale replicas back up. The k3s fixture restarts the control plane too, confirming the app stays stopped.

## Keep the in-cluster database reachable

Join the database's Kubernetes node to the destination's private WireGuard network before moving the app, keeping the old database close enough to the new app servers for acceptable query latency. Follow the shared procedure for WireGuard peer enrollment and firewall setup.

The fixture limits NodePort listeners to the WireGuard subnet in the k3s server configuration:

```yaml
kube-proxy-arg:
  - nodeport-addresses=10.203.11.0/24
```

In the example, the source node uses WireGuard address `10.203.11.1` and the destination uses `10.203.2.1`. Apply [database-transition-service.json](from-kubernetes/database-transition-service.json) only after the WireGuard interface and listener restriction are active; it maps node port 30432 to the database Pod's port 5432.

Point `database_moving_in` at the old PostgreSQL server itself through the transition Service, never at PgBouncer or another pooler, because a pooler between the Stack apps and the old database can defeat the read-only fence and lose acknowledged writes. The old Kubernetes platform can keep using its own pooler until the switch, and you can add the Stack's PgBouncer afterward by following [Add PgBouncer](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/add_pgbouncer.md). If a chart or operator fronts Postgres with a pooler Service, locate the primary PostgreSQL Service instead, check its target Pods and `targetPort`, and run `SHOW port;` inside the primary Pod to verify the actual listening port.

Because the database Pod listens on its Pod IP rather than the node's WireGuard address, keep `listen_addresses='*'` inside the bundled PostgreSQL Pod instead of copying the bare-host procedure's WireGuard listener address into Pod config.

The transition Service sets `externalTrafficPolicy: Local` so PostgreSQL sees the caller's real source IP. Connect to the WireGuard node that actually runs the ready PostgreSQL Pod - a node without a local endpoint won't forward the connection. Before tightening `pg_hba.conf`, run `SELECT inet_client_addr()` from the destination app and database servers through the transition Service to confirm PostgreSQL sees each server's WireGuard address, and leave the source app's existing Pod-network rules intact while the source app still runs. If your cluster uses a different networking stack, run the same observed-address check before editing authentication rules.

Confirm authenticated database access through `10.203.11.1:30432` from the destination, and confirm that the node's non-WireGuard address refuses port 30432. Never expose the database via public Ingress or an internet-facing LoadBalancer. Because kube-proxy and CNI setups vary, managed clusters need their own reachability check; see the [k3s server reference](https://docs.k3s.io/cli/server) for kube-proxy arguments.

Enroll the source node as the unmanaged `database_moving_in` peer outside the normal Stack database inventory, using port 30432 as the example's source database port. Follow the [Stack procedure][database-move] to prepare the old PostgreSQL server and set up the inventory and matching app credentials, applying PostgreSQL config changes through whichever StatefulSet or operator owns the database. The fixture's source manifest enables `wal_level=logical` and sets the short sender timeout required by the procedure; schedule the PostgreSQL restart needed for those settings before moving live app traffic.

Keep the database's PVC and StatefulSet running until the Stack finishes copying and switching, and pause any operator, GitOps controller, or deploy hook that could reset the read-only fence or recreate old app writers. Check for PostgreSQL command-line overrides or mounted config files in the owning controller, because an override that forces writable transactions would break the switch's read-only fence.

## Restore on Linux and verify execution

Build the example's portable image with `app/` as the full build context. The destination omits `UPLOADS_DIR` and `DATABASE_URL_FILE`, reading PostgreSQL and S3 settings from a protected environment file instead. Keep the original SQL migration files unchanged so their checksums still match the migration ledger.

Import the exported files into an empty private destination bucket using the original object keys, which avoids rewriting document rows. Before enabling destination writes, compare against the original database over WireGuard and verify the imported bytes:

```sh
podman run --rm --network host --user 0 --env-file /secure/portal.env \
  -v /secure/portal-export:/export:ro portal \
  node scripts/audit-database.mjs compare
podman run --rm --network host --user 0 --env-file /secure/portal.env \
  -v /secure/portal-export:/export:ro portal \
  node scripts/transfer-files.mjs import
```

If you want a separate disposable restore rehearsal, load `database.dump` into an empty PostgreSQL 17 database using `pg_restore --no-owner --no-acl --exit-on-error` with protected PostgreSQL connection settings before running the comparison. Follow the example's [testing procedure](from-kubernetes/testing.md) before switching to destination execution.

Verify returning passwords, stable IDs, original private downloads, guessed-ID refusals, CRUD, new uploads, and shared session revocation while keeping source web and worker replicas at zero. Set `controls.maintenance=false` only after exact row and byte checks pass, and enable report processing only on the destination.

The hourly cleanup command is `node schedule.mjs`. A destination systemd timer or your app's scheduler must own that hourly UTC run; the database receipt prevents duplicate committed cleanups within the same hour, and the fixture tests overlapping invocations and restarts. Note that the Stack has no generic CronJob importer.

## Replicate the database last

Follow [Move a database into the Stack][database-move]. Logical replication works across PostgreSQL major versions as long as your schema, extensions, and client drivers are compatible, copying into the Stack's standard database formation.

For the fixture's address plan, the inventory looks like this:

```yaml
vars:
  database_moving_in:
    wireguard_address: 10.203.11.1
    wireguard_public_key: "F2qpGm7+0rhvkiDtzK0xwD1vM9t3q0HjOdC2mW1W3XY="
    public_ipv4_address: 203.0.113.50
    postgres_port: 30432
    copy_onto: db01
    apps: [portal]
    through_relay: false
```

Replace the example key and public IP with your source node's real values. The source address sits inside `private_ip_ranges.database_moving_in`, separate from every normal role range, so the old Kubernetes node never joins `nodes` or `database_servers`. Follow the [Stack procedure][database-move] for the required roles, grants, vault entries, publication, and matching app password.

Move app execution first and verify customer actions against the old database over WireGuard, keeping source web and worker Deployments at zero, the CronJob suspended, and active source Jobs drained. Keep schema migrations frozen during copying because logical replication doesn't replicate DDL. From the key server, start the copy:

```sh
./server_management_scripts/run_mmx_on_util01 run copy_the_database_moving_in
```

Wait for every subscribed table to report ready, as described in the shared database procedure. Keep the PostgreSQL StatefulSet running - the switch still needs the publisher for final catch-up, sequence values, and large objects - and watch the source PVC's free space while replication slots retain WAL.

## Switch and verify

Keep a continuous HTTP writer running against the destination app, logging every acknowledged record ID and response time, and capture destination container start times before switching. Then run:

```sh
./server_management_scripts/run_mmx_on_util01 run switch_to_the_database_moving_in
```

Use the [Stack procedure][database-move] for pause measurements and failure recovery. The playbook fences each listed source database read-only, terminates the listed app sessions, catches up logical replication, transfers sequences and large objects, and opens destination app logins. Because the copied Node helper checks transaction writability, new connections skip the fenced source and the unfinished destination, letting the web containers stay up while fresh connections move to the new writable primary.

On Kubernetes, preserve that read-only fence through whichever StatefulSet or operator owns the database, and keep the original PVC until acceptance (since PostgreSQL stores `ALTER DATABASE` defaults inside the cluster). Do not let reconciliation replace the old cluster or restore a writable default during the switch. After cleanup completes, verify acknowledged writes, returning accounts, original files, queue state, and unchanged web container start times, and confirm the source replication slot and destination subscription are gone.

## Cut over and define rollback

Follow the [shared container procedure](from-any-container-platform.md) for public traffic, cookies, object authorization, backup acceptance, and rollback dependencies; the targeted fixture only exercised isolated HTTP and an S3-compatible test service.

The [Stack database procedure][database-move] defines which switch failures reopen the source and which leave it fenced, so check the recorded switch state before changing either database's write setting. Once the destination accepts writes, rolling back requires reconciling data and external side effects - restarting the old StatefulSet is not a rollback.

## Retire the source

Finish the database procedure's backup and temporary-setting cleanup before retiring a real source, and remove `database_moving_in` before running another normal configuration apply.

Scale the source PostgreSQL StatefulSet to zero only after the switch and subscription cleanup are done:

```sh
kubectl -n portal scale statefulset/postgres --replicas=0
kubectl -n portal wait --for=delete pod/postgres-0 --timeout=60s
kubectl -n portal get deployments,statefulsets,cronjobs,jobs,pods
```

Keep the StatefulSet's GitOps, Helm, or operator owner paused so it can't bring the old primary back. Next, stop the source cluster and re-run customer reads, writes, uploads, report completion, and destination schedule checks, recording the retention period and cleanup owner for a real migration.

After recovery acceptance, delete resources by their recorded identities and re-list the cluster, nodes, volumes, snapshots, load balancers, and any retained cloud dependencies separately. Remember that deleting a PVC or namespace can also delete backing storage depending on the volume's reclaim policy.

## Named distribution variations

| Variation | Extra discovery and handoff work | Evidence |
| --- | --- | --- |
| k3s | Inspect local-path PV and node affinity, node storage, bundled Traefik, and the active kube-proxy configuration; export local bytes from the owning node. | Targeted live fixture. |
| Amazon EKS | Inventory EBS and EFS volumes, CSI provisioners, Pod Identity or IRSA, external Secrets, load balancers, and managed databases; replace cluster-bound API identity with destination-authorized access. | Documented, not live-tested. |
| Google GKE | Inventory Persistent Disk and Filestore, CSI drivers, node topology, Workload Identity Federation, external secret owners, and Cloud SQL connectivity; replace cluster-bound identity and prove private database routing. | Documented, not live-tested. |
| DigitalOcean Kubernetes (DOKS) | Inventory block volumes, snapshots, load balancers, Spaces credentials, and database dependencies; verify retention behavior before deleting PVCs or the cluster. | Documented, not live-tested. |

On EKS, [AWS Pod Identity](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html) binds an IAM role to a service account inside a specific cluster rather than producing a portable credential file, and EBS CSI manages EBS-backed volumes ([AWS EBS storage](https://docs.aws.amazon.com/eks/latest/userguide/ebs-csi.html)).

On GKE, storage and Workload Identity Federation each require separate inventory and destination access plans (see [GKE storage](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/storage-overview) and [GKE identity](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/workload-identity)). On DigitalOcean, check how PVC and cluster operations affect backing volumes in [DOKS volume deletion](https://docs.digitalocean.com/products/kubernetes/how-to/delete-volumes/).

These distribution notes don't cover arbitrary custom operators, service meshes, network policy replacements, multi-zone setups, or managed identity exports.

## Evidence

The [test record](from-kubernetes/test_record.md) documents versions, commands, row and file counts, write-pause measurements, failures, replay results, and untested branches, and the example's [acceptance contracts](from-kubernetes/README.md#acceptance-contracts) define completion for the targeted fixture.

[database-move]: https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/skills/monkeymaxxing-stack/systems_repository_template/operating_guides/move_a_database_into_the_stack.md

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
