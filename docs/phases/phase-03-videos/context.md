---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-01T14:14:36-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-07T16:00:21-03:00"
  docs/decisions/technical-decisions-phase-02-auth.md: "2026-12-01T14:14:36-03:00"
  docs/decisions/technical-decisions-phase-01-configuracao-base.md: "2026-12-01T14:14:36-03:00"
  docs/phases/phase-02-auth/phase-02-auth.md: "2026-12-01T14:14:36-03:00"
  docs/phases/phase-01-configuracao-base/phase-01-configuracao-base.md: "2026-12-01T14:14:36-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities**

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** A interface de vídeo no frontend (`next-frontend/`) fica diferida para fases posteriores. Gerenciamento de vídeos e canal (edição de título/descrição/categoria, thumbnail customizada, visibilidade público/unlisted, fluxo rascunho→publicação, painel do canal) é Fase 04. Comentários, likes e assinaturas são fases posteriores.

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/`

**Deferred subprojects:** `next-frontend/` — a interface de vídeo (páginas de upload, watch/streaming e download) fica diferida; este plano define apenas o contrato de API que o frontend consumirá depois.

**Sequencing notes:** Depends on Fase 01 — Configuração Base do Projeto and Fase 02 — Cadastro, Login e Gerenciamento de Conta (vídeos pertencem a um canal; autenticação/guard JWT já existentes).

**Neighbors (for boundary detection only):** Fase 02 (prior), Fase 04 — Gerenciamento de Vídeos e Canal (next).

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | technical-decisions-phase-03-videos.md | Backend | Message Queue Technology | decided | A (BullMQ + Redis) | bullmq@^6.x, @nestjs/bullmq@^11.0.5, ioredis@^5.x |
| phase-03-videos/TD-02 | technical-decisions-phase-03-videos.md | Backend | Large-File Upload Strategy (up to 10GB) | decided | A (Presigned URL direct-to-storage) | minio@^8.x |
| phase-03-videos/TD-03 | technical-decisions-phase-03-videos.md | Backend | Video Worker Runtime & FFmpeg Integration | decided | A (Separate NestJS standalone + ffmpeg-static/ffprobe-static + direct child_process) | ffmpeg-static@^5.x, @ffprobe-installer/ffprobe@^2.x |
| phase-03-videos/TD-04 | technical-decisions-phase-03-videos.md | Backend | Object Storage Organization | decided | A (Single bucket + typed prefixes) | minio@^8.x |
| phase-03-videos/TD-05 | technical-decisions-phase-03-videos.md | Backend | Unique Per-Video URL Identifier | decided | C (crypto.randomBytes → base64url) | — |
| phase-03-videos/TD-06 | technical-decisions-phase-03-videos.md | Backend | Streaming & Download Delivery | decided | B (Presigned GET redirect) | minio@^8.x |
| phase-03-videos/TD-07 | technical-decisions-phase-03-videos.md | Backend | Video Status Lifecycle & Failure Handling | decided | A (draft → processing → ready/error) | — |
| phase-03-videos/TD-08 | technical-decisions-phase-03-videos.md | Backend | Video Metadata Model | decided | A (Typed columns + jsonb) | — |
| phase-03-videos/TD-09 | technical-decisions-phase-03-videos.md | Backend | Processing & Storage Policies (thumbnail spec + presigned URL expiry) | decided | A (Fixed thumbnail spec + short TTLs) | — |

_Source files:_

- `docs/decisions/technical-decisions-phase-03-videos.md`

## Capability Coverage

| Capability | Covered by |
|------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-04, phase-03-videos/TD-09 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-07 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-03, phase-03-videos/TD-08 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-03, phase-03-videos/TD-09 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-05 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-06 |
| Download do vídeo pelo usuário | phase-03-videos/TD-06 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** BullMQ + Redis — the idiomatic NestJS path (`@nestjs/bullmq` is maintained by the NestJS team, matches NestJS 11) with built-in retries/backoff and a native failed-jobs (dead-letter) set. Redis is a small, single-purpose dependency with trivial local-Docker parity. RabbitMQ/Kafka add broker-management overhead a single-queue pipeline does not justify; pg-boss couples the queue to the transactional DB.

**Libraries:** `bullmq@^6.x`, `@nestjs/bullmq@^11.0.5`, `ioredis@^5.x`

### phase-03-videos/TD-02

**Recommendation:** Presigned URL direct-to-storage (single `PUT`) — keeps the 10GB data path entirely off the API (the API only issues a short-lived URL, the client uploads straight to MinIO). S3 multipart (Option B) is the documented escalation if resumability becomes a hard criterion; streaming through the API (Option C) is the explicitly rejected baseline.

**Libraries:** `minio@^8.x`

### phase-03-videos/TD-03

**Recommendation:** Separate NestJS standalone container + `ffmpeg-static`/`@ffprobe-installer/ffprobe` + direct `child_process` — reuses the project's DI/config/TypeORM/queue wiring in a standalone bootstrap, pins FFmpeg binaries to the npm-installed versions, and invokes the two FFmpeg calls (`ffprobe` metadata + one `ffmpeg` thumbnail) directly via `child_process.execFile`, avoiding the archived `fluent-ffmpeg` wrapper (consistent with TD-05's zero-dependency stance). `ffprobe-static` was swapped for `@ffprobe-installer/ffprobe` at implementation time because it ships no `linux/arm64` binary.

**Libraries:** `ffmpeg-static@^5.x`, `@ffprobe-installer/ffprobe@^2.x`

### phase-03-videos/TD-04

**Recommendation:** Single bucket + typed key prefixes (`videos/<slug>/source.*`, `thumbnails/<slug>.jpg`) — the two artifact types share the same owner/access model in this phase, so one bucket with prefixes is the simplest maintainable layout. Keys every object to the video's unique slug for deterministic lookup and cleanup.

**Libraries:** `minio@^8.x`

### phase-03-videos/TD-05

**Recommendation:** `crypto.randomBytes(12).toString('base64url')` (zero-dependency, ~96 bits of entropy) — avoids the ESM/version friction of `nanoid@5` in this CommonJS build; collision resistance is guaranteed by the DB `UNIQUE` index plus 96 bits of entropy.

**Libraries:** — (Node `node:crypto`)

### phase-03-videos/TD-06

**Recommendation:** Presigned GET redirect (direct from storage) — matches the architecture (frontend streams from storage) and the "don't make the API the data path" principle; a single presigned GET serves both streaming (`Range` → `206`) and download (`Content-Disposition: attachment`). Proxied streaming is the fallback if a later phase needs per-request access control.

**Libraries:** `minio@^8.x`

### phase-03-videos/TD-07

**Recommendation:** Minimal `draft → processing → ready/error` state machine — mirrors the spec's own lifecycle; retries and dead-lettering are delegated to BullMQ (`attempts` + backoff + failed-jobs set). On final failure the worker marks the video `error`, persists the error message, and retains the source file (cleanup/deletion belongs to the video-management phase).

**Libraries:** —

### phase-03-videos/TD-08

**Recommendation:** Typed columns for queryable fields + `jsonb` for the rest — `durationSeconds` is promoted to a typed column (the one field the app/UI queries and displays); the heterogeneous technical details (codec, resolution, bitrate, streams) live in a `jsonb` `metadata` column.

**Libraries:** —

### phase-03-videos/TD-09

**Recommendation:** Fixed thumbnail spec + short presigned TTLs — one frame at a fixed early timestamp scaled to a 1280px max-width JPEG (deterministic and testable; custom thumbnails are Fase 04); presigned TTLs of ~30 min (upload) and ~1 h (download/streaming) bound exposure. Both values are namespaced config + Joi, not hardcoded.

**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** `@nestjs/config` — official, core-team-maintained, guaranteed NestJS 11 compatibility; the `registerAs()` factory pattern solves the TypeORM CLI sharing problem.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Joi — first-class integration with `@nestjs/config` via `validationSchema`, zero custom wiring, native string-to-number coercion.

**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Namespaced/grouped config with `registerAs` — clear file boundaries per domain, typed injection via `ConfigType<typeof xxxConfig>`, natural scalability.

**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Shared `registerAs` factory — `data-source.ts` imports the factory, calls `dotenv.config()`, then calls the factory; zero duplication.

**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-06

**Recommendation:** class-validator + class-transformer — the documented NestJS validation approach, already used across the codebase; DTOs decorated with `@IsEmail`, `@IsString`, `@MinLength`, etc., validated by the global `ValidationPipe`.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Custom Domain Exception Filter — machine-readable error codes in the `{ statusCode, error, message }` shape that the frontend can switch on; domain errors use codes like `EMAIL_ALREADY_EXISTS`. This error format is inherited by all Phase 03 endpoints.

**Libraries:** —

### phase-02-auth/TD-02

**Recommendation:** Custom guards with `@nestjs/jwt` only (no `@nestjs/passport`) — a global `JwtAuthGuard` protects all endpoints by default, with an `@Public()` decorator to opt out. Phase 03 endpoints follow this convention: creation/confirmation/streaming/download require authentication where ownership is enforced.

**Libraries:** `@nestjs/jwt@^11.0.0`

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, validationOptions: { allowUnknown: true, abortEarly: false } })`. _(from phase 01)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function for non-DI contexts (e.g., the worker bootstrap). _(from phase 01)_
- Database connection parameters are sourced from a single `databaseConfig` factory; `TypeOrmModule.forRootAsync` is used with `autoLoadEntities: true`, `synchronize: false`. _(from phase 01)_
- Docker service names are used as hosts (`db`, `mailpit`) — never `localhost`. New services (`minio`, `redis`) follow the same rule. _(from phase 01 / CLAUDE.md)_
- Global `ValidationPipe` (`whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`) and a global `DomainExceptionFilter` mapping domain exceptions to `{ statusCode, error, message }`. _(from phase 02)_
- Global `JwtAuthGuard` protects all endpoints by default; `@Public()` opts out. `@CurrentUser()` exposes the decoded `{ sub, email }` payload. _(from phase 02)_
- Entities live under `src/<module>/entities/` with `@PrimaryGeneratedColumn('uuid')`, `@CreateDateColumn`, `@UpdateDateColumn`; migrations in `src/database/migrations/` are generated with `npm run migration:generate` and reviewed by hand. _(from phase 02)_
- Testing suffixes: `*.spec.ts` (unit), `*.integration-spec.ts` (integration against real DB/services), `*.e2e-spec.ts` (e2e via supertest). Do not mock what can be tested against real Compose infra. _(from phase 02 / testing-guide-nestjs-project)_
- Repositories are accessed via `TypeOrmModule.forFeature([...])` and `@InjectRepository(...)`; cross-module access goes through the owning module's exported service (single-responsibility). _(from phase 02)_

## Inherited Deferred Capabilities

| Capability | Status | Rationale | TD refs |
|------------|--------|-----------|---------|
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. | phase-02-auth/TD-02 |

## Non-UI / Deferred Capabilities

| Capability | Status | Rationale | TD refs |
|------------|--------|-----------|---------|
| Interface de vídeo no frontend (upload, watch/streaming, download) | deferred | `next-frontend/` is out of scope for this phase; the backend defines the API contract the frontend will consume later. | — |
| Edição de vídeos, thumbnail customizada, visibilidade público/unlisted, painel do canal | deferred | Fase 04 — Gerenciamento de Vídeos e Canal. | phase-03-videos/TD-07, phase-03-videos/TD-09 |

## Testing Requirements

Refer to the `testing-guide-nestjs-project` Skill for layer requirements per artifact type in `nestjs-project/`. Phase 03 introduces a new entity + migration (`Video`), two new services (`StorageService`, `VideoQueueService`/producer), a worker processor (FFmpeg), and the upload/confirm/stream/download endpoints — each layer is exercised by unit, integration (against real MinIO/Redis/Postgres in Compose), and E2E tests per the testing guide's pyramid. The worker's FFmpeg/ffprobe logic and the presigned-URL flow are tested against the real Compose infra, not mocked. Specific layer coverage by SI is recorded in `progress.md`.
