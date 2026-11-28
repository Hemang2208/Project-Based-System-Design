# Notification System — System Design Guide

**Related:** [Notification Service (real-time)](../03_Real_Time_Systems/Notification_Service.md), [Job Queue](../02_Backend_And_Distributed_Systems/Job_Queue.md), [Webhook Service](../02_Backend_And_Distributed_Systems/Webhook_Service.md)

## 1. Problem Statement

Design a system that accepts notification requests from many services and delivers them through email, SMS, push and in-app channels, with templates, retries, rate limits, deduplication and delivery tracking.

## 2. Interview Expectations

- Separating notification _creation_ from _delivery_ with a queue.
- Channel-specific failure handling and provider rate limits.
- Template versioning, user preferences and quiet hours.
- Idempotency: the same domain event must not produce five emails.
- Priority lanes and backpressure so a bulk campaign does not block password resets.

## 3. Requirements and Assumptions

**Functional**

- API to enqueue notifications: `userId`, `template`, `variables`, `channels`, `priority`.
- Render templates, respect preferences/quiet hours, deliver via providers.
- Track status: queued → sent → delivered → failed, with provider message IDs.
- Retry with backoff; support scheduled and bulk notifications.

**Non-functional**

- Transactional notifications (OTP, password reset) p95 < 5 s end to end.
- Marketing notifications can be delayed by minutes.
- At-least-once delivery into the queue; at-most-once visible to the user for critical messages.

**Assumptions**

- 20% of daily active users get one transactional notification; 5% get a campaign.
- Providers are external and can be slow or down.

**Clarifying questions**

1. Which channels are mandatory in v1? → email + in-app; push and SMS later.
2. Is ordering required? → only per user for transactional messages.
3. Deduplication window? → 10 minutes for identical event keys.
4. Do users control preferences? → yes, per channel and category.

## 4. Capacity Estimation

At 50,000 DAU: 10,000 transactional + 2,500 campaign notifications/day ≈ 0.15/s — one worker is plenty.

At 500,000 DAU: 100,000 transactional + 25,000 campaign/day ≈ 1.5/s average, 10/s peak. Email provider at 10 msg/s is fine.

At 5,000,000 DAU: 1M transactional + 250k campaign/day ≈ 14/s average, 100/s peak. A campaign to 1M users creates 1M jobs — **the bottleneck becomes queue depth and provider throughput**, not API capacity. Split priority queues and throttle campaigns to 500/s so they finish in ~33 minutes without starving OTPs.

Storage: 1.25M notifications/day × ~500 B ≈ 625 MB/day; retain 30 days ≈ 19 GB, plus indexes.

## 5. API Design

```
POST /api/v1/notifications
Idempotency-Key: order-shipped-8831
{
  "userId": "u_123",
  "eventKey": "order.shipped:8831",
  "template": "order_shipped_v3",
  "channels": ["email", "push"],
  "priority": "high",
  "variables": { "orderId": "8831", "eta": "tomorrow" },
  "sendAt": "2026-11-28T12:00:00Z"
}
202 { "notificationId": "n_9f2", "status": "queued" }
```

```
GET /api/v1/notifications/n_9f2
200 { "status": "delivered", "attempts": 1, "channels": [
  { "channel":"email", "status":"delivered", "providerId":"ses_abc", "deliveredAt":"..." } ] }

PATCH /api/v1/users/u_123/preferences
{ "email": { "marketing": false, "transactional": true }, "quietHours": { "from":"22:00","to":"08:00" } }
```

## 6. Database Design

```sql
CREATE TABLE notifications (
  id          UUID PRIMARY KEY,
  user_id     UUID NOT NULL,
  event_key   TEXT NOT NULL,
  template    TEXT NOT NULL,
  channels    TEXT[] NOT NULL,
  priority    TEXT CHECK (priority IN ('critical','high','normal','bulk')),
  status      TEXT NOT NULL DEFAULT 'queued',
  variables   JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  send_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (event_key)
);
CREATE INDEX idx_notifications_due ON notifications(send_at, priority) WHERE status='queued';
CREATE INDEX idx_notifications_user ON notifications(user_id, created_at DESC);

CREATE TABLE notification_attempts (
  id UUID PRIMARY KEY, notification_id UUID REFERENCES notifications(id),
  channel TEXT, status TEXT, provider_id TEXT, error TEXT, attempted_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE user_preferences (
  user_id UUID PRIMARY KEY, preferences JSONB NOT NULL, updated_at TIMESTAMPTZ DEFAULT now()
);
```

`UNIQUE(event_key)` is the dedupe guarantee across retries from upstream services.

## 7. High-Level Architecture

```mermaid
flowchart LR
    S[Producer services] -->|REST / domain event| API[Notification API]
    API --> PG[(PostgreSQL notifications)]
    API --> Q[(Redis Streams / RabbitMQ)]
    Q -->|critical lane| WC[Critical workers]
    Q -->|bulk lane| WB[Bulk workers]
    WC --> T[Template renderer]
    WB --> T
    T --> P1[Email provider]
    T --> P2[Push provider]
    T --> P3[SMS provider]
    WC --> RT[(Redis in-app feed)]
    RT --> WS[WebSocket gateway]
    WS --> U[User dashboard]
    T --> PG
```

## 8. Detailed Component Design

| Component          | Responsibility                                                        |
| ------------------ | --------------------------------------------------------------------- |
| Notification API   | Validate, dedupe by `eventKey`, persist, enqueue, return 202          |
| Queues             | Separate critical/high/bulk lanes; consumer groups with ACK           |
| Workers            | Render template, check preferences, call provider, record attempt     |
| Template renderer  | Versioned templates; escape variables; locale selection               |
| Preference service | Per-user channel/category opt-outs and quiet hours                    |
| In-app store       | Redis list/set of recent notifications per user, mirrored in Postgres |
| WebSocket gateway  | Push in-app notifications to connected dashboards                     |

**Retry policy:** attempts at t+0, +30 s, +5 min, +30 min with jitter; after that mark `failed` and alert. Non-retryable errors (invalid address, consent revoked) stop immediately.

## 9. End-to-End Data Flow

1. Producer posts a notification with `eventKey`.
2. API `INSERT ... ON CONFLICT (event_key) DO NOTHING`; if conflict, return the existing ID — no second notification.
3. API publishes `{notificationId, sendAt}` to the lane queue based on priority.
4. Worker picks up job, loads preferences; if opted out or in quiet hours, reschedule (or drop for bulk).
5. Render template with escaped variables and locale.
6. Call provider with a provider-side idempotency key = notification ID.
7. On success write `notification_attempts` and set status; on failure retry with backoff.
8. For in-app, write to Redis and publish to the WebSocket gateway.
9. Provider webhooks update `delivered`/`bounced` status asynchronously.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                                  | Change                                                                                      | Cost / trade-off                               |
| --------- | ------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| 50        | None                                        | In-process `setTimeout` + direct provider call + Postgres                                   | Restart loses pending jobs                     |
| 5,000     | Provider latency blocks API                 | Redis queue + one worker; dedupe table                                                      | Eventually consistent status                   |
| 50,000    | Bulk campaign delays OTPs                   | Two lanes (critical, bulk) with separate workers                                            | More queues to monitor                         |
| 500,000   | Email provider rate limits; retries pile up | Rate limiter per channel, dead-letter queue, batching                                       | Some bulk notifications delayed minutes        |
| 5,000,000 | Millions of jobs and template renders       | RabbitMQ/Kafka partitions, worker autoscaling, regional providers, template pre-compilation | Operational cost, cross-region preference sync |

We do not introduce Kafka at 5,000 users: a Redis Stream with consumer groups gives ACKs and retries for a fraction of the operational cost.

## 11. Failure Scenarios and Reliability

| Scenario                             | Handling                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------- |
| Duplicate upstream event             | `UNIQUE(event_key)` + idempotency key at provider                               |
| Worker crashes after send before ACK | Provider idempotency key prevents a second delivery; ACK after recording        |
| Queue backlog                        | Alert on lag; throttle bulk; never drop critical                                |
| Provider timeout                     | Bounded retry with backoff + jitter; circuit breaker per provider               |
| Provider down                        | Failover to secondary provider; business rule for OTP (SMS backup)              |
| Poison template variable             | Validation before enqueue; dead-letter with alert                               |
| Preference changed mid-flight        | Re-check preferences immediately before send                                    |
| DB down                              | Queue continues but no status persistence; pause workers rather than send blind |

## 12. Security Considerations

- Never put secrets, OTPs or reset tokens in logs or analytics; redact variables.
- Verify provider webhook signatures before trusting delivery status.
- Authorize preferences and notification reads by user ID; no cross-user reads.
- Escape all template variables to prevent HTML injection in email/in-app.
- Encrypt stored PII (email/phone) and apply retention policies.
- Consent enforcement is a legal requirement, not a configurable nicety.

## 13. Monitoring and Observability

- Metrics: enqueue rate, queue depth by lane, send success rate per channel, delivery latency p95, retry count, dead-letter count.
- Alerts: critical queue age > 30 s, provider error rate > 5%, dead-letter growth.
- Traces: `eventKey` from producer through queue, worker and provider webhook.
- Business dashboards: notifications per user per day to catch accidental spam loops.

## 14. Architecture Trade-offs

| Decision             | Alternative             | When each wins                                                                     |
| -------------------- | ----------------------- | ---------------------------------------------------------------------------------- |
| Queue + workers      | Synchronous send        | Queue wins above a few msgs/s; sync is simpler and immediately observable          |
| Separate lanes       | One FIFO queue          | Lanes protect critical traffic; one queue is simpler when all traffic is critical  |
| Redis Streams        | RabbitMQ/Kafka          | Redis for moderate volume; RabbitMQ for routing, Kafka for ordered replay at scale |
| Store every attempt  | Store final status only | Attempts aid debugging; final-only saves storage                                   |
| In-app via WebSocket | Polling                 | Push for immediacy; polling simpler for low DAU                                    |

## 15. Interview Follow-up Questions

1. How do you ensure an OTP email is never delayed by a million-user campaign?
2. A worker sends an email then crashes before recording success. What happens?
3. How do you implement quiet hours without a timer per user?
4. When would you choose RabbitMQ over Kafka for notifications?
5. How do you handle a provider webhook arriving before your send call returns?

## 16. Quick Revision Notes

- Dedupe: `UNIQUE(event_key)` + provider idempotency key.
- Separate queues by priority; critical must never wait behind bulk.
- Retry with exponential backoff + jitter; circuit-break failing providers.
- Preferences checked at send time, not only at enqueue time.
- Provider webhooks are the source of truth for delivery.
- Queue depth and provider throughput are the real bottlenecks, not API QPS.
