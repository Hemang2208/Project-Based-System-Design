# Single Server to Distributed System — System Design Guide

**Related:** [Load Balancer](../02_Backend_And_Distributed_Systems/Load_Balancer.md), [Database Scaling](Database_Scaling.md), [High Availability and Fault Tolerance](High_Availability_And_Fault_Tolerance.md)

## 1. Problem Statement

Explain how to evolve a working single-server application into a distributed system step by step, adding each component only when a measured bottleneck appears.

## 2. Interview Expectations

- Start simple; do not begin with microservices/Kubernetes for 50 users.
- Separate stateless app processes from stateful DB/storage.
- Recognise bottlenecks: CPU, DB connections, disk I/O, cache misses, queue lag.
- Use load balancer, replicas, cache, queue and replicas of DB in a justified order.
- Understand the cost of distribution: consistency, observability, deployments and failure modes.

## 3. Requirements and Assumptions

**Functional**

- Same product behaviour while traffic grows.
- No downtime for common deploys after the first split.
- Background work must not block user requests.

**Non-functional**

- p95 < 300 ms for interactive requests after the distributed stage.
- 99.9% monthly availability at 500k users; higher only if business justifies it.
- Clear rollback for every migration step.

**Assumptions**

- Initial stack: one app process + one relational DB on one machine.
- App is mostly stateless except sessions/uploads.
- Growth path is read-heavy at first, then write-heavy.

**Clarifying questions**

1. Is the current pain latency, uptime or deploy coupling? → latency first.
2. Are sessions in local memory? → yes, must move to Redis or signed tokens.
3. Is the DB the bottleneck? → usually yes first.
4. Can we tolerate eventual consistency? → for read models and async work yes.

## 4. Capacity Estimation

At 50 users: 2 RPS; one machine is fine.

At 5,000 users: 50 RPS; DB connection count and slow queries appear. Add indexes, pooling and one cache before more app servers.

At 50,000 users: 500 RPS; one app process saturates CPU. Add 3 stateless app replicas + LB + DB read replica.

At 500,000 users: 5,000 RPS; **the bottleneck is write contention and cache invalidation.** Introduce queue-backed writes, partitioned hot tables and Redis Cluster.

At 5,000,000 users: 50,000 RPS; need service boundaries by domain, sharded data, multi-AZ deployment and regional considerations.

These numbers are illustrative; measure real RPS, payload sizes and DB query cost before acting.

## 5. API Design

```
GET /api/v1/health/live   → 200 { "status":"ok" }
GET /api/v1/health/ready  → 200 { "db":"ok","cache":"ok","queue":"ok" }

POST /api/v1/orders
Idempotency-Key: 7f3a...
{ "tenantId":"org7","userId":"u_1","items":[{"sku":"s1","qty":2}] }
202 { "orderId":"o_1","status":"queued" }

GET /api/v1/orders/o_1 → 200 { "id":"o_1","status":"confirmed" }
```

Idempotency keys become essential once clients retry across replicas.

## 6. Database Design

```sql
CREATE TABLE users (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  email CITEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (tenant_id, email)
);
CREATE TABLE orders (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  user_id UUID NOT NULL,
  status TEXT NOT NULL,
  total_cents BIGINT NOT NULL,
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX idx_orders_user ON orders(tenant_id, user_id, created_at DESC);
CREATE TABLE outbox (
  id UUID PRIMARY KEY,
  aggregate_id UUID NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  published_at TIMESTAMPTZ
);
```

The outbox table prevents "DB committed but event lost" during the async transition.

## 7. High-Level Architecture

```mermaid
flowchart LR
    C[Clients] --> LB[Nginx / load balancer]
    LB --> A1[App replica 1]
    LB --> A2[App replica 2]
    LB --> A3[App replica N]
    A1 --> R[(Redis cache)]
    A2 --> R
    A1 --> P[(Primary DB)]
    A2 --> P
    A3 --> P
    P --> RR[(Read replica)]
    A1 --> Q[(Queue)]
    Q --> W[Async workers]
    W --> P
    W --> R
```

## 8. Detailed Component Design

| Component       | Responsibility                                                           |
| --------------- | ------------------------------------------------------------------------ |
| LB              | TLS termination, health checks, round-robin, drain connections on deploy |
| App replicas    | Stateless request handling; no local session/user cache as truth         |
| Redis           | Sessions/cache/rate limits; short TTLs                                   |
| Primary DB      | Writes and strong-consistency reads                                      |
| Read replica    | Reports/search reads; lag tolerated                                      |
| Queue + workers | Email, indexing, billing; retry with backoff                             |
| Outbox          | Durable event handoff from DB to queue                                   |

**Order of extraction:** measure → index/query fix → connection pool → cache → app replicas + LB → read replica → queue → service split.

## 9. End-to-End Data Flow

1. Client sends request with idempotency key.
2. LB picks a healthy app replica; replica reads session from Redis/token.
3. Cache hit returns immediately; miss loads from DB and fills cache with TTL + jitter.
4. Write request inserts order and outbox row in one DB transaction.
5. Publisher polls outbox and enqueues a job; worker processes and marks published.
6. Read-after-write goes to primary for a short window; older reads may use replica.
7. Logs/traces include `requestId`, `orderId` and replica lag gauge.
8. Deploy drains one replica at a time; health/ready gates traffic.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                     | Change                                                   | Cost / trade-off                     |
| --------- | ------------------------------ | -------------------------------------------------------- | ------------------------------------ |
| 50        | None                           | One app + one Postgres on one box                        | Single point of failure              |
| 5,000     | Slow queries / connections     | Indexes, query fixes, connection pool, cache             | Cache invalidation complexity        |
| 50,000    | App CPU and deploys            | 3 stateless replicas + LB + Redis sessions               | Need health checks and shared state  |
| 500,000   | Read load / write spikes       | DB read replica, queue + workers, partitioned hot tables | Replica lag and eventual consistency |
| 5,000,000 | Org ownership and blast radius | Domain services, sharded DB, multi-AZ, regional routing  | Distributed-system ops cost          |

Do not split into microservices at 50k users if the pain is a missing index; that moves the bottleneck rather than fixing it.

## 11. Failure Scenarios and Reliability

| Scenario                   | Handling                                                       |
| -------------------------- | -------------------------------------------------------------- |
| App replica crash          | LB health check removes it; others serve                       |
| Redis down                 | Degrade to DB reads with rate limit; sessions via signed token |
| Primary DB down            | Failover to promoted replica; brief write unavailability       |
| Read replica lag           | Sensitive reads to primary; show staleness indicator           |
| Queue backlog              | Scale workers; alert on oldest job age                         |
| Duplicate request          | Idempotency key + unique DB constraint                         |
| Deploy bug                 | Canary one replica; rollback by shifting LB weight             |
| Split-brain after failover | Fencing token; only one primary accepts writes                 |
| Cache stampede             | TTL jitter, request coalescing, stale-while-revalidate         |

## 12. Security Considerations

- TLS at the LB; internal service auth between app/workers and DB.
- Secrets in a manager, not environment files committed to the repo.
- Tenant checks remain in application queries even after sharding.
- Cache keys namespaced by tenant; no shared object IDs.
- Audit failover and manual DB promotion actions.

## 13. Monitoring and Observability

- Metrics: RPS, p95/p99, error rate, DB connections, slow queries, cache hit rate, replica lag, queue age, LB unhealthy hosts.
- Alerts: error budget burn, replica lag > SLA, oldest job age > threshold, cache hit rate drop.
- Traces: `requestId` across LB → app → cache/DB → queue → worker.
- Dashboards show each scaling migration with rollback status.

## 14. Architecture Trade-offs

| Decision       | Alternative      | When each wins                                              |
| -------------- | ---------------- | ----------------------------------------------------------- |
| Optimise first | Add replicas     | Optimise fixes real query cost; replicas hide it            |
| Stateless app  | Local sessions   | Stateless scales behind LB; local is simpler on one box     |
| Cache          | No cache         | Cache cuts DB load; adds invalidation bugs                  |
| Read replica   | Sharding         | Replica is cheap for reads; sharding needed for write scale |
| Queue          | Sync work        | Queue smooths spikes; sync is simpler and observable        |
| Services       | Modular monolith | Services isolate teams; monolith is easier to debug early   |

## 15. Interview Follow-up Questions

1. What is the first thing you check when latency rises after user growth?
2. Why must LB health checks distinguish live from ready?
3. Why do you need an outbox table when moving work to a queue?
4. How does an idempotency key prevent duplicate orders across replicas?
5. When is extracting a microservice the wrong answer?

## 16. Quick Revision Notes

- Measure first: index/pool/cache before adding machines.
- Add stateless replicas + LB before splitting services.
- Move sessions out of app memory.
- Read replicas fix reads; queues fix spikes; sharding fixes writes.
- Outbox + idempotency keep async flows correct.
- Every step needs a rollback path and observability.
