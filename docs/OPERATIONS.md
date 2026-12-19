# Operations

## Removing someone's access

1. Remove them from the group in your sign-in provider.
2. In the dashboard, open **People** and choose **Cut off**. Their sessions end, their API tokens are revoked and admin is cleared, at once. Their links keep working.

In the other order, they could sign in again before step 1. Without step 2, their session lasts up to seven days and their API tokens until they expire or are revoked.

Admin status is read from the provider at sign-in. Until the next sign-in or a cutoff, a former admin's API tokens keep admin powers, so cut them off.

## Backup and restore

There are three ways back, from most to least complete:

| | Covers | Keeps owners, IDs, tags, audit |
|---|---|---|
| D1 Time Travel | Any minute in the last 7 days (30 on paid plans). Built in | Yes |
| Nightly copies in R2 | As far back as the bucket keeps them. Set up below | Yes |
| `curt export` | Whatever you run it for | No |

Click history lives in Analytics Engine and Prometheus, and none of these restore it.

### Setting up nightly copies

The admin Worker copies D1 to an R2 bucket once a day, using D1's export API. R2's free tier covers this, but Cloudflare asks for a payment method before R2 can be turned on.

1. Create a bucket, and a rule that deletes copies after 30 days:

   ```bash
   npx wrangler r2 bucket create curt-backups
   ```

   ```bash
   npx wrangler r2 bucket lifecycle add curt-backups expire-copies d1/ --expire-days 30
   ```

2. Create an API token with **Account › D1 › Edit** for this account and nothing else. D1 has no read-only export, and this permission covers every D1 database on the account, so it is best on an account that holds only curt. Set it in `workers/admin`:

   ```bash
   npx wrangler secret put D1_EXPORT_TOKEN -c wrangler.deploy.local.jsonc
   ```

3. Add `BACKUP_BUCKET='curt-backups'` to your variables file, and optionally `BACKUP_HOUR_UTC`: D1 pauses for a second or two during the export, so pick a quiet hour for your users. Rerun `scripts/deploy-config.mjs` and deploy the admin Worker.

The first copy appears from that hour on, as `d1/<YYYY-MM-DD>.sql`. `/metrics` then reports `curt_backup_last_success_timestamp_seconds`, and `grafana/prometheus-rules.example.yml` has an alert for two days without a copy. Failures are logged as `maintenance step failed: backup` and tried again the next hour.

### Restoring

Restore into a new database, so the current one stays until you have checked the result. Everything below runs in `workers/admin`.

1. Get the data back, either from a nightly copy:

   ```bash
   npx wrangler r2 object get curt-backups/d1/2026-12-17.sql --remote --file curt.sql
   ```

   ```bash
   npx wrangler d1 create curt-restored
   ```

   ```bash
   npx wrangler d1 execute curt-restored --remote --file curt.sql
   ```

   Or, within the Time Travel window, by restoring `curt` in place to a time before the problem with `npx wrangler d1 time-travel restore curt --timestamp <unix seconds>`. That replaces the current data, so note the bookmark it prints in case you need to undo it.

2. For a new database, set `D1_ID` in your variables file to its ID and rerun `scripts/deploy-config.mjs`. From here on, commands name the database by its binding, `DB`, so they reach the restored one. Check that nothing is pending, then deploy both Workers:

   ```bash
   npx wrangler d1 migrations list DB --remote -c wrangler.deploy.local.jsonc
   ```

3. Bring KV in line. Redirects read KV first, so until this runs, links still go where they went before the restore, including links the restored database does not have:

   ```bash
   npx wrangler kv key list --namespace-id <KV_ID> --prefix l: --remote > keys.json
   ```

   ```bash
   node ../../scripts/resync-kv.mjs keys.json > resync.sql
   ```

   ```bash
   npx wrangler d1 execute DB --remote -c wrangler.deploy.local.jsonc --file resync.sql
   ```

   The hourly job then rewrites every link in KV from D1 and deletes keys the database does not know, 40 a run. That is about a day per 1,000 links, which is also the free plan's daily KV write limit.

4. Delete `curt.sql`, `keys.json` and `resync.sql`: they hold every link, and the copy holds every user's email address.

### Exporting links

`curt export -o links.json` saves every link you may see; an admin's export has everyone's. It needs no Cloudflare access, only an API token, so it also works as a copy kept outside Cloudflare. Never store exports in public CI artifacts.

`curt import links.json` shows what a restore would create; `--apply` does it. Restored links belong to whoever runs it. Owners, IDs and click history are not restored.

## Rotating keys

| What | How | Effect |
|---|---|---|
| Provider signing key (`browser` mode) | Run `pin-jwks.mjs`, update `OIDC_JWKS`, deploy | Sign-in fails between rotation and deploy. Sessions and tokens keep working |
| `COOKIE_KEY` | Set a new secret | Sign-ins in progress must restart. Sessions keep working |
| `AE_TOKEN` | Create a new token, set it, delete the old one | Stats unavailable if it is wrong |
| `D1_EXPORT_TOKEN` | Create a new token, set it, delete the old one | That day's copy fails if it is wrong, and is retried hourly |
| API token | Create, swap, revoke in the dashboard | |
| Workers Builds token | Attach the new token as below, then delete the old one | Builds fail if it is wrong. Deployed Workers keep running |

## Workers Builds token

The dashboard can only give a build a token it creates itself. To use your own deploy token (see the [README](../README.md#deploy-on-every-push-to-main) for its permissions), register it with the Builds API and point each Worker's build at it. Those calls need a second, short-lived user token with only **Account › Workers CI › Edit**; delete it when you are done.

Enter both tokens without echoing them or leaving them in your shell history:

```bash
read -rs CI_TOKEN && read -rs DEPLOY_TOKEN && export CI_TOKEN DEPLOY_TOKEN
```

```bash
API=https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID
DEPLOY_ID=$(curl -s -H "Authorization: Bearer $DEPLOY_TOKEN" https://api.cloudflare.com/client/v4/user/tokens/verify | jq -r .result.id)
BUILD_TOKEN=$(jq -n --arg s "$DEPLOY_TOKEN" --arg id "$DEPLOY_ID" '{build_token_name: "curt-deploy", build_token_secret: $s, cloudflare_token_id: $id}' \
  | curl -s -X POST -H "Authorization: Bearer $CI_TOKEN" -H 'Content-Type: application/json' --data-binary @- "$API/builds/tokens" \
  | jq -r .result.build_token_uuid)
echo "$BUILD_TOKEN"
```

Then, for each Worker, find its build trigger by the Worker's script tag and point the trigger at the new token:

```bash
for worker in curt-admin curt-redirect; do
  tag=$(curl -s -H "Authorization: Bearer $DEPLOY_TOKEN" "$API/workers/scripts" | jq -r --arg w "$worker" '.result[] | select(.id == $w) | .tag')
  trigger=$(curl -s -H "Authorization: Bearer $CI_TOKEN" "$API/builds/workers/$tag/triggers" | jq -r '.result[0].trigger_uuid')
  curl -s -X PATCH -H "Authorization: Bearer $CI_TOKEN" -H 'Content-Type: application/json' \
    --data "{\"build_token_uuid\": \"$BUILD_TOKEN\"}" "$API/builds/triggers/$trigger" | jq -c '{success, errors}'
done
```

Use your Workers' names if you renamed them. Start a build on each with **Retry build** and check that it deploys. Then remove the tokens the dashboard created:

```bash
curl -s -H "Authorization: Bearer $CI_TOKEN" "$API/builds/tokens" | jq -r '.result[] | "\(.build_token_uuid) \(.build_token_name)"'
curl -s -X DELETE -H "Authorization: Bearer $CI_TOKEN" "$API/builds/tokens/<uuid>"
```

Removing a build token from Workers Builds may leave the API token itself in place, so delete the old tokens and the Workers CI token in the dashboard too (under **My Profile › API Tokens**, or the account's own **API Tokens** page for account-owned ones), then `unset CI_TOKEN DEPLOY_TOKEN`.

## If KV and D1 disagree

The hourly job repairs pending writes and deletions. For anything else, an admin can call `POST /api/v1/admin/resync`, repeating with `?cursor=` until `nextCursor` is null. It rewrites entries for links that exist.

Resync uses one KV write per link. The free plan allows 1,000 KV writes a day, so on a large install spread it over several days or use Workers Paid.

## When a change is pending

If a change says it is pending, the old link may keep working until the hourly job repairs it. Try the change again. On the free plan, once the day's 1,000 KV writes are used, changes stay pending until midnight UTC, including disabling a link. The per-member limit below is there so that one member cannot cause this. Workers Paid removes the daily KV limit.

## Rate limiting

curt limits each member to `LINK_WRITES_PER_DAY` link creates, edits and deletes per UTC day (default 100) and answers 429 after that; admins are not limited. That protects the daily KV writes, not the daily requests. Nothing in this repository limits request rates otherwise. Add a Cloudflare rate-limit rule before sharing links widely: without one, anyone can use up the free plan's daily requests and stop every link. On the free plan that is one rule per zone, per IP address, over 10 seconds, blocking for 10 seconds; it cannot match a host or count 404s. It stops one busy client, not a distributed flood. A short domain and a dashboard in the same zone share that rule. Country or bot rules on a zone also apply to people following links there.

## Link previews

Chat apps and social sites build a link's preview card by following the redirect and reading the destination's own tags. To keep that working on every short domain:

- Leave curt's `robots.txt` as it is. It allows everything, because X, Facebook, Instagram, Messenger and LinkedIn give up on a short domain whose `robots.txt` disallows them.
- Keep Cloudflare **Bot Fight Mode** off on short-domain zones. WAF rules cannot exempt anything from it, and preview fetchers do not run JavaScript. If you need bot protection, use Super Bot Fight Mode with verified bots allowed.
- Do not put challenges, Turnstile or tight rate limits in front of short links. iMessage, Signal and WhatsApp fetch previews from people's own devices, so IP-based bot rules catch them too.
- Create a link before sharing it. A preview of a link that did not exist yet is cached as missing: about 30 minutes on Slack and Discord, until refreshed by hand on Facebook and LinkedIn.

If a preview is wrong or missing, refresh it with Facebook's Sharing Debugger (also run it on `https://<short domain>/robots.txt` after a change; Meta caches that for up to a day), LinkedIn's Post Inspector, or by adding `?v=2` on Discord.

## Private names

Before pushing, run `scripts/check-private-names.sh` with a file of names kept outside the repository. CI repeats the check, but only after a push is already public.

## Upgrading and rolling back

Migrations only add, and run before the Workers deploy, so the previous version still works. Roll back by deploying it again.

## Wrangler telemetry

Both configurations set `send_metrics` to false. Commands run elsewhere follow your own settings; `WRANGLER_SEND_METRICS=false` turns it off.
