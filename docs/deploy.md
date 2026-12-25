# Deployment

Everything runs in one Cloudflare account, as one Worker with the name `planform` ([D28](architecture.md#d28-one-worker-serves-everything-and-the-processor-has-no-internet)):

| Piece | On Cloudflare |
|---|---|
| Web app | Static files of the Worker |
| API and queue consumer | The Worker itself |
| CAD processor | A container, started by the Worker when there is work, stopped after five minutes without any |
| Data | D1 database `planform`, R2 bucket `planform-files` |
| Jobs | Queues `cad-jobs` and `cad-jobs-dlq` |

The settings are in [`apps/worker/wrangler.jsonc`](../apps/worker/wrangler.jsonc).

## What it costs

Containers are part of the **Workers Paid plan, $5 a month**. It includes 25 GB-hours of memory, 375 minutes of
processor time and 200 GB-hours of disk a month for them. The processor has 6 GB of memory, so the included memory lasts for about
4 hours a month in which it runs. After that, an hour costs about 6 cents, plus up to 7 cents if it calculates all
the time. As it sleeps when nobody uses it, a few users cost little more than the plan. If it never slept, it would be about
$41 a month, and up to $52 more under full load.

R2 is free up to 10 GB. Prices as of December 2026; see [Containers](https://developers.cloudflare.com/containers/platform/pricing/)
and [R2](https://developers.cloudflare.com/r2/pricing/).

## Once per account

In the [Cloudflare dashboard](https://dash.cloudflare.com):

1. **Workers Paid plan**: Workers & Pages → Plans.
2. **R2**: open R2 Object Storage and enable it. It asks for a way to pay, also for the free amount.

The computer that deploys needs what the [README](../README.md#run-it) lists, and Docker, to build the container.
Sign in with `npx wrangler login` in `apps/worker`. Where no browser is available, use an API token in
`CLOUDFLARE_API_TOKEN` and the ID of the account in `CLOUDFLARE_ACCOUNT_ID`. Start with the template "Edit Cloudflare Workers", and
add these permissions of the account, each with "Edit": D1, Queues, Containers.

Then create the places for the data, in `apps/worker`:

```bash
npx wrangler d1 create planform
```

```bash
npx wrangler r2 bucket create planform-files
```

```bash
npx wrangler queues create cad-jobs-dlq
```

```bash
npx wrangler queues create cad-jobs
```

The first command prints the ID of the database. Add it as `"database_id"` to the entry in `d1_databases` in
`wrangler.jsonc`, and commit it; it is not secret. The database and the bucket are created near you. If most users are
somewhere else, add `--location` to the first two commands.

Deploy as described below. Then set the secret that the Worker signs its requests to the processor with. Nobody has
to know it:

```bash
openssl rand -hex 32 | npx wrangler secret put CAD_PROCESSOR_SECRET
```

Until then, every job fails. The container reads the secret when it starts, so after changing it later, wait until the
container has stopped (five minutes without use).

## Every time

In the root of the repository:

```bash
pnpm deploy:cloudflare
```

This builds the web app, updates the database and deploys the Worker with a new image of the processor. The app is at the address that
Wrangler prints, `https://planform.<your subdomain>.workers.dev`.

Changes of the database come before the new code, so a migration must work with the code that is still running.

Jobs that run while a new version arrives are interrupted and tried again by the queue.

## Check it

1. Open the address and upload `samples/apartment.dxf`. The first job after a pause takes a few seconds longer, because
   the container has to start.
2. Enter the heights, build the 3D model and download it.
3. `npx wrangler tail` in `apps/worker` shows what the Worker logs. Logs of the container are in the dashboard under Containers.

## Options

- **AI**: off until a key is set with `npx wrangler secret put AI_API_KEY` in `apps/worker`. For another provider than
  DeepSeek, also change `AI_BASE_URL` and `AI_MODEL` in `wrangler.jsonc`. See [AI service](api.md#ai-service).
- **Own domain**: add `"routes": [{ "pattern": "plans.example.com", "custom_domain": true }]` to `wrangler.jsonc`. The
  domain must be in the same Cloudflare account. No other setting is needed, but guests of the old address do not
  see their projects at the new one, as their cookie belongs to the old one.
- **More room**: `MAX_STORED_BYTES` limits all uploaded drawings together, at first to 10 GB. Plans and 3D models come on top.
- **More at once**: two jobs run at a time; others wait in the queue. To run more, raise `INSTANCE` in `src/container.ts`,
  `max_concurrent_jobs` in `services/cad-processor/app/config.py` and `max_concurrency` in `wrangler.jsonc` together. Each
  job can need 2 GB.

## Before inviting many people

- There are **no accounts**. Whoever clears the cookies of the browser loses access to their projects, and nobody can open
  them on a second device (D8). Instead of accounts, limits for each network address keep one visitor from using up what
  everybody shares.
- Projects of guests who never come back are **not deleted**. They use up the room for drawings.
- There is no page about data protection or terms of use.
