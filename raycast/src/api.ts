import { getPreferenceValues } from "@raycast/api";

// Types follow packages/shared/src/schemas.ts. Times are Unix seconds.
export type Link = {
  id: string;
  domain: string;
  slug: string;
  shortUrl: string;
  destination: string;
  tags: string[];
  disabled: boolean;
  expiresAt: number | null;
  owner: { id: string; name: string | null };
  version: number;
  /** The redirect copy could not be updated yet, so the old behaviour may continue for a while. */
  syncPending?: boolean;
  createdAt: number;
  updatedAt: number;
};

export type NewLink = {
  destination: string;
  domain?: string;
  slug?: string;
  tags?: string[];
  expiresAt?: number | null;
};

export type Availability = { available: boolean; reason: "taken" | "invalid" | "reserved" | null };

const TIMEOUT_MS = 30_000;

export class CurtError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly code = "",
  ) {
    super(message);
  }
}

/** Scheme and host of the dashboard, or an error that never repeats the input (a token pasted there must not be shown). */
export function serverBase(): string {
  const raw = getPreferenceValues<Preferences>().server.trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CurtError(
      "The dashboard address must look like https://app.go.example. Fix it in the extension's preferences.",
    );
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new CurtError("The dashboard address must use https (http is allowed only for localhost).");
  }
  if (url.username || url.password || url.search || url.hash || url.pathname.replace(/\/+$/, "") !== "") {
    throw new CurtError("The dashboard address must be only a scheme and host, like https://app.go.example.");
  }
  return url.origin;
}

/** The Default Short Domain preference as a bare host, so "https://go.example/" also works. */
export function preferredDomain(): string | undefined {
  const raw = getPreferenceValues<Preferences>().defaultDomain?.trim().toLowerCase() ?? "";
  const host = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#].*$/, "");
  return host || undefined;
}

/** Explains a Default Short Domain the server does not have, naming the ones it does. */
export async function unknownDomainMessage(domain: string): Promise<string> {
  const known = await listDomains().catch(() => []);
  const options = known.length ? ` Use one of: ${known.join(", ")}.` : "";
  return `${domain} is not one of this server's short domains.${options} Change Default Short Domain in the extension's preferences.`;
}

export function dashboardUrl(path = "/"): string {
  return serverBase() + path;
}

type Request = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  query?: Record<string, string | undefined>;
  body?: unknown;
  signal?: AbortSignal;
};

async function call(path: string, r: Request = {}): Promise<Response> {
  const base = serverBase();
  const host = new URL(base).host;
  const token = getPreferenceValues<Preferences>().token.trim();
  if (!token || /[^\x21-\x7e]/.test(token)) {
    throw new CurtError("The API token is empty or has spaces in it. Fix it in the extension's preferences.");
  }
  const url = new URL(base + "/api/v1" + path);
  for (const [k, v] of Object.entries(r.query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, v);

  const signals = [AbortSignal.timeout(TIMEOUT_MS), ...(r.signal ? [r.signal] : [])];
  let res: Response;
  try {
    res = await fetch(url, {
      method: r.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "User-Agent": "curt-raycast",
        ...(r.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: r.body === undefined ? undefined : JSON.stringify(r.body),
      // Never follow a redirect, so the token cannot reach another host.
      redirect: "manual",
      signal: AbortSignal.any(signals),
    });
  } catch (e) {
    if (r.signal?.aborted) throw e;
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    const hint =
      r.method && r.method !== "GET"
        ? " The change may still have been made; check Search Links before trying again."
        : "";
    throw new CurtError(timedOut ? `${host} did not answer in time.${hint}` : `Could not reach ${host}.${hint}`);
  }
  if (res.ok) return res;
  throw await responseError(res, host);
}

async function responseError(res: Response, host: string): Promise<CurtError> {
  let code = "";
  let message = "";
  try {
    const parsed = (await res.json()) as { error?: { code?: unknown; message?: unknown } };
    if (typeof parsed.error?.code === "string") code = parsed.error.code;
    if (typeof parsed.error?.message === "string") message = parsed.error.message.replace(/\s+/g, " ").trim();
  } catch {
    // Not a curt error body.
  }
  const s = res.status;
  if (s === 0 || (s >= 300 && s < 400)) {
    return new CurtError(
      `${host} sent a redirect, which is not followed because it could leak your token. Check the dashboard address, and that no access gateway is in front of /api.`,
      s,
    );
  }
  if (s === 401)
    return new CurtError(
      "The server did not accept the token. It may be wrong, expired or revoked. Create a new one on the dashboard and update the extension's preferences.",
      s,
      code,
    );
  if (s === 403) return new CurtError(message || "Not allowed. The token may lack the links scope.", s, code);
  if (s === 429) {
    const after = Number(res.headers.get("retry-after"));
    if (message && code === "daily_limit") return new CurtError(message, s, code);
    return new CurtError(
      after > 0
        ? `Too many requests. Try again in ${after} seconds.`
        : "Too many requests. Wait a minute and try again.",
      s,
      code,
    );
  }
  if (s >= 500 && !message)
    return new CurtError(`${host} had an internal problem (HTTP ${s}). Try again later.`, s, code);
  return new CurtError(message || `The server refused the request (HTTP ${s}).`, s, code);
}

async function json<T>(path: string, r: Request = {}): Promise<T> {
  const res = await call(path, r);
  // A sign-in page or the dashboard's fallback page also answers 200.
  const type = res.headers.get("content-type")?.split(";")[0]?.trim();
  if (type !== "application/json") throw notCurt();
  try {
    return (await res.json()) as T;
  } catch {
    throw notCurt();
  }
}

function notCurt(): CurtError {
  return new CurtError(
    "The server did not answer like a curt server. Check the dashboard address in the extension's preferences.",
  );
}

export function createLink(link: NewLink): Promise<Link> {
  return json<Link>("/links", { method: "POST", body: link });
}

export async function listDomains(): Promise<string[]> {
  const r = await json<{ domains: { host: string }[] }>("/domains");
  return r.domains.map((d) => d.host);
}

export async function listTags(): Promise<string[]> {
  const r = await json<{ tags: { tag: string; count: number }[] }>("/tags");
  return r.tags.sort((a, b) => b.count - a.count).map((t) => t.tag);
}

export function checkSlug(slug: string, domain: string | undefined, signal?: AbortSignal): Promise<Availability> {
  return json<Availability>("/links/availability", { query: { slug, domain }, signal });
}

export function listLinks(q: string, cursor?: string): Promise<{ links: Link[]; nextCursor: string | null }> {
  return json("/links", { query: { q: q.trim().slice(0, 200), cursor, limit: "50" } });
}

/** Resolves to true when the deletion has reached every location, false when it is still spreading. */
export async function deleteLink(id: string): Promise<boolean> {
  const res = await call(`/links/${encodeURIComponent(id)}`, { method: "DELETE" });
  return res.status !== 202;
}
