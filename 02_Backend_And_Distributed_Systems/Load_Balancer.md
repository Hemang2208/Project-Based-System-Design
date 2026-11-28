# Load Balancer — System Design Guide

**Related:** [Single Server to Distributed](../05_Scaling_And_Tradeoffs/Single_Server_To_Distributed.md), [High Availability](../05_Scaling_And_Tradeoffs/High_Availability_And_Fault_Tolerance.md), [Rate Limiter](../01_Classic_System_Design/Rate_Limiter.md)

## 1. Problem Statement

Design the traffic distribution layer for a web application: spread requests across multiple application instances, avoid overloading any single one, remove unhealthy nodes automatically, and keep sessions working where needed.

## 2. Interview Expectations

- L4 vs L7 balancing and what information each can use.
- Algorithms: round robin, least connections, weighted, consistent hashing.
- Health checks, connection draining and failover behaviour.
- Sticky sessions vs shared session state (Redis) — and why the latter usually wins.
- Where TLS termination, rate limiting and CDN fit relative to the balancer.

## 3. Requirements and Assumptions

**Functional**

- Distribute HTTP/HTTPS traffic across N app instances.
- Health-check and evict unhealthy instances; re-add when healthy.
- Support weighted routing for canary deployments.
- Preserve client IP for logging and rate limiting.

**Non-functional**

- Balancer itself must not be a single point of failure.
- Added latency < 1 ms.
- No request loss during a rolling deploy.

**Assumptions**

- App instances are stateless except for sessions stored in Redis.
- One region at MVP; multi-region later.
- Nginx or a managed ALB/NLB is acceptable.

**Clarifying questions**

1. Is traffic HTTP/HTTPS only, or also TCP/WebSocket? → both, WebSocket needs upgrade support.
2. Do we need session affinity? → prefer shared sessions; avoid affinity.
3. Is this on-prem (Nginx/HAProxy) or cloud (ALB)? → decide based on ops capacity.
4. Do we need blue-green or canary routing? → canary yes.

## 4. Capacity Estimation

At 5,000 users ≈ 1,700 RPS peak with 3 app instances: ~570 RPS per instance. A single Nginx can handle tens of thousands of RPS, so the balancer is never the bottleneck at this stage.

At 50,000 users ≈ 17,000 RPS; 10 app instances × 1,700 RPS. Connection pooling matters: if each app holds 20 Postgres connections, 10 instances = 200 connections — near Postgres's comfortable default, so a pooler is needed soon.

At 5,000,000 users ≈ 1.7M RPS. Thousands of app instances; balancer becomes a fleet with anycast/DNS load distribution and multiple AZs. **The bottleneck shifts from request count to connection state and cross-AZ bandwidth.**

## 5. API Design

A load balancer is configured, not called via a product API, but you should know the shape of configuration:

```nginx
upstream api_pool {
  server 10.0.1.10:8000 weight=10 max_fails=3 fail_timeout=15s;
  server 10.0.1.11:8000 weight=10 max_fails=3 fail_timeout=15s;
  server 10.0.1.12:8000 weight=1  max_fails=3 fail_timeout=15s;  # canary
  keepalive 64;
}
server {
  listen 443 ssl;
  location /api/ {
    proxy_pass http://api_pool;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;      # WebSocket
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 60s;
  }
  location /health { access_log off; return 200 "ok"; }
}
```

## 6. Database Design

No database is required for a basic balancer, but configuration and discovery need a source of truth:

```sql
CREATE TABLE service_instances (
  id          UUID PRIMARY KEY,
  service     TEXT NOT NULL,
  host        TEXT NOT NULL,
  port        INTEGER NOT NULL,
  weight      INTEGER NOT NULL DEFAULT 10,
  status      TEXT CHECK (status IN ('healthy','draining','unhealthy')),
  last_check  TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX idx_instances_service ON service_instances(service, status);
```

At small scale, static Nginx config or Docker DNS is enough; service registry tables become useful when instances auto-register.

## 7. High-Level Architecture

```mermaid
flowchart LR
    U[Users] --> DNS[DNS / Anycast]
    DNS --> CDN[CDN static assets]
    DNS --> LB1[Nginx / ALB AZ-A]
    DNS --> LB2[Nginx / ALB AZ-B]
    LB1 --> A1[API instance 1]
    LB1 --> A2[API instance 2]
    LB2 --> A3[API instance 3]
    LB2 --> A4[API instance 4]
    A1 --> R[(Redis sessions/cache)]
    A2 --> R
    A3 --> PG[(PostgreSQL + pooler)]
    A4 --> PG
    LB1 -.->|health checks| A1
```

## 8. Detailed Component Design

| Component           | Responsibility                                                     |
| ------------------- | ------------------------------------------------------------------ |
| DNS                 | Coarse geographic distribution; TTL controls failover speed        |
| CDN                 | Static assets and cacheable GETs; absorbs most bytes               |
| Load balancer       | L7 routing, TLS termination, health checks, retries, rate limiting |
| App instances       | Stateless request handling; scale horizontally                     |
| Redis               | Shared sessions, rate-limit counters, cache                        |
| PostgreSQL + pooler | Durable state with bounded connections                             |

**Algorithms**

| Algorithm          | Use when                                                             |
| ------------------ | -------------------------------------------------------------------- |
| Round robin        | Homogeneous instances and similar request cost                       |
| Least connections  | Requests have variable duration (LLM calls, WebSockets)              |
| Weighted           | Canary or mixed instance sizes                                       |
| Consistent hashing | Cache locality matters; a node change remaps only a fraction of keys |

## 9. End-to-End Data Flow

1. DNS resolves the app hostname to the balancer's IP (or anycast endpoint).
2. TLS terminates at the balancer; it adds `X-Forwarded-For` and a request ID.
3. Balancer picks an instance by algorithm, respecting weights and health.
4. Instance authenticates using the shared session in Redis — no affinity needed.
5. Instance reads/writes Postgres through the pooler.
6. Response returns through the balancer; it records status/latency metrics.
7. Health checks hit `/health/live` every few seconds; a failing instance is drained, then removed.
8. During deploy, new version is added with low weight; weight increases after error-rate checks.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                           | Change                                                                                              | Cost / trade-off                        |
| --------- | ------------------------------------ | --------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 50        | None                                 | One Nginx container + one app instance                                                              | Single point of failure                 |
| 5,000     | App process saturation               | 2–3 app instances behind Nginx round robin; shared Redis sessions                                   | Need stateless app discipline           |
| 50,000    | Uneven request duration              | Least-connections algorithm; Postgres pooler; CDN for static assets                                 | More infra, config complexity           |
| 500,000   | One balancer/AZ is a risk            | Two balancers across AZs, DNS failover, health checks, connection draining                          | Cross-AZ traffic cost, failover testing |
| 5,000,000 | Global latency and regional failures | Multi-region anycast, regional Pods with local data replicas, consistent hashing for cache locality | Data consistency and operational burden |

Do not add multiple balancers at 5,000 users "for HA" unless the deployment actually has two hosts — a second Nginx on the same machine is not high availability.

## 11. Failure Scenarios and Reliability

| Scenario                               | Handling                                                                                  |
| -------------------------------------- | ----------------------------------------------------------------------------------------- |
| App instance crash                     | Health check fails → evict; in-flight requests get 502, client retries idempotent request |
| Balancer crash                         | Second balancer + DNS/VRRP failover                                                       |
| Sticky session lost                    | Shared sessions in Redis make this harmless                                               |
| Slow app (LLM call) blocks connections | Separate long-job pool; WebSocket upgrade path; tuned timeouts                            |
| Health check flapping                  | Require N consecutive failures; graceful drain before removal                             |
| Retry storms                           | Balancer retries only idempotent methods; client backoff with jitter                      |
| Redis down                             | Sessions fail; fall back to signed tokens or degrade gracefully                           |
| Deploy with bad version                | Canary weight 1%, error-rate alert auto-rollback                                          |

## 12. Security Considerations

- Terminate TLS at the balancer and re-encrypt to backend if the network is not trusted.
- Do not trust `X-Forwarded-For` from the internet; overwrite it at the edge.
- Apply rate limits and WAF rules before traffic reaches app instances.
- Restrict backend security groups so only the balancer can reach app ports.
- Strip sensitive headers (`Authorization`) from logs; redact query strings with tokens.

## 13. Monitoring and Observability

- Metrics: RPS, p95/p99 latency, 5xx rate per upstream, active connections, health-check failures, bytes through CDN.
- Alerts: any upstream > 1% errors, all instances unhealthy, balancer CPU > 70%, connection queue saturation.
- Traces: propagate `request_id` from balancer to app to DB.
- Verify failover with regular game days; a health check that was never exercised is not a guarantee.

## 14. Architecture Trade-offs

| Decision          | Alternative     | When each wins                                                             |
| ----------------- | --------------- | -------------------------------------------------------------------------- |
| Nginx             | Managed ALB     | Nginx gives control and low cost; managed LB wins on ops and HA            |
| L7                | L4              | L7 routes by path/header and terminates TLS; L4 is faster but blind        |
| Shared sessions   | Sticky sessions | Shared survives node loss; sticky is simpler for a single-node MVP         |
| Least connections | Round robin     | Least connections for variable-duration work; round robin for uniform REST |
| Multiple AZs      | Single host     | HA costs more; justified when downtime has real cost                       |

## 15. Interview Follow-up Questions

1. Why do round-robin and least-connections behave differently for 10-second LLM calls?
2. How does a health check avoid removing an instance during a brief GC pause?
3. What breaks if the app stores sessions in process memory?
4. How would you route 1% of traffic to a canary and roll back automatically?
5. Where does rate limiting belong — CDN, balancer or app — and why might you do all three?

## 16. Quick Revision Notes

- L4 = fast and blind; L7 = path/header aware, TLS termination, canary routing.
- Stateless app + Redis sessions removes sticky-session dependency.
- Health checks need thresholds and draining, not a single failure.
- Least connections for variable-duration work; consistent hashing for cache locality.
- Scale: one Nginx → N instances → pooler + CDN → multi-AZ → multi-region.
- Balancer is rarely the bottleneck; app connections and DB pool are.
