# Job Queue — System Design Guide

**Related:** [Webhook Service](Webhook_Service.md), [Notification System](../01_Classic_System_Design/Notification_System.md), [Single Server to Distributed](../05_Scaling_And_Tradeoffs/Single_Server_To_Distributed.md)

## 1. Problem Statement

Design an asynchronous job-processing system: accept work quickly, return `202 Accepted`, process it reliably with retries, handle backpressure, and expose status without losing jobs.

## 2. Interview Expectations

- Why queues decouple latency from slow work (LLM calls, emails, image processing).
- At-least-once vs at-most-once vs exactly-once semantics and idempotent consumers.
- Redis Streams / RabbitMQ / Kafka trade-offs.
- ACKs, visibility timeouts, dead-letter queues and retry backoff.
- Backpressure and worker scaling based on queue depth, not user count alone.

## 3. Requirements and Assumptions

**Functional**

- Enqueue a job with type, payload, priority and idempotency key.
- Workers process jobs, report status, retry failures.
- Query job status; cancel where possible; dead-letter after N attempts.
- Schedule delayed jobs.

**Non-functional**

- Enqueue p95 < 20 ms regardless of job duration.
- No silent job loss; at-least-once delivery acceptable with idempotent handlers.
- 99.9% of jobs complete within SLA per priority.

**Assumptions**

- Average job 2 s; some LLM jobs 15 s.
- Jobs may be duplicated; side effects must be idempotent.
- Workers are stateless and can be restarted.

**Clarifying questions**

1. Is ordering required? → per entity, not global.
2. Can duplicate processing cause harm (e.g. sending email)? → yes, so idempotency mandatory.
3. What is acceptable delay? → critical < 30 s, bulk < 10 min.
4. Do we need job results stored? → only status + small result reference.

## 4. Capacity Estimation

At 5,000 users: 5,000 jobs/day ≈ 0.06/s — a cron-like in-process queue would suffice, though it loses jobs on restart.

At 50,000 users: 50,000 jobs/day ≈ 0.6/s average, 5/s peak. One worker with concurrency 10 handles 15 s jobs: throughput ≈ 10/15 = 0.67 jobs/s per worker — **note that a 15-second job means one worker handles under one job per second**.

At 500,000 users: 500 jobs/day? No — 500,000 jobs/day ≈ 6/s average, 60/s peak → need ~15–20 workers at concurrency 10 for 15 s jobs.

At 5,000,000 users: 5M jobs/day ≈ 58/s average, 600/s peak → ~100 workers; queue depth fluctuations need autoscaling and partitions. Storage of job metadata: 5M × 500 B ≈ 2.5 GB/day; keep short retention.

## 5. API Design

```
POST /api/v1/jobs
Idempotency-Key: review-pr-8821-commit-abc
{
  "type": "code_review",
  "payload": { "repoId": 12, "prNumber": 882, "commitSha": "abc" },
  "priority": "high",
  "runAt": "2026-11-28T12:00:00Z",
  "maxAttempts": 4
}
202 { "jobId": "j_77", "status": "queued", "estimatedStart": "2026-11-28T10:00:05Z" }

GET /api/v1/jobs/j_77
200 { "status": "running", "attempt": 2, "startedAt": "...", "resultRef": null }

POST /api/v1/jobs/j_77/cancel → 202 { "status": "cancel_requested" }
```

## 6. Database Design

```sql
CREATE TABLE jobs (
  id           UUID PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  type         TEXT NOT NULL,
  payload      JSONB NOT NULL,
  status       TEXT CHECK (status IN ('queued','running','succeeded','failed','dead','cancelled')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 4,
  run_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_by    TEXT,
  locked_until TIMESTAMPTZ,
  last_error   TEXT,
  result_ref   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_jobs_ready ON jobs(run_at, priority) WHERE status='queued';
CREATE INDEX idx_jobs_locks ON jobs(locked_until) WHERE status='running';
```

For Redis Streams: `XADD jobs:*` with consumer groups; the DB row remains the queryable status record.

## 7. High-Level Architecture

```mermaid
flowchart LR
    API[API service] -->|XADD| Q[(Redis Streams)]
    API --> PG[(PostgreSQL job status)]
    Q --> W1[Worker: critical]
    Q --> W2[Worker: bulk]
    W1 --> EXT[External services / LLM]
    W2 --> EXT
    W1 --> PG
    W2 --> PG
    W1 -->|XACK| Q
    SCH[Scheduler] -->|delayed jobs| Q
    DLQ[(Dead-letter stream)] <-- W2
    MON[Metrics + alerts] <-- Q
```

## 8. Detailed Component Design

| Component         | Responsibility                                               |
| ----------------- | ------------------------------------------------------------ |
| Producer          | Validate, dedupe by idempotency key, persist status, enqueue |
| Broker            | Durable buffer, consumer groups, delivery tracking           |
| Worker            | Claim, execute, ACK, record result; idempotent by design     |
| Scheduler         | Move due delayed jobs from a sorted set into the stream      |
| Dead-letter queue | Isolate poison jobs for inspection/replay                    |
| Status API        | Query job state from Postgres                                |

**Claim pattern (Postgres-only MVP):** `UPDATE jobs SET status='running', locked_by=$1, locked_until=now()+interval '60 seconds' WHERE id = (SELECT id FROM jobs WHERE status='queued' AND run_at<=now() ORDER BY run_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *;`

`FOR UPDATE SKIP LOCKED` lets multiple workers claim different rows without blocking each other.

## 9. End-to-End Data Flow

1. Client posts job with idempotency key; API inserts job row.
2. On unique conflict, return the existing job — no duplicate enqueue.
3. API `XADD`s the job to the priority stream; returns 202 immediately.
4. Worker reads via `XREADGROUP`, marks the DB row running with a lock.
5. Worker performs the side effect using the job ID as an idempotency key downstream.
6. Success → update DB `succeeded`, `XACK` the message.
7. Failure → increment attempts, `XADD` to retry stream with backoff (30 s, 5 m, 30 m) or dead-letter.
8. Worker crash → pending entries reclaimed after visibility timeout; lock expires in DB.
9. Scheduler polls the delayed sorted set and moves due jobs into the ready stream.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                                  | Change                                                                   | Cost / trade-off                               |
| --------- | ------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------- |
| 50        | None                                        | In-process async function + DB status                                    | Jobs lost on restart; acceptable for MVP       |
| 5,000     | Restart loses jobs                          | Redis list/Stream + one worker; idempotent handlers                      | At-least-once duplicates                       |
| 50,000    | Slow LLM jobs starve quick jobs             | Priority lanes; worker concurrency tuned per lane                        | More queues, more monitoring                   |
| 500,000   | Redis single broker limits; backlog         | RabbitMQ or partitioned Redis Streams; autoscale workers on lag          | Ops complexity, ordering only per partition    |
| 5,000,000 | Global throughput and cross-region delivery | Kafka partitions by entity ID, regional consumers, tiered result storage | Highest ops cost; only justified at this scale |

Kafka is not introduced at 50k users. Redis Streams with consumer groups already provide ACKs and replays; the extra cost of Kafka must be earned by measured throughput or many independent consumers.

## 11. Failure Scenarios and Reliability

| Scenario                            | Handling                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------- |
| Duplicate job                       | Unique idempotency key; downstream calls also use it as key                |
| Worker crash mid-job                | Visibility timeout reclaim; DB lock expiry; handler must be idempotent     |
| Poison job loops forever            | maxAttempts → dead-letter + alert                                          |
| Backlog grows                       | Autoscale workers; shed bulk priority; notify users of delay               |
| Broker down                         | API fails enqueue with 503; never mark job queued if not actually enqueued |
| DB down                             | Do not enqueue jobs you cannot track; pause producers                      |
| Retry storm to failing external API | Exponential backoff + jitter; circuit breaker                              |
| Out-of-order jobs for one entity    | Partition by entity ID; per-entity lock/version check                      |
| Job result too large                | Store reference in object storage, not in the queue message                |

## 12. Security Considerations

- Validate job type against an allowlist; never evaluate arbitrary payload code.
- Sanitize payloads before handing them to external services; treat them as untrusted.
- Isolate worker credentials with least privilege; use delegated identity for tool calls.
- Redact secrets from job payloads and error messages; logs often capture payloads.
- Audit who enqueued sensitive jobs and what actions the worker performed.

## 13. Monitoring and Observability

- Metrics: enqueue rate, queue depth per lane, oldest pending age, throughput, success rate, retry count, dead-letter count, worker CPU.
- Alerts: oldest pending > SLA, dead-letter growth, success rate < 95%, worker crash loop.
- Traces: propagate `jobId` and `requestId` into the worker and external calls.
- Capacity planning: throughput = concurrency × (1 / avg job duration); recalculate when model latency changes.

## 14. Architecture Trade-offs

| Decision        | Alternative             | When each wins                                                                    |
| --------------- | ----------------------- | --------------------------------------------------------------------------------- |
| Queue           | Synchronous processing  | Queue wins for slow/unreliable work; sync is simpler and gives immediate errors   |
| Redis Streams   | RabbitMQ/Kafka          | Streams for moderate volume; RabbitMQ for routing; Kafka for replay at huge scale |
| At-least-once   | Exactly-once            | Exactly-once is expensive and rarely needed if handlers are idempotent            |
| Retry           | Dead-letter immediately | Retry for transient errors; dead-letter for deterministic bad input               |
| DB status table | Broker-only status      | DB gives queryable history; broker-only is simpler but hard to inspect            |

## 15. Interview Follow-up Questions

1. Why is at-least-once plus idempotency usually better than chasing exactly-once?
2. How do `XREADGROUP`, pending entries and `XACK` work together?
3. A 15-second LLM job and a 100 ms email job share a queue — what goes wrong?
4. How do you recover a job whose worker crashed after the side effect but before ACK?
5. When would `FOR UPDATE SKIP LOCKED` be enough and a broker unnecessary?

## 16. Quick Revision Notes

- Return 202 fast; slow/fragile work belongs in a queue.
- At-least-once delivery ⇒ every handler must be idempotent.
- Consumer groups + ACK + visibility timeout + dead-letter + backoff.
- Scale workers on queue lag and job duration, not user count.
- Separate priority lanes so bulk cannot starve critical work.
- Bottleneck is throughput = concurrency ÷ job duration.
