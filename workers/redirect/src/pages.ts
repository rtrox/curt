type Page = 'not_found' | 'disabled' | 'expired' | 'unavailable';

const PAGES: Record<Page, { status: number; title: string; text: string }> = {
  not_found: { status: 404, title: 'Link not found', text: 'There is no link at this address. Check that it was typed in full.' },
  disabled: { status: 410, title: 'Link turned off', text: 'The owner of this link has turned it off.' },
  expired: { status: 410, title: 'Link expired', text: 'This link was set to stop working and no longer leads anywhere.' },
  unavailable: { status: 503, title: 'Temporarily unavailable', text: 'This link could not be looked up. Try again in a few seconds.' },
};

const RETRY_AFTER_SECONDS = '10';

const STYLE =
  ':root{color-scheme:light dark;--bg:#fafaf9;--fg:#1c1b1a;--muted:#5c5a57;--line:#d6d3cf}' +
  '@media(prefers-color-scheme:dark){:root{--bg:#161514;--fg:#f2f0ed;--muted:#aaa6a0;--line:#3a3835}}' +
  '*{box-sizing:border-box}' +
  'body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}' +
  'main{max-width:26rem;border-top:1px solid var(--line);padding-top:20px}' +
  'p{margin:0;color:var(--muted)}' +
  'h1{margin:0 0 8px;font-size:1.5rem;line-height:1.2;font-weight:600;overflow-wrap:anywhere}' +
  '.dest{margin:0 0 20px;font:14px/1.5 ui-monospace,monospace;word-break:break-all}' +
  '.go{display:inline-block;padding:8px 16px;border:1px solid var(--line);border-radius:6px;color:var(--fg);text-decoration:none;font-weight:600}' +
  '.go:hover,.go:focus-visible{border-color:var(--fg)}';

// SHA-256 of STYLE. A test recomputes it, so a style change cannot silently break the policy.
const STYLE_HASH = 'fGbuRx8KPCM1Bzht5MuNpY2OzUqs79N6Ttdlm2Ire6Y=';

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy': `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
};

const pageHtml = (title: string, body: string) =>
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  `<title>${title}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

/** Fixed text only: nothing from the request reaches the page. */
export function errorPage(page: Page): Response {
  const { status, title, text } = PAGES[page];
  const html = pageHtml(title, `<h1>${title}</h1><p>${text}</p>`);
  const headers = new Headers(PAGE_HEADERS);
  if (page === 'unavailable') headers.set('Retry-After', RETRY_AFTER_SECONDS);
  return new Response(html, { status, headers });
}

/**
 * Shows where a link goes without going there. `next` is the short link itself, so following it counts as a visit.
 * The host is shown as the URL parser gives it, so a look-alike international name appears in its xn-- form.
 */
export function previewPage(destination: string, next: string): Response {
  const host = new URL(destination).hostname;
  const html = pageHtml(
    'Link preview',
    `<p>This link goes to</p><h1>${escapeHtml(host)}</h1><p class="dest">${escapeHtml(destination)}</p>` +
      `<a class="go" href="${escapeHtml(next)}">Continue</a>`,
  );
  return new Response(html, { status: 200, headers: PAGE_HEADERS });
}

export function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' } });
}
