---
libs:
  bullmq:
    version: "^6.7.13"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-07T15:25:00-03:00"
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "/nestjs/bullmq"
    fetched_at: "2026-12-07T15:25:00-03:00"
  ioredis:
    version: "^5.11.1"
    context7_id: "/redis/ioredis"
    fetched_at: "2026-12-07T15:25:00-03:00"
  minio:
    version: "^8.0.7"
    context7_id: "/minio/minio-js"
    fetched_at: "2026-12-07T15:25:00-03:00"
  ffmpeg-static:
    version: "^5.3.0"
    context7_id: "/eugeneware/ffmpeg-static"
    fetched_at: "2026-12-07T15:25:00-03:00"
  "@ffprobe-installer/ffprobe":
    version: "^2.1.2"
    context7_id: "/SavageCore/node-ffprobe-installer"
    fetched_at: "2026-12-07T15:25:00-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-07T16:00:21-03:00"
---

# phase-03-videos — Library References

Distilled docs for the libraries decided in this phase (TD-01, TD-02, TD-03, TD-04, TD-06). Versions above are the latest stable compatible with the installed `@nestjs/core@^11.0.1` at the time of writing. `@nestjs/bullmq@^11.0.5` (not `@^12`, which peer-depends on `@nestjs/core@^12`) is pinned to match the project's NestJS 11. `bullmq@^6.x` peer-depends on `ioredis@>=5` (or `redis`), so `ioredis@^5.11.1` is the Redis client. Re-fetch when the underlying TD changes.

> Note on sourcing: the Context7 MCP server was not reachable in this session (added to `.mcp.json` but not reloaded); these references were distilled from the official documentation URLs cited per library, and the `context7_id` slugs are the canonical upstream repos for a follow-up Context7 confirmation during Etapa 3 (implementation), as required by CLAUDE.md.

## bullmq

**Source:** https://docs.bullmq.io/ (Queue, Workers, QueueEvents, Retrying-failing-jobs guides) — v6 API.

### Core API (producer + worker + events)

```typescript
import { Queue, Worker, QueueEvents, Job } from 'bullmq';

// Producer
const queue = new Queue('video-processing', { connection: { host: 'redis', port: 6379 } });
const job = await queue.add('process', { videoId: '...' }, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: true,
  removeOnFail: false, // retain failed jobs for dead-letter inspection
});

// Worker
const worker = new Worker('video-processing', async (job: Job) => {
  // processor: return value is exposed as job.returnvalue; throw to mark failed
}, { connection: { host: 'redis', port: 6379 }, concurrency: 1 });

worker.on('completed', (job, returnvalue) => { /* ... */ });
worker.on('failed', (job, error) => { /* ... */ });
worker.on('error', (err) => { /* MUST be attached or the worker may stop on error */ });

// QueueEvents (global, any worker)
const events = new QueueEvents('video-processing', { connection: { host: 'redis', port: 6379 } });
events.on('completed', ({ jobId, returnvalue }) => { /* ... */ });
events.on('failed', ({ jobId, failedReason }) => { /* ... */ });
```

### Retry / dead-letter semantics (TD-07)

- `attempts` (default `1`) opts into retries; `backoff.type` is `'exponential'` (delay = `2^(attemptsMade-1) * delay`) or `'fixed'`.
- A thrown `Error` (must be an `Error`, not a plain value) marks the job failed; on exhausting `attempts` the job lands in the failed set — the dead-letter equivalent, retained with `removeOnFail: false`.

## @nestjs/bullmq

**Source:** https://docs.nestjs.com/techniques/queues — v11 API (no `@Process()` decorator; that is `@nestjs/bull`).

### Registering queues + producers + processors

```typescript
// AppModule / VideosModule
BullModule.forRoot({ connection: { host: 'redis', port: 6379 } }); // or forRootAsync with config
BullModule.registerQueue({ name: 'video-processing' });

// Producer
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
constructor(@InjectQueue('video-processing') private queue: Queue) {}
await this.queue.add('process', { videoId }, { attempts: 3, backoff: { type: 'exponential', delay: 5000 } });

// Consumer (worker) — register as a provider
import { Processor, WorkerHost } from '@nestjs/bullmq';
@Processor('video-processing')
export class VideoProcessingConsumer extends WorkerHost {
  async process(job: Job<any, any, string>): Promise<any> {
    // switch on job.name when multiple job names share one queue
  }
}
```

- `BullModule.registerQueue({ name })` reuses the `forRoot` connection unless overridden.
- Worker-level events use `@OnWorkerEvent('completed' | 'failed' | 'error')` inside the `@Processor` class.
- Config wiring follows the project's `registerAs` pattern: `BullModule.forRootAsync({ inject: [queueConfig.KEY], useFactory: ... })`.

## ioredis

**Source:** https://github.com/redis/ioredis — Redis client used by BullMQ (`@nestjs/bullmq` installs `ioredis` alongside `bullmq`).

### Role in this phase

ioredis is not used directly by application code — it is the Redis connection layer BullMQ/`@nestjs/bullmq` use under the hood. It is installed as a peer (`bullmq@^6` peer-depends on `ioredis@>=5`) so the `redis` Compose service is the persistence backend for the queue. The only direct references are the `connection: { host: 'redis', port: 6379 }` options passed to `BullModule`/`Queue`/`Worker`.

## minio

**Source:** https://min.io/docs/minio/linux/developers/javascript/API.html and https://github.com/minio/minio-js — v8 (built-in typings since 7.1.0).

### Client + presigned URLs + bucket/object ops

```typescript
import * as Minio from 'minio';

const client = new Minio.Client({
  endPoint: 'minio',
  port: 9000,
  useSSL: false,
  accessKey: '<MINIO_ROOT_USER>',
  secretKey: '<MINIO_ROOT_PASSWORD>',
});

// Bucket bootstrap (idempotent)
if (!(await client.bucketExists('streamtube'))) {
  await client.makeBucket('streamtube', 'us-east-1');
}

// Presigned upload (TD-02) — client PUTs directly, API never sees bytes
const uploadUrl = await client.presignedPutObject('streamtube', 'videos/<slug>/source.mp4', 30 * 60); // 30 min

// Presigned streaming GET (TD-06) — Range → 206 handled natively by MinIO
const streamUrl = await client.presignedGetObject('streamtube', 'videos/<slug>/source.mp4', 60 * 60); // 1 h

// Presigned download (TD-06) — Content-Disposition: attachment via reqParams override
const downloadUrl = await client.presignedGetObject(
  'streamtube',
  'videos/<slug>/source.mp4',
  60 * 60,
  { 'response-content-disposition': `attachment; filename="<slug>.mp4"` },
);

// Removal / existence
await client.removeObject('streamtube', 'videos/<slug>/source.mp4');
const stat = await client.statObject('streamtube', 'videos/<slug>/source.mp4'); // { size, metaData, ... }
```

- Key convention (TD-04): `videos/<slug>/source.<ext>` and `thumbnails/<slug>.jpg`, single bucket `streamtube`.
- `presignedPutObject(bucket, objectName, expirySeconds)` and `presignedGetObject(bucket, objectName, expirySeconds, reqParams)`.

## ffmpeg-static

**Source:** https://github.com/eugeneware/ffmpeg-static — v5.x.

- Installs a platform-specific static `ffmpeg` binary at `node_modules/ffmpeg-static/ffmpeg` and exposes its path as the package default export (`import ffmpegStatic from 'ffmpeg-static'`).
- The worker passes that path directly to `child_process.execFile` for thumbnail generation (TD-03 → direct `child_process`, no wrapper):

```typescript
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import ffmpegStatic from 'ffmpeg-static';

const execFileP = promisify(execFile);
// Thumbnail (TD-09): one frame at a fixed early timestamp, scaled to max width
await execFileP(ffmpegStatic!, [
  '-ss', '1', '-i', sourcePath,
  '-vf', 'scale=1280:-2', '-frames:v', '1',
  outputPath,
]);
```

## @ffprobe-installer/ffprobe

**Source:** https://github.com/SavageCore/node-ffprobe-installer — v2.x.

- Installs a platform-specific static `ffprobe` binary and exposes its path via the default export's `.path` (`import ffprobeInstaller from '@ffprobe-installer/ffprobe'`).
- The worker passes that path directly to `child_process.execFile` with `-print_format json -show_format -show_streams` and parses stdout with `JSON.parse`:

```typescript
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import ffprobeInstaller from '@ffprobe-installer/ffprobe';

const execFileP = promisify(execFile);
// Metadata (TD-08): { streams, format } — duration via format.duration
const { stdout } = await execFileP(ffprobeInstaller.path, [
  '-print_format', 'json', '-show_format', '-show_streams', sourcePath,
]);
const metadata = JSON.parse(stdout);
const durationSeconds = Math.floor(metadata.format.duration);
```

> **Why not `ffprobe-static`:** `ffprobe-static@3.1.0` ships binaries only for `linux/ia32` and `linux/x64`, so it fails with `spawn ffprobe ENOENT` on the project's `linux/arm64` (Apple Silicon) container. `@ffprobe-installer/ffprobe@2.1.2` ships per-platform optional dependencies (including `linux-arm64`) and exposes the binary path the same way, so it was swapped in at implementation time.

> **Why no `fluent-ffmpeg`:** TD-03 was revised on 2026-12-07 to drop the `fluent-ffmpeg` wrapper — it is archived/no-longer-maintained and adds a dependency for only two CLI calls that are cleaner to invoke directly via `child_process.execFile` (consistent with TD-05's zero-dependency stance).
