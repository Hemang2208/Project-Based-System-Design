# Ticket Booking — System Design Guide

**Related:** [Payment System](../02_Backend_And_Distributed_Systems/Payment_System.md), [Database Scaling](../05_Scaling_And_Tradeoffs/Database_Scaling.md), [Rate Limiter](Rate_Limiter.md)

## 1. Problem Statement

Design a ticket booking system for concerts or trains: show seat availability, let users select and reserve seats, handle concurrent bookings without overselling, and complete payment with a reliable reservation expiry.

## 2. Interview Expectations

- Overselling prevention: atomic conditional updates, locks, and reservation TTLs.
- Seat hold vs confirmed booking state machine.
- Concurrency control under a thundering herd for a popular event.
- Payment idempotency and consistency between booking and payment.
- Capacity estimation for a flash-sale spike, not just average traffic.

## 3. Requirements and Assumptions

**Functional**

- Browse events, view seat map with availability.
- Hold seats for 10 minutes; confirm after payment; release on timeout.
- Prevent one seat being sold twice.
- Cancel with refund rules; show booking history.

**Non-functional**

- Zero overselling — correctness beats availability here.
- Seat-map read p95 < 200 ms; hold p95 < 300 ms.
- Handle 50× traffic spike when tickets go on sale.

**Assumptions**

- Events have 100–50,000 seats.
- Payment provider is external and can be slow.
- Users may retry or abandon.

**Clarifying questions**

1. Are seats individually numbered or general admission? → numbered.
2. Can a user hold multiple seats? → yes, max 6.
3. Is the 10-minute hold configurable per event? → yes.
4. Are refunds automatic? → yes, full refund if cancelled before event.

## 4. Capacity Estimation

Normal day at 50,000 DAU: 5,000 seat-map reads/s? No — assume 10 views/user/day = 500k reads/day ≈ 6/s; 500 bookings/day.

Flash sale for a 50,000-seat event: 500,000 users hit the map in 60 s → ~8,300 reads/s, maybe 5,000 hold attempts/s. **The bottleneck is the write contention on popular seats, not read volume.** A naive `SELECT` then `UPDATE` with 5,000 concurrent attempts will produce many oversells or serialization failures.

Storage: 50k seats × ~200 B = 10 MB per event; bookings 500/day × 500 B is tiny. Seat maps are read-heavy and cacheable; the seat state itself must be authoritative.

## 5. API Design

```
GET /api/v1/events/{eventId}/seats
200 { "seats": [{ "id":"A12", "status":"available" }, { "id":"A13", "status":"held" }], "version": 842 }

POST /api/v1/bookings/hold
Idempotency-Key: user-42-event-7-attempt1
{ "eventId":"e_7", "seatIds":["A12","A13"], "holdSeconds":600 }
201 { "holdId":"h_55", "expiresAt":"2026-11-28T10:10:00Z", "version":843 }

POST /api/v1/bookings/{holdId}/confirm
{ "paymentMethodId":"pm_123", "amountCents": 25000 }
200 { "bookingId":"b_99", "status":"confirmed" }

POST /api/v1/webhooks/payment  # provider → us, signature verified
DELETE /api/v1/bookings/{bookingId} → refund + 204
```

## 6. Database Design

```sql
CREATE TABLE seats (
  event_id   UUID NOT NULL,
  seat_id    TEXT NOT NULL,
  status     TEXT CHECK (status IN ('available','held','confirmed','sold','blocked')),
  hold_id    UUID,
  version    INTEGER NOT NULL DEFAULT 0,
  price_cents INTEGER NOT NULL,
  PRIMARY KEY (event_id, seat_id)
);
CREATE INDEX idx_seats_available ON seats(event_id, status) WHERE status='available';

CREATE TABLE holds (
  id          UUID PRIMARY KEY,
  user_id     UUID NOT NULL,
  event_id    UUID NOT NULL,
  seat_ids    TEXT[] NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  status      TEXT DEFAULT 'active',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_holds_expiry ON holds(expires_at) WHERE status='active';

CREATE TABLE bookings (
  id UUID PRIMARY KEY, hold_id UUID UNIQUE REFERENCES holds(id),
  user_id UUID NOT NULL, event_id UUID NOT NULL,
  amount_cents INTEGER NOT NULL, status TEXT NOT NULL,
  payment_intent_id TEXT UNIQUE, created_at TIMESTAMPTZ DEFAULT now()
);
```

The atomic core is one conditional update:

```sql
UPDATE seats
SET status='held', hold_id=$3, version=version+1
WHERE event_id=$1 AND seat_id=ANY($2)
  AND status='available';
-- check affected row count == len(seatIds), else rollback
```

For a multi-seat hold, wrap all updates in one `BEGIN ... SELECT ... FOR UPDATE ... UPDATE ... COMMIT` transaction in a deterministic seat order to avoid deadlocks between users picking overlapping seats.

## 7. High-Level Architecture

```mermaid
flowchart LR
    U[User] --> N[Nginx + queueing]
    N --> API[Booking API]
    API --> PG[(PostgreSQL seats/holds)]
    API --> R[(Redis: seat cache, hold locks)]
    API --> Q[(Redis Stream / RabbitMQ)]
    Q --> W[Hold expiry worker]
    Q --> PW[Payment worker]
    PW --> PSP[Payment provider]
    PSP -->|signed webhook| WH[Webhook endpoint]
    WH --> PG
    R --> SEAT[Seat-map cache]
    SEAT --> API
```

## 8. Detailed Component Design

| Component      | Responsibility                                                          |
| -------------- | ----------------------------------------------------------------------- |
| Booking API    | Atomic hold with transaction; idempotency; confirm after payment        |
| PostgreSQL     | Source of truth for seat state and bookings                             |
| Redis seat map | Cached read model with short TTL + version; invalidated on state change |
| Expiry worker  | Sweeps expired holds, releases seats atomically                         |
| Payment worker | Creates payment intent, reconciles webhooks                             |
| Nginx          | Rate limit and virtual waiting room during sale                         |

**Cache rule:** seat-map reads may be 1–2 seconds stale, but the hold request must always check Postgres. Never decide availability from cache alone.

## 9. End-to-End Data Flow

1. User loads seat map → API returns cached snapshot with `version`.
2. User selects seats → `POST /hold` with idempotency key.
3. API begins transaction, locks selected seat rows in sorted order, verifies all available.
4. Updates to `held`, creates hold row with 10-minute expiry, commits; increments cache version.
5. API creates payment intent; user pays at provider.
6. Provider webhook (signature verified) → API marks booking confirmed and seats `sold` in one transaction; webhook handler is idempotent by `payment_intent_id`.
7. If hold expires first, expiry worker marks hold expired and releases only seats still `held` by that hold — never a seat already sold.
8. Cancellation triggers refund and seat release.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                      | Change                                                                                          | Cost / trade-off                              |
| --------- | ------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------- |
| 50        | None                            | Single Node + Postgres transaction; synchronous hold                                            | Fine for dozens of users                      |
| 5,000     | Seat-map reads                  | Cache seat snapshot in Redis with 1 s TTL + version                                             | Stale UI, mitigated by hold-time validation   |
| 50,000    | Contention on popular seats     | Row-level locks + sorted updates; per-event Redis lock for baskets                              | Reduced throughput for that event only        |
| 500,000   | Flash-sale spike overwhelms API | Waiting room/queue at Nginx, rate limit, async hold requests; connection pooler                 | Users wait; fairness vs speed trade-off       |
| 5,000,000 | One DB cannot handle all events | Partition seats/holds by `event_id`; per-event shards; dedicated write path; mirror read models | Complex routing, cross-event reporting harder |

Notice we do not shard at 50k users — contention is event-local, so per-event locking and a waiting room solve it far more cheaply than a distributed database.

## 11. Failure Scenarios and Reliability

| Scenario                          | Handling                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Two users pick the same seat      | Conditional update; exactly one succeeds                                                                |
| Duplicate hold request            | Idempotency key returns the same hold                                                                   |
| Deadlock on multi-seat holds      | Sort seat IDs before locking; short transaction                                                         |
| Payment webhook arrives twice     | `UNIQUE(payment_intent_id)` makes handler idempotent                                                    |
| Payment succeeds but webhook lost | Reconciliation job queries provider for pending intents                                                 |
| Hold expires while user is paying | Release only if still `held`; webhook may still confirm if provider allows — define the rule explicitly |
| Worker backlog on expiry          | Seats appear held longer; alert on oldest unprocessed hold                                              |
| DB failover mid-transaction       | Transaction rolls back; client retries hold safely                                                      |
| Oversell bug                      | Audit counter comparing seats sold vs payments; alerts stop sales                                       |

## 12. Security Considerations

- Authenticate users; authorize cancellation/refund by `user_id`.
- Verify payment webhook signatures strictly; never trust amount from the client — use the server-computed price.
- Rate limit hold attempts to stop seat-hoarding bots.
- CAPTCHA or waiting-room tokens for high-demand sales.
- Audit every seat state transition with actor and timestamp.
- PCI scope: use provider-hosted checkout, never store card data.

## 13. Monitoring and Observability

- Metrics: hold success/contention ratio, seat state counts per event, expired holds/s, webhook lag, payment reconciliation failures.
- Alerts: oversell audit mismatch (critical), hold contention > 30%, webhook lag > 60 s.
- Traces: `holdId` through seat update, payment intent and webhook.
- Business: sell-through rate and release rate to tune hold duration.

## 14. Architecture Trade-offs

| Decision                   | Alternative              | When each wins                                                                             |
| -------------------------- | ------------------------ | ------------------------------------------------------------------------------------------ |
| Short hold + expiry worker | Immediate sale           | Holds improve UX; immediate sale removes expiry complexity                                 |
| Pessimistic row locks      | Optimistic version check | Locks guarantee correctness under contention; optimistic is faster when conflicts are rare |
| Per-event partition        | Shard by user            | Partitioning by event keeps a flash sale isolated                                          |
| Waiting room               | Let everyone hit DB      | Waiting room protects the system and improves perceived fairness                           |
| Cached seat map            | Always fresh             | Fresh reads cost DB QPS; 1–2 s stale is acceptable if hold validates again                 |

## 15. Interview Follow-up Questions

1. Explain the exact SQL that prevents two users getting seat A12.
2. Why sort seat IDs before locking?
3. What if payment succeeds 1 second after the hold expired?
4. How do you design a fair waiting room for 500k users?
5. When would optimistic concurrency be better than row locks here?

## 16. Quick Revision Notes

- Correctness first: conditional `UPDATE ... WHERE status='available'`, count affected rows.
- Hold → confirm → sold state machine; expiry worker releases only its own holds.
- Idempotency on hold (`Idempotency-Key`) and webhook (`payment_intent_id`).
- Cache the read model, never the decision; validate against DB on write.
- Sort locks to avoid deadlocks; partition by event, not user.
- Flash sale bottleneck is write contention → waiting room + rate limit.
