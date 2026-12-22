import test from 'node:test';
import assert from 'node:assert/strict';
import { setSession, clearSession, isAuthenticated } from '../api/_lib/auth.js';

function response() {
  return { headers: {}, setHeader(name, value) { this.headers[name] = value; } };
}

test('signed session cookie authenticates and logout cookie clears it', () => {
  process.env.SESSION_SECRET = 'test-secret-that-is-long-enough-for-unit-tests';
  const res = response();
  setSession(res);
  const cookie = res.headers['Set-Cookie'];
  assert.match(cookie, /^arai_session=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  const req = { headers: { cookie: cookie.split(';')[0] } };
  assert.equal(isAuthenticated(req), true);
  const tampered = { headers: { cookie: cookie.split(';')[0].replace(/.$/, 'x') } };
  assert.equal(isAuthenticated(tampered), false);
  clearSession(res);
  assert.match(res.headers['Set-Cookie'], /Max-Age=0/);
});

test('missing session secret never authenticates', () => {
  delete process.env.SESSION_SECRET;
  assert.equal(isAuthenticated({ headers: { cookie: 'arai_session=anything' } }), false);
});
