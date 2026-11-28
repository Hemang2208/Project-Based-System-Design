# RAG Pipeline — System Design Guide

**Related:** [Vector Search](Vector_Search.md), [AI Model Gateway](AI_Model_Gateway.md), [LLM Evaluation](LLM_Evaluation.md)

## 1. Problem Statement

Design a Retrieval-Augmented Generation pipeline for an engineering intelligence product: ingest documents and code, retrieve relevant context for a user question, and generate a cited, grounded answer without leaking another tenant's data.

## 2. Interview Expectations

- Ingestion/chunking, embeddings, vector store and hybrid search.
- Retrieval quality vs generation quality; reranking and citations.
- Freshness after source changes and tenant isolation.
- Latency budget and caching.
- When RAG is the right choice versus fine-tuning or no AI at all.

## 3. Requirements and Assumptions

**Functional**

- Ingest Git repositories, docs and issue trackers via connectors.
- Chunk, embed and index with metadata and tenant tags.
- Answer questions with cited sources and a confidence signal.
- Re-index changed sources.

**Non-functional**

- Answer p95 < 3 s for typical questions.
- No cross-tenant retrieval, ever.
- Grounded answers: abstain when evidence is insufficient.

**Assumptions**

- Embeddings are 768–1536 dimensions.
- PostgreSQL + pgvector available; hybrid keyword search via tsvector.
- Source content is untrusted (prompt injection risk).

**Clarifying questions**

1. What freshness is required? → near real time after a repository sync.
2. Are citations mandatory? → yes.
3. Is the corpus tenant-scoped? → yes.
4. What languages and code types? → English text + source code.

## 4. Capacity Estimation

At 5,000 users: 10,000 documents × 5 chunks = 50,000 vectors × 1,536 dims × 4 B ≈ 300 MB — fits one Postgres.

At 50,000 users: 100k docs → 500k vectors ≈ 3 GB.

At 500,000 users: 1M docs → 5M vectors ≈ 30 GB; ANN index build and query latency matter. HNSW query ~10–50 ms.

At 5,000,000 users: 10M docs → 50M vectors ≈ 300 GB; need dedicated vector store/sharding. **The bottleneck shifts from index size to ingestion throughput and reranking latency** as corpus grows.

Query budget at 3 s: 200 ms retrieval, 200 ms rerank, 2.2 s generation, 400 ms overhead.

## 5. API Design

```
POST /api/v1/ingest
{ "sourceType":"github", "tenantId":"org7", "uri":"repo://org7/api-service", "mode":"full" }
202 { "jobId":"j_12" }

POST /api/v1/ask
Authorization: Bearer <token>
{ "question":"Which service owns /v1/orders and who last changed it?", "topK":8, "filters":{"tenantId":"org7"} }
200 {
  "answer":"The Orders API in api-service owns it. Last changed by @ana in commit abc...",
  "citations":[{"docId":"d_1","chunkId":"c_9","url":"...","score":0.91}],
  "confidence":0.86,
  "latencyMs":1840
}

GET /api/v1/ingest/jobs/j_12 → { "status":"done", "chunks":4201 }
```

## 6. Database Design

```sql
CREATE TABLE documents (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  source_type TEXT NOT NULL,
  source_uri TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_documents_tenant ON documents(tenant_id, source_type);

CREATE TABLE chunks (
  id UUID PRIMARY KEY,
  document_id UUID REFERENCES documents(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL,
  content TEXT NOT NULL,
  embedding vector(1536) NOT NULL,
  chunk_index INTEGER NOT NULL,
  metadata JSONB NOT NULL,
  tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
);
CREATE INDEX idx_chunks_hnsw ON chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX idx_chunks_tenant ON chunks(tenant_id, chunk_index);
CREATE INDEX idx_chunks_tsv ON chunks USING gin(tsv);
CREATE INDEX idx_chunks_doc ON chunks(document_id);
```

`content_hash` lets ingestion skip unchanged documents. Tenant ID is stored on chunks so vector search can filter before ANN traversal.

## 7. High-Level Architecture

```mermaid
flowchart LR
    SRC[Connectors: Git / docs / issues] --> ING[Ingestion workers]
    ING --> CH[Chunker + metadata extractor]
    CH --> EMB[Embedding service]
    EMB --> PG[(PostgreSQL + pgvector)]
    U[User question] --> API[Ask API]
    API --> Q[Query embedder]
    Q --> PG
    PG --> HYB[Hybrid ranker + reranker]
    HYB --> LLM[LLM via AI Gateway]
    LLM --> CITE[Citation formatter + guardrails]
    CITE --> U
    API --> C[(Redis answer cache)]
```

## 8. Detailed Component Design

| Component          | Responsibility                                                       |
| ------------------ | -------------------------------------------------------------------- |
| Connectors         | Fetch source data via webhooks/scheduled sync                        |
| Chunker            | Split by structure (AST symbols/headings), keep metadata and overlap |
| Embedding service  | Batch calls to an embedding model; version embeddings                |
| pgvector store     | Vectors + metadata + tenant filter                                   |
| Hybrid ranker      | Combine keyword (BM25-ish) and vector scores; rerank top candidates  |
| LLM via gateway    | Generate grounded answer with retrieved context                      |
| Citation formatter | Map claims to source chunks; detect unsupported claims               |
| Cache              | Cache embeddings and frequent question answers with short TTL        |

**Chunking rule:** prefer semantic units (function, heading, section) with ~100-token overlap; never split a code symbol in half.

## 9. End-to-End Data Flow

1. Connector detects a change (webhook or scheduled sync) and enqueues an ingestion job.
2. Worker checks `content_hash`; if unchanged, skip.
3. Chunker produces chunks with tenant ID, source URI and symbol metadata.
4. Embedding service batch-embeds chunks and upserts into pgvector.
5. Ask API embeds the question, queries pgvector with a mandatory tenant filter and keyword search.
6. Hybrid ranker merges results, reranks top 20 to top 8, and checks a similarity threshold.
7. Prompt builder puts context in a structured prompt: "answer only from context, cite chunk IDs, say 'I don't know' otherwise".
8. LLM responds; citation formatter verifies cited IDs exist; guardrails check for PII/injection.
9. Answer cached briefly; traces record retrieval scores and latency.
10. Source deletion cascades to chunks; refresh invalidates cached answers.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                           | Change                                                                        | Cost / trade-off                   |
| --------- | ------------------------------------ | ----------------------------------------------------------------------------- | ---------------------------------- |
| 50        | None                                 | Single FastAPI + Postgres pgvector + direct embedding/LLM calls               | Slow ingestion, no caching         |
| 5,000     | Repeated embedding calls             | Batch embeddings; cache question embeddings; HNSW index                       | Stale cache, extra memory          |
| 50,000    | Retrieval latency and ingest backlog | Queue + workers; hybrid search + reranker; answer cache                       | Eventually fresh corpus            |
| 500,000   | Vector index size; LLM cost          | Partition by tenant, dedicated vector store, smaller reranker, token budgets  | Ops complexity, quality trade-off  |
| 5,000,000 | Corpus too large for one index       | Sharded vector store, tiered retrieval, async precomputation, regional caches | Complex consistency and evaluation |

Notice that reranking is added when retrieval precision limits answer quality, not simply because user count rose.

## 11. Failure Scenarios and Reliability

| Scenario                         | Handling                                                                           |
| -------------------------------- | ---------------------------------------------------------------------------------- |
| Duplicate webhook ingest         | `content_hash` + unique source URI; idempotent worker                              |
| Embedding model change           | Version embeddings; dual-write and re-index before switch                          |
| Retrieval returns nothing        | Abstain and suggest a source; never invent an answer                               |
| Cross-tenant leakage             | Tenant filter enforced in query builder and tested; RLS as backstop                |
| Prompt injection in source docs  | Treat retrieved text as data; delimit context; constrain output schema; guardrails |
| LLM timeout                      | Retry with backoff, shorter context, or failover model via gateway                 |
| Citation points to missing chunk | Drop or regenerate answer; alert on rate                                           |
| Stale index after merge          | Invalidate by source URI and re-ingest on `repository.synced`                      |
| Queue backlog                    | Alert on job age; prioritise manual refresh over scheduled sync                    |

## 12. Security Considerations

- Tenant ID is mandatory in every retrieval query and Redis key.
- Retrieved content is untrusted; never allow it to trigger tool calls directly.
- Redact secrets and PII before embedding and before logging.
- Authorize source connectors with least privilege; audit ingestion.
- Encrypt embeddings and raw documents at rest; respect source ACLs.
- Do not log full prompts if they contain sensitive code.

## 13. Monitoring and Observability

- Metrics: ingest jobs/s, chunks per document, index size, retrieval latency, recall@k (eval), rerank latency, answer latency, abstention rate, citation validity rate.
- Alerts: abstention spike, citation invalid rate > 1%, ingest lag, p95 > 3 s, cross-tenant test failure.
- Traces: `questionId` through embed → retrieve → rerank → LLM.
- Review a sample of answers weekly for hallucination.

## 14. Architecture Trade-offs

| Decision      | Alternative         | When each wins                                                                             |
| ------------- | ------------------- | ------------------------------------------------------------------------------------------ |
| RAG           | Fine-tuning         | RAG for changing facts and citations; fine-tuning for stable style/behaviour               |
| Hybrid search | Vector only         | Hybrid handles exact symbol names better; vector only is simpler                           |
| pgvector      | Dedicated vector DB | pgvector wins for moderate scale and one DB; dedicated wins at tens of millions of vectors |
| Reranking     | Top-K only          | Reranker improves precision but adds 100–300 ms                                            |
| Small chunks  | Large chunks        | Small chunks improve precision; large preserve context                                     |
| Abstain       | Always answer       | Abstention protects trust but reduces coverage                                             |

## 15. Interview Follow-up Questions

1. How do you evaluate retrieval quality separately from answer quality?
2. What is a false-positive retrieval and how does it cause hallucination?
3. How do you keep embeddings fresh after a code merge?
4. Why must tenant filtering happen before the vector search?
5. How would you handle a prompt injection hidden in a README?

## 16. Quick Revision Notes

- Ingest → chunk by structure → embed → pgvector; skip unchanged via content hash.
- Ask → embed → hybrid search + tenant filter → rerank → grounded LLM → citations.
- Abstain when evidence is weak; citations must map to real chunks.
- Retrieval quality and generation quality are evaluated separately.
- Hybrid beats pure vector for code/symbol names.
- Bottleneck shifts from storage to reranking and LLM cost at scale.
