import type { Env } from '../types.ts';

/**
 * Nightly copy of D1 to R2, made with D1's export API. Cloudflare writes the SQL dump, and the Worker only
 * streams it into the bucket, so the job stays inside the free plan's 10 ms of CPU however large D1 grows.
 *
 * D1 answers no queries while an export runs. For a small database that is a second or two, so the copy is
 * made in the first hourly run from BACKUP_HOUR_UTC on, which should be a quiet hour where the users are.
 * Redirects for links already in KV are not affected.
 */
export const DEFAULT_BACKUP_HOUR_UTC = 3;
export const backupHour = (raw: string | undefined) => (raw !== undefined && /^(1?\d|2[0-3])$/.test(raw) ? Number(raw) : DEFAULT_BACKUP_HOUR_UTC);
export const BACKUP_PREFIX = 'd1/';
/**
 * An export must be polled until it finishes, or D1 cancels it. A small database takes a few seconds.
 * Each poll is a subrequest; with the download and two bucket calls, a backup uses at most BACKUP_SUBREQUESTS.
 */
const MAX_POLLS = 10;
const POLL_DELAY_MS = 2000;
export const BACKUP_SUBREQUESTS = MAX_POLLS + 4;
const API_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

export const backupKey = (day: Date) => `${BACKUP_PREFIX}${day.toISOString().slice(0, 10)}.sql`;

interface ExportState {
  at_bookmark?: string;
  status?: 'active' | 'complete' | 'error';
  error?: string;
  result?: { signed_url?: string; filename?: string };
}

/** Error messages hold only fixed text and status codes, never the token or the signed URL. */
async function exportStep(env: Env, fetcher: typeof fetch, bookmark?: string): Promise<ExportState> {
  const url = `https://api.cloudflare.com/client/v4/accounts/${env.ACCOUNT_ID}/d1/database/${env.D1_ID}/export`;
  const res = await fetcher(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.D1_EXPORT_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(bookmark === undefined ? { output_format: 'polling' } : { output_format: 'polling', current_bookmark: bookmark }),
    // The token is never sent anywhere a redirect points.
    redirect: 'manual',
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  const body = (await res.json().catch(() => null)) as { success?: boolean; result?: ExportState } | null;
  if (!res.ok || !body?.result) throw new Error(`export request failed with HTTP ${res.status}`);
  if (body.result.status === 'error') throw new Error('export failed in D1');
  return body.result;
}

async function exportUrl(env: Env, fetcher: typeof fetch): Promise<string> {
  let state = await exportStep(env, fetcher);
  for (let poll = 0; state.status !== 'complete'; poll++) {
    if (poll >= MAX_POLLS || !state.at_bookmark) throw new Error('export did not finish');
    await scheduler.wait(POLL_DELAY_MS);
    state = await exportStep(env, fetcher, state.at_bookmark);
  }
  const signed = state.result?.signed_url;
  if (!signed || !URL.canParse(signed) || new URL(signed).protocol !== 'https:') throw new Error('export gave no download URL');
  return signed;
}

/** R2 needs to know the length of a stream. The dump goes straight through when it is known, and is buffered otherwise. */
async function store(bucket: R2Bucket, key: string, res: Response): Promise<number> {
  const options: R2PutOptions = { httpMetadata: { contentType: 'application/sql' } };
  const length = Number(res.headers.get('content-length'));
  if (res.body && !res.headers.has('content-encoding') && Number.isSafeInteger(length) && length > 0) {
    const { readable, writable } = new FixedLengthStream(length);
    await Promise.all([res.body.pipeTo(writable), bucket.put(key, readable, options)]);
    return length;
  }
  const bytes = await res.arrayBuffer();
  await bucket.put(key, bytes, options);
  return bytes.byteLength;
}

export type BackupResult = 'off' | 'not yet' | 'exists' | 'done';

/**
 * Makes today's copy unless it exists. Off when no bucket is bound. A bucket without the token or the
 * database ID is a mistake, so it fails loudly. Copies are removed by a lifecycle rule on the bucket.
 */
export async function backupDaily(env: Env, now: Date, fetcher: typeof fetch = fetch): Promise<BackupResult> {
  const bucket = env.BACKUPS;
  if (!bucket) return 'off';
  if (!env.D1_EXPORT_TOKEN || !env.D1_ID) throw new Error('backups need D1_EXPORT_TOKEN and D1_ID');
  if (now.getUTCHours() < backupHour(env.BACKUP_HOUR_UTC)) return 'not yet';
  const key = backupKey(now);
  if (await bucket.head(key)) return 'exists';

  const res = await fetcher(await exportUrl(env, fetcher), { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`export download failed with HTTP ${res.status}`);
  await store(bucket, key, res);
  return 'done';
}

/** When the newest copy was written, from the last three days' copies (today's and the two before), or null if there is none. */
export async function lastBackup(bucket: R2Bucket, now: Date): Promise<Date | null> {
  for (let back = 0; back < 3; back++) {
    const head = await bucket.head(backupKey(new Date(now.getTime() - back * 86_400_000)));
    if (head) return head.uploaded;
  }
  return null;
}
