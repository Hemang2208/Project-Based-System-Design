# AI Model Gateway — System Design Guide

**Related:** [AI Agent Platform](AI_Agent_Platform.md), [Rate Limiter](../01_Classic_System_Design/Rate_Limiter.md), [LLM Evaluation](LLM_Evaluation.md)

## 1. Problem Statement

Design a single governed entry point for all LLM traffic: provider abstraction, model routing by capability/cost/latency, quotas, prompt versioning, guardrails, streaming and observability.

## 2. Interview Expectations

- Provider abstraction and why direct SDK calls scattered across services become unmanageable.
- Routing policies: capability, latency, cost, fallback.
- Token budgets, quotas and rate limiting per tenant.
- Guardrails, PII handling and tool permission boundaries.
- Streaming with SSE and failure isolation.

## 3. Requirements and Assumptions

**Functional**

- `POST /v1/inferences` with prompt, model preference, tools and tenant context.
- Route to supported providers; normalize request/response shapes.
- Stream tokens over SSE; enforce quotas and token caps.
- Version prompts and record evaluation IDs.

**Non-functional**

- Gateway overhead < 50 ms excluding model latency.
- No secret leakage; provider keys server-side only.
- Provider failure should not take down the product.

**Assumptions**

- Providers: OpenAI, Anthropic, Bedrock, Azure OpenAI, Vertex; optional local models for gated use.
- Requests are multi-second, I/O-bound.
- Tenants have monthly token budgets.

**Clarifying questions**

1. Do we need strict model pinning for reproducibility? → yes via prompt+model version.
2. Is fallback automatic or opt-in? → opt-in per policy.
3. Do we stream? → yes for chat, no for batch jobs.
4. Are tool calls allowed? → only via explicit allowlist.

## 4. Capacity Estimation

At 5,000 users with 10 requests/day = 50,000 requests/day ≈ 0.6/s; at 2,000 output tokens each = 100M tokens/day. Cost is the dominant constraint, not throughput.

At 50,000 users: 500k requests/day ≈ 6/s; 1B tokens/day. Connection pools and provider rate limits matter.

At 500,000 users: 60/s; ~12B tokens/day. **The bottleneck becomes provider quota, cost and connection concurrency.** With 5 s average latency, 60 RPS needs 300 concurrent in-flight calls (Little's Law: concurrency = rate × latency).

At 5,000,000 users: 600 RPS, 3,000 concurrent calls → need multiple provider accounts/regions and strict admission control.

## 5. API Design

```
POST /api/v1/inferences
Authorization: Bearer <tenant token>
{
  "promptVersion": "code_review_v4",
  "messages": [{"role":"system","content":"..."},{"role":"user","content":"..."}],
  "capabilities": ["tools","long_context"],
  "preferredModels": ["claude-sonnet-4","gpt-4o"],
  "maxOutputTokens": 2048,
  "stream": true,
  "tenantId": "org7"
}
→ 200 text/event-stream
data: {"type":"delta","text":"The "}
data: {"type":"usage","inputTokens":812,"outputTokens":2048}
data: {"type":"done","model":"claude-sonnet-4","traceId":"..."}

GET /api/v1/admin/usage?tenantId=org7&from=... → { "tokensUsed":..., "costUsd":..., "byModel":[...] }
```

## 6. Database Design

```sql
CREATE TABLE prompt_versions (
  key TEXT NOT NULL, version INTEGER NOT NULL,
  template TEXT NOT NULL, schema JSONB,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (key, version)
);
CREATE TABLE inference_logs (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  model TEXT NOT NULL,
  prompt_key TEXT NOT NULL,
  prompt_version INTEGER NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER,
  latency_ms INTEGER, status TEXT,
  trace_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_inference_tenant_time ON inference_logs(tenant_id, created_at DESC);
CREATE TABLE tenant_quotas (
  tenant_id UUID PRIMARY KEY,
  monthly_token_limit BIGINT NOT NULL,
  used_tokens BIGINT NOT NULL DEFAULT 0
);
```

Redis holds short-lived quota counters and in-flight request counters.

## 7. High-Level Architecture

```mermaid
flowchart LR
    A[Agent / service] --> GW[AI Gateway]
    GW --> AUTH[Auth + tenant quota check]
    AUTH --> PR[Prompt registry]
    AUTH --> RT[Model router policy]
    RT --> GD[Guardrails input]
    GD --> P1[OpenAI]
    GD --> P2[Anthropic]
    GD --> P3[Bedrock / Azure / Vertex]
    P1 --> OUT[Normalizer + output guardrails]
    P2 --> OUT
    P3 --> OUT
    OUT -->|SSE| A
    GW --> PG[(Postgres logs / prompts)]
    GW --> R[(Redis quotas)]
```

## 8. Detailed Component Design

| Component         | Responsibility                                                            |
| ----------------- | ------------------------------------------------------------------------- |
| Gateway           | Single API, request validation, correlation IDs                           |
| Quota enforcer    | Check monthly tokens and per-minute concurrency via Redis                 |
| Prompt registry   | Versioned templates/schemas; reproducible prompts                         |
| Model router      | Choose provider by capability, cost, latency policy                       |
| Guardrails        | Input/output validation, injection defence, PII redaction, tool allowlist |
| Provider adapters | Normalize SDK differences and streaming formats                           |
| Logging           | Token usage, latency, status, model version                               |

**Concurrency math:** with 5 s latency and 6 RPS, need ≥30 in-flight slots. Set a per-tenant concurrency cap and a global cap; excess requests wait briefly or get 429.

## 9. End-to-End Data Flow

1. Service calls gateway with tenant token and prompt version.
2. Gateway authenticates, resolves tenant quota and concurrency slot in Redis.
3. Prompt template loaded and rendered; input guardrails scan for injection/PII.
4. Router picks a model from `preferredModels` using policy; falls back only if allowed.
5. Adapter calls provider with server-side API key and request timeout.
6. Streaming tokens are normalized into SSE events; tool calls are validated against the allowlist.
7. Output guardrails validate schema and redact PII; usage recorded in Postgres and Redis.
8. On provider timeout, retry once with backoff; then 502 with trace ID.
9. Dashboard shows token cost and latency by model/tenant.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                                   | Change                                                                                      | Cost / trade-off                            |
| --------- | -------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 50        | None                                         | Direct provider SDK in one service                                                          | Secrets scattered, no governance            |
| 5,000     | Cost surprise and slow calls in request path | Gateway + async queue + token caps; prompt registry                                         | Extra hop, eventual results                 |
| 50,000    | Provider rate limits; concurrency            | Redis quotas, priority lanes, streaming SSE, fallback policy                                | More config, policy bugs possible           |
| 500,000   | Multi-provider divergence                    | Provider abstraction with normalized schemas, cost-based routing, dedicated workers         | Higher ops and evaluation burden            |
| 5,000,000 | Global capacity and spend                    | Regional gateways, provider failover contracts, budget circuit breakers, model distillation | Complex governance, quality regression risk |

We add quotas before adding providers; uncontrolled spend is a bigger early risk than provider capacity.

## 11. Failure Scenarios and Reliability

| Scenario                     | Handling                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------- |
| Provider timeout             | One bounded retry, then 502; never retry blindly on non-idempotent tool calls |
| Provider 429                 | Backoff with jitter; circuit breaker; secondary provider if policy allows     |
| Token budget exhausted       | 429 with reset time; no calls to provider                                     |
| Streaming client disconnects | Cancel upstream request to avoid paying for unused tokens                     |
| Malicious prompt             | Input guardrails + tool allowlist; never pass raw source text as instructions |
| Secret leak in logs          | Structured logging with allowlisted fields; redaction tests                   |
| Duplicate inference request  | Idempotency key returns cached result for identical deterministic prompts     |
| Model version change         | Prompt version pinned; canary 1% and compare eval metrics                     |

## 12. Security Considerations

- Provider keys in a secret manager; never in client bundles or logs.
- Tenant isolation in quota keys and inference logs.
- Tool permissions explicit per prompt version; no general-purpose shell/network tools.
- PII detection before sending to external providers; data-residency policies per tenant.
- Audit all tool calls with actor and trace ID.

## 13. Monitoring and Observability

- Metrics: requests/s, in-flight concurrency, p95 latency by model, token usage, cost/tenant, error rate, fallback rate, guardrail blocks.
- Alerts: cost anomaly, concurrency saturated, fallback rate > 5%, guardrail blocks spike.
- Traces: prompt version + model + trace ID through gateway to provider.
- Weekly model comparison on an eval set before changing routing policy.

## 14. Architecture Trade-offs

| Decision     | Alternative            | When each wins                                                           |
| ------------ | ---------------------- | ------------------------------------------------------------------------ |
| Gateway      | Direct SDK calls       | Gateway wins beyond 2 services; direct is simpler for a single prototype |
| Cloud models | Local models           | Cloud quality/reliability; local privacy and cost at high volume         |
| Streaming    | Wait for full response | Streaming improves perceived latency; harder to validate before sending  |
| Fixed model  | Dynamic router         | Fixed is reproducible; router saves cost but needs evaluation            |
| Failover     | Fail fast              | Failover improves availability; can mask provider issues and raise cost  |

## 15. Interview Follow-up Questions

1. Why does a 5-second model call require concurrency planning rather than more workers alone?
2. How do you stop a tenant from spending the entire monthly budget in one minute?
3. What is the risk of automatic fallback to a different model?
4. How do you validate a tool call before executing it?
5. Why should prompt templates be versioned in a registry?

## 16. Quick Revision Notes

- One governed gateway: auth, quotas, prompt versions, routing, guardrails, logs.
- Concurrency = RPS × latency; cap per tenant and globally.
- Stream over SSE; cancel upstream when client disconnects.
- Provider keys server-side; tool allowlist; PII redaction.
- Quotas before providers; canary model changes with eval metrics.
