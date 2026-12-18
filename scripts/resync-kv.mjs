// After D1 is restored, KV still holds links as they were before. This writes the SQL that makes the hourly job
// rewrite every link in KV from D1, and delete keys for links that the restored database does not have.
// Usage:
//   npx wrangler kv key list --namespace-id <KV_ID> --prefix l: --remote > keys.json
//   node scripts/resync-kv.mjs keys.json > resync.sql
//   npx wrangler d1 execute <database> --remote --file resync.sql

const CHUNK = 200;
const quote = (s) => `'${s.replaceAll("'", "''")}'`;

/** `listed` is wrangler's JSON key list. Only link keys are used: salts and other keys are left alone. */
export function resyncSql(listed, now = Math.floor(Date.now() / 1000)) {
  if (!Array.isArray(listed)) throw new Error('Expected the JSON list from `wrangler kv key list`');
  const keys = listed.map((k) => k?.name).filter((n) => typeof n === 'string' && /^l:[^:]+:.+$/.test(n));
  const out = ['UPDATE links SET kv_version = 0;'];
  for (let i = 0; i < keys.length; i += CHUNK) {
    const rows = keys.slice(i, i + CHUNK).map((k) => `(${quote(k)}, ${now})`).join(',\n  ');
    out.push(`INSERT INTO kv_deletes (kv_key, requested_at) VALUES\n  ${rows}\nON CONFLICT (kv_key) DO UPDATE SET confirmed = 0;`);
  }
  return `${out.join('\n')}\n`;
}

// Node only. Loaded lazily so the admin Worker's tests can import resyncSql.
if (typeof process !== 'undefined' && process.argv?.[1] && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node scripts/resync-kv.mjs keys.json > resync.sql');
    process.exit(2);
  }
  const fs = await import('node:fs');
  process.stdout.write(resyncSql(JSON.parse(fs.readFileSync(file, 'utf8'))));
}
