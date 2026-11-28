# High Availability and Fault Tolerance — System Design Guide

**Related:** [Single Server to Distributed System](Single_Server_To_Distributed.md), [Load Balancer](../02_Backend_And_Distributed_Systems/Load_Balancer.md), [Database Scaling](Database_Scaling.md)

## 1. Problem Statement

Design systems that continue serving correctly when instances, dependencies, networks or entire zones fail, with explicit availability targets and controlled degradation.

## 2. Interview Expectations

- Availability math and dependency chains (99.9% vs 99.99%).
- Redundancy, health checks, failover and fencing.
- Timeouts, retries with backoff/jitter, circuit breakers, bulkheads and load shedding.
- Idempotency and exactly-once illusions in at-least-once systems.
- Backups, RTO/RPO, DR testing and graceful degradation.

## 3. Requirements and Assumptions

**Functional**

- Core read/write paths remain available during a single instance/AZ failure.
- Degraded mode is explicit: cache-only/queue-only where safe.
- Failed writes are never duplicated silently.

**Non-functional**

- 99.9% monthly availability (~43 min downtime) at 500k users.
- 99.99% (~4.3 min) only for critical paths with justified cost.
- RPO < 5 min, RTO < 30 min for the primary DB.

**Assumptions**

- Stateless app replicas behind an LB.
- Postgres primary + synchronous/semi-synchronous replica.
- Redis and queue are optional dependencies for degraded modes.

**Clarifying questions**

1. Which path is critical: checkout or analytics? → checkout only.
2. Can we shed non-critical traffic? → yes.
3. Is multi-region required? → no, multi-AZ first.
4. Is the dependency chain serial? → yes for auth + DB; cache is parallel.

## 4. Capacity Estimation

Availability compounds: three serial services at 99.9% → 99.7% (~2 h 10 min/month). Adding a fourth serial dependency erodes the target.

At 50 users: single server ~95–99% is acceptable for an internal tool.

At 5,000 users: one app replica + managed DB backups gives 99.5–99.9%.

At 500,000 users: 3 app replicas across 2 AZs, managed DB with replica, Redis cluster → 99.9% if failure domains are independent.

At 5,000,000 users: **the bottleneck is correlated failure (control plane, DNS, shared DB primary, deploy pipeline).** Need multi-AZ by default, region-level DR, progressive delivery and chaos testing.

Error budget: 99.9% allows 0.1% failed requests; at 5,000 RPS that is ~5 failing requests/s before SLO breach.

## 5. API Design

```
GET /.well-known/health/live   → 200 { "alive": true }
GET /.well-known/health/ready  → 200 { "db":true,"cache":false,"degraded":"cache-only" }

POST /api/v1/payments
Idempotency-Key: pay_7f3a
{ "orderId":"o_1","amountCents":4999 }
202 { "paymentId":"p_1","status":"accepted" }

POST /api/v1/admin/failover
{ "component":"postgres", "confirmToken":"..." } → 202 { "drillId":"d_4" }
```

Health endpoints are not authentication-protected but expose no secrets.

## 6. Database Design

```sql
CREATE TABLE feature_flags (
  key TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL,
  rollout_percent INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE incident_events (
  id UUID PRIMARY KEY,
  component TEXT NOT NULL,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL,
  detected_at TIMESTAMPTZ DEFAULT now(),
  resolved_at TIMESTAMPTZ
);
CREATE TABLE processed_events (
  event_id TEXT PRIMARY KEY,
  consumer TEXT NOT NULL,
  processed_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE outbox (
  id UUID PRIMARY KEY,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  published_at TIMESTAMPTZ
);
```

Feature flags support load shedding and canary rollback; `processed_events` supports idempotent consumers.

## 7. High-Level Architecture

```mermaid
flowchart LR
    U[Users] --> DNS[DNS / CDN]
    DNS --> LB1[LB AZ-a]
    DNS --> LB2[LB AZ-b]
    LB1 --> A1[App AZ-a]
    LB1 --> A2[App AZ-b]
    LB2 --> A2
    A1 --> P[(Primary DB AZ-a)]
    A2 --> P
    P --> R[(Replica AZ-b)]
    A1 --> C[(Redis cluster)]
    A2 --> C
    A1 --> Q[(Queue)]
    Q --> W[Worker AZ-b]
    MON[Monitoring + paging] --> A1
    MON --> P
```

## 8. Detailed Component Design

| Component       | Responsibility                                          |
| --------------- | ------------------------------------------------------- |
| LB/DNS          | Health checks, failover across AZs, drain on deploy     |
| App replicas    | Stateless; no local truth; timeouts on all dependencies |
| Primary/replica | Fencing on promotion; PITR backups                      |
| Redis cluster   | Cache/rate limits; optional for degraded reads          |
| Queue + workers | Buffer bursts; idempotent consumers                     |
| Feature flags   | Disable non-critical features instantly                 |
| Monitoring      | SLOs, error budget burn, paging                         |
| DR controller   | Documented failover drills with confirm tokens          |

**Retry rule:** retry only transient failures, max 2 attempts, exponential backoff + jitter, and only on idempotent operations. Never retry a payment without the same idempotency key.

## 9. End-to-End Data Flow

1. Request enters LB; unhealthy instances removed after consecutive failed checks.
2. App sets strict dependency timeouts (e.g. DB 500 ms, cache 20 ms).
3. Cache failure → serve DB or stale value; DB failure → return controlled 503 with retry-after.
4. Write uses idempotency key; duplicate returns the original result.
5. Outbox event published asynchronously; consumer dedupes with `processed_events`.
6. Circuit breaker opens after repeated downstream failures; fallback path executes.
7. Load shedding rejects low-priority jobs while protecting checkout.
8. On primary failure, monitored promotion occurs with fencing token; DNS/LB routing updates.
9. Incident recorded; postmortem tracks detection and recovery time.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                  | Change                                               | Cost / trade-off                 |
| --------- | --------------------------- | ---------------------------------------------------- | -------------------------------- |
| 50        | Single machine failure      | Daily backups + manual restore                       | Slow recovery                    |
| 5,000     | App crash affects all users | 2 app replicas + LB health checks                    | Need shared session state        |
| 50,000    | DB single point             | Managed replica + PITR + paging                      | Failover runbook needed          |
| 500,000   | AZ failure / deploy risk    | Multi-AZ replicas, canary deploys, circuit breakers  | Infra cost, ops discipline       |
| 5,000,000 | Correlated region failure   | Multi-region DR, feature-flag shedding, chaos drills | Highest cost, consistency harder |

We do not build multi-region at 50k users; fix backups, health checks and failover first.

## 11. Failure Scenarios and Reliability

| Scenario               | Handling                                             |
| ---------------------- | ---------------------------------------------------- |
| App instance crash     | LB removes it; traffic shifts                        |
| DB primary failure     | Fenced promotion; RPO/RTO measured in drills         |
| Cache outage           | Degraded DB path with rate limits                    |
| Queue backlog          | Scale workers; shed low-priority jobs                |
| Network partition      | Fencing prevents split-brain; fail closed for writes |
| Downstream timeout     | Circuit breaker + bounded retries + fallback         |
| Bad deploy             | Canary + instant rollback flag                       |
| Duplicate webhook      | Idempotency key/dedupe table                         |
| Backup restore failure | Quarterly restore drills                             |
| Monitoring outage      | Pager on heartbeat loss; local fail-safe alerts      |

## 12. Security Considerations

- Admin failover endpoints require MFA and audit logs.
- Health endpoints reveal only boolean status, not versions/stack traces.
- Fencing tokens must be unguessable and short-lived.
- Secrets rotate without taking all replicas down (staggered reload).
- DR environment must have the same access controls as production.

## 13. Monitoring and Observability

- Metrics: SLI latency/errors/availability, error budget burn, health-check failures, failover time, queue age, replica lag, circuit-breaker state, load-shed count.
- Alerts: multi-signal SLO burn, heartbeat loss, promotion events, backup failure.
- Traces: `requestId` + `idempotencyKey` through retries/fallbacks.
- Runbooks linked from alerts with rollback/failover steps.

## 14. Architecture Trade-offs

| Decision           | Alternative  | When each wins                                                       |
| ------------------ | ------------ | -------------------------------------------------------------------- |
| Multi-AZ           | Single AZ    | Multi-AZ survives zone failure; single AZ is cheaper                 |
| Multi-region       | Multi-AZ     | Multi-region handles regional loss; adds consistency/cost complexity |
| Retry              | Fail fast    | Retry helps transient blips; fail fast prevents overload             |
| Circuit breaker    | Keep calling | Breaker protects caller/dependency; may delay recovery detection     |
| Strong consistency | Eventual     | Strong for money/auth; eventual for feeds/metrics                    |
| Load shedding      | Accept all   | Shedding protects core SLO; accepting all can cause total collapse   |

## 15. Interview Follow-up Questions

1. Why does adding serial dependencies reduce overall availability?
2. When is retrying a request dangerous?
3. What is fencing and why is it needed during failover?
4. How do RTO and RPO differ?
5. What would you shed first during a traffic surge?

## 16. Quick Revision Notes

- Define SLO/error budget first; availability compounds across serial dependencies.
- Redundancy + health checks + fencing beat ad-hoc failover.
- Timeouts, bounded retries with jitter, circuit breakers, bulkheads, load shedding.
- Idempotency keys and dedupe tables make at-least-once safe.
- Multi-AZ before multi-region; test backups by restoring.
- Degrade explicitly: cache-only/queue-only instead of total failure.
