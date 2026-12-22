import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRequest } from '../api/_lib/request.js';

function response() { return { code: 200, body: null, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } }; }

test('request guard accepts same-origin bounded JSON', () => {
  const res = response();
  assert.equal(validateRequest({ headers: { origin: 'https://example.com', host: 'example.com' }, body: { ok: true } }, res, 100), true);
});

test('request guard rejects cross-origin and oversized bodies', () => {
  let res = response();
  assert.equal(validateRequest({ headers: { origin: 'https://evil.test', host: 'example.com' }, body: {} }, res, 100), false);
  assert.equal(res.code, 403);
  res = response();
  assert.equal(validateRequest({ headers: { host: 'example.com' }, body: { value: 'x'.repeat(200) } }, res, 100), false);
  assert.equal(res.code, 413);
});
