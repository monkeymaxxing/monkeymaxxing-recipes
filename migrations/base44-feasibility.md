---
id: base44-feasibility
title: Check whether a Base44 app can move
category: migrations
applies_to: [multi-server, one-server]
summary: Explains what a Base44 export leaves behind, so you can judge the work before you start. Based on the Base44 documentation only.
author: monkeymaxxing
vetted_on: 2026-11-21
vetted_against:
  multi-server: v0.1.0
vetted_method: review-only
---

# Check whether a Base44 app can move

Checked against official documentation on 2026-11-04. Base44 generates apps from prompts and hosts their backend services. Based on the docs, moving an app onto your own Stack looks feasible as a backend-replacement project, provided the checks below pass. Exporting the code alone leaves Base44 dependencies wired in. This is a documentation review only - no account changes, purchases, exports, or live tests were run.

## What a Base44 app contains

According to the [project structure docs](https://docs.base44.com/developers/app-code/overview/project-structure), the exported app is a React frontend built with Vite that talks to Base44 through its SDK. Base44 hosts a managed NoSQL database (storing document-shaped records rather than Postgres tables), login and sessions, permissions, custom TypeScript backend functions running on Deno (see [backend features](https://docs.base44.com/developers/backend/overview/features)), integrations, and hosting.

## What can leave, and on which plan

| Part | Documented route and plan | Export boundary |
| --- | --- | --- |
| Code and data definitions | ZIP export requires **Builder or higher**, edit access, and a desktop machine. | Includes frontend code, backend function source, and table schemas and permissions. Excludes records, users, secrets, and version history. |
| Git repository | GitHub sync requires **Builder or higher**, and only the app owner can connect the repo. | Keeps app source outside Base44, but doesn't export the managed backend. |
| Business records | Dashboard -> Data -> select table -> More actions -> Export downloads CSV. No separate paid export gate is documented. | Clear all searches and filters to get the full table, then export every table and compare row counts and IDs. |
| User profiles | The beta **List app users** API returns IDs, emails, names, roles, and timestamps. | Needs authorized editor or workspace-owner credentials, and permissions may filter results. No separate paid gate is documented. |
| Passwords and sessions | No portable credential or session export is documented on any plan. | Exporting user profiles doesn't keep passwords or active logins. |
| Uploaded files | Download bytes through each file's authorized app route. No bulk export or paid export gate is documented. | File URLs in CSV aren't the actual file bytes, so private-file export still needs a live test. |

The details above come from Base44's [code-export guide](https://docs.base44.com/documentation/building-your-app/developer-tools#exporting-your-code) (ZIP contents and the Builder gate), [GitHub instructions](https://docs.base44.com/developers/app-code/local-development/github) (repo access), [data guide](https://docs.base44.com/Building-your-app/Managing-your-app-data#exporting-data) (CSV and filtered exports), and [user API reference](https://docs.base44.com/api-reference/list-app-users) (profile fields, permissions, and paging). None of these routes have been tested on a live app here.

User uploads live separately from the editor's file library, where private files use temporary links, and Base44 notes that generated app logos can't be exported (see [media and uploads](https://docs.base44.com/Building-your-app/Using-media)). For an actual migration, inventory every file reference and owner, verify downloaded byte lengths and SHA-256 checksums, and recreate secrets from your own records outside the code export.

## Required price

**Builder is the lowest plan documented for ZIP export, GitHub sync, and backend functions**, listed at **US$50 month to month** or **US$40/month billed annually** (US$480 up front, not a US$40 single month). Starter costs US$20/month and lets you edit code, but doesn't unlock the documented export routes. Builder includes 250 message credits and 10,000 integration credits per month - check the [official price table](https://base44.com/guides/how-much-does-base44-cost) and [plan features](https://docs.base44.com/Account-and-billing/Billing-and-plans), and verify checkout totals and renewal terms before making any approved purchase. This review itself costs US$0 and requires no upgrade.

## Is a Stack guide feasible?

**A Stack migration looks feasible as a backend rewrite, assuming the checks below pass.** That's an inference from Base44's export docs rather than a proved migration. Base44 doesn't support self-hosting its backend: hosting exported frontend code elsewhere still sends data, login, function, and integration calls back to Base44 (see [running exported code elsewhere](https://docs.base44.com/documentation/building-your-app/developer-tools#running-it-elsewhere)).

Your coding agent will need to swap out the Base44 SDK for an app-owned API, Postgres tables and permissions, shared sessions, and private R2 storage, while porting custom functions, integrations, schedules, and queued jobs. Keep user IDs and ownership mappings intact, plan for a password-reset flow or identity-provider reconnection unless a live export proves credentials can move, and don't promise that active sessions will survive cutover.

Before treating this as a repeatable guide, test a synthetic app end to end: prove complete record and profile exports plus authorized downloads of every private file, then verify returning-user login, owner isolation, exact file bytes, and pending and completed jobs on the new backend. Freeze source writes and schedules before the final snapshot, run jobs in only one place during cutover, and prove the [Stack app contract](https://github.com/monkeymaxxing/monkeymaxxing-stack/blob/main/docs/design.md#the-app-contract), database switchover, two-server sessions, and restore recovery. Until those checks pass, treat this as a proposed migration rather than a proved exit.

> [!IMPORTANT]
> Reviewed once when added. Recipes are not re-tested on every Stack release and are outside core support.
