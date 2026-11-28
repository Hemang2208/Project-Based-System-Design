# WhatsApp Architecture — System Design Guide

**Related:** [Chat Application](../01_Classic_System_Design/Chat_Application.md), [Webhook Service](../02_Backend_And_Distributed_Systems/Webhook_Service.md), [Notification Service](Notification_Service.md)

## 1. Problem Statement

Design a WhatsApp-style AI assistant: receive messages through the Meta WhatsApp Business Cloud API, reply with an LLM, support AI and human reply modes, and show a real-time dashboard of conversations.

## 2. Interview Expectations

- Meta webhook verification and duplicate-message prevention.
- Fast 5-second acknowledgement versus slow LLM calls.
- Conversation history, context windows and message ordering.
- AI → human handoff race conditions and deterministic state transitions.
- Credential security and provider failures.

## 3. Requirements and Assumptions

**Functional**

- Webhook verification GET and message POST.
- Store conversations/messages; generate AI replies via an OpenAI-compatible provider.
- Dashboard lists conversations, shows messages live, toggles mode and sends manual replies.
- Avoid duplicate replies on Meta retries.

**Non-functional**

- Webhook ack < 1 s (Meta retries after ~5 s).
- AI reply within 10 s typical; graceful failure.
- Realtime dashboard updates < 2 s.

**Assumptions**

- One WhatsApp business number; phone number is the conversation identity.
- Mode is `agent` or `human`; no `turn_id` exists in the MVP schema.
- Provider is external and may be slow or fail.

**Clarifying questions**

1. Is the reply mode per conversation or global? → per conversation.
2. Should the AI see human messages in history? → yes.
3. What happens if the provider fails? → leave for human or send a short fallback.
4. Do we need media messages? → no in v1.

## 4. Capacity Estimation

At 5,000 users with 10 messages/day = 50,000 inbound + 50,000 outbound ≈ 1.2 msg/s total.

At 50,000 users: 500k each way ≈ 12 msg/s; LLM calls at 5 s each need ~60 concurrent workers at full utilization. **The bottleneck is LLM concurrency and the webhook retry window, not database size.**

At 500,000 users: 120 msg/s → 600 concurrent LLM calls; provider rate limits and cost dominate.

At 5,000,000 users: 1,200 msg/s → thousands of concurrent calls; regional queues, provider quotas and strict cost governance needed. Storage at 5M: ~2.4M messages/day × 500 B ≈ 1.2 GB/day.

## 5. API Design

```
GET /api/webhook?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
POST /api/webhook
{ "object":"whatsapp_business_account", "entry":[{"changes":[{"value":{
  "messages":[{"from":"9198...","id":"wamid.xxx","text":{"body":"Hi"}}],
  "metadata":{"phone_number_id":"..."} }]}]}] }
→ 200 { "received": true }

GET /api/conversations
PATCH /api/conversations/{id} { "mode":"human" }
GET /api/conversations/{id}/messages?limit=50
POST /api/conversations/{id}/send { "body":"Hello from agent" }
```

## 6. Database Design

```sql
CREATE TABLE conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone TEXT UNIQUE NOT NULL,
  name TEXT,
  mode TEXT NOT NULL DEFAULT 'agent' CHECK (mode IN ('agent','human')),
  updated_at TIMESTAMPTZ DEFAULT now(),
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID REFERENCES conversations(id) ON DELETE CASCADE NOT NULL,
  role TEXT CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  whatsapp_msg_id TEXT UNIQUE,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX idx_messages_conversation ON messages(conversation_id);
CREATE INDEX idx_conversations_updated ON conversations(updated_at DESC);
ALTER PUBLICATION supabase_realtime ADD TABLE messages;
ALTER PUBLICATION supabase_realtime ADD TABLE conversations;
```

`whatsapp_msg_id UNIQUE` is the duplicate guard. **[Production improvement]** add `version` to `conversations` for handoff races and a monotonic `seq` for ordering.

## 7. High-Level Architecture

```mermaid
flowchart LR
    U[WhatsApp user] --> M[Meta Cloud API]
    M -->|GET verify / POST events| WH[Next.js webhook route]
    WH --> SB[(Supabase Postgres)]
    WH --> Q[(Redis / queue - production)]
    Q --> AIWorker[AI worker]
    AIWorker --> OR[OpenRouter / LLM]
    AIWorker --> M
    AG[Human agent dashboard] --> PATCH[PATCH mode / send route]
    PATCH --> SB
    SB -->|Realtime publication| RT[Supabase Realtime]
    RT --> AG
```

## 8. Detailed Component Design

| Component          | Responsibility                                             |
| ------------------ | ---------------------------------------------------------- |
| Webhook route      | Verify token, dedupe, persist, enqueue, respond fast       |
| Supabase Postgres  | Conversations, messages, unique WhatsApp IDs               |
| Queue (production) | Decouple LLM latency from Meta's retry window              |
| AI worker          | Load history, call LLM, validate reply, send via Graph API |
| Mode toggle        | Switch conversation between agent and human                |
| Realtime           | Push inserts to dashboard without polling                  |

**Provider credentials:** `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `OPENROUTER_API_KEY` server-only; `NEXT_PUBLIC_SUPABASE_ANON_KEY` public but protected by RLS.

## 9. End-to-End Data Flow

1. Meta verifies endpoint via GET challenge with matching verify token.
2. Inbound POST → dedupe on `whatsapp_msg_id` (insert conflict = ignore).
3. Upsert conversation by unique `phone`, update `updated_at`.
4. Persist message, enqueue AI job, return 200 quickly so Meta does not retry.
5. Worker reads history by `conversation_id` with a bounded window.
6. Immediately before sending, re-read `mode` and `version`; if now `human`, discard the AI reply as a suggestion.
7. Send via Meta Graph API with the message ID as an idempotency key.
8. Store assistant reply; Realtime publishes both inserts; dashboard updates.
9. Provider failure → bounded retry with backoff, then human queue or short fallback.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                                 | Change                                                                        | Cost / trade-off               |
| --------- | ------------------------------------------ | ----------------------------------------------------------------------------- | ------------------------------ |
| 50        | None                                       | Next.js route + Supabase + direct LLM call                                    | Slow replies risk Meta retries |
| 5,000     | 5-second retry window and slow LLM         | Persist + enqueue + 200 immediately; worker calls LLM                         | Eventually consistent replies  |
| 50,000    | Provider rate limits; handoff races        | Version column, priority lanes, circuit breaker, history summarization        | More state, careful tests      |
| 500,000   | Serverless concurrency and DB connections  | Dedicated worker service, connection pooler, Redis presence/mode cache        | More infra, cache consistency  |
| 5,000,000 | Global throughput and multi-number routing | Regional workers, provider quotas, partitioned message tables, queue sharding | Complex ops, cost governance   |

We do not introduce Kafka at 5,000 users; a simple queue with one worker removes the retry problem.

## 11. Failure Scenarios and Reliability

| Scenario                     | Handling                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------ |
| Meta retries delivery        | `whatsapp_msg_id UNIQUE` prevents duplicate rows; reply idempotency key prevents duplicate sends |
| Human takes over mid-AI-call | Version/mode re-check before send; stale reply becomes a suggestion                              |
| OpenRouter timeout           | Bounded retries with backoff, then fallback/human queue                                          |
| Out-of-order messages        | Client sorts by sequence/time; replay from last seen ID                                          |
| Realtime disconnect          | Client refetches `/messages` to fill the gap                                                     |
| DB down                      | Fail 5xx so Meta retries; do not generate replies we cannot store                                |
| Service-role key leak        | Rotate immediately; restrict env access; never expose to client bundle                           |
| Provider returns 429         | Circuit breaker + backoff; alert on sustained throttling                                         |

## 12. Security Considerations

- Verify webhook token; add HMAC signature verification in production.
- Service role key only server-side; anon key protected by RLS policies on both tables.
- Validate phone numbers and message size; rate limit per sender.
- Never log access tokens or full message content with PII.
- Audit mode toggles and manual sends with actor identity.

## 13. Monitoring and Observability

- Metrics: inbound/outbound rate, webhook ack p95, duplicate ratio, LLM latency, failure rate, queue lag, mode toggles.
- Alerts: ack > 1 s, duplicate ratio spike, provider errors > 5%, queue age > SLA.
- Traces: `whatsapp_msg_id` through webhook → worker → send.
- Business: unanswered conversations older than N minutes.

## 14. Architecture Trade-offs

| Decision              | Alternative           | When each wins                                                       |
| --------------------- | --------------------- | -------------------------------------------------------------------- |
| Queue + async LLM     | Inline LLM in webhook | Async protects the 5-second window; inline is simpler for demos      |
| Unique message ID     | In-memory dedupe      | DB constraint survives restarts and serverless instances             |
| Version re-check      | Distributed lock      | Version is cheap across an async await; locks are awkward serverless |
| Realtime via Supabase | Polling               | Push is responsive; polling is simpler at tiny scale                 |
| Cloud LLM             | Local model           | Cloud is reliable; local offers privacy but needs hardware ops       |

## 15. Interview Follow-up Questions

1. Why does Meta retry, and how does that cause duplicate replies?
2. How do you prevent an in-flight AI reply from contradicting a human agent?
3. Where do you set the Supabase RLS policy for Realtime reads?
4. How do you bound conversation history without losing context?
5. What happens if the LLM provider returns 429 for five minutes?

## 16. Quick Revision Notes

- Verify webhook, persist, dedupe by `whatsapp_msg_id`, enqueue, respond fast.
- Mode is `agent`/`human`; version re-check prevents stale AI sends.
- Realtime publishes messages and conversations; client refills gaps on reconnect.
- Provider latency is the bottleneck, not storage.
- Keep service role key server-side and protect anon access with RLS.
