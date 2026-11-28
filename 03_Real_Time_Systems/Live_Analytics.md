# Live Analytics — System Design Guide

**Related:** [Notification Service](Notification_Service.md), [Job Queue](../02_Backend_And_Distributed_Systems/Job_Queue.md), [Database Scaling](../05_Scaling_And_Tradeoffs/Database_Scaling.md)

## 1. Problem Statement

Design a live analytics dashboard: ingest user/product events, aggregate counts and metrics in near real time, and push updates to connected dashboards with seconds of delay.

## 2. Interview Expectations

- Event ingestion API and why you should not write per-event rows to the transactional DB at high QPS.
- Streaming vs batch aggregation; exactly-once vs at-least-once counting.
- Time windows, late events and idempotent event IDs.
- SSE/WebSocket delivery to dashboards and backpressure on slow clients.
- Clear separation between an MVP Postgres cron job and a production stream pipeline.

## 3. Requirements and Assumptions

**Functional**

- Track events: `page_view`, `task_completed`, `agent_run_finished`.
- Dashboard shows live counts, last-5-minute rate and trend lines.
- Filters by tenant, event type and time range.
- Export historical aggregates.

**Non-functional**

- Ingestion ack < 50 ms; dashboard freshness < 5 s.
- Duplicate events must not double-count.
- Tenant isolation everywhere.

**Assumptions**

- Events have `eventId` generated client-side.
- Late events may arrive up to 10 minutes after occurrence.
- Dashboards are few compared with event producers.

**Clarifying questions**

1. Is exact counting required or are approximations acceptable? → exact for billing, approximate for trends.
2. What retention? → raw 7 days, aggregates 1 year.
3. How many dashboards connected? → hundreds.
4. Do we need per-user identity in events? → hashed ID only.

## 4. Capacity Estimation

At 5,000 users × 20 events/day = 100,000 events/day ≈ 1.2 events/s.

At 50,000 users: 1M/day ≈ 12/s, 100 peak. Postgres batch inserts every 5 s handle this.

At 500,000 users: 10M/day ≈ 116/s, 1,000 peak. **The bottleneck is write amplification and aggregation queries on the primary DB** — move to a stream and incremental aggregates.

At 5,000,000 users: 100M/day ≈ 1,160/s, 10,000 peak; raw events 100M × 200 B = 20 GB/day. Need partitioned raw storage, stream processing and precomputed rollups.

## 5. API Design

```
POST /api/v1/events
{ "eventId":"e-9f2", "type":"task_completed", "tenantId":"org7", "occurredAt":"2026-11-28T10:00:00Z", "props":{"taskId":"t_1"} }
202 { "accepted": true }

GET /api/v1/analytics/live?types=task_completed&window=5m
200 { "window":"5m", "counts":{"task_completed":142}, "ratePerMinute":28.4, "updatedAt":"..." }

GET /api/v1/analytics/timeseries?from=...&to=...&bucket=1h
200 { "buckets":[{"start":"...","count":820}] }

SSE /api/v1/analytics/stream?tenantId=org7
→ event: metrics\ndata: {"counts":{...}}
```

## 6. Database Design

```sql
CREATE TABLE raw_events (
  event_id TEXT NOT NULL,
  tenant_id UUID NOT NULL,
  type TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  props JSONB NOT NULL DEFAULT '{}',
  PRIMARY KEY (event_id, occurred_at)
) PARTITION BY RANGE (occurred_at);
CREATE INDEX idx_events_tenant_type ON raw_events(tenant_id, type, occurred_at DESC);

CREATE TABLE metric_rollups (
  tenant_id UUID NOT NULL,
  type TEXT NOT NULL,
  bucket_start TIMESTAMPTZ NOT NULL,
  count BIGINT NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (tenant_id, type, bucket_start)
);
```

The rollup table is what dashboards read — small, indexed and cheap. Raw events are for audit and recomputation.

## 7. High-Level Architecture

```mermaid
flowchart LR
    C[Clients / services] --> N[Nginx]
    N --> API[Event ingestion API]
    API --> Q[(Redis Streams / Kafka)]
    API --> R[(Redis idempotency set)]
    Q --> AG[Stream aggregator]
    AG --> RD[(Redis time-window counters)]
    AG --> PG[(Postgres rollups)]
    PG --> DASH[Dashboard API]
    RD --> DASH
    DASH -->|SSE / WebSocket| UI[Dashboard UI]
    PG --> WH[Warehouse for historical analysis]
```

## 8. Detailed Component Design

| Component        | Responsibility                                                    |
| ---------------- | ----------------------------------------------------------------- |
| Ingestion API    | Validate schema, dedupe by `eventId`, enqueue, 202                |
| Stream           | Ordered buffer per partition; consumer groups                     |
| Aggregator       | Increment window counters and persist rollups; handle late events |
| Redis counters   | Fast last-N-minutes reads; TTL expiry                             |
| Postgres rollups | Durable aggregates for history                                    |
| Dashboard API    | Read rollups/counters; push SSE to clients                        |
| Warehouse        | Long-term analysis, optional                                      |

**Windowing:** use event time (`occurredAt`), not arrival time. Allow a 10-minute watermark; events later than that go to a "late" stream and adjust historical rollups.

## 9. End-to-End Data Flow

1. Client sends event with unique `eventId`.
2. API checks Redis `SETNX event:{id}` with 24 h TTL; duplicate → 202 without enqueue.
3. API publishes event to a stream partitioned by `tenantId`.
4. Aggregator consumes, increments Redis counters for 1-min and 5-min windows.
5. Aggregator upserts the Postgres rollup row for the appropriate time bucket (`count = count + 1`), idempotently by event ID stored briefly in a processed set.
6. Dashboard API reads counters/rollups; SSE pushes every 2–5 s.
7. Reconciliation job recomputes rollups from raw events for a window to fix drift.
8. Partition rotation archives old raw events to object storage.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                            | Change                                                                                | Cost / trade-off                          |
| --------- | ------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------- |
| 50        | None                                  | Cron every minute `COUNT(*) GROUP BY type` on Postgres                                | Freshness limited to 1 min                |
| 5,000     | Repeated scans                        | Precomputed rollup table updated by batch job                                         | Slight complexity, faster reads           |
| 50,000    | Write load on primary                 | Redis Stream + aggregator; batch rollup writes                                        | Eventually consistent numbers             |
| 500,000   | Single aggregator saturates           | Partition stream by tenant; multiple aggregators; Redis window counters               | Need watermark/late-event handling        |
| 5,000,000 | Huge raw volume and dashboard fan-out | Kafka + partitioned raw storage, regional aggregators, warehouse, SSE fan-out service | Ops cost, approximate vs exact trade-offs |

Do not introduce Kafka at 50k users — a Redis Stream with consumer groups achieves the same correctness for far less operational overhead.

## 11. Failure Scenarios and Reliability

| Scenario              | Handling                                                       |
| --------------------- | -------------------------------------------------------------- |
| Duplicate event       | `eventId` dedupe in Redis + DB primary key                     |
| Late event            | Watermark; adjust historical bucket and alert if beyond window |
| Aggregator crash      | Consumer group replay from last ACK; idempotent increments     |
| Counter drift         | Periodic recompute from raw events                             |
| Queue backlog         | Scale consumers; sample low-value events; alert on lag         |
| Dashboard slow client | SSE buffer limits; disconnect and refetch on reconnect         |
| Redis down            | Aggregator writes rollups only; live counters degrade          |
| Tenant leak           | Tenant ID in every key/query; tests with two tenants           |

## 12. Security Considerations

- Authenticate ingestion endpoints; issue write tokens per service.
- Hash user identifiers; never send raw PII in `props`.
- Validate event schema and cap payload size.
- Enforce tenant isolation in stream keys, rollups and dashboard queries.
- Audit dashboard access to sensitive metrics.

## 13. Monitoring and Observability

- Metrics: events/s, duplicate ratio, stream lag, aggregator throughput, rollup freshness, SSE connections, recompute drift.
- Alerts: lag > 60 s, freshness > SLA, drift > 1%, duplicate ratio spike.
- Traces: `eventId` from ingest → stream → aggregator → rollup.
- Data-quality checks: missing required props, impossible timestamps.

## 14. Architecture Trade-offs

| Decision            | Alternative           | When each wins                                                         |
| ------------------- | --------------------- | ---------------------------------------------------------------------- |
| Precomputed rollups | Query raw events live | Rollups are fast; raw queries are flexible but slow                    |
| Event-time windows  | Arrival time          | Event time is correct for delayed clients; needs watermark logic       |
| Redis counters      | Postgres only         | Redis is fast for live views; Postgres is durable source of truth      |
| SSE                 | WebSocket             | SSE is one-way and simpler for dashboards; WebSocket for bidirectional |
| Approximate         | Exact                 | Approximate is cheap at huge scale; exact required for billing         |

## 15. Interview Follow-up Questions

1. How do you prevent double-counting when a consumer replays after a crash?
2. What is a watermark and how does it handle late events?
3. When would you choose Kafka over Redis Streams here?
4. Why are dashboards read from rollups instead of raw events?
5. What happens to a slow SSE client during a traffic spike?

## 16. Quick Revision Notes

- Ingest fast with `eventId` dedupe; never block on aggregation.
- Stream → aggregator → Redis live counters + Postgres rollups.
- Window on event time with a watermark for late events.
- Dashboards read rollups; raw events are for audit/recompute.
- Reconcile drift periodically; at-least-once + idempotent beats fragile exactly-once.
- Scale: cron → rollup table → Redis Stream → Kafka/warehouse.
