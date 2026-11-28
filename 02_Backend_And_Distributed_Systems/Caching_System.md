# Caching System — System Design Guide

**Related:** [Caching Strategies](../05_Scaling_And_Tradeoffs/Caching_Strategies.md), [Database Scaling](../05_Scaling_And_Tradeoffs/Database_Scaling.md), [URL Shortener](../01_Classic_System_Design/URL_Shortener.md)

## 1. Problem Statement

Design a caching layer for a read-heavy API: reduce database load and latency, keep data reasonably fresh, and handle stampedes, hot keys, invalidation and cache failures safely.

## 2. Interview Expectations

- Cache-aside vs read-through vs write-through vs write-behind.
- TTL strategy, jitter, invalidation on writes and stale-while-revalidate.
- Stampede/hot-key handling with single-flight locks or probabilistic early expiration.
- Eviction policies (LRU/LFU) and memory sizing.
- Knowing when _not_ to cache (high write volume, strong consistency requirements).

## 3. Requirements and Assumptions

**Functional**

- Cache read results for hot endpoints; invalidate on related writes.
- Support per-key TTL and versioned keys.
- Expose hit ratio and eviction metrics.

**Non-functional**

- Cache lookup < 1 ms; DB avoided on hit.
- Never serve cross-tenant data.
- Correctness must not depend on cache availability.

**Assumptions**

- Read:write ratio ≥ 10:1 for cached resources.
- Redis is the cache; PostgreSQL is authoritative.
- Accept staleness of a few seconds for most resources.

**Clarifying questions**

1. What staleness is acceptable? → seconds for lists, near-zero for balances.
2. Are keys tenant-scoped? → always.
3. Is the workload read-heavy? → yes; otherwise skip caching.
4. What happens when Redis is down? → fall through to DB.

## 4. Capacity Estimation

At 5,000 users with 20 feed reads/day = 100,000 reads/day ≈ 1.2 RPS average, 10 RPS peak. Without cache, 10 DB QPS is trivial — **caching is not yet justified**; note that explicitly.

At 50,000 users: 100 RPS average, 1,000 peak → DB starts to feel it; cache the top 10% of keys.

At 500,000 users: 1,000 RPS average, 10,000 peak; 90% hit ratio means 1,000 DB QPS instead of 10,000.

At 5,000,000 users: 10,000 average, 100,000 peak; a 95% hit ratio still leaves 5,000 DB QPS. Memory: 1M hot keys × ~1 KB = 1 GB; plus 20% headroom → ~1.2 GB Redis. **The bottleneck becomes cache hit ratio and hot keys, not raw memory.**

## 5. API Design

Caching is internal, but you should expose control endpoints:

```
GET /api/v1/projects/:id
X-Cache: HIT | MISS | STALE
Age: 12

POST /api/v1/admin/cache/invalidate
{ "pattern": "tenant:42:project:*", "reason": "deployment" }
202 { "invalidatedKeys": 132 }

GET /api/v1/admin/cache/stats
{ "hitRatio": 0.94, "evictionsPerMinute": 12, "memoryUsedMb": 810 }
```

## 6. Database Design

Redis key convention: `{service}:{tenantId}:{resource}:{id}:v{version}` — for example `kiyo:org7:project:42:v3`.

```sql
-- Source of truth with a version column for cache validation
ALTER TABLE projects ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

CREATE OR REPLACE FUNCTION bump_version() RETURNS trigger AS $$
BEGIN NEW.version := OLD.version + 1; RETURN NEW; END; $$ LANGUAGE plpgsql;
CREATE TRIGGER projects_version BEFORE UPDATE ON projects
FOR EACH ROW EXECUTE FUNCTION bump_version();
```

No “cache table” is needed in Postgres; the version column plus event invalidation is enough.

**Invalidation via outbox/events:** after commit, publish `project.updated {id, tenantId, version}` to Redis Stream; cache consumers delete or refresh affected keys.

## 7. High-Level Architecture

```mermaid
flowchart LR
    C[Client] --> CDN[CDN browser cache]
    CDN --> API[API service]
    API --> L1[In-process L1 cache]
    L1 -->|miss| R[(Redis L2 cache)]
    R -->|miss| PG[(PostgreSQL)]
    API -->|write| PG
    PG -->|domain event| Q[(Redis Streams)]
    Q --> IV[Cache invalidator]
    IV --> R
```

## 8. Detailed Component Design

| Component     | Responsibility                                                           |
| ------------- | ------------------------------------------------------------------------ |
| Browser/CDN   | Cache static and public GETs; zero app involvement                       |
| L1 in-process | Tiny, short TTL (seconds) for extremely hot immutable data; per-instance |
| Redis L2      | Shared cache with TTL, versioned keys, pub/sub invalidation              |
| PostgreSQL    | Authoritative data; version column                                       |
| Invalidator   | Consumes events and deletes/refresh affected keys                        |

**Cache-aside pseudocode:**

```
value = redis.get(key)
if value: return value
row = db.query(sql)
redis.setex(key, ttlWithJitter(), row)
return row
```

**Single-flight:** `SET lock:{key} 1 NX EX 5`; only the winner queries DB and populates; losers sleep 20–50 ms and retry the cache. Alternative: probabilistic early expiration — serve stale while one background refresh runs.

## 9. End-to-End Data Flow

1. Request authenticated; tenant context resolved.
2. Build tenant-scoped key including resource version.
3. L1 hit → return. L1 miss → Redis GET.
4. Redis hit → optionally populate L1 with 5 s TTL → return with `X-Cache: HIT`.
5. Redis miss → acquire single-flight lock → query Postgres → `SETEX` with jittered TTL → return.
6. Write path: update Postgres in a transaction, bump version, commit, publish event.
7. Invalidator deletes `tenant:{id}:resource:{id}:*` or writes a new versioned key.
8. A stale read may survive one TTL window; use version comparison to reject old values.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                            | Change                                                       | Cost / trade-off                               |
| --------- | ------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------- |
| 50        | None                                  | No cache; DB is fast enough                                  | Acceptable — say this explicitly               |
| 5,000     | Occasional slow list queries          | Add Redis cache-aside for top endpoints, 60 s TTL            | Invalidation needed                            |
| 50,000    | Hot keys cause stampede               | Single-flight lock + jittered TTL; L1 for immutable config   | Slightly stale reads                           |
| 500,000   | Invalidation storms and memory growth | Event-based invalidation, versioned keys, LRU with maxmemory | More infra, cache-miss spikes on deploy        |
| 5,000,000 | Cross-region latency                  | Regional Redis replicas, CDN for public reads, local L1      | Eventual consistency, cache warm-up complexity |

We do not add a cache at 50 users just because caching is a popular interview topic; there is no bottleneck to solve.

## 11. Failure Scenarios and Reliability

| Scenario                              | Handling                                                                           |
| ------------------------------------- | ---------------------------------------------------------------------------------- |
| Cache miss storm after restart        | Single-flight + warm-up job for top keys; jittered TTL                             |
| Hot key at 10k RPS                    | L1 cache + request coalescing; do not shard a single key                           |
| Stale data after write                | Versioned keys + event invalidation; short TTL as backstop                         |
| Redis down                            | Fall through to DB; enable circuit breaker to avoid hammering a dead cache         |
| Cross-tenant leak                     | Tenant ID mandatory in key; tests that run two tenants with identical resource IDs |
| Cache penetration (non-existent keys) | Negative caching with short TTL or a Bloom filter                                  |
| Cache avalanche                       | Jitter TTLs; stagger scheduled refreshes                                           |
| Memory full                           | `maxmemory-policy allkeys-lru`; eviction metrics; key-size limits                  |
| Serialization error                   | Fail open to DB and alert; never return corrupt data                               |

## 12. Security Considerations

- Never cache secrets, tokens or raw PII without encryption and short TTL.
- Include tenant/user scope in every key; a shared key is a data leak.
- Restrict Redis to a private network with AUTH/TLS.
- Avoid logging full keys if they embed user identifiers.
- Validate deserialized data; treat cache contents as untrusted input.

## 13. Monitoring and Observability

- Metrics: hit ratio by endpoint, miss latency, eviction rate, memory usage, lock contention, invalidation lag.
- Alerts: hit ratio drop > 10 percentage points, evictions > 100/s, invalidator lag growing.
- Traces: tag cache spans with `hit/miss/stale` so you can debug latency spikes.
- Review key cardinality weekly; unbounded keys are the most common cache bug.

## 14. Architecture Trade-offs

| Decision      | Alternative               | When each wins                                                                     |
| ------------- | ------------------------- | ---------------------------------------------------------------------------------- |
| Cache-aside   | Read-through              | Cache-aside is simple and resilient; read-through centralises logic in a proxy     |
| Short TTL     | Event invalidation        | TTL is simple but stale; events are fresh but need reliability                     |
| Redis         | In-process only           | Redis is shared and consistent across instances; in-process is faster but per-node |
| Single-flight | Accept duplicate DB reads | Lock adds complexity; fine when DB QPS is low                                      |
| No cache      | Cache everything          | No cache is correct when writes dominate or data must be exact                     |

## 15. Interview Follow-up Questions

1. When would you _not_ add a cache, even at 50,000 users?
2. Explain stampede vs penetration vs avalanche and one fix for each.
3. How do you invalidate cache after a DB write without a distributed transaction?
4. What does a Bloom filter buy you, and what are its false-positive/deletion limits?
5. Why add jitter to TTLs?

## 16. Quick Revision Notes

- Cache only after measuring a read bottleneck; reads must dominate writes.
- Cache-aside + versioned tenant-scoped keys + jittered TTL.
- Single-flight lock for stampede; negative cache/Bloom for penetration; jitter for avalanche.
- Correctness comes from Postgres; cache is an optimisation that may disappear.
- Event invalidation beats polling, but keep short TTL as a safety net.
- Scale: no cache → Redis → single-flight/L1 → regional replicas + CDN.
