# Wallet & Ledger Service

A small payments core: double-entry ledger, idempotent operations, holds (authorise / capture / void), refunds and a retry helper with exponential backoff and jitter. REST API with zero dependencies.

**Live demo:** https://princ09.github.io/wallet-ledger-service/ (switch "Engine" to run against the real Node API)
**Live API (Render free tier, cold start up to ~50 s, in-memory, resets on restart):** https://wallet-ledger-service-z8ok.onrender.com (`/health`, `/journal`, `/audit`)

## Guarantees (all covered by tests)
- Integer minor units only, no floats.
- Every transaction posts balanced entries; `GET /audit` checks all entries sum to zero.
- `Idempotency-Key` required on writes. Same key and same body returns the original result (`replayed: true`). Same key with a different body returns 409.
- No overdraft; a failed transaction writes nothing.
- Holds reduce `available` but not `balance`; captured/voided holds cannot be reused.
- A refund reverses a transfer exactly once.

## API
```
POST /accounts {id}              GET /accounts/:id[/statement]
POST /deposits | /withdrawals | /transfers | /refunds | /authorizations | /captures   (Idempotency-Key header)
GET  /audit                      GET /health
```
```bash
npm test && npm start
curl -XPOST :3000/accounts -d '{"id":"a"}'
curl -XPOST :3000/deposits -H 'Idempotency-Key: d1' -d '{"account":"a","amount":10000}'
```

## Honest limits
State is in memory (restart loses it) and balances are recomputed from the journal on read (O(n)). A production version would use Postgres with `SERIALIZABLE` transactions or `SELECT ... FOR UPDATE`, a unique index on the idempotency key, and a materialised balance column updated in the same transaction. Single currency, no auth.
