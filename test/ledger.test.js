import test from 'node:test';
import assert from 'node:assert/strict';
import { Ledger, LedgerError, withRetry } from '../docs/ledger.js';
const mk = () => { const l = new Ledger(); l.openAccount('alice'); l.openAccount('bob'); l.deposit('d1', 'alice', 10000); return l; };

test('transfer moves money and audit holds', () => {
  const l = mk(); l.transfer('t1', 'alice', 'bob', 2500);
  assert.equal(l.balance('alice'), 7500); assert.equal(l.balance('bob'), 2500); assert.ok(l.audit().ok);
});
test('idempotent replay does not double charge', () => {
  const l = mk(); const a = l.transfer('t1', 'alice', 'bob', 100); const b = l.transfer('t1', 'alice', 'bob', 100);
  assert.equal(b.replayed, true); assert.equal(a.tx.id, b.tx.id); assert.equal(l.balance('bob'), 100);
});
test('same key with different payload is rejected', () => {
  const l = mk(); l.transfer('t1', 'alice', 'bob', 100);
  assert.throws(() => l.transfer('t1', 'alice', 'bob', 999), (e) => e.code === 'IDEMPOTENCY_KEY_REUSED');
});
test('no overdraft, nothing written on failure', () => {
  const l = mk(); const n = l.entries.length;
  assert.throws(() => l.transfer('t2', 'alice', 'bob', 10001), (e) => e.code === 'INSUFFICIENT_FUNDS');
  assert.equal(l.entries.length, n);
});
test('rejects bad amounts and same-account transfers', () => {
  const l = mk();
  for (const a of [0, -5, 1.5, NaN]) assert.throws(() => l.transfer('x' + a, 'alice', 'bob', a), (e) => e.code === 'BAD_AMOUNT');
  assert.throws(() => l.transfer('s', 'alice', 'alice', 5), (e) => e.code === 'SAME_ACCOUNT');
});
test('refund reverses once only', () => {
  const l = mk(); const { tx } = l.transfer('t1', 'alice', 'bob', 400);
  l.refund('r1', tx.id); assert.equal(l.balance('alice'), 10000);
  assert.throws(() => l.refund('r2', tx.id), (e) => e.code === 'ALREADY_REFUNDED'); assert.ok(l.audit().ok);
});
test('holds reduce available balance; capture and void', () => {
  const l = mk(); const { hold } = l.authorize('h1', 'alice', 6000);
  assert.equal(l.available('alice'), 4000); assert.equal(l.balance('alice'), 10000);
  assert.throws(() => l.transfer('t', 'alice', 'bob', 5000), (e) => e.code === 'INSUFFICIENT_FUNDS');
  l.capture('c1', hold.id, 'bob'); assert.equal(l.balance('bob'), 6000);
  assert.throws(() => l.void('v1', hold.id), (e) => e.code === 'HOLD_CAPTURED');
  const h2 = l.authorize('h2', 'alice', 1000).hold; l.void('v2', h2.id); assert.equal(l.available('alice'), 4000);
});
test('retry helper retries then succeeds, and gives up', async () => {
  let n = 0; const sleeps = [];
  const r = await withRetry(async () => { if (++n < 3) throw new Error('flaky'); return 'ok'; }, { sleep: async (ms) => sleeps.push(ms), rand: () => 1 });
  assert.equal(r, 'ok'); assert.deepEqual(sleeps, [100, 200]);
  await assert.rejects(withRetry(async () => { throw new Error('down'); }, { retries: 2, sleep: async () => {} }));
});
test('random operations keep the books balanced', () => {
  const l = mk(); let seed = 5; const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 500; i++) { try { l.transfer('k' + i, r() > .5 ? 'alice' : 'bob', r() > .5 ? 'alice' : 'bob', 1 + Math.floor(r() * 3000)); } catch (e) { assert.ok(e instanceof LedgerError); } }
  assert.ok(l.audit().ok); assert.ok(l.balance('alice') >= 0 && l.balance('bob') >= 0);
});
