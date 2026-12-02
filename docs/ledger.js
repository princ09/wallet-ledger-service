// Double-entry wallet ledger with idempotency keys, holds (authorise/capture/void), refunds and retry helper.
// Amounts are integers in minor units (paise/cents). Pure ES module.
export class LedgerError extends Error { constructor(code, msg) { super(msg || code); this.code = code; } }

export class Ledger {
  constructor() {
    this.accounts = new Map();   // id -> {id, currency, allowNegative}
    this.entries = [];           // immutable journal: {id, txId, account, amount(+credit/-debit), ts}
    this.txs = new Map();        // txId -> {id, type, status, memo, entries[], meta}
    this.idem = new Map();       // key -> {fingerprint, result}
    this.holds = new Map();      // holdId -> {id, account, amount, status}
    this.seq = 0;
    this.openAccount('SYSTEM', { allowNegative: true });  // counter-party for deposits/withdrawals
  }
  openAccount(id, { currency = 'INR', allowNegative = false } = {}) {
    if (this.accounts.has(id)) throw new LedgerError('ACCOUNT_EXISTS');
    this.accounts.set(id, { id, currency, allowNegative });
    return id;
  }
  balance(id) { let b = 0; for (const e of this.entries) if (e.account === id) b += e.amount; return b; }
  held(id) { let h = 0; for (const x of this.holds.values()) if (x.account === id && x.status === 'held') h += x.amount; return h; }
  available(id) { return this.balance(id) - this.held(id); }

  // Run fn once per idempotency key. Same key + same payload returns the stored result; same key + different payload is an error.
  _once(key, payload, fn) {
    if (!key) throw new LedgerError('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key is required');
    const fp = JSON.stringify(payload);
    const hit = this.idem.get(key);
    if (hit) {
      if (hit.fingerprint !== fp) throw new LedgerError('IDEMPOTENCY_KEY_REUSED', 'key reused with a different request');
      return { ...hit.result, replayed: true };
    }
    const result = fn();
    this.idem.set(key, { fingerprint: fp, result });
    return { ...result, replayed: false };
  }
  _post(type, legs, memo = '', meta = {}) {
    // legs: [{account, amount}] must sum to zero. Validate everything before writing anything (atomic).
    if (legs.reduce((s, l) => s + l.amount, 0) !== 0) throw new LedgerError('UNBALANCED');
    for (const l of legs) {
      const a = this.accounts.get(l.account); if (!a) throw new LedgerError('NO_ACCOUNT', l.account);
      if (l.amount < 0 && !a.allowNegative && this.available(l.account) + l.amount < 0) throw new LedgerError('INSUFFICIENT_FUNDS', `${l.account} has ${this.available(l.account)}`);
    }
    const id = 'tx_' + (++this.seq);
    const ents = legs.map(l => { const e = { id: 'en_' + (++this.seq), txId: id, account: l.account, amount: l.amount, ts: this.seq }; this.entries.push(e); return e; });
    const tx = { id, type, status: 'posted', memo, entries: ents.map(e => e.id), meta };
    this.txs.set(id, tx); return tx;
  }
  _amt(n) { if (!Number.isInteger(n) || n <= 0) throw new LedgerError('BAD_AMOUNT', 'amount must be a positive integer'); }

  deposit(key, account, amount) { return this._once(key, { op: 'deposit', account, amount }, () => { this._amt(amount); return { tx: this._post('deposit', [{ account: 'SYSTEM', amount: -amount }, { account, amount }]) }; }); }
  withdraw(key, account, amount) { return this._once(key, { op: 'withdraw', account, amount }, () => { this._amt(amount); return { tx: this._post('withdraw', [{ account, amount: -amount }, { account: 'SYSTEM', amount }]) }; }); }
  transfer(key, from, to, amount, memo = '') { return this._once(key, { op: 'transfer', from, to, amount }, () => { this._amt(amount); if (from === to) throw new LedgerError('SAME_ACCOUNT'); return { tx: this._post('transfer', [{ account: from, amount: -amount }, { account: to, amount }], memo) }; }); }
  refund(key, txId) {
    return this._once(key, { op: 'refund', txId }, () => {
      const tx = this.txs.get(txId); if (!tx) throw new LedgerError('NO_TX');
      if (tx.type !== 'transfer') throw new LedgerError('NOT_REFUNDABLE');
      if (tx.status === 'refunded') throw new LedgerError('ALREADY_REFUNDED');
      const legs = tx.entries.map(id => this.entries.find(e => e.id === id)).map(e => ({ account: e.account, amount: -e.amount }));
      const r = this._post('refund', legs, 'refund of ' + txId, { of: txId }); tx.status = 'refunded'; return { tx: r };
    });
  }
  // Authorise now, capture later (e.g. card-style flows).
  authorize(key, account, amount) { return this._once(key, { op: 'auth', account, amount }, () => { this._amt(amount); if (this.available(account) < amount) throw new LedgerError('INSUFFICIENT_FUNDS'); const h = { id: 'hold_' + (++this.seq), account, amount, status: 'held' }; this.holds.set(h.id, h); return { hold: { ...h } }; }); }
  capture(key, holdId, to) { return this._once(key, { op: 'capture', holdId, to }, () => { const h = this.holds.get(holdId); if (!h) throw new LedgerError('NO_HOLD'); if (h.status !== 'held') throw new LedgerError('HOLD_' + h.status.toUpperCase()); h.status = 'captured'; return { tx: this._post('capture', [{ account: h.account, amount: -h.amount }, { account: to, amount: h.amount }], 'capture ' + holdId) }; }); }
  void(key, holdId) { return this._once(key, { op: 'void', holdId }, () => { const h = this.holds.get(holdId); if (!h) throw new LedgerError('NO_HOLD'); if (h.status !== 'held') throw new LedgerError('HOLD_' + h.status.toUpperCase()); h.status = 'voided'; return { hold: { ...h } }; }); }

  // Invariant: all balances sum to zero across the whole system.
  audit() { const total = this.entries.reduce((s, e) => s + e.amount, 0); return { ok: total === 0, total, entries: this.entries.length }; }
  statement(account) { let run = 0; return this.entries.filter(e => e.account === account).map(e => ({ ...e, balance: (run += e.amount), type: this.txs.get(e.txId).type })); }
}

// Retry with exponential backoff + full jitter for flaky downstream calls (pass an injectable sleep/rng for tests).
export async function withRetry(fn, { retries = 4, base = 100, cap = 2000, sleep = (ms) => new Promise(r => setTimeout(r, ms)), rand = Math.random, retryOn = () => true } = {}) {
  let attempt = 0;
  for (;;) {
    try { return await fn(attempt); }
    catch (e) { if (attempt >= retries || !retryOn(e)) throw e; await sleep(Math.floor(rand() * Math.min(cap, base * 2 ** attempt))); attempt++; }
  }
}
