# curt

A private, multi-domain URL shortener for your own Cloudflare account. Redirects run on Cloudflare Workers, sign-in uses your OIDC provider, and click stats go to your Grafana.

- Fast redirects that don't depend on your own servers
- Several short domains, custom or random slugs, tags, expiry, QR codes
- Dashboard in light and dark, JSON API, and a `curt` command
- Prometheus `/metrics` and a Grafana dashboard
- Free up to 100,000 requests a day, then $5 a month for up to about 10 million redirects

**Status:** new. Running on one live deployment since November 2026.

## How it works

| Part | What it does |
|---|---|
| `workers/redirect` | Answers on your short domains. Reads Workers KV, falls back to D1, records the click |
| `workers/admin` | Dashboard, API, sign-in, `/metrics`, hourly maintenance |
| `web` | The dashboard |
| `cli` | The `curt` command |
| `grafana` | Dashboard, alert and scrape examples |

More in [the architecture](docs/ARCHITECTURE.md) and [the requirements](docs/PRD.md).

## Try it locally

Needs Node.js 22.12 or newer.

```bash
npm ci
```

```bash
npm run dev
```

Open http://localhost:8790. A stub provider lets you sign in as an admin, a member or an outsider. Short links answer on http://127.0.0.1:8791. Nothing leaves your machine.

## Deploy

You need a Cloudflare account with your short domains on it, and an OIDC provider. The configuration files in `workers/*/wrangler.jsonc` hold example values; your own are filled in by a script, so nothing private is committed.

1. **Create storage.** A D1 database named `curt` and a KV namespace, from the dashboard, Wrangler, or OpenTofu. Put their IDs in both configurations.
2. **Register an OIDC client.** Public client, PKCE, callback `https://<ADMIN_HOST>/auth/callback`. Restrict it to your group in the provider as well.
3. **Set the variables** below.
4. **Set secrets** on the admin Worker: `COOKIE_KEY` (at least 32 random characters) and `AE_TOKEN` (an API token with Account Analytics read and nothing else).
5. **Build** the dashboard with `npm run build`.
6. **Apply migrations**, then deploy both Workers.
7. **Attach domains.** Each short domain to the redirect Worker, the dashboard host to the admin Worker.
8. **Add a rate-limit rule** to each zone. The free plan allows one per zone, matched by path and counted per IP address over 10 seconds, so use one rule for every path, with a limit well above normal browsing. Paid plans can add rules for 404s, `/auth/*` and `/api/*`.

### Deploy from your machine

If the account has never used Workers, open the Workers page in the Cloudflare dashboard once: that creates the account's `workers.dev` subdomain, which the hourly job's schedule needs even though curt doesn't use it. Also enable Analytics Engine once, on its page under Workers in the dashboard. Sign in once with `npx wrangler login`, which keeps the credential on your machine. Put the variables below, plus `D1_ID` and `KV_ID`, in a file outside the repository, one `NAME='value'` per line. Then:

```bash
npm ci && npm run build
```

```bash
node --env-file=/path/to/my.env scripts/deploy-config.mjs
```

It writes `workers/*/wrangler.deploy.local.jsonc`, which Git ignores, and refuses unfinished values. Then, in `workers/admin`:

```bash
npx wrangler d1 migrations apply curt --remote -c wrangler.deploy.local.jsonc
```

Run `npx wrangler deploy -c wrangler.deploy.local.jsonc` in `workers/admin` and in `workers/redirect`. Set each secret once, in `workers/admin`:

```bash
npx wrangler secret put COOKIE_KEY -c wrangler.deploy.local.jsonc
```

```bash
npx wrangler secret put AE_TOKEN -c wrangler.deploy.local.jsonc
```

Let one tool own each resource. If OpenTofu manages custom domains, leave them out of the Wrangler configuration.

### Deploy on every push to main

[Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/), Cloudflare's own Git integration, can run the tests and deploy both Workers whenever `main` changes, so no deploy credential is stored in GitHub. Deploy once from your machine first, so both Workers exist. Then, for each Worker, in **Workers & Pages › the Worker › Settings › Build**:

1. **Connect** this repository. Install the Cloudflare GitHub app for this repository only.
2. **Root directory:** `workers/admin` or `workers/redirect`.
3. **Build command:** `sh ../../scripts/workers-build.sh build`. **Deploy command:** `sh ../../scripts/workers-build.sh deploy`.
4. **Branch control:** production branch `main`, and turn off builds for other branches. Pull requests then never build.
5. **Build watch paths**, so a change to the docs deploys nothing. Admin: `workers/admin/*`, `web/*`, `migrations/*`, `packages/*`, `scripts/*`, `package.json`, `package-lock.json`. Redirect: `workers/redirect/*`, `packages/*`, `scripts/*`, `package.json`, `package-lock.json`.
6. **Build variables:** add a secret `CURT_DEPLOY_ENV` holding your variables file, base64-encoded: `base64 -w0 my.env` (`base64 -i my.env` on macOS). Both Workers need it, and both copies must change together.
7. **API token:** the token Workers Builds creates for you cannot apply migrations, and it can edit R2, KV and routes across the account. Use one token of your own for both Workers instead: a user API token with Account › Account Settings › Read, Account › Workers Scripts › Edit, Account › D1 › Edit, User › User Details › Read and User › Memberships › Read. It needs no R2, KV or routes permissions, because a deploy only binds resources that already exist. The dashboard can only create a new token, so [attach yours through the API](docs/OPERATIONS.md#workers-builds-token).

Reconnecting a repository resets that Worker's build settings and variables, so check them afterwards. **Retry build** in the dashboard starts a build without a new commit.

Every build runs the whole test suite before deploying, and only the admin build applies migrations. The two builds run separately and in no set order, so a redirect change that depends on a new migration should land after the commit that adds it. Secrets set with `wrangler secret put` are kept across deploys. Deploying from your machine still works, and a later build replaces what you deployed.

A deploy token can change every Worker on the account; Cloudflare cannot limit one to a single Worker. Workers Builds keeps that token in Cloudflare instead of GitHub, but anyone who can push to `main` can deploy. Protect the branch accordingly.

### Variables

| Name | Worker | Meaning |
|---|---|---|
| `DOMAINS` | both | JSON list of `{"host","root"}`. `root` is where the bare domain redirects |
| `VISITOR_MODE` | redirect | `hash` (default), `off`, or `full` to store addresses |
| `ADMIN_HOST`, `SITE_NAME`, `ACCENT` | admin | Dashboard host, its title, an optional hex colour |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID` | admin | The issuer must match the provider's exactly |
| `OIDC_AUTHORIZATION_ENDPOINT`, `OIDC_TOKEN_ENDPOINT` | admin | From the provider's discovery document |
| `OIDC_EXCHANGE` | admin | `browser` or `server`, see below |
| `OIDC_JWKS` | admin | Pinned public keys, for `browser` |
| `ALLOWED_GROUP`, `ADMIN_GROUP` | admin | Group names. An empty `ALLOWED_GROUP` trusts the provider's own restriction |
| `ADMIN_SUBJECTS` | admin | Optional subject IDs that are admins, for providers that send no groups |
| `METRICS_MAX_LINKS` | admin | Per-link series in `/metrics` |
| `LINK_WRITES_PER_DAY` | admin | Link creates, edits and deletes each member may make per UTC day. Default 100; `0` turns the limit off. Admins are not limited. On the free plan, keep members × this value well under 1,000, the account's daily KV writes |
| `ACCOUNT_ID` | admin | Your Cloudflare account ID |
| `BACKUP_BUCKET` | admin | Optional R2 bucket for nightly copies of D1. See [backups](docs/OPERATIONS.md#backup-and-restore) |
| `BACKUP_HOUR_UTC` | admin | UTC hour from which the day's copy is made. Default 3; pick a quiet hour for your users |

### Private or public provider?

- **`browser`**: your browser swaps the sign-in code, so the provider can stay on a private network. It must allow cross-origin token requests. The Worker checks tokens against pinned keys:

  ```bash
  node workers/admin/scripts/pin-jwks.mjs https://id.example
  ```

  Put the output in `OIDC_JWKS`, and repeat after rotating the provider's keys. Browsers may ask for permission when a public page contacts a private address.
- **`server`**: the Worker swaps the code and fetches keys. The provider must be publicly reachable.

## Use

Add `+` to any short link to see where it goes without going there. A query on a short link, such as `?utm_source=newsletter`, is passed on to the destination.

- [Command line](cli/README.md)
- [Grafana and Prometheus](grafana/README.md)
- [Operations](docs/OPERATIONS.md): access, backups, key rotation, limits

## Limits to know

- New links work at once. Edits and deletions can take a minute or so to reach every location.
- The free plan stops answering after 100,000 requests in a UTC day, across all Workers on the account.
- Click detail lasts three months. Longer history is whatever your Prometheus keeps; its default is 15 days.

## License

[MIT](LICENSE)
