# Notification Service — System Design Guide (Real-Time Track)

**Related:** [Notification System](../01_Classic_System_Design/Notification_System.md), [Chat Application](../01_Classic_System_Design/Chat_Application.md), [Live Analytics](Live_Analytics.md)

## 1. Problem Statement

Design the real-time delivery layer of a notification platform: push in-app notifications to connected users with low latency, correct ordering, presence awareness and reliable gap recovery.

> This guide focuses on the **real-time transport**. For templates, providers, retries and multi-channel delivery, see [Notification System](../01_Classic_System_Design/Notification_System.md).

## 2. Interview Expectations

- WebSocket vs SSE vs polling for in-app delivery.
- Per-user connection registry and fan-out across gateway nodes.
- Ordering and gap recovery after reconnect.
- Backpressure on slow clients and connection count limits.
- Relationship between the durable notification store and the ephemeral real-time channel.

## 3. Requirements and Assumptions

**Functional**

- Connected users receive new notifications instantly.
- Unread counters and a notification feed.
- Acknowledge read state; support multiple devices per user.
- Replay missed notifications on reconnect.

**Non-functional**

- Delivery to connected client < 500 ms p95.
- 100k concurrent connections per region at high scale.
- No notification lost because a socket was closed.

**Assumptions**

- Notifications are already persisted by the core service (database is source of truth).
- Realtime layer is a delivery optimisation, not durable storage.
- Clients can reconnect and send a `lastSeenId`.

**Clarifying questions**

1. Is delivery one-way server→client? → yes, so SSE could work; WebSocket chosen for future bidirectional needs.
2. Do we need per-device ack? → yes.
3. Is ordering strict? → monotonic by `notificationId` per user.
4. How many devices per user? → up to 5.

## 4. Capacity Estimation

At 5,000 users, 30% online = 1,500 sockets; 2,000 notifications/day → negligible.

At 50,000 users: 15,000 sockets; 20,000 notifications/day ≈ 0.25/s; still one gateway node.

At 500,000 users: 150,000 sockets; 200,000/day ≈ 2.3/s. Each socket ~20 KB → ~3 GB across nodes; 3–5 gateway nodes.

At 5,000,000 users: 1.5M sockets, ~30 GB of connection state, 2M notifications/day ≈ 23/s, bursts of 1,000/s. **The bottleneck is connection count and fan-out, not notification storage.**

## 5. API Design

```
GET /api/v1/notifications?limit=50&before=<id>
200 { "items":[{"id":"n_88","title":"Review ready","read":false,"createdAt":"..."}], "nextCursor":"n_38" }

PATCH /api/v1/notifications/read { "upToId":"n_88" } → 204

WS /ws/notifications?token=<short-lived>
Server → { "type":"notification", "id":"n_89", "payload":{...}, "sequence": 991 }
Server → { "type":"unread", "count": 7 }
Client → { "type":"recover", "lastSeenId":"n_88" }
Server → { "type":"replay", "items":[...] }
```

## 6. Database Design

```sql
CREATE TABLE notifications (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id UUID NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_notifications_user ON notifications(user_id, id DESC);

CREATE TABLE notification_read_state (
  user_id UUID PRIMARY KEY,
  last_seen_id BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ DEFAULT now()
);
```

A per-user monotonic `id` gives ordering and makes `lastSeenId` replay simple. Redis holds ephemeral maps:

- `socket:{userId}` → set of gateway node/connection IDs
- `unread:{userId}` → cached counter with short TTL

## 7. High-Level Architecture

```mermaid
flowchart LR
    PROD[Core notification service] --> PG[(PostgreSQL notifications)]
    PROD --> Q[(Redis Stream)]
    Q --> RT[Realtime dispatcher]
    RT --> REG[(Redis connection registry)]
    REG --> GW1[Gateway node 1]
    REG --> GW2[Gateway node 2]
    GW1 --> D1[User device A]
    GW2 --> D2[User device B]
    OFF[Offline device] --> PULL[REST /api/notifications on reconnect]
    PULL --> PG
```

## 8. Detailed Component Design

| Component           | Responsibility                                           |
| ------------------- | -------------------------------------------------------- |
| Core service        | Persist notification, publish `{userId, notificationId}` |
| Redis Stream        | Reliable handoff to dispatcher with ACKs                 |
| Realtime dispatcher | Look up user's connections, route to correct gateway     |
| Gateway nodes       | Hold WebSockets, enforce per-socket buffers, heartbeat   |
| Redis registry      | User → connection/node map with TTL; unread counters     |
| REST endpoint       | Authoritative history and recovery path                  |

## 9. End-to-End Data Flow

1. Core service writes notification row (gets monotonic ID) and publishes event.
2. Dispatcher consumes event, reads connection registry for that user.
3. Online → send frame to each device's gateway via Redis pub/sub; gateway writes to sockets.
4. Offline → skip; notification remains in Postgres for later fetch.
5. Client acks; dispatcher updates `lastSeenId` with `GREATEST` to avoid regressions.
6. On reconnect client sends `lastSeenId`; server queries `id > lastSeenId` and replays.
7. Heartbeat every 25 s; missed heartbeats expire registry entries via TTL.
8. Slow client buffer exceeds limit → disconnect; client recovers via REST.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                      | Change                                                   | Cost / trade-off                       |
| --------- | ------------------------------- | -------------------------------------------------------- | -------------------------------------- |
| 50        | None                            | Socket.IO in one Node process + Postgres                 | Restart drops sockets                  |
| 5,000     | Cross-process delivery          | Redis pub/sub + shared registry                          | Extra hop, eventual presence           |
| 50,000    | Single node socket limit        | 2–3 gateway nodes behind LB; consistent routing          | Need shared registry and health checks |
| 500,000   | Fan-out and reconnection storms | Dedicated dispatcher, partitioned streams, batching      | Lag and ordering complexity            |
| 5,000,000 | Global connections              | Regional gateways, regional registries, edge termination | Cross-region recovery, higher ops cost |

We do not use a message broker per device; fan-out happens in memory on gateway nodes using the registry.

## 11. Failure Scenarios and Reliability

| Scenario                  | Handling                                              |
| ------------------------- | ----------------------------------------------------- |
| Socket closed during send | Notification is in Postgres; recovered on reconnect   |
| Duplicate delivery        | Client dedupes by notification ID                     |
| Out-of-order frames       | Sort by monotonic ID client-side                      |
| Gateway crash             | Registry TTL expires; clients reconnect and replay    |
| Redis down                | Realtime unavailable; REST still correct; alert       |
| Slow client               | Buffer limit + disconnect + REST recovery             |
| Reconnect storm           | Jittered reconnect backoff; rate limit replay queries |
| Stale unread counter      | Recompute from Postgres; cache with short TTL         |

## 12. Security Considerations

- Short-lived WS tokens; authenticate upgrade and re-check on reconnect.
- Authorize registry lookups; a user must not subscribe to another user's channel.
- Validate and escape notification content in the UI.
- Rate limit replay requests; cap notification body size.
- Do not put PII in pub/sub channel names; use hashed user IDs.

## 13. Monitoring and Observability

- Metrics: concurrent sockets, connects/disconnects per second, delivery latency, replay count, buffer drops, registry size, dispatcher lag.
- Alerts: disconnect spike, lag > 5 s, replay ratio > 5%, node connection count > 80%.
- Traces: `notificationId` from core service through dispatcher to gateway.

## 14. Architecture Trade-offs

| Decision              | Alternative               | When each wins                                                               |
| --------------------- | ------------------------- | ---------------------------------------------------------------------------- |
| WebSocket             | SSE                       | WebSocket supports bidirectional and low latency; SSE is simpler for one-way |
| Durable DB + realtime | Realtime only             | DB guarantees no loss; realtime alone cannot survive disconnects             |
| Per-user registry     | Broadcast to all nodes    | Registry reduces fan-out; broadcast is simpler at tiny scale                 |
| Replay via REST       | Store all frames in Redis | REST uses authoritative DB; Redis replay is fast but volatile                |
| Monotonic ID          | Timestamp ordering        | ID avoids tie/clock issues                                                   |

## 15. Interview Follow-up Questions

1. Why is the WebSocket layer not the source of truth?
2. How do you recover notifications missed while the client was offline?
3. What happens when 100k clients reconnect after a gateway restart?
4. When would SSE be a better choice than WebSocket?
5. How do you order notifications across multiple devices for one user?

## 16. Quick Revision Notes

- Persistence in Postgres; WebSocket is an ephemeral delivery accelerator.
- User → connection registry in Redis; dispatcher routes to correct gateway.
- Monotonic notification ID gives ordering and easy replay via `lastSeenId`.
- Slow clients are disconnected and recover through REST.
- Bottleneck is concurrent connections and fan-out, not storage.
