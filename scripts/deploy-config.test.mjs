import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { build, problems, stripComments } from './deploy-config.mjs';

const good = {
  ACCOUNT_ID: 'a'.repeat(32), D1_ID: '00000000-0000-4000-8000-000000000000', KV_ID: 'b'.repeat(32),
  DOMAINS: '[{"host":"go.test-domain.dev","root":"https://www.test-domain.dev"}]', ADMIN_HOST: 'app.go.test-domain.dev',
  OIDC_ISSUER: 'https://id.test-domain.dev', OIDC_CLIENT_ID: 'c', OIDC_AUTHORIZATION_ENDPOINT: 'https://id.test-domain.dev/authorize',
  OIDC_TOKEN_ENDPOINT: 'https://id.test-domain.dev/token', OIDC_EXCHANGE: 'browser', OIDC_JWKS: '{"keys":[{"kty":"RSA","n":"x","e":"AQAB"}]}',
  ALLOWED_GROUP: 'users', ADMIN_GROUP: 'admins',
};
test('accepts a complete configuration', () => assert.deepEqual(problems(good), []));
for (const [name, change, expected] of [
  ['missing value', { KV_ID: '' }, /KV_ID is not set/],
  ['value left to fill in', { OIDC_CLIENT_ID: 'FILL_IN' }, /OIDC_CLIENT_ID is not set/],
  ['example host', { ADMIN_HOST: 'app.go.example' }, /example host/],
  ['admin host that is a short domain', { ADMIN_HOST: 'go.test-domain.dev' }, /must not be a short domain/],
  ['uppercase host', { DOMAINS: '[{"host":"GO.dev","root":"https://a.dev"}]' }, /lowercase/],
  ['root that loops', { DOMAINS: '[{"host":"go.dev","root":"https://go.dev"}]' }, /points back/],
  ['bad DOMAINS', { DOMAINS: 'nope' }, /JSON list/],
  ['http issuer', { OIDC_ISSUER: 'http://id.test-domain.dev' }, /https URL/],
  ['no keys', { OIDC_JWKS: '{"keys":[]}' }, /no keys/],
  ['private keys', { OIDC_JWKS: '{"keys":[{"kty":"RSA","n":"x","d":"secret"}]}' }, /private key/],
  ['no group setting', { ALLOWED_GROUP: undefined }, /ALLOWED_GROUP/],
  ['no admins', { ADMIN_GROUP: '' }, /nobody will be an admin/],
  ['a write limit that is not a number', { LINK_WRITES_PER_DAY: 'lots' }, /LINK_WRITES_PER_DAY/],
  ['a bucket name with capitals', { BACKUP_BUCKET: 'Curt-Backups' }, /BACKUP_BUCKET/],
  ['an hour past 23', { BACKUP_HOUR_UTC: '24' }, /BACKUP_HOUR_UTC/],
]) test(`refuses ${name}`, () => assert.match(problems({ ...good, ...change }).join('\n'), expected));
test('server exchange needs no keys', () => assert.deepEqual(problems({ ...good, OIDC_EXCHANGE: 'server', OIDC_JWKS: undefined }), []));
test('never repeats key material', () => assert.doesNotMatch(problems({ ...good, OIDC_JWKS: '{"keys":[{"d":"hunter2"}]}' }).join(), /hunter2/));
test('comments go, URLs stay', () => assert.equal(stripComments('{"a":"https://x", // no\n"b":"/* keep */"/* no */}'), '{"a":"https://x", \n"b":"/* keep */"}'));
for (const name of ['redirect', 'admin']) test(`fills in the ${name} example`, () => {
  const c = JSON.parse(build(fs.readFileSync(new URL(`../workers/${name}/wrangler.jsonc`, import.meta.url), 'utf8'), good, ['DOMAINS', 'ADMIN_HOST', 'ACCOUNT_ID']));
  assert.equal(c.kv_namespaces[0].id, good.KV_ID);
  assert.equal(c.d1_databases[0].database_id, good.D1_ID);
  assert.equal(c.vars.DOMAINS, good.DOMAINS);
  assert.equal(c.send_metrics, false);
  assert.equal(c.observability.logs.invocation_logs, false);
});
test('binds the backup bucket only for the admin Worker, and only when one is named', () => {
  const example = fs.readFileSync(new URL('../workers/admin/wrangler.jsonc', import.meta.url), 'utf8');
  const withBucket = { ...good, BACKUP_BUCKET: 'curt-backups', BACKUP_HOUR_UTC: '10' };
  assert.deepEqual(problems(withBucket), []);
  const c = JSON.parse(build(example, withBucket, ['ACCOUNT_ID', 'BACKUP_HOUR_UTC'], true));
  assert.deepEqual(c.r2_buckets, [{ binding: 'BACKUPS', bucket_name: 'curt-backups' }]);
  assert.equal(c.vars.D1_ID, good.D1_ID);
  assert.equal(c.vars.BACKUP_HOUR_UTC, '10');
  assert.equal(JSON.parse(build(example, withBucket, ['ACCOUNT_ID'], false)).r2_buckets, undefined);
  const off = JSON.parse(build(example, good, ['ACCOUNT_ID'], true));
  assert.equal(off.r2_buckets, undefined);
  assert.equal(off.vars.D1_ID, undefined);
});
