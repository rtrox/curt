# Operations

## Removing someone's access

1. Remove them from the group in your sign-in provider.
2. In the dashboard, open **People** and choose **Cut off**. Their sessions end, their API tokens are revoked and admin is cleared, at once. Their links keep working.

In the other order, they could sign in again before step 1. Without step 2, their session lasts up to seven days and their API tokens until they expire or are revoked.

Admin status is read from the provider at sign-in. Until the next sign-in or a cutoff, a former admin's API tokens keep admin powers, so cut them off.

## Backup and restore

`curt export -o links.json` saves every link you may see; an admin's export has everyone's. Run it on a schedule from a machine you control, with an admin's API token. Never store exports in public CI artifacts.

`curt import links.json` shows what a restore would create; `--apply` does it. Restored links belong to whoever runs it. Owners, IDs and click history are not restored.

## Rotating keys

| What | How | Effect |
|---|---|---|
| Provider signing key (`browser` mode) | Run `pin-jwks.mjs`, update `OIDC_JWKS`, deploy | Sign-in fails between rotation and deploy. Sessions and tokens keep working |
| `COOKIE_KEY` | Set a new secret | Sign-ins in progress must restart. Sessions keep working |
| `AE_TOKEN` | Create a new token, set it, delete the old one | Stats unavailable if it is wrong |
| API token | Create, swap, revoke in the dashboard | |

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
