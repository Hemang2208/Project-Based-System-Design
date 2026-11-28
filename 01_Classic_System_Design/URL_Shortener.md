# URL Shortener — System Design Guide

**Related:** [Rate Limiter](Rate_Limiter.md), [Caching System](../02_Backend_And_Distributed_Systems/Caching_System.md), [Database Scaling](../05_Scaling_And_Tradeoffs/Database_Scaling.md)

## 1. Problem Statement

Design a service that takes a long URL and returns a short alias such as `sho.rt/aX9Kp2`, which redirects the visitor to the original URL. Add custom aliases, expiry, click analytics and deletion.

## 2. Interview Expectations

- Can you turn a vague product into explicit requirements and clarifying questions?
- Can you generate a collision-resistant short key and defend the encoding scheme?
- Do you understand that reads vastly outnumber writes, and what that implies for caching?
- Can you handle alias collisions, hot keys, expiry, abuse and redirect latency?
- Can you scale from 50 users to 5 million without adding components prematurely?

## 3. Requirements and Assumptions

**Functional**

- `POST /urls` → create a short code for a long URL.
- `GET /{code}` → 301/302 redirect to the original URL.
- Optional custom alias, TTL and per-link click count.
- Delete a link; reject invalid or malicious destinations.

**Non-functional**

- Redirect p95 < 100 ms; creation p95 < 200 ms.
- Availability 99.9%+; a redirect must never be slower than a database round trip at MVP scale.
- Codes must be unpredictable enough that users cannot enumerate private links.

**Assumptions and constraints**

- 7 characters from `[A-Za-z0-9]` gives 62^7 ≈ 3.5 × 10^12 codes — ample.
- A code is immutable once issued; analytics are appended, not overwritten.
- We do not support editing the destination in v1 (simplifies caching).

**Clarifying questions**

1. Should redirects be permanent (301, cached by browsers) or temporary (302)? → 302 for analytics and revocation.
2. Does an anonymous user need analytics? → no, only authenticated owners.
3. What is the expected link lifetime and abuse threat model?
4. Do we need custom aliases with collision rejection?

## 4. Capacity Estimation

Worked example at 5,000 daily active users:

| Metric           | Calculation                  | Value                                  |
| ---------------- | ---------------------------- | -------------------------------------- |
| Link creations   | 5,000 × 0.2/day              | 1,000/day ≈ 0.012/s                    |
| Redirects        | 5,000 × 20/day               | 100,000/day ≈ 1.2/s average, ~6/s peak |
| Read:write ratio | 100,000 : 1,000              | 100:1                                  |
| Row size         | URL ~100 B + metadata ~100 B | ~200 B                                 |
| 1-year storage   | 365,000 × 200 B              | ~73 MB + indexes                       |
| Bandwidth        | 6/s × 100 B response         | negligible (< 10 KB/s)                 |

At 5 million users with the same behaviour: ~1,200 redirects/s average, ~6,000/s peak, ~365,000 creations/day, ~73 GB/year of raw link data. **The bottleneck is redirect read throughput, not storage.** That single fact drives caching, not sharding.

## 5. API Design

```
POST /api/v1/urls
Authorization: Bearer <token>          # optional for anonymous
Content-Type: application/json

{ "url": "https://example.com/very/long/path", "customAlias": "launch", "ttlSeconds": 86400 }

201 Created
{ "code": "aX9Kp2", "shortUrl": "https://sho.rt/aX9Kp2", "expiresAt": "2026-11-29T10:00:00Z" }
```

```
GET /aX9Kp2
→ 302 Location: https://example.com/very/long/path

GET /api/v1/urls/aX9Kp2/stats?from=2026-11-01&to=2026-11-28
200 { "code": "aX9Kp2", "clicks": 14231, "series": [{ "day": "2026-11-27", "clicks": 820 }] }

DELETE /api/v1/urls/aX9Kp2
204 No Content
```

Errors: `400` invalid URL, `409` alias taken, `404` unknown/expired code, `429` rate limit.

## 6. Database Design

**[MVP] PostgreSQL**

```sql
CREATE TABLE links (
  code        VARCHAR(16) PRIMARY KEY,
  long_url    TEXT NOT NULL,
  owner_id    UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ,
  deleted_at  TIMESTAMPTZ,
  UNIQUE (owner_id, code)
);
CREATE INDEX idx_links_owner ON links(owner_id) WHERE deleted_at IS NULL;

CREATE TABLE clicks (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code        VARCHAR(16) NOT NULL REFERENCES links(code),
  clicked_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  country     CHAR(2),
  referer     TEXT
);
CREATE INDEX idx_clicks_code_time ON clicks(code, clicked_at DESC);
```

The primary key on `code` gives `O(log n)` lookup; the partial index serves "my links". Analytics writes are append-only, so a batched insert of `INSERT ... VALUES (...),(...)` reduces round trips.

**[Large scale]** Partition `clicks` by month (`PARTITION BY RANGE (clicked_at)`) so old partitions can be dropped cheaply.

## 7. High-Level Architecture

```mermaid
flowchart LR
    U[User Browser] -->|POST /urls| N[Nginx]
    U -->|GET /code| N
    N --> A[FastAPI / Express API]
    A --> V[URL validator + short-code generator]
    A --> PG[(PostgreSQL)]
    A --> R[(Redis cache)]
    A --> Q[(Redis Stream / Kafka)]
    Q --> W[Analytics worker]
    W --> PG
    R -->|cache hit| A
    N --> CDN[CDN for 302 cache where safe]
```

## 8. Detailed Component Design

| Component        | Responsibility                                                                |
| ---------------- | ----------------------------------------------------------------------------- |
| Nginx            | TLS, rate limiting, request routing, static error pages                       |
| API service      | Validate URL, enforce auth, generate code, write DB, invalidate cache         |
| Code generator   | `base62(random_43_bits)`; retry on unique-constraint collision                |
| PostgreSQL       | Authoritative link rows and click events                                      |
| Redis            | Cache `code → long_url` with TTL; short dedupe of creation requests           |
| Analytics worker | Batch click writes; aggregate counters                                        |
| CDN              | Optional: cache 302 responses for public links (trade off analytics accuracy) |

**Code generation:** `crypto.randomBytes(6).toString('base64url').slice(0,7)` in Node, or `secrets.token_urlsafe(6)` in Python. Random is better than auto-increment because sequential codes are enumerable.

## 9. End-to-End Data Flow

**Create:** client → Nginx → API validates scheme/host (block `javascript:`, internal IPs, SSRF targets) → generate code → `INSERT` with unique constraint → on conflict retry up to 3 times → set `Redis SETEX code url ttl` → return 201.

**Redirect:** `GET /code` → Nginx → API checks Redis → on hit, increment an in-memory counter and return 302 → on miss, read PostgreSQL → cache with jittered TTL → enqueue click event → 302 → worker batches clicks into PostgreSQL.

**Expiry:** lazy expiry on read (`expires_at < now()` → 404 + delete cache) plus a scheduled job that deletes expired rows.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                                 | Change                                                                               | New cost / trade-off                                          |
| --------- | ------------------------------------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| 50        | None                                       | Single Node/Express or FastAPI + PostgreSQL + Docker Compose                         | Single point of failure                                       |
| 5,000     | Redirects add DB load                      | Add Redis cache-aside for `code → URL`; 60–300 s jittered TTL                        | Stale reads after delete unless explicitly invalidated        |
| 50,000    | Click writes compete with reads            | Move click tracking to a queue + batching worker                                     | Clicks become eventually consistent                           |
| 500,000   | One API box saturated                      | 2–4 stateless API instances behind Nginx/ALB; Postgres connection pooler (PgBouncer) | More deploys, need shared Redis                               |
| 5,000,000 | DB read replicas exhausted; global latency | Read replicas for analytics, regional Redis/CDN, partition `clicks` by month         | Operational complexity, replica lag, multi-region consistency |

Notice we never shard `links`: 5M users × 0.2 links/day for a year is tens of millions of small rows, well within one well-indexed Postgres instance. Sharding would add routing complexity with no measured benefit.

## 11. Failure Scenarios and Reliability

| Scenario                       | Handling                                                                                |
| ------------------------------ | --------------------------------------------------------------------------------------- |
| Duplicate create request       | Idempotency key from client; `INSERT ... ON CONFLICT DO NOTHING` then read existing row |
| Code collision                 | Retry with a fresh random code; unique index is the final authority                     |
| Cache miss storm on a hot link | Single-flight lock or `SETNX` rebuild; jittered TTL to avoid simultaneous expiry        |
| Redis down                     | Fall through to PostgreSQL; accept higher latency, stay correct                         |
| DB down                        | Serve cached hits, fail writes with 503; never invent a redirect                        |
| Queue backlog                  | Consumer lag alert; batch larger; drop/sample analytics clicks but never lose link data |
| Retry storm from clients       | 429 + `Retry-After`, exponential backoff with jitter                                    |
| Malicious destination          | Allowlist schemes, block private IP ranges, require HTTPS, report abuse endpoint        |

## 12. Security Considerations

- Authenticate owners; authorize by `owner_id` before stats/delete.
- Prevent open-redirect abuse and SSRF by validating host and resolving DNS carefully.
- Rate limit creation per IP/token and globally.
- Do not log full long URLs if they may contain tokens; hash or redact query strings.
- Use HttpOnly/SameSite cookies or short-lived bearer tokens; never store secrets in a short code.

## 13. Monitoring and Observability

- Metrics: create/redirect QPS, p50/p95/p99 latency, cache hit ratio, collision retries, 404 rate, queue lag.
- Logs: structured with `code`, `request_id`, `status`; never log PII from query strings.
- Alerts: cache hit ratio drop, DB connections > 80%, consumer lag growing, 5xx > 1%.
- Traces: one span for cache lookup, one for DB, one for enqueue.

## 14. Architecture Trade-offs

| Decision           | Alternative       | When each wins                                                                              |
| ------------------ | ----------------- | ------------------------------------------------------------------------------------------- |
| Random base62 code | Hash of URL + ID  | Random is unguessable; hash needs a collision strategy and leaks URL relationships          |
| 302 redirect       | 301               | 301 is faster but unrevocable and unmeasurable                                              |
| Redis cache        | No cache, fast DB | Cache wins above ~100 reads/s per key set; tiny internal tools do not need it               |
| Queue analytics    | Sync write        | Sync is simpler and correct immediately; queue wins when writes compete with reads          |
| Postgres only      | MongoDB           | Relational fits unique constraints and analytics; document store wins for flexible metadata |

## 15. Interview Follow-up Questions

1. How do you generate codes without collisions at 100k creations/day?
2. Why 302 rather than 301, and what does that cost you?
3. A celebrity link gets 50k redirects/s. What breaks first and how do you fix it?
4. How do you handle a user deleting a link that is currently cached in 20 Redis/edge caches?
5. How would you migrate codes from 7 to 9 characters without breaking existing links?

## 16. Quick Revision Notes

- Reads ≫ writes (≈100:1) → cache the hot path, queue the write path.
- `base62(random)` + unique index + retry; never sequential IDs.
- `GET /{code}` → Redis → Postgres → 302; enqueue click asynchronously.
- Jittered TTL + single-flight rebuild for hot keys.
- Idempotency on create; analytics can be lossy, link data cannot.
- Scale order: cache → queue/batching → multiple app instances + pooler → replicas/partitioning → multi-region.
- State the bottleneck before naming the technology.
