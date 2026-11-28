# Payment System — System Design Guide

**Related:** [Ticket Booking](../01_Classic_System_Design/Ticket_Booking.md), [Webhook Service](Webhook_Service.md), [High Availability](../05_Scaling_And_Tradeoffs/High_Availability_And_Fault_Tolerance.md)

## 1. Problem Statement

Design a payment service that creates payment intents, records transactions, processes provider webhooks, handles refunds and reconciles state — without double-charging or losing money.

## 2. Interview Expectations

- Idempotency keys at every step: client → API → provider → webhook.
- Double-entry ledger concepts and why transaction history is append-only.
- Webhook verification and out-of-order/duplicate events.
- Reconciliation with the provider; eventual consistency vs immediate confirmation.
- Fail-closed behaviour, security and PCI scope reduction.

## 3. Requirements and Assumptions

**Functional**

- Create payment intent for an order; confirm success via provider webhook.
- Record ledger entries (money in/out), refunds and disputes.
- Expose payment status and history; support idempotent retries.
- Daily reconciliation job against provider transactions.

**Non-functional**

- Never double-charge; correctness strictly more important than availability.
- Payment creation p95 < 500 ms; webhook processing < 1 s.
- Audit trail immutable and retained for years.

**Assumptions**

- External PSP (Stripe/Razorpay) hosts checkout; we never store card numbers.
- Webhooks are signed and can be duplicated or delayed.
- Amounts stored as integer minor units (cents/paise), never floats.

**Clarifying questions**

1. Which payment methods and currencies? → card + UPI, INR/USD, integer minor units.
2. Is capture automatic or manual? → automatic for MVP.
3. Refund policy and partial refunds? → support partial.
4. Who is the merchant of record? → the platform.

## 4. Capacity Estimation

At 5,000 users: 1,000 payments/day ≈ 0.01/s — trivial.

At 50,000 users: 10,000/day ≈ 0.12/s; webhooks ~30/s burst on a campaign.

At 500,000 users: 100,000/day ≈ 1.2/s, 20/s peak. Ledger rows ~100k/day × 300 B ≈ 30 MB/day.

At 5,000,000 users: 1M/day ≈ 12/s, 200/s peak, ~300 MB/day ledger. **The bottleneck is correctness and reconciliation volume, not raw QPS.** A single Postgres handles 200 writes/s easily; a distributed database would add complexity without solving the real problem.

## 5. API Design

```
POST /api/v1/payments/intents
Idempotency-Key: order-8831-attempt1
{ "orderId":"o_8831", "amountMinor":25000, "currency":"INR", "captureMethod":"automatic" }
201 { "paymentIntentId":"pi_77", "status":"requires_payment_method", "clientSecret":"..." }

POST /api/v1/webhooks/stripe   # PSP → us
Stripe-Signature: t=...,v1=...
→ 200 { "received": true }     # fast ack, async processing

GET /api/v1/payments/pi_77
200 { "status":"succeeded", "amountMinor":25000, "currency":"INR", "capturedAt":"..." }

POST /api/v1/payments/pi_77/refunds
Idempotency-Key: refund-pi_77-full
{ "amountMinor": 25000, "reason":"customer_request" }
201 { "refundId":"re_12", "status":"pending" }
```

## 6. Database Design

```sql
CREATE TABLE payment_intents (
  id             UUID PRIMARY KEY,
  order_id       UUID NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  provider_intent_id TEXT UNIQUE,
  amount_minor   BIGINT NOT NULL CHECK (amount_minor > 0),
  currency       CHAR(3) NOT NULL,
  status         TEXT CHECK (status IN ('created','requires_payment','processing','succeeded','failed','refunded')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_intents_order ON payment_intents(order_id);

CREATE TABLE ledger_entries (
  id            UUID PRIMARY KEY,
  intent_id     UUID REFERENCES payment_intents(id),
  type          TEXT CHECK (type IN ('charge','refund','fee','payout','dispute')),
  amount_minor  BIGINT NOT NULL,
  currency      CHAR(3) NOT NULL,
  direction     TEXT CHECK (direction IN ('debit','credit')),
  provider_ref  TEXT UNIQUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE processed_webhooks (
  provider TEXT NOT NULL, event_id TEXT NOT NULL,
  received_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (provider, event_id)
);
```

Ledger rows are immutable — corrections are new compensating entries, never updates.

## 7. High-Level Architecture

```mermaid
flowchart LR
    C[Client] --> API[Payment API]
    API --> PG[(PostgreSQL ledger)]
    API --> PSP[Payment service provider]
    PSP -->|signed webhook| WH[Webhook receiver]
    WH --> Q[(Redis queue)]
    Q --> EW[Event worker]
    EW --> PG
    REC[Reconciliation job] --> PSP
    REC --> PG
    API --> R[(Redis idempotency cache)]
```

## 8. Detailed Component Design

| Component          | Responsibility                                                           |
| ------------------ | ------------------------------------------------------------------------ |
| Payment API        | Validate amount/server-side price, create intent with idempotency key    |
| PostgreSQL         | Append-only ledger and authoritative status                              |
| Redis              | Short-lived idempotency cache for fast duplicate detection (DB is final) |
| Webhook receiver   | Verify signature, dedupe by event ID, enqueue, 200 fast                  |
| Event worker       | Apply webhook to ledger in one transaction, idempotently                 |
| Reconciliation job | Compare platform ledger with PSP report daily; raise discrepancies       |

**Amount rule:** compute price from server-side catalogue; never trust a client-supplied amount.

## 9. End-to-End Data Flow

1. Client requests intent with idempotency key; API checks Redis then DB.
2. API creates a `payment_intents` row and calls PSP with the same idempotency key.
3. PSP returns `clientSecret`; client completes payment on PSP-hosted UI.
4. PSP sends signed webhook; receiver verifies signature on raw bytes, inserts `processed_webhooks`, enqueues.
5. Worker loads intent, checks event ID dedupe and status, inserts ledger entry (`charge`) and marks intent `succeeded` in one transaction.
6. Duplicate webhook → primary key conflict → 200, no second ledger entry.
7. Refund creates a negative ledger entry and a PSP refund call with its own key.
8. Daily reconciliation pulls PSP transactions and asserts ledger totals match; discrepancies alert.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                        | Change                                                                               | Cost / trade-off               |
| --------- | --------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------ |
| 50        | None                              | Single API + Postgres + direct PSP calls                                             | No HA, manual reconciliation   |
| 5,000     | Webhook retries duplicate work    | Signed webhook + unique event ID + queue                                             | Eventual status updates        |
| 50,000    | Burst webhooks and slow PSP calls | Separate webhook lane + workers; read replicas for status queries                    | Minor lag, more infra          |
| 500,000   | Multiple PSPs / currencies        | Provider abstraction, partition ledger by year, automated reconciliation             | Accounting complexity          |
| 5,000,000 | Ledger volume and audit queries   | Partition by month, archive to object storage, read replicas/warehouse for reporting | Compliance cost, reporting lag |

We never shard the ledger by user: financial integrity is easier to defend in one strongly consistent database with partitions than across shards.

## 11. Failure Scenarios and Reliability

| Scenario                                    | Handling                                                                            |
| ------------------------------------------- | ----------------------------------------------------------------------------------- |
| Client retries create intent                | Idempotency key returns the same intent                                             |
| Duplicate webhook                           | `processed_webhooks` PK + ledger provider_ref unique                                |
| Webhook arrives before API finishes create  | Worker waits/retries until intent row exists; never drop the event                  |
| PSP timeout after charging                  | Do not assume failure; reconcile by provider reference before creating a new intent |
| Worker crash after ledger insert before ACK | Idempotent worker replays safely                                                    |
| Refund replayed                             | Unique refund idempotency key + negative ledger entry guard                         |
| Amount mismatch in webhook                  | Verify against intent; alert and quarantine                                         |
| DB down                                     | Fail closed for payments; let PSP/webhook retries wait                              |
| Dispute/chargeback                          | Separate ledger type; adjust status; audit                                          |

## 12. Security Considerations

- PCI scope: PSP-hosted checkout; never log or store card numbers/CVV.
- Verify webhook signatures strictly; reject on mismatch with 400.
- Encrypt sensitive columns; restrict ledger access with RBAC.
- Immutable audit log: who initiated, which provider reference, which amount.
- Alert on unusual refund patterns or amount anomalies.
- Secrets in a secret manager with rotation; separate live/test keys.

## 13. Monitoring and Observability

- Metrics: intents created/s, success rate, webhook lag, ledger write failures, reconciliation mismatches, refund rate.
- Alerts: any reconciliation mismatch (critical), webhook lag > 60 s, success rate drop, duplicate charge audit trigger.
- Traces: `intentId` across API, PSP and webhook worker.
- Daily report: platform total vs PSP total per currency.

## 14. Architecture Trade-offs

| Decision            | Alternative                  | When each wins                                                            |
| ------------------- | ---------------------------- | ------------------------------------------------------------------------- |
| PSP-hosted checkout | Store cards ourselves        | PSP reduces compliance hugely; self-handling only for very specific needs |
| Webhook + reconcile | Poll PSP after every payment | Webhook is fast; polling is a necessary safety net, not the primary path  |
| Append-only ledger  | Update balance column        | Ledger is auditable; balance column is fast but must be derived/protected |
| Integer minor units | Decimal/float                | Integer avoids rounding bugs; decimals are okay with strict libraries     |
| Single Postgres     | Distributed DB               | Strong consistency and audit beat horizontal scale at these volumes       |

## 15. Interview Follow-up Questions

1. Why is an idempotency key needed on both our API and the PSP call?
2. A charge succeeds but the webhook never arrives — how do you detect and fix it?
3. Why not update a `balance` column directly on every payment?
4. How do you prevent a refund being applied twice?
5. When would you introduce a ledger database separate from the app DB?

## 16. Quick Revision Notes

- Money as integer minor units; price computed server-side.
- Idempotency keys everywhere: client → us → PSP → webhook.
- Signed webhooks, unique event IDs, async worker, append-only ledger.
- Reconciliation is mandatory; webhooks alone are not enough.
- Fail closed on money operations; correctness > availability.
- Scale bottleneck is reconciliation and audit, not QPS.
