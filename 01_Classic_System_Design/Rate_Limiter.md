# Rate Limiter — System Design Guide

**Related:** [Load Balancer](../02_Backend_And_Distributed_Systems/Load_Balancer.md), [API design in URL Shortener](URL_Shortener.md), [AI Model Gateway](../04_AI_System_Design/AI_Model_Gateway.md)

## 1. Problem Statement

Design a rate limiter that protects an API from abuse and overload: allow N requests per time window per user, IP, tenant or API key, and return `429` with `Retry-After` when the limit is exceeded.

## 2. Interview Expectations

- Do you know the difference between fixed window, sliding window log, sliding window counter and token bucket?
- Can you implement the algorithm in Redis with atomic Lua scripting and explain why atomicity matters?
- Do you understand distributed limits versus per-instance limits and the consistency trade-off?
- Can you handle clock skew, hot keys, retry storms and fail-open vs fail-closed behaviour?
- Can you design for 50 users and for 5 million without premature complexity?

## 3. Requirements and Assumptions

**Functional**

- Identify a caller by API key/token, user ID or IP.
- Apply different limits per tier (free 60/min, pro 600/min).
- Return `429` + `Retry-After`, optionally `X-RateLimit-Remaining`.
- Support a global limit and a per-tenant limit.

**Non-functional**

- Check must add < 2 ms at p99; it sits in the request hot path.
- Fail-open for internal APIs (availability wins); fail-closed for billing/payment endpoints.
- Config changes should take effect in seconds, not after a redeploy.

**Assumptions**

- A check costs one Redis round trip (< 1 ms same-AZ).
- Identifiers are untrusted strings; hash them before using as keys.
- We do not need perfect accounting; ±1% is acceptable.

**Clarifying questions**

1. Is the limit per process, per node or global across the fleet? → global.
2. Should rejected requests consume quota? → usually no.
3. Do we need burst allowance? → yes, token bucket.
4. What happens if Redis is unavailable? → per endpoint policy.

## 4. Capacity Estimation

At 5,000 users, 20 requests/min each = 100,000 requests/min ≈ 1,667 RPS. Each limit check is ~1 Redis command, so ~1,700 ops/s — trivial for one Redis instance.

At 5,000,000 users with 20 req/min = 100M requests/min ≈ 1.67M RPS. Even with 10% hitting a rate-limited tier, that is ~170k Redis ops/s, requiring a Redis cluster or a local in-process cache with short TTL. **The bottleneck is the check itself being on every request path**, not memory: 5M identifiers × ~100 B ≈ 500 MB, which fits in one Redis node.

For a fixed-window counter of 60/min: store `rl:{id}:{minute}` as an integer with `EXPIRE 120`. Memory per active identifier ~50 B.

## 5. API Design

```
GET /api/v1/resource
Authorization: Bearer <key>

HTTP/1.1 429 Too Many Requests
Retry-After: 37
X-RateLimit-Limit: 60
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1764324000
{ "error": "rate_limit_exceeded", "scope": "user", "retryAfterSeconds": 37 }
```

Admin configuration:

```
PATCH /api/v1/admin/rate-limits/tier/pro
{ "requestsPerMinute": 600, "burst": 100, "windowSeconds": 60 }

200 { "tier": "pro", "requestsPerMinute": 600, "burst": 100, "version": 7 }
```

## 6. Database Design

Limits config belongs in PostgreSQL; counters belong in Redis (ephemeral, high write rate).

```sql
CREATE TABLE rate_limit_policies (
  tier            TEXT PRIMARY KEY,
  requests        INTEGER NOT NULL,
  window_seconds  INTEGER NOT NULL,
  burst           INTEGER DEFAULT 0,
  version         INTEGER NOT NULL DEFAULT 1,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

**Redis keys:** `rl:fixed:{hashedId}:{floor(now/60)}` (string + TTL) or `rl:bucket:{hashedId}` (hash with `tokens`, `lastRefill`).

**Lua pseudocode (token bucket):**

```lua
local b = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(b[1]) or ARGV[1]
local ts = tonumber(b[2]) or now
tokens = math.min(ARGV[1], tokens + (now - ts) * ARGV[1] / ARGV[2])
local ok = tokens >= 1
if ok then tokens = tokens - 1 end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'ts', now)
redis.call('EXPIRE', KEYS[1], ARGV[2] * 2)
return { ok and 1 or 0, math.floor((1 - tokens) * ARGV[2] / ARGV[1]) }
```

Lua runs atomically inside Redis, so two concurrent requests cannot both read `tokens = 1` and both pass — a classic race.

## 7. High-Level Architecture

```mermaid
flowchart LR
    C[Client] --> N[Nginx edge limit]
    N --> GW[API Gateway / FastAPI middleware]
    GW --> R[(Redis rate-limit store)]
    GW --> S[App services]
    AD[Admin API] --> PG[(PostgreSQL policies)]
    PG -->|policy cache| GW
    GW -->|429 + Retry-After| C
```

## 8. Detailed Component Design

| Component          | Responsibility                                                    |
| ------------------ | ----------------------------------------------------------------- |
| Nginx edge         | Cheap IP-based coarse limit; blocks obvious floods before app     |
| Gateway middleware | Authenticates, resolves tier, runs Redis Lua check, sets headers  |
| Redis              | Atomic counters/token buckets with TTL; hashes identifier keys    |
| PostgreSQL         | Source of truth for policies and tier assignments                 |
| Admin API          | Updates policies, bumps version, invalidates gateway policy cache |

**Algorithm comparison**

| Algorithm       | Memory           | Burst     | Boundary artefact                 |
| --------------- | ---------------- | --------- | --------------------------------- |
| Fixed window    | 1 counter/key    | Poor      | 2× allowed at window edge         |
| Sliding log     | N timestamps/key | Exact     | Expensive memory                  |
| Sliding counter | 2 counters       | Good      | Approximate, cheap — good default |
| Token bucket    | 2 fields         | Excellent | Standard for APIs                 |

## 9. End-to-End Data Flow

1. Request arrives; Nginx applies a coarse per-IP limit.
2. Gateway authenticates and derives `id` and `tier`.
3. Middleware loads policy from an in-process cache keyed by tier (60 s TTL).
4. Lua script atomically decrements/refills the bucket and returns `allowed` + retry seconds.
5. Allowed → continue to service with `X-RateLimit-*` headers.
6. Denied → `429` with `Retry-After`; no quota consumed for denied requests in token bucket.
7. A policy update bumps `version`; gateway cache refreshes within its TTL.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                           | Change                                                                    | Cost / trade-off                        |
| --------- | ------------------------------------ | ------------------------------------------------------------------------- | --------------------------------------- |
| 50        | None                                 | In-process token bucket dict + mutex/async lock                           | Resets on restart, per-process only     |
| 5,000     | Multiple processes disagree          | Single Redis + Lua atomic script                                          | One extra network hop per request       |
| 50,000    | Redis CPU on every request           | Edge coarse limit in Nginx; policy cached in gateway                      | Two layers of limits, more config       |
| 500,000   | Redis single node approaching limits | Redis cluster by hash of identifier; local token bucket with small refill | Slight over-admission, harder debugging |
| 5,000,000 | Global consistency too expensive     | Regional buckets + local pre-approval, reconcile asynchronously           | Limits become approximate; accept ±1–2% |

At no point do we store rate-limit data in PostgreSQL on the hot path — its write volume and latency make it the wrong tool.

## 11. Failure Scenarios and Reliability

| Scenario                                | Handling                                                                          |
| --------------------------------------- | --------------------------------------------------------------------------------- |
| Redis timeout                           | Fail-open for read APIs, fail-closed for payment; track `limiter_degraded` metric |
| Concurrent requests                     | Lua/atomic script prevents double-spend of tokens                                 |
| Clock skew between nodes                | Use Redis `TIME` inside Lua rather than app clocks                                |
| Retry storms                            | `Retry-After` + jittered client backoff; add a secondary 429 budget               |
| Hot key (one big tenant)                | Hash with a random shard suffix and sum counters, or local pre-approval           |
| Policy cache stale                      | Version number + short TTL; explicit invalidation on admin change                 |
| Identifier spoofing via X-Forwarded-For | Only trust headers from known proxy; otherwise use socket IP                      |
| Memory growth                           | TTL every key; cap identifier length; hash long IDs                               |

## 12. Security Considerations

- Never trust client-supplied tier; derive from verified token/API key.
- Hash identifiers (HMAC with a server secret) before using them as Redis keys to avoid leaking user IDs in key listings.
- Protect the admin API with RBAC and audit every policy change.
- Log denials with reason but avoid dumping full tokens or headers.
- Rate limit the admin and auth endpoints more strictly than ordinary reads.

## 13. Monitoring and Observability

- Metrics: check latency p99, allow/deny ratio per tier, Redis errors, policy cache hit ratio, top limited identifiers.
- Alerts: `limiter_degraded` > 0, Redis latency > 5 ms, deny ratio spike (could be an attack or a bad deploy).
- Dashboards: limit per tier vs actual traffic; detect limits set too low before users complain.
- Audit: policy changes with actor, old/new values and version.

## 14. Architecture Trade-offs

| Decision             | Alternative              | When each wins                                                              |
| -------------------- | ------------------------ | --------------------------------------------------------------------------- |
| Token bucket         | Fixed window             | Token bucket handles bursts; fixed window is 2 lines of code for tiny tools |
| Redis Lua            | App-side compare-and-set | Lua is atomic and one round trip; app logic risks races                     |
| Fail-open            | Fail-closed              | Availability vs protection; choose per endpoint                             |
| Edge + app limits    | App only                 | Edge stops floods cheaply; app needed for authenticated tiers               |
| Approximate regional | Strict global            | Strict needs a round trip; regional wins at global scale where ±2% is fine  |

## 15. Interview Follow-up Questions

1. Why is a fixed window vulnerable at the boundary, and how does sliding counter fix it?
2. Why must the read-and-decrement be one Lua script rather than two Redis commands?
3. If Redis is down for 30 seconds, what does your API do and why?
4. How do you rate limit a single tenant doing 10× everyone else's traffic?
5. How would you implement a daily quota alongside a per-minute limit?

## 16. Quick Revision Notes

- Token bucket = capacity B, refill rate R; allows bursts and smooth long-term rate.
- Redis Lua makes check + decrement atomic; use Redis `TIME` to avoid clock skew.
- Key = HMAC(identifier) + algorithm/version; always set TTL.
- Return 429 + `Retry-After`; denied requests should not consume more quota.
- Fail-open read APIs, fail-closed money APIs.
- Scale: in-process → Redis → edge + Redis → sharded/approximate regional.
- Bottleneck is the hot path: one extra millisecond × 1.6M RPS matters.
