/** The name of one `name=value` piece of a query, decoded the way URLSearchParams decodes it. */
const nameOf = (piece: string) => new URLSearchParams(piece).keys().next().value ?? '';

/**
 * Adds the visitor's query to the destination, so campaign and tracking parameters survive the short link.
 * Parameters the destination already has keep their value: a visitor cannot change what the link's owner set.
 * Pieces are copied as written, so `?flag` stays `flag` rather than becoming `flag=`.
 */
export function withQuery(destination: string, search: string): string {
  const pieces = search.replace(/^\?/, '').split('&').filter((p) => p !== '');
  if (pieces.length === 0) return destination;
  const url = new URL(destination);
  const own = new Set(url.searchParams.keys());
  const added = pieces.filter((p) => !own.has(nameOf(p)));
  if (added.length === 0) return destination;
  const base = url.search.slice(1);
  url.search = base === '' ? added.join('&') : `${base}&${added.join('&')}`;
  return url.href;
}
