import { env as rawEnv } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drainPending } from '../src/api/sync.ts';
import { resyncSql } from '../../../scripts/resync-kv.mjs';
import { backupDaily, backupHour, BACKUP_SUBREQUESTS, lastBackup } from '../src/jobs/backup.ts';
import { runMaintenance } from '../src/jobs/maintenance.ts';
import type { Env } from '../src/types.ts';

const base = rawEnv as unknown as Env & { TEST_R2: R2Bucket };
const bucket = base.TEST_R2;
const TOKEN = 'test-only-export-token';
const D1_ID = '00000000-0000-4000-8000-000000000001';
const on: Env = { ...base, BACKUPS: bucket, D1_EXPORT_TOKEN: TOKEN, D1_ID };
const night = new Date('2026-12-17T03:07:00Z');
const DUMP = 'PRAGMA defer_foreign_keys=TRUE;\nCREATE TABLE links (id TEXT PRIMARY KEY);\nINSERT INTO links VALUES (\'a\');\n';

interface Call { url: string; init: RequestInit | undefined }
/** Plays the export API: `pending` polls answer "active" before the export completes. */
function exportApi(opts: { pending?: number; download?: () => Response; signedUrl?: string; first?: () => Response } = {}) {
  const calls: Call[] = [];
  let polls = 0;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('https://dl.test/')) return opts.download?.() ?? new Response(DUMP, { headers: { 'content-length': String(DUMP.length) } });
    if (calls.length === 1 && opts.first) return opts.first();
    const done = polls++ >= (opts.pending ?? 1);
    return Response.json({
      success: true,
      result: done
        ? { at_bookmark: 'bm', status: 'complete', result: { filename: 'x.sql', signed_url: opts.signedUrl ?? 'https://dl.test/x.sql' } }
        : { at_bookmark: 'bm', status: 'active' },
    }, { status: done ? 200 : 202 });
  });
  return { fetcher: fetcher as unknown as typeof fetch, calls };
}

beforeEach(async () => {
  vi.spyOn(scheduler, 'wait').mockResolvedValue(undefined);
  const listed = await bucket.list();
  await Promise.all(listed.objects.map((o) => bucket.delete(o.key)));
});
afterEach(() => vi.restoreAllMocks());

describe('nightly backup', () => {
  it('is off without a bucket, and touches nothing', async () => {
    const api = exportApi();
    expect(await backupDaily(base, night, api.fetcher)).toBe('off');
    expect(api.calls).toHaveLength(0);
  });

  it('refuses a bucket without the token or the database ID', async () => {
    const { D1_EXPORT_TOKEN: _token, ...noToken } = on;
    const { D1_ID: _id, ...noId } = on;
    await expect(backupDaily(noToken, night, exportApi().fetcher)).rejects.toThrow(/D1_EXPORT_TOKEN/);
    await expect(backupDaily(noId, night, exportApi().fetcher)).rejects.toThrow(/D1_ID/);
  });

  it('waits for the backup hour, which can be set', async () => {
    const api = exportApi();
    expect(await backupDaily(on, new Date('2026-12-17T02:07:00Z'), api.fetcher)).toBe('not yet');
    expect(await backupDaily({ ...on, BACKUP_HOUR_UTC: '10' }, new Date('2026-12-17T09:07:00Z'), api.fetcher)).toBe('not yet');
    expect(api.calls).toHaveLength(0);
    expect([backupHour(undefined), backupHour('0'), backupHour('23'), backupHour('24'), backupHour('7am')]).toEqual([3, 0, 23, 3, 3]);
  });

  it('exports D1, polls with the bookmark and stores the dump under the day', async () => {
    const api = exportApi({ pending: 2 });
    expect(await backupDaily(on, night, api.fetcher)).toBe('done');

    const exports = api.calls.filter((c) => c.url.startsWith('https://api.cloudflare.com/'));
    expect(exports).toHaveLength(3);
    for (const c of exports) {
      expect(c.url).toBe(`https://api.cloudflare.com/client/v4/accounts/${base.ACCOUNT_ID}/d1/database/${D1_ID}/export`);
      expect(c.init?.method).toBe('POST');
      expect(new Headers(c.init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
      expect(c.init?.redirect).toBe('manual');
      expect(c.init?.signal).toBeInstanceOf(AbortSignal);
    }
    expect(JSON.parse(String(exports[0]!.init?.body))).toEqual({ output_format: 'polling' });
    expect(JSON.parse(String(exports[2]!.init?.body))).toEqual({ output_format: 'polling', current_bookmark: 'bm' });
    // The download is signed, so the token must not travel with it.
    const download = api.calls.find((c) => c.url === 'https://dl.test/x.sql')!;
    expect(new Headers(download.init?.headers).get('authorization')).toBeNull();

    const stored = await bucket.get('d1/2026-12-17.sql');
    expect(await stored?.text()).toBe(DUMP);
    expect(stored?.httpMetadata?.contentType).toBe('application/sql');
  });

  it('makes one copy a day', async () => {
    await backupDaily(on, night, exportApi().fetcher);
    const api = exportApi();
    expect(await backupDaily(on, new Date('2026-12-17T04:07:00Z'), api.fetcher)).toBe('exists');
    expect(api.calls).toHaveLength(0);
    expect(await backupDaily(on, new Date('2026-12-18T03:07:00Z'), api.fetcher)).toBe('done');
  });

  it('stores a download of unknown length', async () => {
    const download = () => new Response(new Blob([DUMP]).stream().pipeThrough(new TransformStream()));
    expect(await backupDaily(on, night, exportApi({ download }).fetcher)).toBe('done');
    expect(await (await bucket.get('d1/2026-12-17.sql'))?.text()).toBe(DUMP);
  });

  it('gives up on an export that does not finish, within its share of subrequests', async () => {
    const api = exportApi({ pending: 1000 });
    await expect(backupDaily(on, night, api.fetcher)).rejects.toThrow('export did not finish');
    expect(api.calls.length).toBeLessThanOrEqual(BACKUP_SUBREQUESTS);
    expect(await bucket.head('d1/2026-12-17.sql')).toBeNull();
  });

  it('fails without repeating the token or the download URL', async () => {
    const cases: [Parameters<typeof exportApi>[0], RegExp][] = [
      [{ first: () => Response.json({ success: false, errors: [{ message: TOKEN }] }, { status: 403 }) }, /HTTP 403/],
      [{ first: () => new Response(null, { status: 307, headers: { location: 'https://evil.test/' } }) }, /HTTP 307/],
      [{ first: () => Response.json({ success: true, result: { status: 'error', error: TOKEN } }) }, /export failed in D1/],
      [{ signedUrl: 'http://dl.test/x.sql' }, /no download URL/],
      [{ download: () => new Response('gone', { status: 404 }) }, /download failed with HTTP 404/],
    ];
    for (const [opts, message] of cases) {
      const err = await backupDaily(on, night, exportApi(opts).fetcher).catch((e: unknown) => e as Error);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(message);
      expect((err as Error).message).not.toContain(TOKEN);
      expect((err as Error).message).not.toContain('dl.test');
    }
    expect((await bucket.list()).objects).toHaveLength(0);
  });

  it('finds the newest copy from the last three days', async () => {
    expect(await lastBackup(bucket, night)).toBeNull();
    await bucket.put('d1/2026-12-15.sql', 'old');
    expect(await lastBackup(bucket, night)).toBeInstanceOf(Date);
    expect(await lastBackup(bucket, new Date('2026-12-18T03:07:00Z'))).toBeNull();
  });
});

describe('in the hourly job', () => {
  const drain = vi.fn<typeof drainPending>();
  beforeEach(() => { drain.mockReset().mockResolvedValue(0); });

  it('leaves the drain its full share when no copy is made', async () => {
    await runMaintenance(base, night, drain, async () => 'exists');
    expect(drain).toHaveBeenCalledWith(base, 40);
  });

  it('shrinks the drain when a copy is made or attempted', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runMaintenance(base, night, drain, async () => 'done');
    await runMaintenance(base, night, drain, async () => { throw new Error('export did not finish'); });
    expect(drain.mock.calls.map((c) => c[1])).toEqual([40 - BACKUP_SUBREQUESTS, 40 - BACKUP_SUBREQUESTS]);
    expect(logged).toHaveBeenCalledWith('maintenance step failed:', 'backup');
  });
});

describe('after a restore', () => {
  it('the resync SQL makes the hourly drain bring KV back in line with D1', async () => {
    const db = base.DB;
    await db.batch(['tags', 'links', 'kv_deletes', 'audit', 'users'].map((t) => db.prepare(`DELETE FROM ${t}`)));
    for (const k of (await base.LINKS.list()).keys) await base.LINKS.delete(k.name);
    // D1 as restored: one link, at the version it had when the copy was made.
    await db.batch([
      db.prepare("INSERT INTO users (id, issuer, subject, created_at) VALUES ('u', 'i', 's', 0)"),
      db.prepare("INSERT INTO links (id, domain, slug, destination, owner_id, version, kv_version, created_at, updated_at) VALUES ('x', 'go.example', 'kept', 'https://example.com/restored', 'u', 1, 1, 0, 0)"),
    ]);
    // KV as it was before the restore: a later edit of that link, a link made after the copy, and a salt.
    await base.LINKS.put('l:go.example:kept', JSON.stringify({ i: 'x', u: 'https://example.com/newer', v: 2, d: 0, e: null }));
    await base.LINKS.put('l:go.example:orphan', JSON.stringify({ i: 'y', u: 'https://example.com/later', v: 1, d: 0, e: null }));
    await base.LINKS.put('salt:2026-12-17', 'salt');

    const listed = (await base.LINKS.list({ prefix: 'l:' })).keys.map((k) => ({ name: k.name }));
    const statements = resyncSql(listed).split(';\n').map((x) => x.trim()).filter(Boolean);
    await db.batch(statements.map((x) => db.prepare(x)));
    vi.spyOn(scheduler, 'wait').mockResolvedValue(undefined);
    await drainPending(base, 40);

    expect(JSON.parse((await base.LINKS.get('l:go.example:kept'))!).u).toBe('https://example.com/restored');
    expect(await base.LINKS.get('l:go.example:orphan')).toBeNull();
    expect(await base.LINKS.get('salt:2026-12-17')).toBe('salt');
  });
});
