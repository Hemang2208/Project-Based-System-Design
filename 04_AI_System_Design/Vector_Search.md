# Vector Search — System Design Guide

**Related:** [RAG Pipeline](RAG_Pipeline.md), [Caching Strategies](../05_Scaling_And_Tradeoffs/Caching_Strategies.md), [Database Scaling](../05_Scaling_And_Tradeoffs/Database_Scaling.md)

## 1. Problem Statement

Design a semantic search service that stores embeddings for documents, code and product data, and returns relevant results for a query with metadata filters, low latency and tenant isolation.

## 2. Interview Expectations

- Embedding creation/versioning and the difference between exact and approximate nearest neighbour search.
- HNSW vs IVF/PQ trade-offs: recall, latency, memory, build time.
- Filtered ANN search and why post-filtering can return too few results.
- Hybrid search: dense vectors + keyword/BM25.
- Sharding, freshness, delete propagation and evaluation with recall@k.

## 3. Requirements and Assumptions

**Functional**

- Upsert vectors with tenant ID, collection ID and metadata.
- Similarity search with `topK` and filters (tenant, language, source, date).
- Delete/update by source document; rebuild/version an index.
- Return scores and stable IDs for downstream reranking.

**Non-functional**

- p95 search < 100 ms for 1M–10M vectors.
- Recall@10 ≥ 0.9 on a golden set.
- No cross-tenant results.

**Assumptions**

- Embedding dimension 1,536; cosine similarity.
- Writes are much lower volume than reads.
- Source-of-truth is the document store; the vector index is derived.

**Clarifying questions**

1. Are results for RAG or direct user search? → both; scores feed a reranker.
2. What filters are common? → tenant and source type always; date often.
3. How fresh must updates be? → < 1 minute.
4. Are vectors sensitive? → yes, treat as derived PII.

## 4. Capacity Estimation

At 50,000 users: 100k documents × 4 chunks = 400k vectors. Memory = 400k × 1,536 × 4 B ≈ 2.5 GB raw; HNSW overhead 1.5–2× → 4–5 GB. One Postgres node with pgvector is fine.

At 500,000 users: 1M docs → 5M vectors ≈ 30 GB raw, 60 GB with index. HNSW query ~10–30 ms; build time grows.

At 5,000,000 users: 10M docs → 50M vectors ≈ 300 GB raw, 600 GB+ with index. Need sharding by tenant/collection and possibly product quantization.

Search QPS at 5M users: 500 search/s × 5 s user think time → 2,500 concurrent result requests; vector search itself is a small part. **The bottleneck becomes index memory and filtered recall, not raw query count.**

## 5. API Design

```
POST /api/v1/collections
{ "name":"engineering-code-v2", "dimension":1536, "metric":"cosine" }
201 { "collectionId":"col_1" }

POST /api/v1/vectors:upsert
{ "collectionId":"col_1", "items":[
  {"id":"chunk_9","tenantId":"org7","embedding":[0.01,...],"metadata":{"source":"github","lang":"python"}}
]}
200 { "upserted":1 }

POST /api/v1/vectors:search
{ "collectionId":"col_1", "queryVector":[...], "topK":10,
  "filter":{"tenantId":"org7","lang":"python"}, "efSearch":128 }
200 { "matches":[{"id":"chunk_9","score":0.91,"metadata":{...}}], "tookMs":14 }

DELETE /api/v1/documents/doc_42
202 { "queued": true }
```

## 6. Database Design

```sql
CREATE TABLE collections (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  name TEXT NOT NULL,
  dimension INTEGER NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('cosine','l2','dot')),
  index_type TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, name, version)
);
CREATE TABLE vectors (
  collection_id UUID NOT NULL,
  chunk_id UUID NOT NULL,
  tenant_id UUID NOT NULL,
  embedding vector(1536) NOT NULL,
  metadata JSONB NOT NULL,
  content_tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', metadata->>'text')) STORED,
  updated_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (collection_id, chunk_id)
);
CREATE INDEX idx_vectors_hnsw ON vectors USING hnsw (embedding vector_cosine_ops);
CREATE INDEX idx_vectors_tenant ON vectors(tenant_id, collection_id);
CREATE INDEX idx_vectors_tsv ON vectors USING gin(content_tsv);
```

For dedicated stores (Qdrant/Milvus/Weaviate/pinecone-like services), the same keys map to collection + payload indexes; the design rules remain unchanged.

## 7. High-Level Architecture

```mermaid
flowchart LR
    SRC[Source documents] --> ING[Ingestion worker]
    ING --> EM[Embedding service]
    EM --> VS[(Vector store: HNSW / IVF)]
    ING --> META[(Postgres metadata)]
    Q[Query text] --> QEM[Query embedder]
    QEM --> SEARCH[Search service]
    SEARCH --> VS
    SEARCH --> KW[(Keyword index)]
    SEARCH --> HYB[Hybrid merger + reranker]
    HYB --> R[Results]
    SEARCH --> C[(Redis query cache)]
```

## 8. Detailed Component Design

| Component         | Responsibility                                      |
| ----------------- | --------------------------------------------------- |
| Ingestion worker  | Chunk docs, compute ID, send to embedding service   |
| Embedding service | Versioned model; batch inference; stable dimensions |
| Vector store      | ANN index + metadata payload/filters                |
| Keyword index     | Exact terms, symbols, IDs (BM25/tsvector)           |
| Search service    | Validate filters, run both searches, merge scores   |
| Hybrid merger     | Normalise dense/sparse scores (RRF) then rerank     |
| Cache             | Cache query embedding + top results briefly         |
| Reindexer         | Build new index version, swap atomically            |

**HNSW vs IVF:** HNSW gives better recall and stable query latency with high memory; IVF-PQ compresses memory but loses recall. Start with HNSW; add PQ only when memory forces it.

**Filtered search:** pre-filter by tenant during traversal where supported. If the engine only post-filters, retrieve `topK / selectivity` candidates or use partition-by-tenant indexes; otherwise a rare filter returns fewer than `topK`.

## 9. End-to-End Data Flow

1. Source document changes; ingestion worker chunks it and computes stable `chunkId`.
2. Embedding service embeds chunks with the active model version.
3. Vectors upserted into the collection; metadata written to Postgres/payload index.
4. Deletes are soft-marked then compacted so the ANN index does not retain stale neighbors.
5. Query text is embedded with the same model version; mismatch blocked by collection version.
6. Search service enforces tenant filter, runs vector search and keyword search in parallel.
7. Scores merged with reciprocal rank fusion; optional cross-encoder reranks top 50.
8. Top results returned with IDs and scores; downstream RAG uses chunk text.
9. Golden-set recall/latency measured continuously; index rebuild triggered on drift.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck             | Change                                                              | Cost / trade-off                     |
| --------- | ---------------------- | ------------------------------------------------------------------- | ------------------------------------ |
| 50        | None                   | Exact scan over a few thousand vectors                              | Simple, high recall, slow at scale   |
| 5,000     | Scan latency           | pgvector HNSW + keyword index                                       | Approximate recall, memory overhead  |
| 50,000    | Mixed filters          | Metadata indexes + query cache; hybrid search                       | More storage, tuning needed          |
| 500,000   | Index build and memory | Partition by tenant/collection, tune HNSW `efConstruction/efSearch` | Higher recall costs more RAM/latency |
| 5,000,000 | Single index too large | Sharded collections, IVF-PQ for cold data, replicas for read scale  | Lossy recall, complex rebalance      |

Do not use IVF-PQ at 50k vectors: the recall loss is unnecessary. Do not use a dedicated vector database before pgvector shows measured memory/latency pain.

## 11. Failure Scenarios and Reliability

| Scenario                         | Handling                                                              |
| -------------------------------- | --------------------------------------------------------------------- |
| Embedding model version mismatch | Store model version per collection; reject incompatible queries       |
| Delete not reflected in index    | Soft delete flag + filtered reads; periodic compaction                |
| Cross-tenant leakage             | Mandatory tenant filter in service layer; RLS/payload policy backstop |
| Recall drop after rebuild        | Shadow index + golden-set gate before swap                            |
| ANN node down                    | Replicas; degrade to keyword-only with explicit notice                |
| Query embedding service down     | Cache recent query embeddings; fallback to keyword                    |
| Hot query spam                   | Redis cache + rate limit                                              |
| Index corruption                 | Rebuild from source-of-truth documents                                |

## 12. Security Considerations

- Treat embeddings as derived sensitive data; encrypt at rest and in backups.
- Tenant ID in every write, filter and cache key.
- Authorize collection access before search/upsert/delete.
- Do not log full vectors or full metadata containing PII.
- Scope delete and reindex endpoints to admins.

## 13. Monitoring and Observability

- Metrics: index size, vector count, build time, query latency p50/p95, recall@k, filter-empty rate, cache hit rate, delete backlog.
- Alerts: recall below threshold, p95 > 100 ms, filter-empty spike, replica lag.
- Traces: `queryId` → embed → vector search → keyword search → rerank.
- Replay golden queries nightly against shadow indexes.

## 14. Architecture Trade-offs

| Decision    | Alternative         | When each wins                                                                            |
| ----------- | ------------------- | ----------------------------------------------------------------------------------------- |
| HNSW        | IVF-PQ              | HNSW for recall and predictable latency; IVF-PQ for memory-constrained corpora            |
| pgvector    | Dedicated vector DB | pgvector for moderate scale and SQL joins; dedicated for huge sharded corpora             |
| Hybrid      | Vector only         | Hybrid for exact names/IDs; vector only for pure semantic similarity                      |
| Pre-filter  | Post-filter         | Pre-filter avoids empty results; post-filter is simpler but unsafe with selective filters |
| Soft delete | Immediate delete    | Soft delete avoids index rebuild storms; immediate delete reduces stale exposure          |
| Cache       | No cache            | Cache helps repeated queries; risks stale results                                         |

## 15. Interview Follow-up Questions

1. Why can post-filtering after ANN search return fewer than `topK` results?
2. What metrics would you use to decide HNSW vs IVF-PQ?
3. How do you handle a delete when the ANN index still points to that vector?
4. Why must query and document embeddings use the same model version?
5. When would you skip a vector database entirely?

## 16. Quick Revision Notes

- Vectors are derived data; source documents remain authoritative.
- HNSW = high recall, high memory; IVF-PQ = lower memory, lower recall.
- Filter before/inside ANN traversal or a selective filter starves results.
- Hybrid = dense + keyword, merged with RRF, then rerank.
- Version embeddings and shadow-test index rebuilds with recall@k.
- Scale path: exact scan → pgvector HNSW → partitioned collections → PQ/shards.
