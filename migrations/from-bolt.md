---
id: from-bolt
title: Move from Bolt to your own system
category: migrations
applies_to: [multi-server, one-server]
summary: Moves an app built in Bolt and replaces the services Bolt supplied.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Move from Bolt to your own system

## Variances and guidance needs

This guide walks through moving an app built in Bolt onto the Monkeymaxxing Stack. Because Bolt
wires together third-party backend and hosting services, you start by identifying what your app
actually uses, then follow the Supabase and Netlify migration guides below. No Bolt-hosted
migration or Stack deployment was run end to end for this guide; the external documentation links
were checked on 2026-11-04.

- Direct code editing and terminal access in Bolt require a Chromium browser such as Chrome or
  Vivaldi; Safari only shows read-only code. See [supported browsers](https://support.bolt.new/reference/supported-technologies).
- Linking a GitHub account requires your GitHub primary email to match your Bolt account email
  (observed during account setup, not independently reproduced during this migration check).
  Downloading a code archive avoids GitHub linking altogether.
- A code download doesn't include live database records, user credentials, or uploaded file bytes.
  Export those separately before switching services.

## Find the parts your app uses

Bolt generates ordinary JavaScript apps, typically Vite/React or Next.js. React renders the UI,
Vite bundles browser files, and Next.js can also run server-side code. Separately, the backend
stores database records, handles user sign-in, and keeps uploaded files.

Ask your coding agent to record the following from your actual project:

| Part | Where to look |
| --- | --- |
| App code | Read `package.json`, build scripts, dependency lockfiles, and Vite or Next.js configuration. |
| Backend | Compare Bolt's Database panel with the code's service URLs and Supabase client calls. |
| Hosting | Check Publish settings, the live domain, and any connected Netlify site. |
| Functions and jobs | List server functions, queue tables, schedules, integrations, and secret names. Keep secret values private. |

A Bolt app may use your own Supabase project or Bolt's built-in Supabase-backed database,
authentication, storage, and functions (see [Supabase's Bolt Cloud description](https://supabase.com/blog/bolt-cloud-launch)).
Hosting can be [Bolt hosting or Netlify](https://support.bolt.new/integrations/netlify). Using
Netlify for hosting doesn't mean Netlify stores your users or uploaded files.

## Get the code out

In your Bolt project, click the project title and choose **Download**, then unzip the archive and
keep the source, lockfiles, migrations, and function files together (see [Bolt's download instructions](https://support.bolt.new/managing-projects/projects-files)).
You can also clone the repository through the project's [GitHub connection](https://support.bolt.new/integrations/git).
Record the commit revision or archive checksum before you start editing.

If your app uses Bolt Database, get authorized access to the backend before touching anything else.
Default Bolt backends belong to Bolt's organization and don't automatically show up in your
personal Supabase dashboard (see [Supabase's ownership explanation](https://supabase.com/kb/troubleshooting/supabase-project-provisioned-via-bolt-not-visible-in-dashboard)).
Bolt documents **Database → Advanced → Claim** to transfer a database into your Supabase account,
which requires Bolt Pro or Teams and a destination Supabase organization owner - confirm the
current flow and pricing before making a paid change. Do not use **Connect** by mistake: it
replaces the database connection and can cut off access to your existing data. See
[Claim versus Connect](https://support.bolt.new/integrations/supabase#claim-your-bolt-database-in-supabase).

## Follow the guide for each service

- For Supabase or a claimed Bolt backend, follow [From Supabase](from-supabase.md). Inventory
  users, permissions, files, functions, and jobs before adapting the example to your schema;
  claiming the project doesn't by itself prove password or file export.
- For Netlify hosting and any Netlify services your app uses, follow [From Netlify](from-netlify.md),
  keeping the Supabase export path when Supabase owns the backend.
- For Bolt hosting, follow your framework's deployment guide after replacing the managed backend
  calls. A static browser app still needs a serving process that meets the
  [Stack app contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/docs/design.md#the-app-contract).

Keep the original Bolt deployment running until the destination's data checks and rollback plan
pass, and make sure pending jobs run in only one location during cutover. The
[example README](from-bolt/README.md) records this guide's scope and proof limits.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
