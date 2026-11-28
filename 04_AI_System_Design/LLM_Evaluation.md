# LLM Evaluation — System Design Guide

**Related:** [AI Model Gateway](AI_Model_Gateway.md), [RAG Pipeline](RAG_Pipeline.md), [AI Agent Platform](AI_Agent_Platform.md)

## 1. Problem Statement

Design an evaluation platform that measures prompt, model, RAG and agent changes before rollout and monitors quality in production, using versioned datasets, automated scorers, human review and canary gates.

## 2. Interview Expectations

- Offline vs online evaluation and why unit tests are insufficient for probabilistic systems.
- Dataset versioning, contamination and golden sets.
- Metrics: exact match, faithfulness, relevance, latency, cost, tool accuracy.
- LLM-as-judge bias and the need for human calibration.
- Canary/circuit-breaker gates tied to measured eval regressions.

## 3. Requirements and Assumptions

**Functional**

- Store versioned eval datasets and expected behaviours.
- Run prompts/models against a dataset and record outputs/scores.
- Compare variants side by side and gate deployments.
- Collect production feedback/sampled reviews.

**Non-functional**

- A 500-case eval finishes within 10 minutes.
- Results reproducible: same dataset + versions → comparable results.
- No contamination of test sets by training/fine-tuning data.

**Assumptions**

- All model calls go through the AI Gateway.
- Outputs can be structured JSON for objective scoring.
- Human reviewers sample low-confidence cases.

**Clarifying questions**

1. Is the system RAG, agent or plain generation? → support all three with different metric suites.
2. Are expected answers unique? → often not; use rubrics and references.
3. Is human review synchronous? → no, sampled async.
4. What blocks a deploy? → statistically significant regression on golden set.

## 4. Capacity Estimation

At 50 users/one team: 300 cases × 8 variants/week = 2,400 LLM calls ≈ 5M tokens/week.

At 5,000 users: 2,000 cases × 20 variants/week = 40k calls; with 5 s latency and 8 workers → ~7 minutes.

At 500,000 users: 10,000 cases × 50 variants = 500k calls/week; **the bottleneck is eval cost and judge bias, not storage.** Use stratified sampling: 2,000 golden + 8,000 sampled.

At 5,000,000 users: continuous eval streams 100k cases/day; need incremental sampling, cheap classifiers first and human review only on disagreement.

Storage: 500k results × 2 KB = 1 GB/week; retain 90 days hot, archive summaries.

## 5. API Design

```
POST /api/v1/eval-datasets
{ "name":"code_review_golden", "version":7, "cases":[...] }
201 { "datasetId":"ds_7" }

POST /api/v1/eval-runs
{ "datasetId":"ds_7", "promptVersion":"code_review_v4", "model":"claude-sonnet-4",
  "temperature":0, "scorers":["exact","rubric","faithfulness","latency","cost"] }
202 { "runId":"er_19" }

GET /api/v1/eval-runs/er_19
200 { "status":"completed","scores":{"rubric":0.87,"faithfulness":0.94},
      "regressions":["cite_missing"],"costUsd":12.4 }

POST /api/v1/feedback
{ "inferenceId":"inf_88","rating":"bad","reason":"hallucinated_citation" } → 202
```

## 6. Database Design

```sql
CREATE TABLE eval_datasets (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL, version INTEGER NOT NULL,
  created_by TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now(),
  content_hash TEXT NOT NULL,
  UNIQUE (name, version)
);
CREATE TABLE eval_cases (
  id UUID PRIMARY KEY,
  dataset_id UUID REFERENCES eval_datasets(id) ON DELETE CASCADE,
  input JSONB NOT NULL,
  reference JSONB,
  rubric JSONB,
  tags TEXT[] NOT NULL DEFAULT '{}'
);
CREATE TABLE eval_runs (
  id UUID PRIMARY KEY,
  dataset_id UUID REFERENCES eval_datasets(id),
  prompt_version TEXT NOT NULL, model TEXT NOT NULL,
  config JSONB NOT NULL, status TEXT NOT NULL,
  started_at TIMESTAMPTZ DEFAULT now(), finished_at TIMESTAMPTZ
);
CREATE TABLE eval_results (
  run_id UUID REFERENCES eval_runs(id) ON DELETE CASCADE,
  case_id UUID REFERENCES eval_cases(id),
  output JSONB NOT NULL, scores JSONB NOT NULL,
  judge_model TEXT, human_score NUMERIC, trace_id TEXT,
  PRIMARY KEY (run_id, case_id)
);
CREATE INDEX idx_results_run ON eval_results(run_id);
```

`content_hash` prevents accidental test contamination through silent dataset edits.

## 7. High-Level Architecture

```mermaid
flowchart LR
    DS[(Versioned datasets)] --> EV[Eval service]
    PR[Prompt registry] --> EV
    GW[AI Gateway] --> EV
    EV --> W[Parallel eval workers]
    W --> M[Target model via gateway]
    W --> J[Scorers: deterministic + LLM judge]
    J --> DB[(Eval results)]
    J --> H[Human review queue]
    DB --> DASH[Comparison dashboard]
    DASH --> GATE[Deploy gate / canary controller]
    GATE --> GW
    PROD[Production traces + feedback] --> DB
```

## 8. Detailed Component Design

| Component            | Responsibility                                                  |
| -------------------- | --------------------------------------------------------------- |
| Dataset store        | Immutable versioned cases, references, rubrics and tags         |
| Eval service         | Create runs, fan out cases, collect results                     |
| Workers              | Bounded concurrency via gateway quotas                          |
| Scorers              | Deterministic checks first; LLM judge for subjective dimensions |
| Judge model          | Separate model/provider from target to reduce self-bias         |
| Human queue          | Sample disagreements and high-impact cases                      |
| Comparison dashboard | Per-tag and per-metric deltas with confidence intervals         |
| Deploy gate          | Blocks/canaries rollout on regression                           |

**Metric families:** correctness (exact/rubric), RAG (retrieval recall, faithfulness, citation validity), agent (tool accuracy, goal completion, loop count), ops (p95 latency, tokens, cost).

## 9. End-to-End Data Flow

1. Engineer tags a dataset version after review; hash frozen.
2. CI creates an eval run for candidate prompt/model against the baseline run.
3. Workers call the target through the AI Gateway with fixed temperature/seed where supported.
4. Deterministic scorers run first (schema, exact match, citation ID exists).
5. LLM judge scores rubric/faithfulness using a different model; judge prompt itself is versioned.
6. Disagreements and low-confidence cases go to the human queue.
7. Results aggregated by tag; dashboard shows deltas, not just averages.
8. If regression exceeds threshold on golden cases, deploy gate blocks; otherwise 1% canary starts.
9. Production traces and thumbs-down feedback are sampled into new dataset candidates.
10. New dataset version requires human approval before becoming a gate.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                   | Change                                                        | Cost / trade-off               |
| --------- | ---------------------------- | ------------------------------------------------------------- | ------------------------------ |
| 50        | None                         | Script with 50 cases and manual diff                          | Cheap, not reproducible        |
| 5,000     | Repeated manual review       | Versioned datasets + eval runs + parallel workers             | Need scorer governance         |
| 50,000    | Eval cost and noisy averages | Stratified sampling, per-tag metrics, judge calibration       | Less coverage, more statistics |
| 500,000   | Continuous model churn       | Scheduled evals, canary gates, production sampling            | Pipeline complexity            |
| 5,000,000 | Massive feedback stream      | Streaming eval, cheap classifiers, human-on-disagreement only | Sampling bias risk             |

We do not add an LLM judge at 50 cases: deterministic checks and human reading are clearer. We add it when subjective criteria must scale.

## 11. Failure Scenarios and Reliability

| Scenario                            | Handling                                                      |
| ----------------------------------- | ------------------------------------------------------------- |
| Dataset silently edited             | Immutable versions + content hash                             |
| Test contamination                  | Holdout set excluded from prompts/fine-tuning; access audited |
| Judge favours its own outputs       | Use a different model; calibrate against human labels         |
| Provider flakiness during eval      | Retry, record partial runs, never compare incomplete runs     |
| Run comparison invalid              | Require same dataset version and config snapshot              |
| Feedback spam                       | Rate limit, weight by verified user actions                   |
| Metric regression hidden by average | Report per-tag distributions and worst-case slices            |
| Human queue backlog                 | Sample by uncertainty and impact, not FIFO                    |

## 12. Security Considerations

- Eval cases may contain production-like data; redact PII before storing.
- Restrict access to golden/holdout sets; log exports.
- Judge prompts and data must not leak across tenants.
- Do not send holdout data to a provider used for fine-tuning without agreement.
- Audit deploy-gate overrides.

## 13. Monitoring and Observability

- Metrics: eval duration, pass rate by tag, judge-human agreement, cost per run, canary rollback rate, feedback volume.
- Alerts: judge agreement < 0.8, incomplete runs, regression gate bypass, p95 latency spike in canary.
- Traces: `evalRunId` + `caseId` linked to gateway `traceId`.
- Weekly review of disagreements to update rubrics.

## 14. Architecture Trade-offs

| Decision            | Alternative        | When each wins                                                 |
| ------------------- | ------------------ | -------------------------------------------------------------- |
| Offline golden set  | Online only        | Golden is reproducible; online catches real drift but is noisy |
| LLM judge           | Human only         | Judge scales; human is ground truth for calibration            |
| Deterministic first | LLM-only scoring   | Deterministic is cheap/stable; LLM handles subjective quality  |
| Stratified sample   | Full eval          | Sample saves cost; full eval needed for high-risk releases     |
| Deploy gate         | Advisory dashboard | Gate prevents regressions; advisory is flexible early on       |
| Separate judge      | Same-model judge   | Separate reduces self-bias; same is cheaper                    |

## 15. Interview Follow-up Questions

1. Why are unit tests insufficient for LLM features?
2. What is test contamination and how do you prevent it?
3. How do you know whether an LLM judge can be trusted?
4. Why compare per-tag slices instead of only an overall average?
5. Which metrics would you use for a RAG pipeline vs an agent workflow?

## 16. Quick Revision Notes

- Version datasets, prompts, models and scorers for reproducibility.
- Metric families: correctness, RAG faithfulness/citations, agent tool accuracy/goal completion, cost/latency.
- Deterministic scorers first; LLM judge calibrated against humans.
- Compare per-tag deltas with confidence intervals, not just averages.
- Gate canaries on golden-set regressions; sample production feedback into new sets.
- Protect holdout sets from contamination and override audits.
