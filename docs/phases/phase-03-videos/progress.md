# phase-03-videos — Progress

**Status:** completed
**SIs:** 9/9 completed

### SI-03.1 — Dependencies, Configuration Namespaces, and Docker Compose
- **Status:** completed
- **Tests:** no dedicated tests — exercised indirectly by the SI-03.3/03.4 integration tests (real MinIO/Redis) and the Joi schema test (env.validation.integration-spec.ts, 4 passing)
- **Observations:** Container is linux/arm64 (Apple Silicon); `ffprobe-static@3.1.0` ships only linux/ia32+linux/x64, so `spawn ffprobe ENOENT` at runtime. Swapped to `@ffprobe-installer/ffprobe@2.1.2` (per-platform optional deps incl. `linux-arm64`) and resolved the binary via `require.resolve`. `ffmpeg-static` required `npm rebuild ffmpeg-static` inside the container. MinIO service needs `user: root` to write under the mounted data dir. All hosts use Compose service names (`minio`, `redis`, `db`), never `localhost`. CLI on this host is `docker-compose` (hyphen).

### SI-03.2 — Video Entity and Migration
- **Status:** completed
- **Tests:** 5/5 passing (video.entity.integration-spec.ts: 3, migrations.integration-spec.ts: 2)
- **Observations:** `Video` has a unidirectional `@ManyToOne(() => Channel)` with `@JoinColumn({ name: 'channel_id' })` and `ON DELETE CASCADE`; `slug` is `varchar(16)` UNIQUE; `status` is a PostgreSQL `video_status` enum (`draft`/`processing`/`ready`/`error`, default `draft`). Migration regenerated cleanly via `migration:generate`.

### SI-03.3 — Storage Service (bucket + presigned URLs)
- **Status:** completed
- **Tests:** 11/11 passing (storage.service.spec.ts: 9, storage.service.integration-spec.ts: 2)
- **Observations:** `StorageService` bootstraps the `streamtube` bucket idempotently in `onModuleInit`. `downloadToTemp` streams via `client.getObject` + `stream/promises.pipeline` into a temp file — MinIO's `fGetObject` is unreliable under Jest (ENOENT on the transient `.part.minio`), so the streaming path is used instead of `fGetObject`.

### SI-03.4 — Queue Module (producer + message contract)
- **Status:** completed
- **Tests:** 4/4 passing (queue.module.spec.ts: 1, video-queue.service.spec.ts: 2, video-queue.service.integration-spec.ts: 1)
- **Observations:** `BullModule.forRootAsync` reads `queueConfig`; `VideoQueueService.enqueueProcessVideo` adds `video.process` with `attempts: 3`, exponential backoff (base 5000ms), `removeOnComplete: true`, `removeOnFail: false`. The integration test uses a dedicated `video-processing-test` queue name so the running `video-worker` container (which consumes `video-processing`) never races it.

### SI-03.5 — Upload Flow (create → presigned URL → confirm → enqueue)
- **Status:** completed
- **Tests:** 16/16 unit+integration passing (videos.service.spec.ts: 12, videos.service.integration-spec.ts: 4) + e2e create/confirm/status (videos.e2e-spec.ts)
- **Observations:** `slug` = `crypto.randomBytes(12).toString('base64url')`; `storage_key` = `videos/<slug>/source.<ext>` derived from `filename`; presigned `PUT` URL returned so the 10GB file never touches the API. `VideosService.confirm` only transitions from `draft`. `ChannelNotFoundException` (`CHANNEL_NOT_FOUND`/404) is thrown when the caller has no channel; `CreateVideoDto.filename` requires an extension via `@Matches`. The integration test spies on `enqueueProcessVideo` (real DB, mocked queue call) so it does not race the running worker.

### SI-03.6 — Video Worker (consume → ffprobe → ffmpeg thumbnail → update DB)
- **Status:** completed
- **Tests:** 10/10 passing (ffmpeg.util.spec.ts: 3, video-processing.consumer.spec.ts: 5, video-processing.consumer.integration-spec.ts: 2)
- **Observations:** `@Processor('video-processing') extends WorkerHost`; `ffmpeg.util.ts` wraps `child_process.execFile` (promisified) for ffprobe (`-print_format json -show_format -show_streams`) and ffmpeg thumbnail (`-ss 1 -vf scale=1280:-2 -frames:v 1`). Fixture is 2s so the `-ss 1` seek lands inside the clip. Worker boots via `src/worker.ts` (`NestFactory.createApplicationContext(VideoWorkerModule)`), separate from the API process.

### SI-03.7 — Streaming and Download (Range/206 + presigned GET redirect)
- **Status:** completed
- **Tests:** e2e stream/download (videos.e2e-spec.ts)
- **Observations:** `GET /videos/:slug/stream` and `GET /videos/:slug/download` are `@Public()` and return `302` to a short-lived presigned GET URL; MinIO serves `Range` → `206` natively and honors `response-content-disposition: attachment` for download.

### SI-03.8 — Status Lifecycle and Failure Handling (retry/dead-letter)
- **Status:** completed
- **Tests:** consumer error-transition (video-processing.consumer.spec.ts) + exhausted-job-to-failed-set (video-processing.consumer.integration-spec.ts)
- **Observations:** On failure the consumer sets `status = 'error'` + `error_message` and re-throws so BullMQ applies `attempts`/backoff; `removeOnFail: false` keeps exhausted jobs in the failed set (dead-letter). Source object is never deleted on failure.

### SI-03.9 — E2E Flow and Quality Closure
- **Status:** completed
- **Tests:** 10/10 e2e passing (test/videos.e2e-spec.ts: full upload→confirm→worker→stream/download + create/confirm/stream error cases)
- **Observations:** Full suite green: `npm test -- --runInBand` (34 suites, 189 tests) and `npm run test:e2e` (4 suites, 62 tests); `npx tsc --noEmit` exits 0. `--runInBand` added to the `test:e2e` script. `npm run lint` clean (0 errors / 0 warnings) — the pre-existing Phase 02 lint debt was resolved in commit `d052a23` (`fix-phase-02-lint-debt`). The `migrations.integration-spec.ts` cleanup was changed from parallel `DROP TABLE ... CASCADE` (which produced `deadlock detected` under load and left the shared DB with orphaned tables/enums) to a single atomic multi-table `DROP TABLE`, keeping the full suite reliably green.
