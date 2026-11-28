# Caching Strategies — System Design Guide

**Related:** [Caching System](../02_Backend_And_Distributed_Systems/Caching_System.md), [Database Scaling](Database_Scaling.md), [Rate Limiter](../01_Classic_System_Design/Rate_Limiter.md)

## 1. Problem Statement

Design a caching layer that reduces database load and latency without serving stale, cross-tenant or incorrect data.

## 2. Interview Expectations

- Cache-aside vs read-through vs write-through vs write-behind.
- TTLs with jitter, invalidation, versioned keys and stampede prevention.
- Where to cache: browser/CDN/API/Redis/local memory.
- Cache consistency after writes and during partial failures.
- Metrics that prove the cache is helping: hit rate, stale rate, DB load.

## 3. Requirements and Assumptions

**Functional**

- Cache user profiles, product docs and computed counts.
- Invalidate or update on writes.
- Support per-tenant namespaces and manual purge.
- Tolerate Redis restart without data loss beyond cache.

**Non-functional**

- p95 cached read < 10 ms; DB p95 < 100 ms.
- Hit rate > 80% for hot read endpoints.
- No cross-tenant keys or stale authorization decisions.

**Assumptions**

- Redis is the shared cache; small in-process L1 cache optional.
- DB is source of truth.
- Writes are much rarer than reads.

**Clarifying questions**

1. Is stale data acceptable? → up to 30 s for profiles, none for permissions.
2. Are updates frequent? → occasional.
3. Is the data large? → small JSON objects and counters.
4. Do we need regional caches? → not initially.

## 4. Capacity Estimation

At 50 users: ~1,000 objects × 1 KB = 1 MB; even local memory is enough.

At 5,000 users: 50,000 objects ≈ 50 MB; Redis single node fine. 500 reads/s with 80% hit → 100 DB reads/s saved.

At 500,000 users: 5M objects ≈ 5 GB; **the bottleneck becomes invalidation fan-out and hot-key contention.**

At 5,000,000 users: 50M objects ≈ 50 GB; need Redis Cluster and multi-layer caching. Hot key (trending item) may get 50k reads/s; use local L1 + request coalescing.

## 5. API Design

```
GET /api/v1/users/u_1 → 200 { "id":"u_1","name":"Ada","version":12 }
Cache key: user:org7:u_1:v12  TTL 300s + jitter

PATCH /api/v1/users/u_1 { "name":"Grace" }
→ 204; delete user:org7:u_1:* versioned keys, publish invalidation event

POST /api/v1/admin/cache/purge
{ "tenantId":"org7","prefix":"user:org7:u_1:" } → 202 { "purged":3 }

GET /api/v1/admin/cache/stats → { "hitRate":0.87,"memoryMb":5100,"evictions":12 }
```

## 6. Database Design

```sql
CREATE TABLE users (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE cache_invalidations (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id UUID NOT NULL,
  key_prefix TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX idx_invalidations_created ON cache_invalidations(created_at);
```

Redis keys:

```
user:{tenantId}:{userId}:v{version}   → JSON, TTL 300s + jitter
counts:{tenantId}:{metric}:{bucket}   → number, TTL 60s
lock:{tenantId}:refresh:{keyHash}     → SET NX PX 5000
```

Version in the key means no explicit delete is required after a write; old keys expire naturally.

## 7. High-Level Architecture

```mermaid
flowchart LR
    C[Client] --> CDN[CDN / browser cache]
    CDN --> API[API service]
    API --> L1[(In-process L1)]
    L1 --> R[(Redis L2)]
    R --> PG[(PostgreSQL)]
    API --> INV[Invalidation event / stream]
    INV --> R
    API --> LOCK[(Redis refresh lock)]
```

## 8. Detailed Component Design

| Component              | Responsibility                                  |
| ---------------------- | ----------------------------------------------- |
| CDN/browser            | Static assets and public responses; longest TTL |
| L1 local cache         | Tiny, short TTL (5–30 s) for hottest keys       |
| L2 Redis               | Shared cache with tenant-prefixed keys          |
| Cache-aside app        | Read path: L1 → Redis → DB → fill               |
| Invalidation publisher | On write, bump version/publish purge event      |
| Refresh lock           | Only one request recomputes a cold/hot key      |
| Stats collector        | Hit rate, eviction, stale and load metrics      |

**Policy choice:**

- Cache-aside: default for read-heavy data; app controls fill.
- Read-through: cache library owns DB load; cleaner app, less control.
- Write-through: write DB+cache together; strong freshness, higher write latency.
- Write-behind: write cache then async DB; fast but risks loss — avoid for critical data.

## 9. End-to-End Data Flow

1. Request for user profile; API checks L1 by tenant-prefixed key.
2. L1 miss → Redis GET; hit → fill L1 with 10 s TTL and return.
3. Redis miss → acquire short refresh lock (`SET NX PX`); if lock lost, wait briefly or serve stale.
4. DB read → set Redis with versioned key, TTL 300 s + random jitter.
5. PATCH updates DB and increments `version`; publish invalidation event.
6. Consumers delete/purge matching prefixes; L1 expires quickly so no long staleness.
7. Hot counters use stale-while-revalidate: return last value, refresh in background.
8. Redis restart → cache cold; DB protected by locks and rate limits during warm-up.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                      | Change                                                      | Cost / trade-off                |
| --------- | ------------------------------- | ----------------------------------------------------------- | ------------------------------- |
| 50        | None                            | No cache; query DB                                          | Simple, higher latency          |
| 5,000     | Repeated reads                  | Redis cache-aside + TTL jitter                              | Staleness window                |
| 50,000    | Hot keys and invalidation churn | Versioned keys, pub/sub purge, refresh locks                | More moving parts               |
| 500,000   | DB load during spikes           | L1 + L2, stale-while-revalidate, request coalescing         | L1 stale for seconds            |
| 5,000,000 | Memory and cross-region latency | Redis Cluster sharding, regional caches, async invalidation | Eventual consistency complexity |

Adding L1 at 50 users only creates stale-data bugs; add it when Redis latency/hot keys are measured.

## 11. Failure Scenarios and Reliability

| Scenario                         | Handling                                                              |
| -------------------------------- | --------------------------------------------------------------------- |
| Cache stampede                   | Refresh lock + TTL jitter + request coalescing                        |
| Redis down                       | DB reads with circuit breaker and strict rate limit                   |
| Stale after write                | Versioned keys and invalidation events; short L1 TTL                  |
| Cross-tenant key                 | Mandatory namespace helper; tests with two tenants                    |
| Purge lost                       | TTL bounds staleness; periodic reconciler reads `cache_invalidations` |
| Hot key overload                 | Local L1 and replicas; never single global mutex for all keys         |
| Memory eviction                  | `maxmemory-policy allkeys-lru`; alert on eviction rate                |
| Cache filled with sensitive data | Encrypt/TTL/redaction; avoid caching auth decisions                   |

## 12. Security Considerations

- Tenant ID is part of every key and cache key builder is centralised.
- Do not cache permission decisions for long; include version/rôle in key.
- Encrypt Redis traffic and restrict network access.
- Avoid logging full cached payloads containing PII.
- Purge endpoints require admin authorization and audit.

## 13. Monitoring and Observability

- Metrics: hit rate by endpoint, L1/L2 latency, evictions, memory usage, lock wait time, stale-serve count, invalidation lag, DB reads avoided.
- Alerts: hit rate drop > 10 points, invalidation lag > 30 s, eviction spike, Redis memory > 80%.
- Traces: `requestId` → cache layer hit/miss → DB fallback.
- Canary new TTLs on one endpoint before broad rollout.

## 14. Architecture Trade-offs

| Decision               | Alternative      | When each wins                                                               |
| ---------------------- | ---------------- | ---------------------------------------------------------------------------- |
| Cache-aside            | Write-through    | Cache-aside is resilient and simple; write-through fresher but slower writes |
| Versioned keys         | Explicit deletes | Versioned avoids races; deletes save memory if done correctly                |
| TTL + jitter           | Fixed TTL        | Jitter prevents synchronised expiry; fixed TTL is predictable                |
| L1 + L2                | Redis only       | L1 kills hot-key latency; Redis only is consistent across nodes              |
| Stale-while-revalidate | Fail closed      | Better availability/latency; risks showing old data                          |
| Redis Cluster          | Single Redis     | Cluster scales memory; single node is simpler                                |

## 15. Interview Follow-up Questions

1. What is a cache stampede and how do TTL jitter and locks help?
2. Why should tenant ID be in every cache key?
3. When would you choose write-through over cache-aside?
4. How do you keep L1 caches from serving long-stale data?
5. What happens to the database when Redis restarts?

## 16. Quick Revision Notes

- Default: cache-aside with Redis, tenant-prefixed versioned keys.
- TTL + jitter prevents stampedes; locks coalesce refreshes.
- Write → DB → bump version/publish invalidation; old keys expire.
- L1 for hot keys only; short TTL to bound staleness.
- Monitor hit rate, stale rate, evictions, invalidation lag and DB load.
- Never cache authorization decisions without versioning.
