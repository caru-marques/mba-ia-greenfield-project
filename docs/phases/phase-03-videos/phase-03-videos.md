---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-01T14:14:36-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-07T16:00:21-03:00"
  docs/phases/phase-02-auth/phase-02-auth.md: "2026-12-01T14:14:36-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver the video upload and processing capability end-to-end: object storage (MinIO/S3) for source files and thumbnails, a BullMQ+Redis background queue with a separate FFmpeg worker, direct-to-storage presigned upload of files up to 10GB (without blocking the API), automatic metadata extraction + thumbnail generation, unique per-video URLs, and streaming (Range/206) + download — all backed by a `Video` entity tied to the channel.

---

## Step Implementations

### SI-03.1 — Dependencies, Configuration Namespaces, and Docker Compose

**Description:** Install the Phase 03 production dependencies, create the `storage` and `queue` config namespaces following the `registerAs` + Joi pattern, and add the MinIO, Redis, and video-worker services to Docker Compose.

**Technical actions:**

1. Install production dependencies in `nestjs-project/` (inside the container): `bullmq@^6.7.13`, `@nestjs/bullmq@^11.0.5`, `ioredis@^5.11.1`, `minio@^8.0.7`, `ffmpeg-static@^5.3.0`, `@ffprobe-installer/ffprobe@^2.1.2`. _(per `videos/TD-01`, `videos/TD-02`, `videos/TD-03`; `ffprobe-static` was swapped for `@ffprobe-installer/ffprobe` because it ships no `linux/arm64` binary)_
2. Create `src/config/storage.config.ts` — `registerAs('storage', ...)` reading `STORAGE_ENDPOINT` (string, default `'minio'`), `STORAGE_PORT` (number, default `9000`), `STORAGE_USE_SSL` (boolean, default `false`), `STORAGE_ACCESS_KEY` (string, required), `STORAGE_SECRET_KEY` (string, required), `STORAGE_BUCKET` (string, default `'streamtube'`), `STORAGE_UPLOAD_TTL_SECONDS` (number, default `1800`), `STORAGE_DOWNLOAD_TTL_SECONDS` (number, default `3600`). _(per `videos/TD-04`, `videos/TD-09`)_
3. Create `src/config/queue.config.ts` — `registerAs('queue', ...)` reading `REDIS_HOST` (string, default `'redis'`), `REDIS_PORT` (number, default `6379`), `QUEUE_ATTEMPTS` (number, default `3`), `QUEUE_BACKOFF_TYPE` (string, default `'exponential'`), `QUEUE_BACKOFF_DELAY_MS` (number, default `5000`). The queue name is **not** a config var: it is the shared constant `VIDEO_PROCESSING_QUEUE` in `src/queue/queue.constants.ts`, so the API producer and the worker consumer reference the exact same name. _(per `videos/TD-01`, `videos/TD-07`)_
4. Update `src/config/env.validation.ts` (add every new variable to the Joi schema — `STORAGE_ACCESS_KEY`/`STORAGE_SECRET_KEY` required, others with defaults) and `.env.example`. Add to `nestjs-project/compose.yaml`: a `minio` service (image `minio/minio`, `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD`, port `9000`, `mc`/healthcheck), a `redis` service (image `redis:7-alpine`, port `6379`, healthcheck), and a `video-worker` service (same image as `nestjs-api`, command booting the worker entrypoint — see SI-03.6) with `depends_on` on `db`, `redis`, and `minio`. All hosts are Compose service names (`minio`, `redis`, `db`) — never `localhost`.

**Tests:** _(empty — Infra; exercised indirectly by the SI-03.3/03.4 integration tests that boot against real MinIO/Redis)_

**Dependencies:** none

**Acceptance criteria:**

- Application boot fails with a Joi error when `STORAGE_ACCESS_KEY` or `STORAGE_SECRET_KEY` is missing; the existing E2E `GET /` still returns 200 when they are provided.
- `docker compose up -d` brings up `minio`, `redis`, and `video-worker` alongside `db`/`nestjs-api`/`mailpit`, all `running`.
- `minio` is reachable from the API container at host `minio:9000`, and `redis` at `redis:6379`.

---

### SI-03.2 — Video Entity and Migration

**Description:** Create the `Video` entity (many-to-one to `Channel`) with the unique-URL slug and the status lifecycle, and generate the `CreateVideos` migration.

**Technical actions:**

1. Create `src/videos/entities/video.entity.ts` — `@Entity('videos')` with columns: `id` (uuid PK generated), `slug` (varchar(16), unique, not null), `channel_id` (uuid FK → `channels.id`, not null), `title` (varchar(255), not null), `original_filename` (varchar(255), nullable), `status` (enum `video_status`: `draft`, `processing`, `ready`, `error`; default `draft`), `storage_key` (varchar, nullable), `thumbnail_key` (varchar, nullable), `duration_seconds` (integer, nullable), `metadata` (jsonb, nullable), `error_message` (text, nullable), `created_at`/`updated_at` (auto). Define `@ManyToOne(() => Channel)` with `@JoinColumn({ name: 'channel_id' })` (unidirectional — the inverse `videos` relation is added in Fase 04, keeping `ChannelsModule` untouched). _(per `videos/TD-05`, `videos/TD-07`, `videos/TD-08`)_
2. Generate `src/database/migrations/<timestamp>-CreateVideos.ts` via `npm run migration:generate` and review: `slug` UNIQUE index, FK `channel_id → channels.id` with `ON DELETE CASCADE`, the `video_status` enum type, and the `duration_seconds`/`metadata` nullable columns.
3. Create `src/videos/videos.module.ts` — `VideosModule` with `TypeOrmModule.forFeature([Video])`; export `TypeOrmModule`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: constraints, defaults, enum | `src/videos/entities/video.entity.integration-spec.ts` |
| Migration | Integration: apply/revert | `src/database/migrations.integration-spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `npm run migration:run` creates the `videos` table with the `slug` UNIQUE index, the FK to `channels`, and the `video_status` enum.
- Inserting two videos with the same `slug` fails with a unique-constraint violation.
- A video with an invalid `status` value is rejected by the enum constraint.
- `duration_seconds`, `metadata`, `thumbnail_key`, and `error_message` are nullable; `status` defaults to `draft`.

---

### SI-03.3 — Storage Service (bucket + presigned URLs)

**Description:** Implement the S3/MinIO client wrapper — bucket bootstrap, presigned upload/download URLs, object removal, and download-to-file for the worker.

**Technical actions:**

1. Create `src/storage/storage.service.ts` — `StorageService` injecting `storageConfig.KEY`. In `onModuleInit`, build a `Minio.Client` (`{ endPoint, port, useSSL, accessKey, secretKey }`) and ensure the bucket exists (`bucketExists`/`makeBucket`). Implement `getUploadUrl(storageKey): Promise<{ url, expiresAt }>` via `presignedPutObject(bucket, storageKey, uploadTtl)`. _(per `videos/TD-02`, `videos/TD-04`, `videos/TD-09`)_
2. Implement `getStreamUrl(storageKey): Promise<string>` via `presignedGetObject(bucket, storageKey, downloadTtl)` and `getDownloadUrl(storageKey, filename): Promise<string>` via `presignedGetObject(..., { 'response-content-disposition': \`attachment; filename="${filename}"\` })`. _(per `videos/TD-06`)_
3. Implement `removeObject(storageKey): Promise<void>` and `downloadToTemp(storageKey): Promise<string>` (streams the object to a local temp file for FFmpeg processing, returns the path). _(per `videos/TD-03`, `videos/TD-07`)_
4. Create `src/storage/storage.module.ts` — `StorageModule` providing/exporting `StorageService`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Unit: presign/remove branch logic (mock Minio client) | `src/storage/storage.service.spec.ts` |
| `StorageService` | Integration: real MinIO presign PUT/GET, remove | `src/storage/storage.service.integration-spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `getUploadUrl` returns a URL that accepts a direct `PUT` of a file to `videos/<slug>/source.<ext>` without going through the API.
- `getStreamUrl` returns a URL that serves the object (honoring `Range` → `206`), and `getDownloadUrl` returns a URL whose response carries `Content-Disposition: attachment`.
- Bucket `streamtube` is created idempotently on module init; `removeObject` deletes the key.

---

### SI-03.4 — Queue Module (producer + message contract)

**Description:** Wire BullMQ (`BullModule.forRootAsync` from `queueConfig`), register the `video-processing` queue, and implement the producer that enqueues the `video.process` message.

**Technical actions:**

1. Create `src/queue/queue.module.ts` — `QueueModule` with `BullModule.forRootAsync({ inject: [queueConfig.KEY], useFactory: cfg => ({ connection: { host: cfg.redisHost, port: cfg.redisPort } }) })` and `BullModule.registerQueue({ name: QUEUE_NAME })`; export `BullModule`. _(per `videos/TD-01`)_
2. Create `src/queue/video-queue.service.ts` — `VideoQueueService` injecting `@InjectQueue(QUEUE_NAME)`. Implement `enqueueProcessVideo(videoId: string): Promise<void>` calling `queue.add('video.process', { videoId }, { attempts, backoff: { type, delay }, removeOnComplete: true, removeOnFail: false })`. _(per `videos/TD-01`, `videos/TD-07`)_
3. Export `QueueModule` and `VideoQueueService` for consumption by `VideosModule` and the worker.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `QueueModule` | Unit: compiles with BullModule.forRootAsync/registerQueue | `src/queue/queue.module.spec.ts` |
| `VideoQueueService` | Unit: enqueues `video.process` with retry options (mock Queue) | `src/queue/video-queue.service.spec.ts` |
| `VideoQueueService` | Integration: job lands in real Redis with correct name/options | `src/queue/video-queue.service.integration-spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `enqueueProcessVideo(videoId)` adds a `video.process` job with payload `{ videoId }`, `attempts: 3`, exponential backoff, `removeOnComplete: true`, `removeOnFail: false`.
- The job is retrievable from Redis via a `Queue` instance in the integration test.

---

### SI-03.5 — Upload Flow (create → presigned URL → confirm → enqueue)

**Description:** Implement the upload endpoints: pre-register the video as `draft` and return a presigned upload URL, read the video (status), and confirm completion to enqueue processing. The 10GB file never touches the API.

**Technical actions:**

1. Create `src/videos/dto/create-video.dto.ts` — `CreateVideoDto` with `title` (`@IsString() @IsNotEmpty() @MaxLength(255)`) and `filename` (`@IsString() @IsNotEmpty() @MaxLength(255)`). _(per `videos/TD-02`; validation via inherited `phase-02-auth/TD-06`)_
2. Create `src/videos/videos.service.ts` — `VideosService` injecting `Repository<Video>`, `ChannelsService` (or `Repository<Channel>`), `StorageService`, and `VideoQueueService`. Implement `create(userId, dto)`: resolve the caller's channel, generate `slug` via `crypto.randomBytes(12).toString('base64url')`, derive `storage_key = videos/<slug>/source.<ext>` from `filename`, call `storageService.getUploadUrl(storage_key)`, persist `Video` with `status: 'draft'`, return `{ id, slug, title, status, uploadUrl, uploadExpiresAt }`. _(per `videos/TD-02`, `videos/TD-04`, `videos/TD-05`, `videos/TD-07`)_
3. Implement `findOneForOwner(userId, videoId)` (404 when the video does not exist or is not owned by the caller's channel) and `confirm(userId, videoId)`: assert `status === 'draft'` (else `VIDEO_NOT_IN_DRAFT`), set `status = 'processing'`, call `videoQueueService.enqueueProcessVideo(videoId)`, return `{ id, slug, status: 'processing' }`. _(per `videos/TD-07`)_
4. Create `src/videos/exceptions/` — `VideoNotFoundException`, `VideoNotInDraftException`, `VideoNotReadyException` extending the phase-02 `DomainException` base (carry the `VIDEO_NOT_FOUND`/`VIDEO_NOT_IN_DRAFT`/`VIDEO_NOT_READY` codes; `STORAGE_ERROR`/`QUEUE_ERROR` are thrown from `StorageService`/`VideoQueueService`). _(per `videos/TD-07`, `phase-02-auth/TD-07`)_
5. Create `src/videos/videos.controller.ts` — `VideosController` with route prefix `'videos'`: `@Post()` (201, auth, owner), `@Get(':id')` (200, auth, owner), `@Post(':id/confirm')` (202, auth, owner). All use `@CurrentUser()` to identify the channel owner.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` | Unit: create/confirm branch logic (mock repo/storage/queue) | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration: draft persisted + presigned URL + confirm enqueues | `src/videos/videos.service.integration-spec.ts` |
| `CreateVideoDto` | E2E: validation wiring | `test/videos.e2e-spec.ts` |
| `VideosController` | E2E: create/confirm/status endpoints | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.2, SI-03.3, SI-03.4

**Acceptance criteria:**

- `POST /videos` with valid `title`/`filename` returns `201` with `{ id, slug, title, status: 'draft', uploadUrl, uploadExpiresAt }`; the video is persisted with `status = 'draft'` and a 16-char `slug`.
- The returned `uploadUrl` is a presigned `PUT` URL targeting `videos/<slug>/source.<ext>` — the API never receives the file bytes (no 10GB through the API).
- `POST /videos/:id/confirm` on a `draft` video returns `202` with `status: 'processing'` and enqueues a `video.process` job.
- `POST /videos/:id/confirm` on a non-`draft` video returns `409 VIDEO_NOT_IN_DRAFT`.
- `GET /videos/:id` returns the video's current `status`/`slug` for the owner; a non-owner or unknown id returns `404 VIDEO_NOT_FOUND`.

---

### SI-03.6 — Video Worker (consume → ffprobe → ffmpeg thumbnail → update DB)

**Description:** Implement the standalone worker: a `@Processor` consumer that downloads the source, extracts duration/metadata with ffprobe, generates a thumbnail with ffmpeg, persists the result, and marks the video `ready`.

**Technical actions:**

1. Create `src/videos/worker/ffmpeg.util.ts` — `probeMetadata(sourcePath): Promise<{ durationSeconds, streams }>` invoking `@ffprobe-installer/ffprobe` via `child_process.execFile` with `-print_format json -show_format -show_streams` and `JSON.parse` of stdout; `generateThumbnail(sourcePath, outputPath): Promise<void>` invoking `ffmpeg-static` via `execFile` with `-ss 1 -i <src> -vf scale=1280:-2 -frames:v 1 <out>`. Use `promisify(execFile)` and export the two helpers for testability. _(per `videos/TD-03`, `videos/TD-08`, `videos/TD-09`)_
2. Create `src/videos/worker/video-processing.consumer.ts` — `@Processor(QUEUE_NAME) extends WorkerHost`. In `process(job)`: read the `Video` by `job.data.videoId`; `downloadToTemp(storage_key)`; `probeMetadata(tempFile)` for duration + streams (codec/resolution/bitrate); `generateThumbnail(tempFile, thumbPath)`; upload the thumbnail to `thumbnails/<slug>.jpg`; update the video (`duration_seconds`, `metadata`, `thumbnail_key`, `status: 'ready'`); clean up the temp files. _(per `videos/TD-03`, `videos/TD-08`, `videos/TD-09`)_
3. Create `src/videos/worker/video-worker.module.ts` — imports `ConfigModule`, `TypeOrmModule.forRootAsync` (reuse `databaseConfig`), `BullModule.forRootAsync` + `registerQueue`, `StorageModule`, and `VideosModule`; provides `VideoProcessingConsumer`. _(per `videos/TD-03`)_
4. Create `src/worker.ts` — standalone bootstrap `NestFactory.createApplicationContext(VideoWorkerModule)`, enabling the queue processor. Point the `video-worker` Compose service command at `node dist/worker.js`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `FfmpegUtil` | Unit: execFile arg building + JSON.parse (mock execFile) | `src/videos/worker/ffmpeg.util.spec.ts` |
| `VideoProcessingConsumer` | Unit: pipeline + status transition (mock ffmpeg util/storage) | `src/videos/worker/video-processing.consumer.spec.ts` |
| `VideoProcessingConsumer` | Integration: real ffmpeg on a small fixture → duration + thumbnail + `ready` | `src/videos/worker/video-processing.consumer.integration-spec.ts` |

**Dependencies:** SI-03.2, SI-03.3, SI-03.4

**Acceptance criteria:**

- Consuming a `video.process` job for a small fixture video persists `duration_seconds` (>0), a `metadata` jsonb with codec/resolution, a `thumbnail_key` (`thumbnails/<slug>.jpg`), and `status: 'ready'`.
- The thumbnail object exists in MinIO and is a valid JPEG no wider than 1280px.
- The worker runs as a separate container (`video-worker`), not inside the API process.

---

### SI-03.7 — Streaming and Download (Range/206 + presigned GET redirect)

**Description:** Implement the public streaming and download endpoints that redirect to a short-lived presigned GET URL; MinIO serves `Range`/`206` natively and honors `Content-Disposition: attachment` for download.

**Technical actions:**

1. In `VideosController`, add `@Public() @Get(':slug/stream')` — resolve the video by `slug`; if missing return `404 VIDEO_NOT_FOUND`; if `status !== 'ready'` return `409 VIDEO_NOT_READY`; otherwise `302` to `storageService.getStreamUrl(storage_key)`. _(per `videos/TD-06`)_
2. Add `@Public() @Get(':slug/download')` — same resolution, then `302` to `storageService.getDownloadUrl(storage_key, original_filename)`. _(per `videos/TD-06`)_
3. Add the `@Public()` markers so the global JWT guard does not block anonymous playback (watching is free per the project overview).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosController` | E2E: stream/download redirect + `Range` → `206` via real MinIO | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.2, SI-03.3

**Acceptance criteria:**

- `GET /videos/:slug/stream` for a `ready` video returns `302` with a `Location` pointing at MinIO; following it (with a `Range` header) returns `206 Partial Content`.
- `GET /videos/:slug/download` returns `302` whose target responds with `Content-Disposition: attachment`.
- `GET /videos/:slug/stream` for an unknown slug returns `404 VIDEO_NOT_FOUND`; for a non-`ready` slug returns `409 VIDEO_NOT_READY`.

---

### SI-03.8 — Status Lifecycle and Failure Handling (retry/dead-letter)

**Description:** Make the `draft → processing → ready/error` transitions explicit and safe: on final failure the worker marks the video `error` with a message and retains the source file; retries and the dead-letter (failed set) are BullMQ's.

**Technical actions:**

1. In `VideoProcessingConsumer.process`, wrap the pipeline in try/catch: on failure, set `status = 'error'`, persist `error_message` from the thrown `Error`, re-throw so BullMQ applies its `attempts`/backoff policy; do not delete the source file. _(per `videos/TD-07`)_
2. Configure `removeOnFail: false` (SI-03.4) so exhausted jobs remain inspectable in the failed set (dead-letter), and log `worker.on('error')` to avoid silent worker stalls. _(per `videos/TD-01`, `videos/TD-07`)_
3. Verify the transition invariants in `VideosService`: `confirm` only from `draft`; the worker only ever moves `processing → ready|error`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingConsumer` | Unit: processor throw → `status: 'error'` + `error_message` | `src/videos/worker/video-processing.consumer.spec.ts` |
| `VideoProcessingConsumer` | Integration: exhausted job lands in failed set | `src/videos/worker/video-processing.consumer.integration-spec.ts` |

**Dependencies:** SI-03.6

**Acceptance criteria:**

- A processor that throws transitions the video to `status: 'error'` with a non-empty `error_message`, and the source object remains in storage.
- After `attempts` retries, the job is in the BullMQ failed set (dead-letter), not retried indefinitely.
- No transition path exists from `draft` directly to `ready`, or from `ready`/`error` back to `processing` (invariants enforced by the service/consumer logic).

---

### SI-03.9 — E2E Flow and Quality Closure

**Description:** Tie the whole phase together with an end-to-end test exercising the real Compose infra (MinIO + Redis + Postgres + worker), and close the Definition of Done.

**Technical actions:**

1. Create `test/videos.e2e-spec.ts` — full flow: register → `POST /videos` → presigned `PUT` of a small fixture directly to MinIO → `POST /videos/:id/confirm` → wait for the worker → assert `GET /videos/:id` shows `ready` with duration + thumbnail → `GET /videos/:slug/stream` and `download` redirect correctly. _(per `videos/TD-02`, `videos/TD-03`, `videos/TD-06`, `videos/TD-07`)_
2. Run the full Definition of Done inside the container: `npm test -- --runInBand`, `npm run test:e2e`, `npx tsc --noEmit`, `npm run lint` (resolve the pre-existing Phase 02 lint debt tracked in PLAN.md as a separate task before declaring done).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Full upload→process→stream flow | E2E: real MinIO + Redis + worker | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.5, SI-03.6, SI-03.7, SI-03.8

**Acceptance criteria:**

- The E2E flow passes against the real Compose infra (no mocks for MinIO/Redis/FFmpeg).
- Full suite green, `npx tsc --noEmit` exits 0, `npm run lint` clean.

---

## Technical Specifications

### Data Model

#### Video

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK, generated | |
| slug | varchar(16) | unique, not null | Unique URL identifier — `crypto.randomBytes(12).toString('base64url')` |
| channel_id | uuid | FK → channels.id, not null | Owning channel |
| title | varchar(255) | not null | Display title |
| original_filename | varchar(255) | nullable | Original upload name (used for `Content-Disposition`) |
| status | enum | not null, default `draft`; values `draft`, `processing`, `ready`, `error` | PostgreSQL enum `video_status` |
| storage_key | varchar | nullable | `videos/<slug>/source.<ext>` |
| thumbnail_key | varchar | nullable | `thumbnails/<slug>.jpg` |
| duration_seconds | integer | nullable | Promoted typed column (TD-08) |
| metadata | jsonb | nullable | ffprobe output (codec, resolution, bitrate, streams) |
| error_message | text | nullable | Final failure reason |
| created_at | timestamp | not null, auto-generated | |
| updated_at | timestamp | not null, auto-generated | |

**Relations:** Video → Channel (many-to-one, unidirectional via `channel_id`; the inverse `Channel.videos` is added in Fase 04)
**Indexes:** `(slug)` — unique, `(channel_id)` — FK

---

### API Contracts

#### POST /videos (SI-03.5)

**Request headers:**
- Authorization: Bearer `<access_token>`

**Request body:**
- title: string, required — max 255 characters
- filename: string, required — original file name (extension derives the storage key)

**Response 201:**
- id: string (uuid)
- slug: string (16-char URL identifier)
- title: string
- status: string (`"draft"`)
- uploadUrl: string (presigned PUT URL to `videos/<slug>/source.<ext>`)
- uploadExpiresAt: string (ISO timestamp, ~30 min TTL)

**Error responses:**
- 401: missing/invalid access token
- 400 VALIDATION_ERROR: body fails schema validation
- 404 CHANNEL_NOT_FOUND: caller has no channel (inherited from phase-02)

#### GET /videos/:id (SI-03.5)

**Request headers:**
- Authorization: Bearer `<access_token>`

**Response 200:**
- id, slug, title, status, duration_seconds, metadata, thumbnail_key, storage_key, error_message, created_at, updated_at

**Error responses:**
- 401: missing/invalid access token
- 404 VIDEO_NOT_FOUND: id does not exist or is not owned by the caller's channel

#### POST /videos/:id/confirm (SI-03.5)

**Request headers:**
- Authorization: Bearer `<access_token>`

**Response 202:**
- id: string (uuid)
- slug: string
- status: string (`"processing"`)

**Error responses:**
- 401: missing/invalid access token
- 404 VIDEO_NOT_FOUND: id does not exist or is not owned by the caller's channel
- 409 VIDEO_NOT_IN_DRAFT: `status !== 'draft'`
- 500 QUEUE_ERROR: failed to enqueue the processing job

#### GET /videos/:slug/stream (SI-03.7)

**Response 302:** `Location: <presigned GET URL>` — MinIO honors `Range` → `206`.

**Error responses:**
- 404 VIDEO_NOT_FOUND: slug does not exist
- 409 VIDEO_NOT_READY: `status !== 'ready'`

#### GET /videos/:slug/download (SI-03.7)

**Response 302:** `Location: <presigned GET URL with response-content-disposition: attachment; filename="<original_filename>">`.

**Error responses:**
- 404 VIDEO_NOT_FOUND: slug does not exist
- 409 VIDEO_NOT_READY: `status !== 'ready'`

#### Validation Rules — Video Creation

| Field | Rule | Error message |
|-------|------|---------------|
| title | Non-empty, max 255 characters | title must be shorter than or equal to 255 characters |
| filename | Non-empty, max 255 characters, must end with a file extension (`.ext`) | filename must include a valid extension |

---

### Authorization Matrix

| Endpoint | Anonymous | Authenticated | Owner | Notes |
|----------|-----------|---------------|-------|-------|
| POST /videos | | | ✓ | Channel resolved from the JWT subject |
| GET /videos/:id | | | ✓ | Non-owner → 404 (existence not revealed) |
| POST /videos/:id/confirm | | | ✓ | Non-owner → 404 (existence not revealed) |
| GET /videos/:slug/stream | ✓ | ✓ | ✓ | Public playback (watching is free) |
| GET /videos/:slug/download | ✓ | ✓ | ✓ | Public download |

---

### Error Catalog

**Error response format:** `{ statusCode: number, error: string, message: string }` — inherited from `phase-02-auth/TD-07`. `error` carries the domain code; validation errors use `error: "VALIDATION_ERROR"` with an array `message`.

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| VIDEO_NOT_FOUND | 404 | Video not found | GET /videos/:id, POST /videos/:id/confirm, GET /videos/:slug/stream, GET /videos/:slug/download when the id/slug does not exist (or, for owner ops, is not owned by the caller's channel) |
| VIDEO_NOT_IN_DRAFT | 409 | Video is not in draft state | POST /videos/:id/confirm when `status !== 'draft'` |
| VIDEO_NOT_READY | 409 | Video is not ready for streaming | GET /videos/:slug/stream or download when `status !== 'ready'` |
| STORAGE_ERROR | 500 | Object storage operation failed | MinIO bucket/presign/remove/download operation throws |
| QUEUE_ERROR | 500 | Failed to enqueue processing job | BullMQ `queue.add` throws on confirm |

---

### Events/Messages

#### video.process (queue: video-processing)

**Payload:**
```json
{
  "videoId": "uuid"
}
```

**Producer:** `VideoQueueService` (nestjs-api) — enqueued on upload confirmation.

**Consumer:** `VideoProcessingConsumer` (video-worker) — `@Processor('video-processing')` (extends `WorkerHost`).

**Trigger:** `POST /videos/:id/confirm`, after the video is set to `processing`.

**Delivery semantics:** at-least-once; `attempts: 3`, exponential backoff (base 5000 ms); on exhaustion the job lands in the BullMQ failed set (dead-letter, `removeOnFail: false`) and the worker marks the video `error`. The worker reads fresh `Video` state from the DB (the payload is deliberately minimal — no stale fields in the message).

---

## Dependency Map

```
SI-03.1 (no deps)
├── SI-03.2
├── SI-03.3
└── SI-03.4

SI-03.2 + SI-03.3 + SI-03.4
└── SI-03.5

SI-03.2 + SI-03.3 + SI-03.4
└── SI-03.6
    └── SI-03.8

SI-03.2 + SI-03.3
└── SI-03.7

SI-03.5 + SI-03.6 + SI-03.7 + SI-03.8
└── SI-03.9
```

Linearized implementation order: SI-03.1 → SI-03.2, SI-03.3, SI-03.4 (parallel) → SI-03.5, SI-03.6, SI-03.7 (parallel) → SI-03.8 → SI-03.9.

## Deliverables

- [x] `Video` entity + `CreateVideos` migration (slug UNIQUE, FK to channel, `video_status` enum)
- [x] `StorageModule`/`StorageService` — bucket bootstrap + presigned PUT/GET + remove + download-to-temp
- [x] `QueueModule`/`VideoQueueService` — BullMQ `video-processing` queue + `video.process` producer with retry/dead-letter
- [x] Upload flow — `POST /videos` (draft + presigned URL), `GET /videos/:id`, `POST /videos/:id/confirm` (enqueue)
- [x] Standalone `video-worker` container — ffprobe duration/metadata + ffmpeg thumbnail + DB update
- [x] Streaming (`GET /videos/:slug/stream`, Range → 206) and download (`GET /videos/:slug/download`) via presigned GET redirect
- [x] Status lifecycle `draft → processing → ready/error` reflected in the DB, with failure handling (retry/dead-letter)
- [x] MinIO, Redis, and video-worker services in `compose.yaml`
- [x] Unit + integration + E2E tests green (`npm test -- --runInBand`, `npm run test:e2e`)
- [ ] `npx tsc --noEmit` exits 0 (done) and `npm run lint` clean (pending — pre-existing Phase 02 lint debt, out of scope; tracked in PLAN.md)
- [x] `progress.md` updated per SI, and CLAUDE.md updated with the videos module/endpoints/queue/storage
