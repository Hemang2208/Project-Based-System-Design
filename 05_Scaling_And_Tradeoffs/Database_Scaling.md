# Database Scaling — Deep Dive

**Related:** [Database Scaling (backend guide)](../02_Backend_And_Distributed_Systems/Database_Scaling.md), [Caching Strategies](Caching_Strategies.md), [Single Server to Distributed System](Single_Server_To_Distributed.md)

## 1. Problem Statement

Design a database evolution plan that preserves correctness while handling read growth, write growth, large tables, schema changes and disaster recovery.

> The backend-track guide introduces the topic; this deep dive focuses on the ordering and trade-offs of database-specific techniques.

## 2. Interview Expectations

- Fix queries/indexes before scaling hardware.
- Vertical scaling vs read replicas vs partitioning vs sharding.
- Replication lag and read-your-writes consistency.
- Online schema migration/backfill patterns.
- Connection pooling, hot partitions and failover with fencing.

## 3. Requirements and Assumptions

**Functional**

- Store orders/events with tenant scoping.
- Support list-by-user, detail lookup and analytics-style counts.
- Keep historical data without slowing hot queries.

**Non-functional**

- p95 query < 100 ms for hot paths.
- RPO < 5 minutes, RTO < 30 minutes at production stage.
  -Schema changes without blocking writes.

**Assumptions**

- PostgreSQL as the primary relational DB.
- Most queries include `tenantId`.
- Analytics can be eventually consistent.

**Clarifying questions**

1. Is the bottleneck reads or writes? → reads first, then writes.
2. Can analytics read a replica? → yes.
3. How large is the hot table? → millions to hundreds of millions rows.
4. Is cross-tenant querying ever needed? → admin only, async.

## 4. Capacity Estimation

At 5,000 users: 1M orders × 500 B ≈ 500 MB; indexes fit in memory. One DB.

At 50,000 users: 10M rows ≈ 5 GB + indexes. **The bottleneck is missing/incorrect indexes and connection count.**

At 500,000 users: 100M rows ≈ 50 GB + indexes; write throughput and vacuum pressure rise. Partition by time (`monthly`) and tenant where hot.

At 5,000,000 users: 1B rows ≈ 500 GB. A single primary cannot hold write hot spots or index builds; shard by `tenant_id` (hash) with per-shard replicas and separate analytics store.

Writes: 5,000 writes/s at 2 KB ≈ 10 MB/s; WAL volume and replication bandwidth matter as much as table size.

## 5. API Design

```
GET /api/v1/orders?userId=u_1&limit=50&cursor=o_90
200 { "items":[...], "nextCursor":"o_40" }

POST /api/v1/admin/db/maintenance
{ "action":"backfill", "jobName":"order_tenant_id_v2", "batchSize":5000 }
202 { "jobId":"m_12" }

GET /api/v1/admin/db/status
→ { "primary":"healthy","replicaLagSeconds":1.2,"connections":180 }
```

Application APIs stay stable across partitioning/sharding; routing is internal.

## 6. Database Design

```sql
CREATE TABLE orders (
  id UUID NOT NULL,
  tenant_id UUID NOT NULL,
  user_id UUID NOT NULL,
  status TEXT NOT NULL,
  total_cents BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, created_at, id)
) PARTITION BY RANGE (created_at);

CREATE INDEX idx_orders_user ON orders(tenant_id, user_id, created_at DESC);
CREATE INDEX idx_orders_status ON orders(tenant_id, status, created_at DESC) WHERE status IN ('pending','failed');

CREATE TABLE schema_migrations (
  name TEXT PRIMARY KEY, state TEXT NOT NULL, completed_at TIMESTAMPTZ
);
```

Partition key choice: `created_at` makes retention drops cheap; including `tenant_id` in indexes makes tenant filters efficient. Shard key later is `hash(tenant_id)` to keep tenant data local.

## 7. High-Level Architecture

```mermaid
flowchart LR
    APP[App service] --> POOL[PgBouncer / connection pool]
    POOL --> P[(Primary)]
    P --> RR[(Read replica)]
    APP --> RR
    P --> OUT[Logical replication / CDC]
    OUT --> WH[(Analytics warehouse)]
    ADMIN[Migration controller] --> P
    BACKUP[Continuous WAL archive] --> P
    P --> SH[Router: hash tenant_id → shard]
    SH --> S0[(Shard 0)]
    SH --> S1[(Shard 1)]
```

## 8. Detailed Component Design

| Component            | Responsibility                                     |
| -------------------- | -------------------------------------------------- |
| Primary              | Writes and strongly consistent reads               |
| Read replica         | Reports/list endpoints tolerant of lag             |
| Pooler               | Cap connections; transaction pooling               |
| Partition manager    | Create/detach/drop time partitions                 |
| CDC/outbox           | Feed warehouse without querying the primary        |
| Migration controller | Expand → backfill → contract                       |
| Shard router         | Map tenant to shard; maintain a small lookup table |
| Backup/WAL           | Point-in-time recovery                             |

**Online migration pattern:** expand schema (nullable column) → dual-write → backfill in batches → verify → switch reads → contract (drop old column) in a later deploy.

## 9. End-to-End Data Flow

1. App writes through pooler to primary; connection cap prevents exhaustion.
2. Partition pruning sends the row to the current month's partition.
3. Row change streams to replica and CDC topic.
4. Read-heavy list endpoint uses replica unless the user just wrote (then primary).
5. CDC writes to warehouse; dashboards never scan primary.
6. Migration controller backfills in 5,000-row batches with short transactions and sleeps.
7. Verify counts/checksums before read switch; keep dual-write until contract step.
8. Backups + WAL archive tested by restoring to a scratch instance quarterly.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck               | Change                                                                | Cost / trade-off               |
| --------- | ------------------------ | --------------------------------------------------------------------- | ------------------------------ |
| 50        | None                     | One DB, simple schema                                                 | Single point of failure        |
| 5,000     | Slow queries/connections | EXPLAIN ANALYZE, composite indexes, pooler                            | Index write overhead           |
| 50,000    | Read pressure            | Read replica + route reports there                                    | Replication lag                |
| 500,000   | Large table/vacuum       | Range partitions by month, partial indexes, CDC to warehouse          | Partition routing complexity   |
| 5,000,000 | Write ceiling            | Shard by tenant hash, per-shard replicas, cross-shard async analytics | No cross-shard joins, ops cost |

Do not shard at 50k users: partition first, fix indexes first, and use replicas for reads.

## 11. Failure Scenarios and Reliability

| Scenario             | Handling                                                                |
| -------------------- | ----------------------------------------------------------------------- |
| Replica lag          | Read critical paths from primary; show staleness for reports            |
| Primary failure      | Promote replica with fencing token; clients reconnect via pooler        |
| Split-brain          | Fencing/STONITH; never allow two primaries                              |
| Hot tenant partition | Per-tenant rate limits; move tenant to its own shard                    |
| Bad index            | Canary query plan, rollback via `SET enable_*` short-term, remove index |
| Failed migration     | Expand phase is non-breaking; contract only after verification          |
| Backup restore fails | Quarterly restore drills; alert on missing WAL archive                  |
| Connection storm     | Pooler queue limits and app-side timeouts                               |

## 12. Security Considerations

- Least-privilege DB roles per service; no shared superuser credentials.
- Row-level security as backstop for tenant isolation.
- Encrypt data at rest and backups; audit admin queries.
- Mask PII in analytics/CDC streams where not required.
- Restrict shard-router config changes and log them.

## 13. Monitoring and Observability

- Metrics: query p95 by endpoint, slow query log, connection usage, replica lag, WAL bytes, table/partition size, vacuum age, index hit rate, cache hit ratio.
- Alerts: lag > SLA, connection saturation, long-running transactions, transaction ID wraparound risk, backup failure.
- Traces: `tenantId` + `queryId` from app through pooler to shard.
- Migration dashboard: backfill rate, verification failures, dual-write mismatch count.

## 14. Architecture Trade-offs

| Decision        | Alternative         | When each wins                                                                     |
| --------------- | ------------------- | ---------------------------------------------------------------------------------- |
| Vertical scale  | Replicas/shards     | Vertical is simple until cost ceiling; replicas handle reads; shards handle writes |
| Composite index | Many single indexes | Composite matches query order; single indexes are flexible but slower              |
| Range partition | Hash partition      | Range helps retention/time queries; hash spreads writes                            |
| Read replica    | Cache               | Replica gives full SQL; cache is faster but eventual/stale                         |
| CDC             | Query replica       | CDC avoids report load; replica query is simpler                                   |
| Expand/contract | Big-bang migration  | Expand/contract is safer; big-bang is faster for tiny tables                       |

## 15. Interview Follow-up Questions

1. How do you choose a shard key, and what is the cost of a bad one?
2. Why is read-your-writes harder with read replicas?
3. What is the expand/contract migration pattern?
4. When would you partition by time instead of tenant?
5. Why do connection pools matter before adding app replicas?

## 16. Quick Revision Notes

- Diagnose first: slow queries, indexes, connections, then hardware/topology.
- Order: index/pool → replica → partition → CDC/warehouse → shard.
- Shard by tenant hash when write scale demands it.
- Expand → dual-write → backfill → verify → contract.
- Watch replica lag, WAL, vacuum and connection saturation.
- Fencing prevents split-brain after failover.
