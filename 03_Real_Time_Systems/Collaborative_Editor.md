# Collaborative Editor — System Design Guide

**Related:** [Chat Application](../01_Classic_System_Design/Chat_Application.md), [Live Analytics](Live_Analytics.md), [Load Balancer](../02_Backend_And_Distributed_Systems/Load_Balancer.md)

## 1. Problem Statement

Design a Google-Docs-style collaborative editor: multiple users type in the same document, see each other's changes live, resolve conflicts, and recover history without losing edits.

## 2. Interview Expectations

- OT vs CRDT and why convergence matters more than "locking the whole document".
- WebSocket transport, presence and cursor sharing.
- Persistence strategy: snapshots + operation log.
- Ordering, offline edits and reconnect replay.
- Scaling a document room to many participants without flooding the network.

## 3. Requirements and Assumptions

**Functional**

- Real-time text editing with live remote cursors and presence.
- Offline edits that merge on reconnect.
- Version history and ability to restore an earlier state.
- Access control: owner/editor/viewer.

**Non-functional**

- Local keystroke latency < 20 ms; remote propagation < 200 ms.
- No lost edits under concurrent typing.
- Reconnect within 5 s and replay missed operations.

**Assumptions**

- Documents up to ~100 KB text in v1.
- 2–20 concurrent editors per document.
- No rich media co-editing yet.

**Clarifying questions**

1. Is this character-level or block-level collaboration? → block-level with text ops inside a block.
2. Is strict ordering required? → convergence is required, not a single global order.
3. Do we need offline mobile editing? → yes.
4. Who can see history? → editors and owner.

## 4. Capacity Estimation

At 5,000 users with 100 active documents and 10 edits/s each = 1,000 ops/s — modest.

At 50,000 users: 1,000 active docs → 10,000 ops/s; each op ~100 B → 1 MB/s.

At 500,000 users: 10,000 active docs → 100,000 ops/s, 10 MB/s. **The bottleneck becomes WebSocket fan-out and operation-log growth, not document storage.**

At 5,000,000 users: 100,000 active docs → 1M ops/s; requires document sharding, regional rooms and periodic compaction. Log storage at 100k ops/s × 100 B = 10 MB/s → 864 GB/day if kept raw — hence snapshots + compaction are mandatory.

## 5. API Design

```
POST /api/v1/documents
{ "title":"Roadmap" } → 201 { "id":"d_1", "version":0 }

GET /api/v1/documents/d_1?atVersion=42
200 { "content":"...", "version":42, "snapshotUrl":"..." }

WS /ws/documents/d_1?token=...
Client → { "type":"op", "opId":"u1-17", "baseVersion":42, "op":{ "retain":5, "insert":"Hi" } }
Server → { "type":"op", "opId":"u1-17", "version":43, "author":"u_1", "op":{...} }
Server → { "type":"presence", "users":[{"id":"u_2","cursor":12,"color":"#f00"}] }

POST /api/v1/documents/d_1/history/restore { "version":30 } → 202
```

## 6. Database Design

```sql
CREATE TABLE documents (
  id UUID PRIMARY KEY,
  owner_id UUID NOT NULL,
  title TEXT NOT NULL,
  current_version BIGINT NOT NULL DEFAULT 0,
  snapshot JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE document_ops (
  doc_id UUID REFERENCES documents(id) ON DELETE CASCADE,
  version BIGINT NOT NULL,
  op_id TEXT NOT NULL,
  author_id UUID NOT NULL,
  op JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (doc_id, version)
);
CREATE INDEX idx_ops_time ON document_ops(doc_id, created_at DESC);
CREATE TABLE document_members (
  doc_id UUID REFERENCES documents(id), user_id UUID,
  role TEXT CHECK (role IN ('owner','editor','viewer')),
  PRIMARY KEY (doc_id, user_id)
);
```

Snapshots every N operations (e.g. 500) let us replay only recent ops; older ops can be archived.

## 7. High-Level Architecture

```mermaid
flowchart LR
    C1[Editor A] --> WS1[WebSocket gateway node 1]
    C2[Editor B] --> WS2[WebSocket gateway node 2]
    WS1 <--> R[(Redis pub/sub room channel)]
    WS2 <--> R
    WS1 --> API[Document service]
    WS2 --> API
    API --> PG[(Postgres snapshots + ops)]
    API --> Q[(Queue)]
    Q --> SNAP[Snapshot / compaction worker]
    SNAP --> OS[(Object storage snapshots)]
```

## 8. Detailed Component Design

| Component         | Responsibility                                                      |
| ----------------- | ------------------------------------------------------------------- |
| WebSocket gateway | Hold sockets, join rooms, broadcast ops, manage presence heartbeats |
| Document service  | Authorize, assign versions, append ops, produce snapshots           |
| Redis pub/sub     | Cross-node room fan-out and presence state                          |
| PostgreSQL        | Durable op log and snapshots                                        |
| Compaction worker | Periodically fold ops into a snapshot and archive old ops           |
| Object storage    | Large historical snapshots                                          |

**Conflict resolution choice:** CRDT (e.g. Yjs) makes concurrent edits converge without a central OT transform; it fits offline editing well but increases memory per document. OT needs a central server transform and is harder to get right with many clients. For a 2–3 year engineer, choosing a library like Yjs and explaining the convergence property is a stronger answer than hand-rolling OT.

## 9. End-to-End Data Flow

1. User opens document → server checks membership → socket joins room `doc:d_1`.
2. Server sends latest snapshot + recent ops + presence list.
3. Local edit applies instantly in the client CRDT (no network wait).
4. Client sends the encoded update with `opId`; gateway publishes to the room channel.
5. Other clients receive and merge the update; convergence is deterministic regardless of order.
6. Document service appends the op to Postgres with an increasing version and ACKs.
7. On reconnect, client sends its last version; server replays newer ops.
8. Snapshot worker compacts every 500 ops and writes a new snapshot.
9. Presence expires via TTL when a socket disconnects.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                       | Change                                                                                    | Cost / trade-off                          |
| --------- | -------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------- |
| 50        | None                             | Single Node Socket.IO + in-memory rooms + Postgres                                        | Restart loses sockets                     |
| 5,000     | Cross-process broadcast          | Redis pub/sub adapter; shared presence                                                    | Extra hop, eventual presence              |
| 50,000    | Op log growth and fan-out        | Snapshot compaction; room-level batching (e.g. 20 ms window)                              | Slight latency increase                   |
| 500,000   | Gateway connection count         | Multiple gateways behind LB with sticky routing or shared room map; partitioned op tables | Operational complexity                    |
| 5,000,000 | Hot documents and global latency | Regional rooms, document sharding by ID, CRDT state served from cache                     | Cross-region collaboration becomes harder |

We do not assign one process per document; rooms are cheap, but memory per active CRDT document is real and must be bounded with eviction.

## 11. Failure Scenarios and Reliability

| Scenario                       | Handling                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------------- |
| Duplicate op delivery          | `opId` dedupe; CRDT merges are idempotent by design                                |
| Out-of-order ops               | CRDT converges regardless of order; version used only for replay gap detection     |
| Gateway crash                  | Clients reconnect and replay from last version                                     |
| Redis down                     | Room fan-out fails; document state still persists; degrade to single-node or pause |
| DB write fails after broadcast | ACK with error; client retries; CRDT state already local so no loss                |
| Two users edit offline         | CRDT merge on reconnect; no lock needed                                            |
| Snapshot corruption            | Keep previous snapshots; verify checksums                                          |
| Unauthorized viewer            | Membership check at socket upgrade and on every request                            |

## 12. Security Considerations

- Authenticate the WebSocket upgrade with a short-lived token.
- Authorize room membership server-side; never trust client-supplied role.
- Sanitize rendered HTML to avoid XSS from inserted content.
- Rate limit op rate and document creation; cap document size.
- Encrypt snapshots at rest; audit history restores and permission changes.

## 13. Monitoring and Observability

- Metrics: active rooms, sockets per node, ops/s, broadcast latency, replay count, snapshot age, CRDT state size.
- Alerts: broadcast p95 > 500 ms, replay spikes (network issue), snapshot job lag, node connection count near limit.
- Traces: `docId` + `opId` through gateway, pub/sub and DB.
- Client metrics: merge lag and conflict rate are the real user experience signals.

## 14. Architecture Trade-offs

| Decision       | Alternative          | When each wins                                                                     |
| -------------- | -------------------- | ---------------------------------------------------------------------------------- |
| CRDT           | OT                   | CRDT handles offline and convergence; OT needs central transform but smaller state |
| WebSocket      | HTTP polling         | WebSocket for low-latency collaboration; polling simpler for read-only docs        |
| Snapshot + log | Full state per edit  | Log enables history; full state is simpler but large and conflict-prone            |
| Redis pub/sub  | Direct node-to-node  | Pub/sub scales to many nodes; direct is simpler with one process                   |
| Batch ops      | Send every keystroke | Batching cuts bandwidth; immediate send lowers latency                             |

## 15. Interview Follow-up Questions

1. What does "convergent" mean and why is it more important than global ordering?
2. Why is manual OT difficult with offline clients?
3. How do you replay missed operations after a reconnect?
4. When would you evict a document's in-memory CRDT state?
5. How do you prevent a viewer from receiving edit events?

## 16. Quick Revision Notes

- Local-first CRDT gives instant edits and deterministic convergence.
- WebSocket rooms + Redis pub/sub for cross-node fan-out.
- Persist op log + periodic snapshots; compact to bound storage.
- Replay from last version after reconnect; dedupe by `opId`.
- Presence via TTL heartbeats, not DB queries.
- Bottleneck is fan-out and log growth, not document bytes.
