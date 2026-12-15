# curt for Raycast

Shorten URLs and find your links from Raycast, on macOS.

| Command | What it does |
|---|---|
| **Quick Shorten** | Shortens a URL at once with a random slug and copies the short link (or pastes it, if you choose that in Settings). The URL comes from the argument, else the selected text, the clipboard, or the browser's current page. |
| **Shorten URL** | A form with the same URL filled in, plus domain, custom slug, tags and expiry. Checks the slug as you type. Copies the short link. |
| **Search Links** | Search your links by slug, destination or tag. Copy, paste, open, open in the dashboard, or delete. |
| **Settings** | Pick the default short domain from your server's list, and whether Quick Shorten copies or pastes. |

Assign Quick Shorten a hotkey in Raycast's settings to shorten whatever you have selected or copied in one keystroke.

## Install

Needs Node.js 22.22 or newer and Raycast.

```bash
cd raycast
npm ci
npm run dev
```

`npm run dev` adds the extension to Raycast and opens it. Stop it with Ctrl-C once it has loaded; the extension stays installed.

## Set up

Create an API token with the `links` scope on the dashboard's Tokens page. The first time you run a command, Raycast asks for:

- **Dashboard Address**: such as `https://app.go.example`. Scheme and host only.
- **API Token**: kept in Raycast's encrypted storage.

Change them later in Raycast's settings, under Extensions.

The rest is optional, in the **Settings** command:

- **Default Short Domain**: chosen from the domains your server has. Quick Shorten uses it, and Shorten URL preselects it. Until you choose one, the server's first domain is used. If the server later drops it, the commands say so and offer to open Settings.
- **Quick Shorten Result**: copy the short link, or paste it into the app you were in.

These are kept in the extension's local storage on this Mac, not in Raycast's settings, because an extension cannot change its own Raycast settings.

## Notes

- The server must use https, except on localhost. Redirects are never followed, so the token cannot be sent to another host.
- A text without a scheme, such as `example.com/page`, is treated as `https://example.com/page`.
- The current page needs the Raycast browser extension. Without it, the selection and the clipboard are still used.
- Creating and deleting count against the daily limit for members, the same as on the dashboard.
- Like the dashboard, a deletion can take up to an hour to reach every location if the server has to retry.

## Develop

```bash
npm run build      # type-checks and bundles
npm run lint       # ESLint and Prettier; its author check needs raycast.com
```
