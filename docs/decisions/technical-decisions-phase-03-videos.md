---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-07
scope_description: "Backend for video upload and processing: object storage (S3/MinIO), background processing queue, up-to-10GB upload without blocking the API, draft pre-registration, automatic metadata/thumbnail extraction with FFmpeg, unique per-video URL, and streaming/download delivery."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that delivers the `videos` module (entity + migration), the object-storage service (S3/MinIO), the queue producer, the video worker (FFmpeg), and the streaming/download endpoints.
- `next-frontend/` — out of scope for this phase: the video UI is explicitly deferred to later phases ("há um frontend no repositório, mas a interface de vídeo não faz parte do escopo desta fase"). No open decision in this document. The upload/streaming/download decisions below are backend decisions that nonetheless define an API contract the frontend will consume later.

---

## TD-01: Message Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture diagram ([software-arch.mermaid](../diagrams/software-arch.mermaid)) models a `Message Queue` between the API and the FFmpeg worker, but marks its technology as `TBD` — this is the genuinely open stack decision of the phase. The queue must deliver `video.process` jobs from the API to the worker, survive restarts, and provide retry/dead-letter semantics for failed processing. It runs in Docker Compose alongside `db` and `mailpit`. NATS and AWS SQS were also considered and rejected: SQS has no local-Docker parity (AWS-only, and the project runs everything in local Compose), and NATS core lacks native persistence/requeue without JetStream, which adds operational surface for a single-queue use case.

**Options:**

### Option A: BullMQ + Redis
- A Redis-backed job queue. `bullmq` is the queue library; `@nestjs/bullmq` is the official NestJS integration package (processors, producers, and `@Processor()` decorators). Adds a `redis` Compose service.
- **Pros:** Idiomatic NestJS path — `@nestjs/bullmq` is maintained by the NestJS team and matches NestJS 11. Built-in retries with exponential backoff, delayed jobs, priorities, and a "failed jobs" set (dead-letter equivalent) out of the box. Redis is a lightweight, single-purpose dependency that can later serve rate-limiting/caching. Minimal operational surface (no clustering/broker management) for a single-consumer pipeline. Local-Docker parity is trivial (official `redis` image).
- **Cons:** Adds a new infrastructure service (Redis) to the stack. Redis persistence requires `appendonly`/snapshotting config for true durability across restarts. If the project later needs complex routing, multiple exchanges, or huge fan-out, Redis/BullMQ is less feature-rich than a dedicated broker.

### Option B: RabbitMQ (AMQP)
- A full message broker. NestJS integrates via `@nestjs/microservices` (AMQP transport) or `amqplib`.
- **Pros:** Mature, feature-rich routing (exchanges, bindings, DLX dead-letter exchanges). Durable by default. First-class consumer acknowledgements and requeue.
- **Cons:** Heavier operational footprint (broker + management UI). The NestJS integration is via the generic `@nestjs/microservices` transport, not a purpose-built queue API like `@nestjs/bullmq` — more boilerplate for a simple worker queue. Overkill for one queue/one consumer.

### Option C: Apache Kafka
- A distributed event-streaming log, not a task queue.
- **Pros:** Extreme throughput, durable ordered log, replayable events, ecosystem maturity.
- **Cons:** Significant operational complexity (brokers, Zookeeper/KRaft, partitions). Designed for event streaming and fan-out, not request/response-style job processing with per-job retries. Requires heavy local Docker setup. Clearly disproportionate for a single-video-processing worker.

### Option D: pg-boss (PostgreSQL-backed)
- A job queue built directly on PostgreSQL (the project's existing DB).
- **Pros:** Zero new infrastructure — reuses the existing `db` service. Durable in the existing PostgreSQL. One less container to manage.
- **Cons:** Puts job-queue load (polling/skips) on the primary application database, coupling processing throughput to DB capacity. Less mature ecosystem for NestJS (no official integration; manual wiring). Missing some BullMQ niceties (rate limiting, richer scheduling). Video processing jobs are long-running; queue churn would contend with the transactional DB.

**Recommendation:** **Option A (BullMQ + Redis)** — This is the idiomatic NestJS answer: `@nestjs/bullmq` gives first-class producers/processors with retries, backoff, and a native failed-jobs (dead-letter) mechanism, matching how the phase will be implemented SI-by-SI. Redis is a small, well-understood addition that the project can reuse later. RabbitMQ and Kafka bring broker-management overhead that a single-queue processing pipeline does not justify, and pg-boss couples the queue to the transactional DB.

**Decision:** A (BullMQ + Redis)

---

## TD-02: Large-File Upload Strategy (up to 10GB)

**Scope:** Backend

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** The phase must accept files up to 10GB "sem travar o sistema" and "sem segurar a API durante o envio". Passing the file through the NestJS API (multipart/streaming) would make the API the data path for every uploaded byte, consuming connections, memory and bandwidth — this is explicitly listed as an automatic failure ("Passar o arquivo de 10GB pela API"). The upload flow is: client requests an upload → API pre-registers the video as `draft` and returns credentials/URL → client uploads directly → client confirms → API enqueues processing. The project plan's "Pontos de Atenção" additionally mentions resumability ("permita retomar em caso de falha de conexão"), which the single-shot presigned PUT does not provide.

**Options:**

### Option A: Presigned URL direct-to-storage (single PUT)
- The API issues an S3/MinIO presigned `PUT` URL (via the `minio` client's `presignedPutObject`). The client uploads the file directly to object storage. The API never sees the bytes.
- **Pros:** Keeps the 10GB data path entirely off the API — the API only issues a short-lived URL. Simple: one endpoint to create the upload, one to confirm. MinIO/S3 supports this natively. Matches the architecture (frontend ↔ storage direct relationship). Minimal server resources regardless of file size.
- **Cons:** Single-shot PUT is not resumable — a dropped connection restarts the whole upload. Large single PUTs are more sensitive to network interruption than chunked uploads.

### Option B: S3 multipart upload (presigned per-part)
- The API initiates an S3 multipart upload, presigns each part (`presignedUrl` per part), the client uploads parts (chunks), and completes the multipart. This is the standard resumable approach for large objects.
- **Pros:** Resumable — a failed part can be retried independently, satisfying the "retomar em caso de falha de conexão" note. Better throughput for very large files (parallel parts).
- **Cons:** Considerably more complex: initiate → N presigned part URLs → complete/abort orchestration, part bookkeeping, and cleanup of dangling multipart uploads. More API surface and more edge cases to test.

### Option C: Streaming upload through the API (rejected baseline)
- The API accepts the file via multipart/streaming and proxies it to storage.
- **Pros:** Simplest client contract (single `POST` with the file).
- **Cons:** The API becomes the bottleneck and data path for 10GB files — memory/connection exhaustion under load, defeats the phase's core requirement. Explicitly the wrong path.

**Recommendation:** **Option A (presigned single PUT)** for this phase — it fully satisfies the graded requirement (10GB upload without blocking the API) with the smallest, most testable surface. Option B (multipart) is the correct escalation only if resumability becomes a hard acceptance criterion; it is documented here so the trade-off is explicit and can be revisited without re-deciding the core "direct-to-storage vs through-API" question.

**Decision:** A (Presigned URL direct-to-storage)

---

## TD-03: Video Worker Runtime & FFmpeg Integration

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** After upload confirmation, a background worker must (1) extract duration/metadata with `ffprobe` and (2) generate a thumbnail from a frame with `ffmpeg`, then persist results and advance the video status. The architecture already models a separate `Video Worker` container (FFmpeg). The open choices are: how the worker process is structured (reuse NestJS DI vs a standalone script vs in-API), how FFmpeg is installed in the container, and how it is invoked (a Node wrapper like `fluent-ffmpeg` vs direct `child_process`).

**Options:**

### Option A: Separate NestJS standalone container + `ffmpeg-static`/`ffprobe-static` + direct `child_process`
- The worker is its own Compose service running a NestJS standalone context (a `main.ts`-like bootstrap that connects `BullModule`/processors) that reuses the project's modules (`ConfigModule`, `TypeOrmModule`, config namespaces). FFmpeg/ffprobe binaries are pinned via the `ffmpeg-static` and `ffprobe-static` npm packages; the processor invokes them directly with `child_process.execFile` (`ffprobe -print_format json` → `JSON.parse` for metadata; one `ffmpeg -ss 1 -vf scale=1280:-2 -frames:v 1` call for the thumbnail).
- **Pros:** Reuses the established NestJS patterns (DI, config `registerAs`, TypeORM, the `@nestjs/bullmq` processor) — consistency with the rest of the codebase and easy unit/integration testing of the processor logic. `ffmpeg-static`/`ffprobe-static` pin the binaries to the installed npm version (reproducible across Docker builds). Direct `child_process` keeps the dependency surface to the two static binaries, with full control over arguments, exit codes, and stderr — no third-party wrapper to audit or maintain.
- **Cons:** The two CLI calls are hand-rolled (`execFile` + `JSON.parse` + error handling) rather than wrapped in a promise-friendly API — roughly ~40 lines. `ffmpeg-static` downloads the binary at install time (requires the postinstall to run in the Docker build).

### Option B: Separate NestJS standalone container + `ffmpeg-static`/`ffprobe-static` + `fluent-ffmpeg`
- Same separate NestJS container and pinned binaries as Option A, but the FFmpeg/ffprobe calls go through the `fluent-ffmpeg` wrapper library.
- **Pros:** Promise-friendly, readable API for `ffprobe` metadata and thumbnail extraction; parses `ffprobe`'s JSON output for us.
- **Cons:** `fluent-ffmpeg@2.x` is **archived / no-longer-maintained** — its README states it "no longer works properly with recent ffmpeg versions" and the repo is read-only (no bug/security fixes). It adds a dependency that will never receive patches, which is inconsistent with the project's lean-dependency ethos (cf. TD-05, which chose `crypto.randomBytes` over `nanoid` for the same reason). As a thin CLI wrapper it also occasionally obscures failures.

### Option C: In-API background process (no separate container) + apt-installed FFmpeg
- The processing runs in the same `nestjs-api` container (e.g., a forked process or a processor in the API process), with FFmpeg installed via `apt-get` in the Dockerfile.
- **Pros:** One less container; no separate service wiring.
- **Cons:** Couples heavy CPU-bound FFmpeg work to the API process, risking the very "não travar o sistema" behavior the phase must avoid. Contradicts the architecture's explicit separate worker container. `apt-get`-installed FFmpeg drifts by base-image version rather than being pinned by `package.json`.

**Recommendation:** **Option A (separate NestJS standalone container + `ffmpeg-static`/`ffprobe-static` + direct `child_process`)** — the separate container is already dictated by the architecture, and reusing NestJS standalone keeps config/TypeORM/queue wiring consistent with the rest of the repo. `ffmpeg-static`/`ffprobe-static` pin the binaries to the installed npm version (reproducible across Docker builds). The FFmpeg work is only two calls (`ffprobe` metadata + one `ffmpeg` thumbnail), so `fluent-ffmpeg`'s wrapper buys little while adding an archived, unmaintained dependency (Option B); invoking the two calls directly via `child_process.execFile` is cleaner and consistent with TD-05's zero-dependency stance.

**Note:** Decision revised on 2026-12-07. The original decision favored `fluent-ffmpeg` (now Option B); it was switched to direct `child_process` after surfacing that `fluent-ffmpeg@2.x` is archived/no-longer-maintained, which the initial research had not captured. The worker-runtime (separate NestJS container) and pinned-binary (`ffmpeg-static`/`ffprobe-static`) parts of the decision are unchanged.

**Note (implementation):** The `ffprobe` binary package was swapped at implementation time from `ffprobe-static@3.1.0` to `@ffprobe-installer/ffprobe@2.1.2` — `ffprobe-static` ships binaries only for `linux/ia32`/`linux/x64`, so it fails with `spawn ffprobe ENOENT` on the project's `linux/arm64` (Apple Silicon) container. `@ffprobe-installer/ffprobe` ships per-platform optional dependencies (including `linux-arm64`) and exposes the binary path the same way. `ffmpeg-static` is unchanged.

**Decision:** A (Separate NestJS standalone + ffmpeg-static/ffprobe-static + direct child_process)

---

## TD-04: Object Storage Organization (buckets, keys, presigned usage)

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Object storage is *not* an open stack choice — the architecture fixes S3-compatible storage, run locally as MinIO in Docker (same S3 API, swappable for S3 in production). The decision here is *how to use it*: bucket layout, object key/prefix convention, and where presigned URLs are used. The storage holds two artifact types: the video source file and its generated thumbnail.

**Options:**

### Option A: Single bucket with typed key prefixes
- One bucket (e.g., `streamtube`) with key prefixes partitioning content: `videos/<slug>/source.mp4` (or `.mov`/original extension) and `thumbnails/<slug>.jpg`.
- **Pros:** Simplest bootstrap and IAM/policy story (one bucket to create and grant). Prefixes provide the logical separation without extra buckets. Easy to evolve (lifecycle rules can be scoped by prefix). MinIO-idiomatic for a single app.
- **Cons:** Coarser access-policy granularity if a future requirement needs distinct per-type permissions/lifecycle; bucket-level policy applies to everything.

### Option B: Multiple buckets (e.g., `videos` and `thumbnails`)
- Separate buckets per artifact type.
- **Pros:** Independent lifecycle and access policies per type (e.g., different retention for source vs thumbnails). Clearer permission boundaries.
- **Cons:** More buckets to bootstrap/configure in code and in dev (MinIO must be seeded with both). More config surface for no current requirement. The two types share the same owner/access model in this phase, so the separation buys nothing today.

**Recommendation:** **Option A (single bucket + typed prefixes)** — the two artifact types share the same ownership and access model in Phase 03, so a single bucket with `videos/` and `thumbnails/` prefixes is the simplest, most maintainable layout. The prefix convention (`videos/<slug>/source.*`, `thumbnails/<slug>.jpg`) keys every object to the video's unique slug, making lookup and cleanup deterministic. Presigned URLs are used for upload (`presignedPutObject`, TD-02) and for streaming/download (`presignedGetObject`, TD-06).

**Decision:** A (Single bucket + typed prefixes)

---

## TD-05: Unique Per-Video URL Identifier

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Every video needs a short, URL-safe, unique identifier that never collides (used in watch/streaming URLs). It must be generated server-side, stored in a dedicated column with a database `UNIQUE` constraint (the actual collision guarantee), and be cheap to index. The project is a CommonJS NestJS build (`module: nodenext`, no `"type": "module"` in `package.json`), which constrains library choice (see Option A).

**Options:**

### Option A: nanoid
- Purpose-built, collision-resistant, URL-safe ID generator with configurable alphabet/length.
- **Pros:** Battle-tested, widely used, URL-safe by default, compact (e.g., 11–12 chars for ~60–71 bits). Simple `nanoid()` API.
- **Cons:** Current major (`nanoid@5`) is ESM-only, which conflicts with this CommonJS NestJS build — requires pinning `nanoid@3` (older CJS line) or a dynamic `import()`. One more dependency for something Node's stdlib already does.

### Option B: cuid2 / short-uuid
- `cuid2` produces collision-resistant, roughly sortable IDs; `short-uuid` is a base57 encoding of a UUID.
- **Pros:** `cuid2` is CommonJS-compatible and designed for collision resistance at scale. `short-uuid` encodes an existing UUID into a short, URL-safe string.
- **Cons:** `cuid2` IDs are longer (~24 chars) than a slug needs to be. `short-uuid` just re-encodes a UUID — adds a dependency to shorten something already unique.

### Option C: Node `crypto.randomBytes` → base64url (zero-dependency)
- Generate the slug with the built-in `node:crypto`: `randomBytes(12).toString('base64url')` → 16 URL-safe chars (~96 bits of entropy).
- **Pros:** Zero new dependencies, CommonJS-native, no ESM/version friction. 96 bits of entropy makes collisions cryptographically negligible. The `UNIQUE` DB index is the definitive guard regardless of generator.
- **Cons:** "Hand-rolled" in the sense of not being a curated library (though it is a one-liner over the stdlib CSPRNG). Length is fixed at 16 chars for 12 bytes (can be tuned).

**Recommendation:** **Option C (Node `crypto.randomBytes` → base64url)** — the project's lean-dependency ethos and CommonJS build make the stdlib approach the cleanest fit: no ESM/version mismatch (which `nanoid@5` would hit), no dependency to audit, and collision resistance is guaranteed by the DB `UNIQUE` index plus 96 bits of entropy. `nanoid@3` is an acceptable equivalent if the team prefers a curated library, but adds a dependency for no functional gain here.

**Decision:** C (crypto.randomBytes → base64url)

---

## TD-06: Streaming & Download Delivery

**Scope:** Backend

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Playback must support HTTP `Range` requests (206 Partial Content) so a player can seek/stream without downloading the whole file, and users must be able to download. The architecture diagram models the frontend streaming directly from storage (`Rel(frontend, storage, "Streams")`), not through the API. MinIO/S3 natively serve `Range` requests and `Content-Disposition`. The decision is whether the API relays bytes (proxy) or hands the client a direct storage URL (redirect/presigned GET).

**Options:**

### Option A: Proxied streaming through the API
- The API streams the object from storage and forwards it to the client, translating `Range` headers and returning `206`.
- **Pros:** Single origin and full per-request control (authN/authZ, rate limiting) in front of every byte. Storage stays private to the backend.
- **Cons:** The API becomes the data path for every streamed/downloaded byte — for 10GB files and many concurrent viewers this reintroduces the same bottleneck the upload decision avoided. Double hop (client → API → MinIO).

### Option B: Redirect to a presigned GET (direct from storage)
- The API issues a short-lived presigned `GET` URL (`presignedGetObject`) and the client streams/downloads directly from MinIO. Streaming uses the same URL (MinIO honors `Range` → `206`); download adds `Content-Disposition: attachment` (via response-content-disposition override on presign).
- **Pros:** Keeps the data path off the API, consistent with the upload decision and the architecture diagram. MinIO handles `Range`/`206` natively. One mechanism covers both streaming and download. Offloads bandwidth and connections to storage.
- **Cons:** Access control is enforced at URL-issuance time (the presigned URL's expiry), not per-request — harder to revoke or rate-limit mid-session. The API must short-circuit the URL (expiry policy, TD-09) to limit exposure.

### Option C: Hybrid (proxy for private, presigned for public)
- Proxy only access-controlled/private videos; presigned for public ones.
- **Pros:** Combines control where needed with offloading where possible.
- **Cons:** Two code paths and a visibility concept (`public` vs `unlisted`) that belongs to Phase 04 — premature complexity in this phase.

**Recommendation:** **Option B (presigned GET redirect)** — it matches the architecture (frontend streams from storage) and the phase's core "don't make the API the data path" principle, and a single presigned GET mechanism cleanly serves both streaming (`Range` → `206`) and download (`Content-Disposition: attachment`). Option A is the fallback if a later phase introduces per-request access control (unlisted/private videos), at which point a hybrid or CDN-signed approach can be layered on without re-deciding storage.

**Decision:** B (Presigned GET redirect)

---

## TD-07: Video Status Lifecycle & Failure Handling

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The video entity must reflect a lifecycle: it is pre-registered as `draft` when the upload starts, transitions to `processing` when the worker picks it up, and ends `ready` (success) or `error` (failure). Failure semantics — retries, dead-letter, cleanup — must be defined so a failed 10GB file does not silently hang the pipeline.

**Options:**

### Option A: Minimal 4-state machine `draft → processing → ready | error`
- Four statuses exactly matching the spec ("rascunho → processando → pronto/erro"). Retries and dead-lettering are delegated to the queue (BullMQ `attempts` + exponential backoff; exhausted jobs land in the failed-jobs set). On final failure the worker marks the video `error` with an error message and keeps the stored file for debugging/retry.
- **Pros:** Minimal, matches the spec's own wording, no invented states. Reuses BullMQ's native retry/backoff/failed-set instead of building custom retry bookkeeping. Clear, testable transitions.
- **Cons:** No finer-grained states (e.g., "uploading" vs "queued") — if future phases need more observability, the enum must be extended.

### Option B: Richer lifecycle (uploading, queued, processing, ready, failed, deleted)
- A more granular state set with explicit uploading/queued states and a deleted state.
- **Pros:** More observability of the pipeline's intermediate stages.
- **Cons:** Adds states beyond the spec's stated model, more transitions to enforce/test, and complexity for no current acceptance criterion. The extra states can be added later as a migration if needed.

**Recommendation:** **Option A (minimal `draft → processing → ready/error`)** — it mirrors the spec's explicit lifecycle and delegates retry/dead-letter to the queue's native semantics (BullMQ `attempts` + backoff + failed-jobs set). Failure policy: on final failure mark `error`, persist the error message, and retain the source file (cleanup is out of scope here; deletion belongs to the video-management phase). This keeps the status column simple and the worker's responsibility focused.

**Decision:** A (draft → processing → ready/error)

---

## TD-08: Video Metadata Model

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** The worker extracts duration and technical metadata (codec, resolution, bitrate, etc.) with `ffprobe`, and this must be persisted on the `Video` entity. The choice is between a flat set of typed columns vs. a flexible JSON document for the heterogeneous fields, given TypeORM + PostgreSQL (which supports `jsonb`).

**Options:**

### Option A: Explicit typed columns for queryable fields + jsonb for the rest
- `durationSeconds` (and any other field the app queries/sorts by) as typed columns; the full `ffprobe` output (codec, resolution, bitrate, streams) as a `jsonb` column (e.g., `metadata`).
- **Pros:** Fields the app filters/sorts on are real columns (indexable, typed). The heterogeneous, non-queried technical details live in a flexible `jsonb` document — no schema churn as new formats/codecs appear. TypeORM has first-class `jsonb` support.
- **Cons:** Two places to look for "metadata" (columns + jsonb); the code must document which fields are promoted to columns and why.

### Option B: All metadata in a single jsonb document
- One `metadata` jsonb column holding duration and everything else.
- **Pros:** Simplest schema; no decision about which fields to promote.
- **Cons:** Duration (which the app will query/display) is trapped in JSON — no typed column, no easy indexing/sorting. Any field the app queries later requires a migration to promote it.

### Option C: Fully normalized flat columns (one per metadata field)
- A typed column per ffprobe field (duration, codec, width, height, bitrate, …).
- **Pros:** Maximal type safety and queryability.
- **Cons:** Schema churn — every new codec/format adds columns; the full ffprobe output is too heterogeneous to flatten fully; bloats the migration and entity for fields the app never queries.

**Recommendation:** **Option A (typed columns for queryable fields + `jsonb` for the rest)** — `durationSeconds` is promoted to a typed column (it is the one field the app and UI will query/display), while the heterogeneous technical details (codecs, resolution, bitrate, streams) live in a `jsonb` `metadata` column. This gives queryability where it matters and schema flexibility for the rest, using PostgreSQL's native `jsonb`.

**Decision:** A (Typed columns + jsonb)

---

## TD-09: Processing & Storage Policies (thumbnail spec + presigned URL expiry)

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** Two concrete policies need pinning so the worker and storage service agree on limits: the thumbnail generation spec (frame selection, target resolution, format) and the presigned URL lifetimes (how long upload and download URLs remain valid). These are cross-component contracts (cited in the worker, the storage service, and their tests).

**Options:**

### Option A: Fixed thumbnail spec + short presigned TTLs
- Thumbnail: extract one frame at a fixed early timestamp (e.g., `-ss 1s` or 10% of duration) via `ffmpeg`, scale to a max width (e.g., 1280px) preserving aspect ratio, encode JPEG. Presigned TTLs: upload ~30 min (ample for a 10GB transfer), download/streaming ~1 h (short-lived to limit exposure).
- **Pros:** Deterministic, testable thumbnail output; a single clearly-defined policy. Short download TTLs bound exposure of the streaming URL; a longer upload TTL accommodates slow 10GB transfers without being indefinite.
- **Cons:** Fixed frame may not be the most representative moment; a single thumbnail has no fallback if the frame is black/unusable.

### Option B: Configurable thumbnail (multiple frames / user-selectable) + longer TTLs
- Extract several candidate frames and pick by a heuristic (or defer to user choice later); more generous TTLs (e.g., hours for download).
- **Pros:** Better-looking thumbnail; fewer expiry-related re-requests.
- **Cons:** More worker complexity and more state; longer TTLs widen the exposure window for presigned URLs. The richer thumbnail flow overlaps with Phase 04 ("thumbnail customizada"), so building it now is premature.

**Recommendation:** **Option A (fixed thumbnail spec + short presigned TTLs)** — a fixed frame at an early timestamp scaled to a 1280px max-width JPEG is deterministic and sufficient for this phase (custom thumbnails are a Phase 04 concern), and the TTL policy (upload ~30 min, download/streaming ~1 h) balances usability against exposure. Both values are configuration (namespaced config + Joi), not hardcoded, so they can be tuned without a migration.

**Decision:** A (Fixed thumbnail spec + short TTLs)

---

## Decisions Summary

| ID | Decision | Recommendation | Choice |
|----|----------|---------------|--------|
| TD-01 | Message Queue Technology | BullMQ + Redis | A (BullMQ + Redis) |
| TD-02 | Large-File Upload Strategy (10GB) | Presigned URL direct-to-storage | A (Presigned URL direct-to-storage) |
| TD-03 | Video Worker Runtime & FFmpeg | Separate NestJS standalone + ffmpeg-static + direct child_process | A (NestJS standalone + ffmpeg-static/ffprobe-static + child_process) |
| TD-04 | Object Storage Organization | Single bucket + typed prefixes | A (Single bucket + typed prefixes) |
| TD-05 | Unique Per-Video URL Identifier | `crypto.randomBytes` → base64url | C (`crypto.randomBytes` → base64url) |
| TD-06 | Streaming & Download Delivery | Presigned GET redirect (direct from storage) | B (Presigned GET redirect) |
| TD-07 | Video Status Lifecycle & Failures | `draft → processing → ready/error` | A (`draft → processing → ready/error`) |
| TD-08 | Video Metadata Model | Typed columns + `jsonb` | A (Typed columns + `jsonb`) |
| TD-09 | Processing & Storage Policies | Fixed thumbnail spec + short TTLs | A (Fixed thumbnail spec + short TTLs) |
