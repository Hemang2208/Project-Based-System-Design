# Database Scaling — System Design Guide (Backend Track)

**Related:** [Database Scaling (scaling track)](../05_Scaling_And_Tradeoffs/Database_Scaling.md), [Caching System](Caching_System.md), [Load Balancer](Load_Balancer.md)

## 1. Problem Statement

Design a database strategy that keeps an application fast and correct as traffic grows: indexing, connection pooling, read replicas, partitioning and sharding — introduced only when measurements justify them.

## 2. Interview Expectations

- Can you diagnose a slow query before proposing a new database?
- Do you understand indexes, B-trees, selectivity and the write cost of indexes?
- Can you explain replication lag, read-your-writes and connection pool sizing?
- Do you know when partitioning differs from sharding, and their failure modes?
- Can you justify staying on a single primary much longer than most candidates assume?

## 3. Requirements and Assumptions

**Functional**

- Support CRUD for users, projects, tasks and events.
- Read-heavy workload (≈ 80–90% reads) with occasional complex aggregations.
- Multi-tenant with strict isolation.

**Non-functional**

- p95 read < 100 ms, p95 write < 200 ms.
- No cross-tenant data access; ACID for financial/critical writes.
- Backups and point-in-time recovery.

**Assumptions**

- PostgreSQL primary with PgBouncer; Redis for cache and sessions.
- Rows are small; no large blobs in the DB.
- Schema migrations are reviewed and online.

**Clarifying questions**

1. What is the actual read/write ratio and query pattern? → measure, don't guess.
2. Is stale read acceptable on some endpoints? → yes for analytics, no for balances.
3. How much data will accumulate in a year? → estimated below.
4. Are there multi-row transactions that must be atomic? → yes for bookings/payments.

## 4. Capacity Estimation

At 50,000 users, 20 requests/user/day = 1M requests/day ≈ 12 RPS average, 100 peak; 10% writes → 10 write/s. One Postgres with 100 max connections is far beyond enough.

At 500,000 users: 120 RPS average, 1,200 peak; 120 write/s. Data ~50 GB with indexes — a single well-tuned primary still works.

At 5,000,000 users: 1,200 RPS average, 12,000 peak; 1,200 write/s, data ~500 GB. **The bottleneck appears in distinct places**: connection count (12k app threads cannot each hold a DB connection), read QPS on hot tables, and index maintenance on write-heavy tables. Not "the database is slow".

Connection math: 30 app instances × 20 pool connections = 600, fine with PgBouncer. Without pooling, 30 × 200 = 6,000 connections can exhaust Postgres memory (~5–10 MB each).

## 5. API Design

Database scaling is mostly transparent to the API, but expose health and routing hints:

```
GET /api/v1/health/ready
200 { "db":{"primary":"ok","replicaLagSeconds":0.4}, "pool":{"active":42,"idle":18,"waiting":0} }

GET /api/v1/admin/db/metrics
200 { "slowQueries":[{ "query":"SELECT ...","meanMs":240,"calls":1200 }], "indexUsage":[...] }
```

Application convention: `GET` endpoints may read from replica unless tagged `readYourWrites`; all writes go to primary.

## 6. Database Design

```sql
CREATE TABLE tenants (id UUID PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE projects (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id),
  owner_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_projects_tenant_status ON projects(tenant_id, status, created_at DESC);
CREATE INDEX idx_projects_owner ON projects(owner_id) WHERE status='active';
```

**Index principles**

- Index for actual `WHERE` + `ORDER BY` patterns; composite column order matters.
- Partial indexes for common filters (`status='active'`) reduce size.
- `EXPLAIN (ANALYZE, BUFFERS)` is the diagnostic tool; look for sequential scans on large tables.
- Every index slows `INSERT`/`UPDATE` and costs storage — remove unused indexes.

**Partitioning example**

```sql
CREATE TABLE events (id BIGINT, tenant_id UUID, occurred_at TIMESTAMPTZ, payload JSONB)
PARTITION BY RANGE (occurred_at);
CREATE TABLE events_2026_11 PARTITION OF events
FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
```

## 7. High-Level Architecture

```mermaid
flowchart LR
    API[App instances] --> PB[(PgBouncer pool)]
    PB --> PRI[(PostgreSQL primary)]
    PRI -->|streaming replication| REP1[(Read replica 1)]
    PRI -->|streaming replication| REP2[(Read replica 2)]
    API -->|writes + consistent reads| PB
    API -->|stale-tolerant reads| REP1
    API -->|analytics| REP2
    API --> R[(Redis cache)]
    ARCH[Archive job] --> S3[(Object storage cold data)]
    REP2 --> ARCH
```

## 8. Detailed Component Design

| Component          | Responsibility                                               |
| ------------------ | ------------------------------------------------------------ |
| Primary            | All writes and read-your-writes reads                        |
| Replicas           | Scale reads; isolate analytics; serve as failover candidates |
| PgBouncer          | Transaction pooling, bound connection count                  |
| Redis              | Absorb hot reads before the DB                               |
| Partitioned tables | Keep indexes small and enable cheap archival                 |
| Backup/PITR        | Base backups + WAL archiving; restore drills                 |

**Replication lag:** replicas are asynchronous by default. If a user writes then immediately reads from a replica, they may see old data. Solutions: route that user's read to primary for a short window (session pin), or wait for LSN catch-up.

## 9. End-to-End Data Flow

1. Write request → app → PgBouncer → primary; transaction commits and WAL is produced.
2. WAL streams to replicas; lag monitored in seconds.
3. Read request → app decides source: cache → replica (stale-tolerant) or primary (critical).
4. Complex analytics query → dedicated replica to avoid hurting user traffic.
5. Monthly partition rotation → old partitions detached and archived to object storage.
6. Backup job uploads base backup + WAL; quarterly restore drill validates it.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                             | Change                                                                              | Cost / trade-off                                   |
| --------- | -------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------- |
| 50        | None                                   | One Postgres, direct connections, daily pg_dump                                     | Single point of failure                            |
| 5,000     | Repeated hot reads                     | Add indexes + Redis cache; PgBouncer with pool size 20                              | Cache staleness; pool tuning                       |
| 50,000    | Read QPS and analytics load            | 1–2 read replicas; route stale-tolerant reads; connection pooler                    | Replication lag, routing logic                     |
| 500,000   | Large table indexes; slow aggregations | Partition large event tables by time/tenant; dedicated analytics replica            | Migration complexity, cross-partition queries      |
| 5,000,000 | Write throughput on one primary        | Shard by `tenant_id` with a routing directory; or move to a distributed SQL service | Cross-shard joins/transactions hard; ops cost high |

Note the order: indexes and queries first, then pooling, then cache, then replicas, then partitioning, and only then sharding. Many teams never need sharding.

## 11. Failure Scenarios and Reliability

| Scenario                  | Handling                                                              |
| ------------------------- | --------------------------------------------------------------------- |
| Slow query after deploy   | `EXPLAIN ANALYZE`; check new index/plan; rollback migration if needed |
| Connection exhaustion     | PgBouncer with waiting queue alert; cap app pool sizes                |
| Replication lag spike     | Route critical reads to primary; alert; isolate analytics replica     |
| Primary failure           | Promote replica; accept brief write outage; reconnect via pooler      |
| Replication break         | Alert on lag; rebuild replica; never silently serve very stale data   |
| Bad migration locks table | Use online migration tools, short transactions, lock timeout          |
| Index bloat               | Monitor index size; `REINDEX CONCURRENTLY`                            |
| Disk full                 | Alerts at 70/80/90%; partition archival; WAL retention checks         |
| Accidental DELETE         | PITR restore to a scratch instance; audit and access controls         |

## 12. Security Considerations

- Enforce tenant isolation with Row-Level Security and `app.tenant_id` set per transaction.
- Least-privilege DB roles: app role cannot DDL; admin role separate.
- Encrypt connections (TLS) and backups at rest.
- Audit DDL and sensitive table access.
- Never put secrets in connection strings logged by ORMs.

## 13. Monitoring and Observability

- Metrics: QPS, p95/p99 latency, connections, pool wait time, replication lag, cache hit ratio, slow query count, index usage, table growth.
- Alerts: pool waiting > 0 for 1 min, lag > 30 s, disk > 80%, p95 > SLA.
- Weekly query review: top 10 by total time, not just single-call latency.
- Restore drills verify backups actually work.

## 14. Architecture Trade-offs

| Decision             | Alternative        | When each wins                                                                 |
| -------------------- | ------------------ | ------------------------------------------------------------------------------ |
| Vertical scale first | Shard immediately  | Bigger instance is cheap and safe until it isn't; sharding is a last resort    |
| Read replicas        | Cache everything   | Replicas handle diverse reads and analytics; cache wins for a few hot keys     |
| PgBouncer            | Direct connections | Pooler bounds connections; direct is simpler at low scale                      |
| Partitioning         | Sharding           | Partitioning stays in one DB; sharding spreads writes but complicates queries  |
| SQL                  | MongoDB            | SQL wins for ACID + joins; document store for flexible schema and nested reads |
| Sync replica         | Async replica      | Sync avoids stale reads but raises write latency and availability risk         |

## 15. Interview Follow-up Questions

1. How do you find the cause of a slow endpoint before adding a replica?
2. Why can a read replica still give a user stale data after their own write?
3. How do you size a connection pool for 30 app instances?
4. When is partitioning enough and sharding unnecessary?
5. What is the cost of an additional index on a write-heavy table?

## 16. Quick Revision Notes

- Diagnose first: `EXPLAIN ANALYZE`, slow query log, index usage.
- Order: query/index fixes → pooling → cache → replicas → partitioning → sharding.
- Replication lag forces read routing decisions; cache hit ratio protects the primary.
- Pool size × instances must stay below DB connection budget.
- Partition by time/tenant for cheap archival and small indexes.
- Shard only for write throughput a single primary cannot deliver.
