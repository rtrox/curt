// Writes each Worker's deployment configuration from environment variables, over the example in wrangler.jsonc.
// Output is workers/<name>/wrangler.deploy.local.jsonc, which Git ignores. Refuses anything that looks unfinished.
// Usage: node [--env-file=my.env] scripts/deploy-config.mjs
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const REDIRECT = ['DOMAINS', 'VISITOR_MODE'];
const ADMIN = ['DOMAINS', 'ADMIN_HOST', 'SITE_NAME', 'ACCENT', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_AUTHORIZATION_ENDPOINT',
  'OIDC_TOKEN_ENDPOINT', 'OIDC_EXCHANGE', 'OIDC_JWKS', 'ALLOWED_GROUP', 'ADMIN_GROUP', 'ADMIN_SUBJECTS', 'METRICS_MAX_LINKS', 'LINK_WRITES_PER_DAY', 'BACKUP_HOUR_UTC', 'ACCOUNT_ID'];
const REQUIRED = ['ACCOUNT_ID', 'D1_ID', 'KV_ID', 'DOMAINS', 'ADMIN_HOST', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_AUTHORIZATION_ENDPOINT', 'OIDC_TOKEN_ENDPOINT', 'OIDC_EXCHANGE'];
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Removes // and block comments, leaving strings such as URLs alone. */
export function stripComments(text) {
  return text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : ''));
}

export function problems(env) {
  const out = [];
  const bad = (m) => out.push(m);
  for (const name of REQUIRED) if (!env[name] || env[name] === 'FILL_IN') bad(`${name} is not set`);
  if (out.length > 0) return out;

  if (!/^[0-9a-f]{32}$/.test(env.ACCOUNT_ID)) bad('ACCOUNT_ID should be 32 hexadecimal characters');
  if (!/^[0-9a-f-]{36}$/.test(env.D1_ID)) bad('D1_ID should be a UUID');
  if (!/^[0-9a-f]{32}$/.test(env.KV_ID)) bad('KV_ID should be 32 hexadecimal characters');
  if (env.LINK_WRITES_PER_DAY !== undefined && !/^\d+$/.test(env.LINK_WRITES_PER_DAY)) bad('LINK_WRITES_PER_DAY should be a whole number; 0 means no limit');
  if (env.BACKUP_BUCKET && !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(env.BACKUP_BUCKET)) bad('BACKUP_BUCKET is not an R2 bucket name');
  if (env.BACKUP_HOUR_UTC !== undefined && !/^(1?\d|2[0-3])$/.test(env.BACKUP_HOUR_UTC)) bad('BACKUP_HOUR_UTC should be an hour from 0 to 23');

  let hosts = [];
  try {
    const list = JSON.parse(env.DOMAINS);
    if (!Array.isArray(list) || list.length === 0) throw new Error();
    hosts = list.map((d) => d.host);
    for (const d of list) {
      if (!HOST.test(d.host)) bad(`DOMAINS: "${d.host}" is not a lowercase host name`);
      if (!/^https?:$/.test(new URL(d.root).protocol)) bad('DOMAINS: root must be http or https');
      if (hosts.includes(new URL(d.root).hostname)) bad(`DOMAINS: the root of "${d.host}" points back at a short domain`);
    }
  } catch { bad('DOMAINS must be a JSON list of {"host","root"}'); }
  if (new Set(hosts).size !== hosts.length) bad('DOMAINS lists a host twice');
  if (!HOST.test(env.ADMIN_HOST)) bad('ADMIN_HOST is not a lowercase host name');
  if (hosts.includes(env.ADMIN_HOST)) bad('ADMIN_HOST must not be a short domain');
  for (const h of [...hosts, env.ADMIN_HOST]) if (/(^|\.)example(\.(com|net|org))?$/.test(h)) bad(`"${h}" is an example host`);

  for (const name of ['OIDC_ISSUER', 'OIDC_AUTHORIZATION_ENDPOINT', 'OIDC_TOKEN_ENDPOINT']) {
    if (!URL.canParse(env[name]) || new URL(env[name]).protocol !== 'https:') bad(`${name} must be an https URL`);
  }
  if (!['browser', 'server'].includes(env.OIDC_EXCHANGE)) bad('OIDC_EXCHANGE must be browser or server');
  if (env.OIDC_EXCHANGE === 'browser') {
    try {
      const { keys } = JSON.parse(env.OIDC_JWKS);
      if (keys.length === 0) bad('OIDC_JWKS has no keys');
      if (keys.some((k) => ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'].some((f) => f in k))) bad('OIDC_JWKS contains private key material');
    } catch { bad('OIDC_JWKS must be a JSON key set; see pin-jwks.mjs'); }
  }
  if (env.VISITOR_MODE && !['off', 'hash', 'full'].includes(env.VISITOR_MODE)) bad('VISITOR_MODE must be off, hash or full');
  if (env.ALLOWED_GROUP === undefined) bad('ALLOWED_GROUP is not set. Use an empty value only to rely on the provider alone');
  if (!env.ADMIN_GROUP && !env.ADMIN_SUBJECTS) bad('Set ADMIN_GROUP or ADMIN_SUBJECTS, or nobody will be an admin');
  return out;
}

/** `backups` is for the admin Worker: with BACKUP_BUCKET set, it binds the bucket and passes the database ID. */
export function build(example, env, names, backups = false) {
  const config = JSON.parse(stripComments(example));
  config.account_id = env.ACCOUNT_ID;
  config.kv_namespaces[0].id = env.KV_ID;
  config.d1_databases[0].database_id = env.D1_ID;
  for (const name of names) if (env[name] !== undefined) config.vars[name] = env[name];
  if (backups && env.BACKUP_BUCKET) {
    config.r2_buckets = [{ binding: 'BACKUPS', bucket_name: env.BACKUP_BUCKET }];
    config.vars.D1_ID = env.D1_ID;
  }
  const text = JSON.stringify(config, null, 2);
  if (text.includes('REPLACE_')) throw new Error('A placeholder is left in the configuration');
  return text;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const found = problems(process.env);
  if (found.length > 0) {
    console.error(`Not ready to deploy:\n${found.map((p) => `  - ${p}`).join('\n')}`);
    process.exit(1);
  }
  for (const [name, vars, backups] of [['redirect', REDIRECT, false], ['admin', ADMIN, true]]) {
    const dir = path.join(root, 'workers', name);
    fs.writeFileSync(path.join(dir, 'wrangler.deploy.local.jsonc'), `${build(fs.readFileSync(path.join(dir, 'wrangler.jsonc'), 'utf8'), process.env, vars, backups)}\n`);
  }
  console.log('Wrote workers/*/wrangler.deploy.local.jsonc');
}
