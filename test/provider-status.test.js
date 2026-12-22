import test from 'node:test';
import assert from 'node:assert/strict';
import { describeProvider } from '../src/lib/provider-status.js';
test('provider status text never implies inference works and distinguishes states', () => {
  assert.match(describeProvider({ verified: true, models: ['a'] }), /verified.*inference not tested/);
  assert.match(describeProvider({ fallbackUsed: true, catalogueStatus: 'catalogue_http_404', models: ['a'] }), /unverified/);
  assert.match(describeProvider({ source: 'live_empty', models: [] }), /no usable models/);
  assert.match(describeProvider({ catalogueStatus: 'catalogue_invalid_json', models: [] }), /invalid/);
  assert.match(describeProvider({ catalogueStatus: 'catalogue_http_401', httpStatus: 401, models: [] }), /HTTP 401/);
  assert.match(describeProvider(null), /No models/);
});
