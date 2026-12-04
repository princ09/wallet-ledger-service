// Zero-dependency REST API over the ledger. Run: node server/server.js
import http from 'node:http';
import { Ledger, LedgerError } from '../docs/ledger.js';
const L = new Ledger();
const body = (req) => new Promise((ok) => { let d = ''; req.on('data', c => { d += c; if (d.length > 10000) req.destroy(); }); req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch { ok(null); } }); });
const send = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' }); res.end(JSON.stringify(o)); };
export const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  const u = new URL(req.url, 'http://x'); const p = u.pathname.split('/').filter(Boolean); const key = req.headers['idempotency-key'];
  try {
    if (req.method === 'GET' && p[0] === 'health') return send(res, 200, { ok: true });
    if (req.method === 'GET' && p[0] === 'journal') return send(res, 200, L.entries.slice(-12).reverse().map(e => ({ ...e, type: L.txs.get(e.txId)?.type })));
    if (req.method === 'POST' && L.entries.length > 20000) return send(res, 507, { error: 'DEMO_FULL', message: 'public demo ledger is full; it resets on restart' });
    if (req.method === 'GET' && p[0] === 'audit') return send(res, 200, L.audit());
    if (req.method === 'POST' && p[0] === 'accounts') { const b = await body(req); L.openAccount(b.id); return send(res, 201, { id: b.id }); }
    if (req.method === 'GET' && p[0] === 'accounts' && p[1]) { if (!L.accounts.has(p[1])) throw new LedgerError('NO_ACCOUNT'); return send(res, 200, { id: p[1], balance: L.balance(p[1]), available: L.available(p[1]), statement: p[2] === 'statement' ? L.statement(p[1]) : undefined }); }
    if (req.method === 'POST') {
      const b = await body(req); if (!b) return send(res, 400, { error: 'BAD_JSON' });
      const ops = { deposits: () => L.deposit(key, b.account, b.amount), withdrawals: () => L.withdraw(key, b.account, b.amount), transfers: () => L.transfer(key, b.from, b.to, b.amount, b.memo), refunds: () => L.refund(key, b.txId), authorizations: () => L.authorize(key, b.account, b.amount), captures: () => L.capture(key, b.holdId, b.to) };
      if (ops[p[0]]) { const r = ops[p[0]](); return send(res, r.replayed ? 200 : 201, r); }
    }
    send(res, 404, { error: 'NOT_FOUND' });
  } catch (e) {
    if (e instanceof LedgerError) return send(res, e.code === 'INSUFFICIENT_FUNDS' || e.code === 'IDEMPOTENCY_KEY_REUSED' ? 409 : 422, { error: e.code, message: e.message });
    send(res, 500, { error: 'INTERNAL' });
  }
});
if (process.argv[1].endsWith('server.js')) server.listen(process.env.PORT || 3000, () => console.log('wallet api on :' + (process.env.PORT || 3000)));
