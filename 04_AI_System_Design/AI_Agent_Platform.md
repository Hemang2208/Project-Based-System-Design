# AI Agent Platform — System Design Guide

**Related:** [AI Model Gateway](AI_Model_Gateway.md), [RAG Pipeline](RAG_Pipeline.md), [Job Queue](../02_Backend_And_Distributed_Systems/Job_Queue.md)

## 1. Problem Statement

Design a platform that runs specialized AI agents (planner, code reviewer, support, assessment) with tools, handoffs, cyclic execution, checkpointing and hard limits on tokens and loops.

## 2. Interview Expectations

- Why a cyclic graph is sometimes needed and how to bound it.
- Durable execution state, idempotency on duplicate webhooks, and recovery.
- Tool permissions, delegated identity and verification of agent actions.
- Token budgets, recursion limits, timeouts and cost governance.
- Observability of agent decisions and safe human-in-the-loop handoff.

## 3. Requirements and Assumptions

**Functional**

- Define workflows as nodes with conditional edges; support loops (critique → revise).
- Persist state per run keyed by business identity.
- Agents can call bounded tools with a delegated identity.
- Emit progress/results to clients over SSE.

**Non-functional**

- Worst-case cost per run capped; no infinite loops.
- Resume after worker restart or duplicate webhook.
- Every tool call audited.

**Assumptions**

- Agent work is asynchronous and triggered by domain events/webhooks.
- PostgreSQL is authoritative; Redis for queues/locks.
- LLM calls go through the AI Gateway.

**Clarifying questions**

1. Are loops allowed? → yes, bounded.
2. What is the run identity? → e.g. repo + PR + head commit SHA.
3. Can agents write to production systems? → only through allowlisted tools with verification.
4. Do we need human approval? → for high-impact actions yes.

## 4. Capacity Estimation

At 5,000 users: 2,000 agent runs/day × 8 LLM calls × 2,000 tokens ≈ 32M tokens/day.

At 50,000 users: 20,000 runs/day ≈ 320M tokens/day; 8 calls/run × 5 s = 40 s wall time, so jobs must be async.

At 500,000 users: 200k runs/day, ~1.6M LLM calls/day ≈ 19/s, needing ~95 concurrent in-flight calls. **The bottleneck is token spend and worker concurrency, not state storage.**

At 5,000,000 users: 2M runs/day → 190 calls/s, ~1,000 concurrent calls; need strict admission control and per-tenant budgets.

State storage: 200k runs/day × 10 KB = 2 GB/day of checkpoints; retain short and archive.

## 5. API Design

```
POST /api/v1/agent-runs
Idempotency-Key: github-delivery-8f14
{ "workflow":"code_review", "identity":{"repoId":12,"prNumber":882,"commitSha":"abc"},
  "budget":{"maxTokens":60000,"maxSteps":12,"timeoutSeconds":300}, "priority":"high" }
202 { "runId":"r_77", "status":"queued" }

GET /api/v1/agent-runs/r_77
200 { "status":"running","step":"critique","tokensUsed":18200,"resumedFromCheckpoint":1 }

GET /api/v1/agent-runs/r_77/stream  → SSE: step_started, token, tool_call, step_done, completed
POST /api/v1/agent-runs/r_77/cancel → 202
```

## 6. Database Design

```sql
CREATE TABLE agent_runs (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  workflow TEXT NOT NULL,
  business_key TEXT NOT NULL,
  status TEXT CHECK (status IN ('queued','running','waiting','completed','failed','cancelled')),
  tokens_used INTEGER NOT NULL DEFAULT 0,
  steps INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (tenant_id, workflow, business_key)
);
CREATE TABLE agent_checkpoints (
  run_id UUID REFERENCES agent_runs(id) ON DELETE CASCADE,
  step_index INTEGER NOT NULL,
  node TEXT NOT NULL,
  state JSONB NOT NULL,
  tokens_used INTEGER NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (run_id, step_index)
);
CREATE TABLE tool_audit (
  id UUID PRIMARY KEY, run_id UUID REFERENCES agent_runs(id),
  tool TEXT NOT NULL, args_hash TEXT, result_status TEXT, actor TEXT, created_at TIMESTAMPTZ DEFAULT now()
);
```

`UNIQUE(tenant, workflow, business_key)` makes duplicate webhooks idempotent; a new commit SHA is a new business key and supersedes older runs.

## 7. High-Level Architecture

```mermaid
flowchart LR
    EV[Webhook / domain event] --> API[Agent run API]
    API --> PG[(Postgres runs + checkpoints)]
    API --> Q[(Redis queue)]
    Q --> W[Agent worker]
    W --> ORCH[Graph orchestrator]
    ORCH --> CP[(Checkpoint store)]
    ORCH --> GW[AI Gateway]
    ORCH --> TOOLS[Bounded tool executor]
    TOOLS --> PG
    ORCH --> R[(Redis progress pub/sub)]
    R --> SSE[SSE gateway]
    SSE --> UI[Client dashboard]
```

## 8. Detailed Component Design

| Component          | Responsibility                                                                |
| ------------------ | ----------------------------------------------------------------------------- |
| Run API            | Validate, dedupe by business key, enqueue, expose status                      |
| Graph orchestrator | Nodes (analyze, review, critique, revise, finalize), conditional edges, loops |
| Checkpoint store   | Persist state after each node; enable resume                                  |
| AI Gateway         | All model calls with quotas and prompt versions                               |
| Tool executor      | Allowlisted tools, delegated identity, verification, audit                    |
| Budget enforcer    | Steps, tokens, wall-clock timeout                                             |
| SSE gateway        | Stream progress and results to clients                                        |

**Linear vs cyclic:** a linear chain cannot revisit a node; plain async functions cannot persist/resume mid-flow. A cyclic graph is justified only when output quality improves with iteration — and then the cycle must have `recursion_limit` and token caps.

## 9. End-to-End Data Flow

1. Webhook arrives; API computes business key (`repo + PR + head SHA`).
2. Unique insert: duplicate → return existing run; new SHA → new run, mark older stale.
3. Enqueue; worker loads the latest checkpoint or starts from node 1.
4. Node executes through AI Gateway; state and token usage written to checkpoint after each node.
5. Critique node decides: finalize or loop to revise, while `steps < maxSteps` and `tokens < budget`.
6. Tool calls go through the executor: validate args, check permission, execute, verify result, audit.
7. Progress events published to Redis; SSE gateway streams them to the UI.
8. On worker crash, a new worker resumes from the last checkpoint — no duplicated node work.
9. Timeout or budget exhaustion → cancel gracefully and write a partial result with reason.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                                     | Change                                                                           | Cost / trade-off                |
| --------- | ---------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------- |
| 50        | None                                           | In-process async graph + Postgres state                                          | No resume after restart         |
| 5,000     | Duplicate webhooks and slow calls              | Durable run row + queue + checkpoints                                            | More state writes               |
| 50,000    | Worker saturation; long runs block short ones  | Priority queues, per-run timeout, budget caps                                    | Some runs cancelled             |
| 500,000   | Token spend and checkpoint volume              | Quotas at gateway, checkpoint compaction, dedicated worker pools                 | Need cost dashboards            |
| 5,000,000 | Global orchestration and multi-tenant fairness | Partition queues by tenant/workflow, regional workers, tiered checkpoint storage | Ops complexity, fairness tuning |

We do not shard checkpoints at 50k users: rows are small and keyed by run; the real constraint is LLM throughput.

## 11. Failure Scenarios and Reliability

| Scenario                                 | Handling                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| Duplicate webhook                        | Unique business key returns existing run                                 |
| Worker crash mid-node                    | Resume from last checkpoint; tool calls idempotent                       |
| Infinite critique loop                   | `maxSteps` + token budget + timeout                                      |
| Tool side effect duplicated              | Idempotency key + verification before/after                              |
| LLM timeout                              | Bounded retry, then fail the node with reason                            |
| Human handoff mid-run                    | Version check before any external write; stale result becomes suggestion |
| Checkpoint corrupt                       | Fall back to previous checkpoint; alert                                  |
| Queue backlog                            | Prioritise interactive runs; cap concurrent runs per tenant              |
| Prompt injection from repository content | Treat as data; tool allowlist; output schema validation                  |

## 12. Security Considerations

- Delegated identity for tools: agent permissions are a subset of the triggering user's.
- Allowlist tool names and validate arguments against a schema.
- Verify tool results before using them in further decisions.
- Audit every tool call and state transition with run ID.
- Never expose secrets to prompts; redact logs.
- Human approval required for destructive/high-impact tools.

## 13. Monitoring and Observability

- Metrics: runs/s, step latency, tokens per run, loop count, tool failure rate, checkpoint write latency, cancellation rate.
- Alerts: runs hitting budget cap frequently, tool failure spike, checkpoint lag, run age > SLA.
- Traces: `runId` + `stepIndex` through graph, gateway and tools.
- Quality review: sample final outputs and loop reasons weekly.

## 14. Architecture Trade-offs

| Decision                  | Alternative         | When each wins                                                                 |
| ------------------------- | ------------------- | ------------------------------------------------------------------------------ |
| Cyclic graph              | Linear chain        | Cyclic improves quality when critique helps; linear is cheaper and predictable |
| Durable checkpoints       | In-memory state     | Checkpoints survive restarts; in-memory is simpler for demos                   |
| Bounded tools             | General tool access | Bounded is safer; general access increases risk dramatically                   |
| Version re-check          | Distributed lock    | Version is easier across async waits; locks can be held too long               |
| Fail closed on tool error | Continue            | Fail closed protects correctness; continue improves completion rate            |

## 15. Interview Follow-up Questions

1. Why do loops need both a recursion limit and a token budget?
2. How do you make duplicate GitHub webhooks a no-op?
3. What happens when a worker crashes after executing a tool but before saving the checkpoint?
4. How do you prevent an agent from inheriting all of a user's permissions?
5. When is a simple linear chain the better engineering choice?

## 16. Quick Revision Notes

- Run identity = business key (e.g. repo + PR + commit SHA); unique constraint for idempotency.
- Checkpoint after each node; resume from last checkpoint on restart.
- Bound cycles with `maxSteps`, token budget and timeout.
- Bounded tools + delegated identity + verification + audit.
- Async queue and SSE progress; LLM throughput is the bottleneck.
- Start linear; add cycles only when measured quality justifies them.
