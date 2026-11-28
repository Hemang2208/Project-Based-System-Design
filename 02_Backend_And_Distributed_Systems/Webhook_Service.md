# Webhook Service — System Design Guide

**Related:** [Job Queue](Job_Queue.md), [Rate Limiter](../01_Classic_System_Design/Rate_Limiter.md), [Payment System](Payment_System.md)

## 1. Problem Statement

Design an inbound webhook service that receives events from GitHub, Meta, Stripe and other providers: verify authenticity, acknowledge instantly, deduplicate retries, route to the right handler, and process asynchronously without losing events.

## 2. Interview Expectations

- Webhook verification (HMAC signatures and verification challenges) and why raw body bytes matter.
- Fast 202 acknowledgement versus slow processing; provider retry windows.
- Idempotency using delivery/event IDs and commit-based identity.
- Ordering, replay and out-of-order delivery.
- Observability and replay tooling for failed deliveries.

## 3. Requirements and Assumptions

**Functional**

- `GET` verification challenge for providers like Meta.
- `POST` event receiver with signature verification.
- Persist raw event, dedupe, enqueue for processing, return `202`.
- Replay an event for debugging; expose delivery status.

**Non-functional**

- Acknowledge p95 < 200 ms even if processing takes 15 s.
- Zero silent event loss; at-least-once processing with idempotent handlers.
- Support 10+ providers with different schemas.

**Assumptions**

- Providers retry with the same delivery ID on failure.
- Payloads may arrive out of order and more than once.
- Signing secrets are stored server-side and rotatable.

**Clarifying questions**

1. Does the provider send a stable delivery ID? → yes for GitHub/Meta/Stripe.
2. Is ordering guaranteed? → no; design for it.
3. What is the retry window? → GitHub/Meta ~ minutes; Stripe up to days.
4. Do we need to expose raw payloads to admins? → yes, with redaction.

## 4. Capacity Estimation

At 5,000 users: ~2,000 webhooks/day ≈ 0.03/s — trivial.

At 50,000 users: ~20,000/day ≈ 0.25/s average, bursts of 50/s during a big push.

At 500,000 users: ~200,000/day ≈ 2.3/s average, 100/s peak.

At 5,000,000 users: ~2M/day ≈ 23/s average, 1,000/s burst. **The bottleneck is acknowledgement latency and downstream processing capacity, not ingress bandwidth** (1,000/s × 10 KB = 10 MB/s).

Raw event storage: 2M × 10 KB = 20 GB/day; retain 30 days ≈ 600 GB, so lifecycle archival is needed at the top end.

## 5. API Design

```
GET /api/v1/webhooks/meta?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
→ 200 <challenge string>          # only if token matches

POST /api/v1/webhooks/github
X-GitHub-Event: pull_request
X-GitHub-Delivery: 8f14e45f...
X-Hub-Signature-256: sha256=...
{ "action":"synchronize", "pull_request": {...}, "repository": {...} }

202 { "deliveryId":"8f14e45f...", "status":"queued" }

GET /api/v1/webhooks/deliveries?provider=github&status=failed&limit=50
POST /api/v1/admin/webhooks/deliveries/:id/replay → 202
```

## 6. Database Design

```sql
CREATE TABLE webhook_deliveries (
  id            UUID PRIMARY KEY,
  provider      TEXT NOT NULL,
  delivery_key  TEXT NOT NULL,
  event_type    TEXT NOT NULL,
  raw_payload   JSONB NOT NULL,
  signature_ok  BOOLEAN NOT NULL,
  status        TEXT CHECK (status IN ('received','queued','processing','done','failed','dead')),
  attempts      INTEGER DEFAULT 0,
  received_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at  TIMESTAMPTZ,
  UNIQUE (provider, delivery_key)
);
CREATE INDEX idx_webhook_status ON webhook_deliveries(provider, status, received_at DESC);
CREATE INDEX idx_webhook_type ON webhook_deliveries(event_type, received_at DESC);
```

`UNIQUE(provider, delivery_key)` is the dedupe backbone. For PR reviews, the business identity should additionally include `repo + PR number + head commit SHA` so a new push supersedes an older run.

## 7. High-Level Architecture

```mermaid
flowchart LR
    P[Provider GitHub / Meta / Stripe] --> N[Nginx edge rate limit]
    N --> W[Webhook receiver]
    W --> S[Signature verifier]
    S --> PG[(PostgreSQL deliveries)]
    S --> Q[(Redis Stream / RabbitMQ)]
    Q --> R[Event router]
    R --> H1[GitHub handler]
    R --> H2[Meta handler]
    R --> H3[Stripe handler]
    H1 --> ORCH[Downstream services / AI orchestrator]
    H2 --> ORCH
    H3 --> ORCH
    W -->|202 in ms| P
```

## 8. Detailed Component Design

| Component          | Responsibility                                                          |
| ------------------ | ----------------------------------------------------------------------- |
| Nginx              | TLS, coarse rate limiting, request size cap                             |
| Receiver           | Read raw body once, verify signature, insert delivery row, enqueue, 202 |
| Signature verifier | HMAC-SHA256 over raw bytes with provider secret; constant-time compare  |
| Redis queue        | Durable buffer with consumer groups and retries                         |
| Event router       | Map `provider + event_type` to a handler                                |
| Handlers           | Idempotent business logic, commit-based identity, out-of-order guards   |
| Replay admin       | Re-enqueue an existing raw payload with a new attempt                   |

**Signature pseudocode:**

```
raw = await request.body()          # before JSON parsing
expected = hmac_sha256(secret, raw)
assert timing_safe_equal(expected, header_signature)
```

## 9. End-to-End Data Flow

1. Provider sends event; Nginx caps body size and rate.
2. Receiver reads raw bytes; verifies signature; rejects with 401 on mismatch.
3. Insert delivery with `UNIQUE(provider, delivery_key)`; on conflict return 202 without reprocessing.
4. Enqueue `{deliveryId}` to provider-specific lane; return 202 immediately.
5. Router reads event, selects handler by `X-GitHub-Event` equivalent.
6. Handler checks business identity: e.g. commit SHA newer than last processed → process; older → ignore as stale.
7. On success mark `done`; on transient failure retry with backoff; on repeated failure `dead` + alert.
8. Admin can replay a `dead` delivery after a fix without asking the provider to resend.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                              | Change                                                                         | Cost / trade-off                           |
| --------- | --------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------ |
| 50        | None                                    | Single FastAPI route + in-process handler                                      | Slow work delays ack; restart loses events |
| 5,000     | Provider retries due to slow AI work    | Persist delivery + Redis queue + immediate 202                                 | At-least-once duplicates                   |
| 50,000    | Different providers have different SLAs | Priority lanes and separate handlers; secret rotation support                  | More config and tests                      |
| 500,000   | Bursts of 1,000/s                       | Multiple receiver instances behind LB; partition queue by provider             | Need shared dedupe DB                      |
| 5,000,000 | Raw payload storage and replay volume   | Kafka topics per provider, object storage for raw payloads, lifecycle archival | Storage cost, replay tooling complexity    |

We never process the provider event inside the HTTP request beyond verification and enqueue — every scaling stage preserves that rule.

## 11. Failure Scenarios and Reliability

| Scenario                                  | Handling                                                                               |
| ----------------------------------------- | -------------------------------------------------------------------------------------- |
| Duplicate delivery                        | Unique `(provider, delivery_key)`; replay uses same key with explicit admin action     |
| Out-of-order events                       | Compare `commitSha`/sequence; ignore stale, keep a small state table                   |
| Worker crash after side effect before ACK | Handler idempotency by delivery ID + business identity                                 |
| Queue backlog                             | Alert on oldest pending age; scale handlers; prioritise payment/webhook critical paths |
| Signature secret rotation                 | Accept both old and new secrets during overlap window                                  |
| Invalid signature                         | 401, log minimal metadata, alert on spike                                              |
| DB down                                   | Fail 503 so provider retries; never acknowledge work we cannot record                  |
| Malicious huge payload                    | Body size limit at Nginx and app                                                       |
| Poison event                              | Dead-letter with raw payload preserved for debugging                                   |

## 12. Security Considerations

- Verify HMAC over raw bytes using constant-time comparison; never parse JSON before verification.
- Meta-style GET verification must compare the token exactly and echo only the challenge.
- Keep provider secrets in a secret manager with rotation; never log them or payloads containing tokens.
- Authorize replay endpoints with admin RBAC and audit every replay.
- Rate limit per provider/IP and cap payload size to prevent DoS.
- Redact PII from stored payloads if retention is long.

## 13. Monitoring and Observability

- Metrics: received/s, duplicate ratio, signature failures, ack latency p95, queue lag, handler success rate, dead-letter count.
- Alerts: ack latency > 1 s (providers will retry), dead-letter growth, duplicate ratio spike.
- Traces: `deliveryId` from receiver through handler to downstream calls.
- Replay audits: who replayed what and why.

## 14. Architecture Trade-offs

| Decision            | Alternative              | When each wins                                                              |
| ------------------- | ------------------------ | --------------------------------------------------------------------------- |
| Queue + 202         | Process inline           | 202 protects against provider timeouts; inline is simpler for fast handlers |
| Unique delivery key | In-memory dedupe         | DB uniqueness survives restarts and multiple instances                      |
| Raw payload storage | Store parsed fields only | Raw enables replay; costs storage and needs redaction                       |
| Kafka               | Redis Streams            | Kafka for huge fan-out/replay; Redis for moderate volume                    |
| Per-provider lanes  | Single lane              | Lanes isolate slow providers; single lane is simpler initially              |

## 15. Interview Follow-up Questions

1. Why must HMAC be computed on the raw request body?
2. Two webhooks for the same PR arrive in different order — how do you avoid reviewing stale code?
3. What happens if your DB is down when a webhook arrives?
4. How do you rotate a provider signing secret without dropping events?
5. Why is `202` acceptable to the provider but not to your internal caller that needs a result?

## 16. Quick Revision Notes

- Verify signature → persist raw → enqueue → 202; processing is always async.
- Dedupe: `UNIQUE(provider, delivery_key)`; business identity may need commit SHA.
- HMAC on raw bytes, constant-time compare, rotate with overlap.
- Idempotent handlers because retries are guaranteed.
- Replay tooling is essential; never ask providers to resend for debugging.
- Bottleneck is ack latency and handler throughput, not ingress bandwidth.
