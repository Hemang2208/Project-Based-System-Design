# File Storage — System Design Guide

**Related:** [URL Shortener](URL_Shortener.md), [Database Scaling](../05_Scaling_And_Tradeoffs/Database_Scaling.md), [High Availability](../05_Scaling_And_Tradeoffs/High_Availability_And_Fault_Tolerance.md)

## 1. Problem Statement

Design a file upload/download service like a lightweight Google Drive: upload files, list and delete them, generate private download links, and serve files efficiently without pushing bytes through the application server.

## 2. Interview Expectations

- Presigned URLs and why raw bytes should bypass the API server.
- Object storage concepts (buckets, keys, multipart uploads, lifecycle policies).
- Metadata in a relational DB vs storing blobs in the DB.
- Large-file handling, checksums, dedupe, resumable uploads.
- Access control on generated URLs and expiry.

## 3. Requirements and Assumptions

**Functional**

- `POST /files` issues an upload URL; client PUTs bytes directly to object storage.
- `GET /files` lists the user's files with size, type, timestamps.
- `GET /files/:id/download` issues a short-lived signed download URL.
- Delete, quota enforcement, optional thumbnail generation.

**Non-functional**

- Support files up to 2 GB; upload p95 start < 200 ms.
- Download should not be limited by app-server bandwidth.
- 99.9% durability of committed objects.

**Assumptions**

- Average file 2 MB; 10% of users upload daily.
- Object storage (MinIO/S3) is available.
- Metadata must be immediately consistent; object visibility can be eventual.

**Clarifying questions**

1. Are files private or shareable? → private by default with explicit share links.
2. Do we need versioning? → v1 no, note as extension.
3. Is client-side encryption required? → no, server-side encryption at rest.
4. What is the per-user quota? → configurable, e.g. 5 GB free.

## 4. Capacity Estimation

At 50,000 users with 5,000 daily uploads × 2 MB = 10 GB/day → 3.6 TB/year.

At 500,000 users: 50,000 uploads/day = 100 GB/day → 36 TB/year.

At 5,000,000 users: 500,000 uploads/day = 1 TB/day → 365 TB/year. **The bottleneck becomes storage cost and egress bandwidth, not request QPS.** Metadata rows are tiny: 500k uploads/day × 500 B ≈ 250 MB/day, trivial for Postgres.

A 2 GB file at a 10 MB/s client connection takes ~200 s; a single request held open for 200 s would exhaust worker connections — hence direct-to-object-store uploads.

## 5. API Design

```
POST /api/v1/files
{ "filename": "design.png", "contentType": "image/png", "sizeBytes": 2097152, "sha256": "9f..." }
201 {
  "fileId": "f_123",
  "uploadUrl": "https://objects.example.com/bucket/u_1/f_123?X-Amx-Signature=...",
  "method": "PUT",
  "expiresAt": "2026-11-28T10:15:00Z",
  "headers": { "Content-Type": "image/png" }
}
```

```
PUT <uploadUrl>            # browser → object storage directly, no app server
200 ETag: "abc123"

POST /api/v1/files/f_123/complete { "etag": "abc123" }
200 { "status": "available" }

GET /api/v1/files?limit=50&cursor=...
GET /api/v1/files/f_123/download → 302 to presigned GET URL (5 min TTL)
DELETE /api/v1/files/f_123 → 204 (soft delete, lifecycle job purges object)
```

## 6. Database Design

```sql
CREATE TABLE files (
  id          UUID PRIMARY KEY,
  owner_id    UUID NOT NULL,
  object_key  TEXT NOT NULL UNIQUE,
  filename    TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes  BIGINT NOT NULL,
  sha256      CHAR(64),
  status      TEXT CHECK (status IN ('pending','available','deleted')) DEFAULT 'pending',
  bucket      TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at  TIMESTAMPTZ
);
CREATE INDEX idx_files_owner ON files(owner_id, created_at DESC) WHERE status='available';
CREATE INDEX idx_files_sha ON files(sha256) WHERE sha256 IS NOT NULL;
```

`object_key` should be deterministic: `{tenantId}/{userId}/{fileId}` — never the raw filename (path traversal, collisions, leaking names).

**[Large scale]** Partition by `owner_id` hash if metadata exceeds tens of millions of rows.

## 7. High-Level Architecture

```mermaid
flowchart LR
    B[Browser] -->|1 request upload URL| N[Nginx]
    N --> API[FastAPI / Express file service]
    API --> PG[(PostgreSQL metadata)]
    API --> OS[(MinIO / S3 object storage)]
    B -->|2 PUT bytes direct| OS
    B -->|3 complete| API
    API --> Q[(Redis queue)]
    Q --> W[Thumbnail / scan worker]
    W --> OS
    B -->|4 download URL| API
    OS --> CDN[CDN / configured delivery path]
    CDN --> B
```

## 8. Detailed Component Design

| Component      | Responsibility                                                             |
| -------------- | -------------------------------------------------------------------------- |
| File API       | Authorize, check quota, generate presigned PUT/GET, record metadata        |
| Object storage | Durably store bytes; multipart upload for large files; lifecycle rules     |
| PostgreSQL     | Authoritative metadata, ownership, status                                  |
| Workers        | Virus scan, thumbnail generation, checksum verification, lifecycle purge   |
| Redis queue    | Decouple post-upload processing from the request                           |
| CDN            | Cache public/thumbnailed assets; private files use short-lived signed URLs |

**Presigned URL rule:** the server signs the object key, expiry and allowed method with its secret. The client never receives storage credentials. Expiry should be short (5–15 min).

## 9. End-to-End Data Flow

1. Client requests upload URL with filename, size and hash.
2. API authenticates, checks quota (`SUM(size_bytes)` with a cached counter), generates `fileId` and object key.
3. API inserts a `pending` row and returns a presigned PUT URL.
4. Client PUTs bytes to object storage; progress is client-side.
5. Client calls `/complete` with ETag; API verifies object exists, computes/compares SHA-256 and sets `available`.
6. API enqueues post-processing; worker creates thumbnails and runs scans.
7. Download: API authorizes, issues a 5-minute presigned GET URL, returns 302.
8. Delete: soft-delete row immediately; lifecycle job removes the object after the grace period (e.g. 24 h) so accidental deletion is recoverable.

## 10. Progressive Scaling Strategy

| Users     | Bottleneck                       | Change                                                               | Cost / trade-off                                       |
| --------- | -------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------ |
| 50        | None                             | Single Node/Express + local MinIO + Postgres metadata                | Single node durability risk                            |
| 5,000     | App bandwidth if bytes proxied   | Presigned direct upload/download from day one                        | Requires CORS and careful URL expiry                   |
| 50,000    | Upload stalls on poor networks   | Multipart upload with resumable parts                                | More client complexity                                 |
| 500,000   | Thumbnail work blocks API        | Redis/RabbitMQ queue + workers; CDN for thumbnails                   | Eventual visibility, more infra                        |
| 5,000,000 | Storage cost and egress dominate | Tiered storage (hot/cold), lifecycle policies, regional buckets, CDN | Retrieval latency for cold tiers, data residency rules |

Even at 5M users we do not store blobs in Postgres: row bloat destroys backup/index performance and makes replication expensive.

## 11. Failure Scenarios and Reliability

| Scenario                                | Handling                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------ |
| Duplicate upload request                | Idempotency key → same `fileId` and same presigned URL                         |
| Client uploads but never calls complete | Sweeper marks pending rows older than 1 h and deletes orphan objects           |
| Complete called but object missing      | Return 409; client retries upload                                              |
| Checksum mismatch                       | Mark `failed`, delete object, alert                                            |
| Presigned URL replay                    | Short expiry + single object key; overwrites are harmless within the same file |
| Object storage outage                   | Uploads fail with 503; existing downloads via CDN may continue                 |
| DB down                                 | Do not issue URLs we cannot track; fail closed                                 |
| Quota race (parallel uploads)           | Atomic counter update in Postgres or Redis with rollback on failure            |
| Accidental delete                       | Soft delete + delayed physical purge                                           |

## 12. Security Considerations

- Presigned URLs are bearer credentials: short TTL, no logging, no embedding in public pages.
- Authorize every metadata/list/download request by `owner_id`.
- Validate content type and size server-side; never trust client-provided names.
- Scan uploads for malware before making them shareable.
- Encrypt objects at rest; enforce bucket policies that block public listing.
- Share links should be separate, revocable tokens with their own expiry.

## 13. Monitoring and Observability

- Metrics: upload starts/completions, completion ratio, bytes stored, presigned URL errors, worker queue depth, scan failure rate.
- Alerts: completion ratio < 80%, storage growth anomaly, orphan object count, 5xx from object store.
- Audit: who uploaded/downloaded/deleted which `fileId` and when.
- Cost dashboards: storage per tenant and egress per region.

## 14. Architecture Trade-offs

| Decision                   | Alternative       | When each wins                                                                           |
| -------------------------- | ----------------- | ---------------------------------------------------------------------------------------- |
| Object store + metadata DB | Blobs in Postgres | Object store wins beyond a few MB; DB blobs simplify tiny internal apps                  |
| Presigned URL              | Proxy through API | Proxy adds control and logging but wastes app bandwidth                                  |
| Soft delete                | Hard delete       | Soft delete permits recovery; hard delete is simpler and cheaper                         |
| Multipart always           | Single PUT        | Multipart for >100 MB; single PUT is simpler for small files                             |
| CDN for private files      | Signed URL only   | CDN reduces latency for public assets; private signed URLs avoid caching sensitive bytes |

## 15. Interview Follow-up Questions

1. Why not stream the file through the FastAPI server?
2. What happens if the client uploads the bytes but never calls `/complete`?
3. How would you implement resumable uploads for a 2 GB file?
4. How do you prevent one user from filling the entire bucket?
5. How do you delete a file safely across DB, object store and CDN cache?

## 16. Quick Revision Notes

- Metadata in Postgres, bytes in object storage, presigned URLs for transfer.
- Object key = tenant/user/fileId; never trust filenames.
- `pending → available → deleted` state machine; sweeper cleans orphans.
- Multipart for big files; CDN for public/thumbnail assets.
- Soft delete + lifecycle purge for recovery.
- Bottleneck at scale is storage and egress cost, not QPS.
