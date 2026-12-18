import assert from 'node:assert/strict';
import test from 'node:test';
import { resyncSql } from './resync-kv.mjs';

test('queues every link key and marks every link for rewriting', () => {
  const sql = resyncSql([{ name: 'l:go.dev:a' }, { name: "l:go.dev:it's" }, { name: 'salt:2026-12-17' }, { name: 'l:bad' }], 100);
  assert.equal(sql, "UPDATE links SET kv_version = 0;\nINSERT INTO kv_deletes (kv_key, requested_at) VALUES\n  ('l:go.dev:a', 100),\n  ('l:go.dev:it''s', 100)\nON CONFLICT (kv_key) DO UPDATE SET confirmed = 0;\n");
});
test('splits long lists to stay under D1 statement limits', () => {
  const sql = resyncSql(Array.from({ length: 450 }, (_, i) => ({ name: `l:go.dev:s${i}` })), 1);
  assert.equal(sql.match(/INSERT INTO/g).length, 3);
});
test('an empty namespace still marks links for rewriting', () => assert.equal(resyncSql([]), 'UPDATE links SET kv_version = 0;\n'));
test('refuses anything but a key list', () => assert.throws(() => resyncSql({ keys: [] }), /key list/));
