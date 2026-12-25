# Deployment

The app runs in one Cloudflare account. There are two setups with the same functions:

| | Free setup | Setup with a container |
|---|---|---|
| For | One person or a few | Many people |
| Costs | Nothing, no way to pay needed | From $5 a month |
| Drawings are processed | In the browser of the user, who keeps the tab open | On Cloudflare, also when the tab is closed |
| Files | In the database of a Durable Object, 800 MB for everybody together | R2, 10 GB of drawings by default |
| Settings | [`wrangler.jsonc`](../apps/worker/wrangler.jsonc) | [`wrangler.container.jsonc`](../apps/worker/wrangler.container.jsonc) |
| Why it is made like this | [D29](architecture.md#d29-in-the-free-setup-the-browser-of-the-user-is-the-cad-processor) | [D28](architecture.md#d28-one-worker-serves-everything-and-the-processor-has-no-internet) |

They have different names and share no data, so both can exist in one account. Projects cannot be moved from one to the other.

## Free setup

### Once per account

The computer that deploys needs what the [README](../README.md#run-it) lists. Sign in with `npx wrangler login` in
`apps/worker`. Where no browser is available, use an API token in `CLOUDFLARE_API_TOKEN` and the ID of the account in
`CLOUDFLARE_ACCOUNT_ID`. The token needs these permissions of the account: Workers Scripts (Edit), D1 (Edit) and Account
Settings (Read).

Create the database, in `apps/worker`:

```bash
npx wrangler d1 create planform
```

It prints the ID of the database. Add it as `"database_id"` to the entry in `d1_databases` in `wrangler.jsonc`, and commit
it; it is not secret. The database is created near you. If the users are somewhere else, add `--location`.

### Every time

In the root of the repository:

```bash
pnpm deploy:cloudflare
```

This builds the web app with the CAD engine, updates the database and deploys the Worker. The app is at the address that Wrangler prints,
`https://planform.<your subdomain>.workers.dev`.

### Limits

The free plan has daily limits for the whole account. When one is reached, the app stops until the next day (UTC) instead of costing
something. As of December 2026, these matter here: 100,000 requests to the API a day
([Workers](https://developers.cloudflare.com/workers/platform/limits/)), and 1 GB for the files
([Durable Objects](https://developers.cloudflare.com/durable-objects/platform/limits/)). An open page asks for news
only while something is being processed, so one person does not come near the first one.

The first visit loads the CAD engine, 23 MB. After that, the browser has it stored. It needs a current version of Chrome, Edge,
Firefox or Safari. Very large drawings need up to 1 GB of memory, which phones may not give.

## Setup with a container

### What it costs

Containers are part of the **Workers Paid plan, $5 a month**. It includes 25 GB-hours of memory, 375 minutes of
processor time and 200 GB-hours of disk a month for them. The processor has 6 GB of memory, so the included memory lasts for about
4 hours a month in which it runs. After that, an hour costs about 6 cents, plus up to 7 cents if it calculates all
the time. As it sleeps when nobody uses it, a few users cost little more than the plan. If it never slept, it would be about
$41 a month, and up to $52 more under full load.

R2 is free up to 10 GB. Prices as of December 2026; see [Containers](https://developers.cloudflare.com/containers/platform/pricing/)
and [R2](https://developers.cloudflare.com/r2/pricing/).

### Once per account

In the [Cloudflare dashboard](https://dash.cloudflare.com):

1. **Workers Paid plan**: Workers & Pages → Plans.
2. **R2**: open R2 Object Storage and enable it. It asks for a way to pay, also for the free amount.

The computer that deploys also needs Docker, to build the container. Sign in as described above. A token needs the
permissions Workers R2 Storage, Queues and Containers as well, each with "Edit".

Then create the places for the data, in `apps/worker`:

```bash
npx wrangler d1 create planform-container
```

```bash
npx wrangler r2 bucket create planform-container-files
```

```bash
npx wrangler queues create planform-container-jobs-dlq
```

```bash
npx wrangler queues create planform-container-jobs
```

Add the ID that the first command prints as `"database_id"` to the entry in `d1_databases` in `wrangler.container.jsonc`.

Deploy as described below. Then set the secret that the Worker signs its requests to the processor with. Nobody has
to know it:

```bash
openssl rand -hex 32 | npx wrangler secret put CAD_PROCESSOR_SECRET --config wrangler.container.jsonc
```

Until then, every job fails. The container reads the secret when it starts, so after changing it later, wait until the
container has stopped (five minutes without use).

### Every time

```bash
pnpm deploy:container
```

The app is at `https://planform-container.<your subdomain>.workers.dev`.

## In both setups

Changes of the database come before the new code, so a migration must work with the code that is still running. Jobs that run
while a new version arrives are interrupted and started again.

### Check it

1. Open the address and upload `samples/apartment.dxf`. The first time takes a few seconds longer, because the CAD engine
   or the container has to start.
2. Enter the heights, build the 3D model and download it.
3. `npx wrangler tail planform` in `apps/worker` shows what the server logs. Logs of a container are in the dashboard under Containers.

### Options

For the setup with a container, add `--config wrangler.container.jsonc` to the commands, and change that file.

- **AI**: off until a key is set with `npx wrangler secret put AI_API_KEY` in `apps/worker`. For another provider than
  DeepSeek, also change `AI_BASE_URL` and `AI_MODEL`. See [AI service](api.md#ai-service).
- **Only for you**: anybody who knows the address can use the app, though nobody sees the projects of others. Cloudflare Access can put a
  sign-in in front of it: in the dashboard, open the Worker, then its Domains, and turn on
  [Cloudflare Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) for the `workers.dev` address.
- **Own domain**: add `"routes": [{ "pattern": "plans.example.com", "custom_domain": true }]`. The
  domain must be in the same Cloudflare account. No other setting is needed, but guests of the old address do not
  see their projects at the new one, as their cookie belongs to the old one.
- **More room**: `MAX_STORED_BYTES`. In the free setup it covers everything that is stored, and cannot go above 1 GB. With a
  container it covers the uploaded drawings, and plans and 3D models come on top.
- **More at once**, with a container: two jobs run at a time; others wait in the queue. To run more, raise `INSTANCE` in
  `src/container.ts`, `max_concurrent_jobs` in `services/cad-processor/app/config.py` and `max_concurrency` in
  `wrangler.container.jsonc` together. Each job can need 2 GB.

### Before inviting many people

- There are **no accounts**. Whoever clears the cookies of the browser loses access to their projects, and nobody can open
  them on a second device (D8). Instead of accounts, limits for each network address keep one visitor from using up what
  everybody shares.
- Projects of guests who never come back are **not deleted**. They use up the room for drawings.
- There is no page about data protection or terms of use.
