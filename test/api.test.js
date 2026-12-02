import test from 'node:test';
import assert from 'node:assert/strict';
import { server } from '../server/server.js';
test('HTTP: idempotent transfer', async (t) => {
  await new Promise(r => server.listen(0, r)); t.after(() => server.close());
  const base = 'http://localhost:' + server.address().port;
  const call = (m, p, b, k) => fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(k ? { 'idempotency-key': k } : {}) }, body: b ? JSON.stringify(b) : undefined }).then(async r => [r.status, await r.json()]);
  await call('POST', '/accounts', { id: 'a' }); await call('POST', '/accounts', { id: 'b' });
  assert.equal((await call('POST', '/deposits', { account: 'a', amount: 500 }, 'd1'))[0], 201);
  assert.equal((await call('POST', '/transfers', { from: 'a', to: 'b', amount: 200 }, 'k1'))[0], 201);
  const again = await call('POST', '/transfers', { from: 'a', to: 'b', amount: 200 }, 'k1'); assert.equal(again[0], 200); assert.equal(again[1].replayed, true);
  assert.equal((await call('GET', '/accounts/b'))[1].balance, 200);
  assert.equal((await call('POST', '/transfers', { from: 'a', to: 'b', amount: 9999 }, 'k2'))[0], 409);
  assert.equal((await call('POST', '/transfers', { from: 'a', to: 'b', amount: 1 }))[0], 422); // missing key
  assert.equal((await call('GET', '/audit'))[1].ok, true);
});
