# Recipe backlog

These are the recipes we would most like to have, in priority order within
each category. Each one is a good size for one contributor, or for a coding
agent with a spare afternoon.

To take one, open an issue named "Working on: <id>" so nobody else starts
the same recipe. Then follow [CONTRIBUTING.md](CONTRIBUTING.md) and the
[Recipe Contract](CONTRACT.md). When a recipe is merged, it leaves this list.

## `services/`

*(No open items right now: `plausible-analytics`, `clickhouse-analytics-pool`, and `media-worker-pool` are now in `services/`.)*

## `watchdog-checks/`

*(No open items right now: `http-endpoint-latency` and `outside-service-reachability` are now in `watchdog-checks/`.)*

## `providers/`

Each new provider whose API takes a token in a header also needs a one-line
change in the Stack: its API address added to `providerGuideAPIAddresses`
in `set_up_outside_services/personal_token.go` in
[monkeymaxxing-stack](https://github.com/monkeymaxxing/monkeymaxxing-stack).
That list keeps a coding agent from sending the provider token to any other
host. Link that change from the recipe's pull request.

1. **`netcup`** (multi-server setup): low-cost servers in Germany and Austria. Check
   first how its API manages servers and keys.
2. **`upcloud`** (multi-server setup): servers in Europe, the US, and Asia, with a
   token-based API.
3. **`akamai-linode`** (multi-server setup): Linode servers. An earlier attempt stopped
   when the account was rejected at sign-up review, so start with an account
   that is already approved.

## `frameworks/` and `migrations/`

1. **Re-checks on newer versions:** apply an existing guide on the newest
   Stack release and the framework's newest version, then send the
   changes it needed.
2. **New framework guides:** Phoenix (Elixir), Spring Boot (Java), and
   ASP.NET Core, each with an example app that meets the app contract.
