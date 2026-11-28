# Chat Application — System Design Guide

**Related:** [WhatsApp Architecture](../03_Real_Time_Systems/WhatsApp_Architecture.md), [Notification Service](../03_Real_Time_Systems/Notification_Service.md), [Job Queue](../02_Backend_And_Distributed_Systems/Job_Queue.md)

## 1. Problem Statement

Design a 1:1 and small-group chat application with message delivery, read receipts, presence, offline delivery and message history. Assume mobile and web clients.

## 2. Interview Expectations

- WebSocket vs HTTP vs long polling, and why persistent connections change the design.
- Message ordering, exactly-once appearance, idempotency and duplicate suppression.
- Fan-out for groups; storage schema for append-only message logs.
- Presence at scale and why it should not hit the database.
- Clear evolution from 50 users to millions without premature Kafka/sharding.

## 3. Requirements and Assumptions

**Functional**

- Send/receive text messages, 1:1 and groups up to 100 members.
- Delivery and read receipts; online/offline presence.
- History pagination; offline messages delivered on reconnect.
- Typing indicator (best effort).

**Non-functional**

- Message send p95 < 200 ms; delivery to online recipient < 500 ms.
- No lost messages; ordering per conversation must be stable.
- 99.9% availability; reconnect within seconds after network drop.

**Assumptions**

- Average 30 messages/user/day, ~1 KB each.
- Clients can reconnect and resend; every message has a client-generated ID.
- We do not need end-to-end encryption in v1 (note as a trade-off).

**Clarifying questions**

1. Is ordering global or per conversation? → per conversation.
2. Are groups large? → cap at 100 to avoid fan-out storms.
3. Do we need search or message editing in v1? → no.
4. Multi-device support? → yes, so state must be server-authoritative.

## 4. Capacity Estimation

At 5,000 users × 30 messages/day = 150,000 messages/day ≈ 1.7 messages/s, ~150 MB/month. Trivial.

At 500,000 users: 15M messages/day ≈ 174/s, ~15 GB/month. Still one Postgres with partitioned message table.

At 5,000,000 users: 150M messages/day ≈ 1,700/s, ~150 GB/month. Open WebSocket connections ≈ 500k concurrent at 10% DAU online. **The bottleneck becomes connection count and fan-out, not storage.** Each WebSocket ~10–30 KB memory → 500k × 20 KB ≈ 10 GB across a fleet of gateway nodes.

Peak bandwidth: 1,700 msg/s × 1 KB × 100 group fan-out worst case ≈ 170 MB/s egress — reason to cap group size and compress.

## 5. API Design

```
POST /api/v1/messages
Idempotency-Key: 9f1c...   # client-generated UUID
{ "conversationId": "c_123", "clientMessageId": "9f1c...", "type": "text", "body": "Hey" }

201 { "messageId": "m_882", "sequence": 417, "createdAt": "2026-11-28T10:00:00Z" }
```

```
GET /api/v1/conversations/c_123/messages?before=417&limit=50
200 { "messages": [{ "id": "m_882", "sequence": 417, "senderId": "u_1", "body": "Hey", "status": "read" }], "nextCursor": 367 }

GET /api/v1/conversations
200 { "conversations": [{ "id": "c_123", "lastMessage": "Hey", "updatedAt": "..." }] }

POST /api/v1/conversations/c_123/read { "upToSequence": 417 } → 204
WebSocket: wss://chat.example.com/ws?token=...
Server frames: { "type":"message", ... }, { "type":"delivered", "messageId":"m_882" }, { "type":"presence", "userId":"u_2", "online":true }
```

## 6. Database Design

```sql
CREATE TABLE conversations (
  id          UUID PRIMARY KEY,
  type        TEXT CHECK (type IN ('direct','group')),
  created_by  UUID NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE conversation_members (
  conversation_id UUID REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL,
  joined_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, user_id)
);
CREATE TABLE messages (
  id               UUID PRIMARY KEY,
  conversation_id  UUID NOT NULL REFERENCES conversations(id),
  sender_id        UUID NOT NULL,
  client_msg_id    TEXT NOT NULL,
  body             TEXT NOT NULL,
  sequence         BIGINT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, client_msg_id),
  UNIQUE (conversation_id, sequence)
);
CREATE INDEX idx_messages_history ON messages(conversation_id, sequence DESC);
```

`sequence` can come from a per-conversation counter in Redis (`INCR conv:{id}:seq`) or a database sequence; the unique constraint is the final authority. The `(conversation_id, client_msg_id)` unique key gives idempotent resends for free.

**[Large scale]** Partition `messages` by `conversation_id` hash or by month; archive cold partitions to object storage.

## 7. High-Level Architecture

```mermaid
flowchart LR
    C1[Web / Mobile Client] -->|HTTPS send| N[Nginx / ALB]
    C1 <-->|WebSocket| GW[Socket Gateway Node]
    N --> API[Chat API Service]
    API --> PG[(PostgreSQL messages)]
    API --> R[(Redis: presence, sequence, sessions)]
    API --> Q[(Redis Stream / Kafka)]
    GW <--> R
    Q --> D[Delivery Worker]
    D --> GW
    D --> P[(Push Provider)]
    C1 --> CDN[CDN for static assets]
```

## 8. Detailed Component Design

| Component       | Responsibility                                                                    |
| --------------- | --------------------------------------------------------------------------------- |
| Chat API        | Validate, assign sequence, persist message, enqueue delivery                      |
| Socket gateway  | Hold WebSocket connections, subscribe to Redis pub/sub, push frames               |
| Redis           | Presence (TTL sets), per-conversation sequence, session→node map, pub/sub fan-out |
| Delivery worker | Resolve recipients, check presence, push to gateway or push provider              |
| PostgreSQL      | Durable message log and read-state                                                |
| Push provider   | APNs/FCM for offline devices; best effort, not authoritative                      |

**Presence:** `SET presence:{userId} {gatewayNodeId} EX 30`, refreshed by heartbeat every 15 s. Expiry naturally marks offline. Never query Postgres for presence.

## 9. End-to-End Data Flow

1. Sender sends with `clientMessageId`; API checks the unique key.
2. On duplicate → return the existing message (no second insert, no second push).
3. Allocate `sequence` via Redis `INCR`, insert into Postgres with `(conversation_id, sequence)` unique.
4. Publish a `message.created` event with message ID to Redis Stream.
5. Delivery worker loads members (cached), checks presence in Redis.
6. Online → publish to the gateway node's channel; gateway writes the frame to each socket.
7. Offline → enqueue push notification and store as undelivered.
8. Client ACKs with `delivered` and `read` events; API updates per-user read cursor.
9. On reconnect, client sends `lastSequence`; server replays messages with `sequence > lastSequence`.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                                            | Change                                                                                             | Cost / trade-off                                   |
| --------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 50        | None                                                  | Single Node/Express + Socket.IO + Postgres; in-memory socket map                                   | Restart drops connections                          |
| 5,000     | API and sockets compete for one process               | Separate API process from socket gateway; Redis pub/sub between them                               | Two deployables, one more hop                      |
| 50,000    | WebSocket count on one node; cross-node delivery lost | 2–3 gateway nodes + Redis adapter/pub-sub; sticky sessions or shared session map                   | Need shared presence; extra latency                |
| 500,000   | Group fan-out and DB writes                           | Redis Streams + batch message inserts; partition `messages`; connection pooler                     | Eventually consistent receipts                     |
| 5,000,000 | Global fan-out and cross-region latency               | Regional gateways, Kafka for ordered per-conversation topics, sharded message store, CDN for media | Complex ops, cross-region consistency, higher cost |

Note that Kafka is introduced only when per-conversation ordering and replay at ~1,700 msg/s with many consumers justify it. Below that, Redis Streams is enough.

## 11. Failure Scenarios and Reliability

| Scenario                       | Handling                                                                               |
| ------------------------------ | -------------------------------------------------------------------------------------- |
| Duplicate send after reconnect | `UNIQUE(conversation_id, client_msg_id)` returns existing row                          |
| Out-of-order delivery          | Client sorts by `sequence`; server replay fills gaps                                   |
| Gateway node crash             | Clients reconnect; presence TTL expires; replay from last sequence                     |
| Redis down                     | Presence degrades to "offline"; message writes still succeed with DB sequence fallback |
| DB down                        | Reject writes with 503; never accept a message we cannot persist                       |
| Queue backlog                  | Alert on lag; prioritise 1:1 over group; drop typing indicators first                  |
| Push provider failure          | Retry with exponential backoff; message remains in history, so no data loss            |
| Read receipt races             | Store max sequence per user with `GREATEST`, not blind overwrite                       |
| Group member removed mid-send  | Authorize against current membership at send time                                      |

## 12. Security Considerations

- Authenticate the socket upgrade with a short-lived token; do not rely on a query-string secret logged by proxies.
- Authorize every send against conversation membership server-side.
- Validate message size and rate per user; strip or escape content for XSS in web clients.
- Encrypt at rest for message bodies; restrict admin access to history and audit it.
- If E2EE is required, the server stores ciphertext and cannot provide search or moderation — a fundamental trade-off.

## 13. Monitoring and Observability

- Metrics: messages/s, send p95, delivery latency, WebSocket connections per node, reconnect rate, queue lag, presence set size.
- Alerts: delivery latency > 2 s, lag growing, connection count near node capacity, duplicate ratio spike.
- Traces: `messageId` through API → DB → queue → gateway.
- Client telemetry: gap detection (`sequence` jumps) is the best signal of missed deliveries.

## 14. Architecture Trade-offs

| Decision           | Alternative        | When each wins                                                                       |
| ------------------ | ------------------ | ------------------------------------------------------------------------------------ |
| WebSocket          | HTTP polling       | WebSocket for low-latency push; polling is simpler and proxy-friendly for low volume |
| Store all messages | Keep only recent   | Full history enables replay; retention saves cost at huge scale                      |
| Sequence via Redis | DB auto-increment  | Redis is faster but must be reconciled; DB is simpler and exact                      |
| Redis pub/sub      | Kafka              | Redis is enough to 100k msg/day; Kafka wins for ordered replay and many consumers    |
| Push provider      | Keep sockets alive | Push saves battery; socket is more reliable for active users                         |

## 15. Interview Follow-up Questions

1. How do you guarantee ordering per conversation but not globally?
2. A client resends a message after a timeout; how do you avoid a duplicate in history and in the recipient's UI?
3. How does presence work across 20 gateway nodes?
4. What happens when a group has 5,000 members — what breaks first?
5. Why not store read receipts as one row per message per user?

## 16. Quick Revision Notes

- Client-generated message ID + unique index = idempotent send.
- Per-conversation `sequence` gives stable order and easy replay.
- Presence in Redis with TTL + heartbeat; never in the DB.
- Separate API from socket gateways; Redis pub/sub connects them.
- Online → socket; offline → push; history is always authoritative.
- Scale: single process → split gateway → Redis fan-out → Streams/Kafka → regional shards.
- State the bottleneck: connection count and fan-out, not storage.
