# Plano — Fase 03: Upload e Processamento de Vídeos

> Continuando o StreamTube com IA. Backend + worker + infraestrutura + artefatos do processo.
> Fonte da especificação: `especific.md`.

---

## Observações iniciais (achados do estado atual do repositório)

Estas observações precisam ser registradas e resolvidas no decorrer do plano:

1. **A branch `dev` não existe** — o repositório só tem `main` (e `origin/main`). O Git Flow do projeto exige `dev` como branch de integração e `feature/*` saindo dela. Vai ser preciso criar `dev` primeiro (ver Etapa 0).
2. **O MCP `context7` não está configurado** — o [.mcp.json](.mcp.json) só traz `postgres`, mas o CLAUDE.md exige consultar a doc oficial via context7. Precisa ser resolvido no setup (ver Etapa 0).
3. **O [compose.yaml](nestjs-project/compose.yaml) hoje só tem `nestjs-api`, `db` e `mailpit`** — object storage, fila e worker serão serviços novos a adicionar (ver Etapa 3, SI-03.1).
4. **Nome da pasta da fase:** o enunciado pede exatamente `docs/phases/phase-03-videos/`. As fases anteriores usam outros padrões (`phase-02-auth`, `phase-01-configuracao-base`) — seguir o nome pedido, sem trocar.
5. **A fila é a decisão de stack genuinamente aberta** ("TBD" no diagrama de arquitetura). Object storage **não** é decisão aberta: o projeto já aponta para S3 (MinIO local em Docker). Não confundir as duas na etapa de research.
6. **`validation.md` e `progress.md` devem manter o formato da Fase 02** (frontmatter + seções), incluindo `status: clean`, `issue_count: 0` e a contagem de testes por SI.
7. **`npm run lint` tem débito pré-existente da Fase 02** — ~150 erros / ~40 warnings, todos em arquivos de teste (`auth.service.spec.ts`, `auth.service.integration-spec.ts`, e2e), causados pelas regras type-aware do `recommendedTypeChecked` sobre mocks com `any` (mais `require-await`/`unbound-method`/`no-unused-vars`). **Decisão (Etapa 0):** rastrear como tarefa separada (ver "Tarefa pendente — `fix-phase-02-lint-debt`" ao final deste arquivo) e resolver antes do fechamento da DoD — não foi corrigido na Etapa 0. Testes/e2e/tsc estão verdes.

---

## Etapa 0 — Setup, Git Flow e linha de base

- [x] Confirmar o fork (origin já aponta para `caru-marques/mba-ia-greenfield-project`) e estar na raiz do monorepo.
- [x] **Git Flow:** `dev` e `feature/phase-03-videos` já existiam (criadas em sessão anterior, ambas a partir de `main`@`8459b2f`); `feature/phase-03-videos` é a branch atual. **Nunca** commitar direto em `main` nem em `dev`.
- [x] Subir a infra atual e confirmar a linha de base:
  - [x] `cd nestjs-project && docker compose up -d` (só infraestrutura — o `nestjs-api` fica em `tail -f /dev/null`, sem subir o servidor NestJS).
  - [x] `docker compose ps` → `nestjs-api`, `db`, `mailpit` `running`.
  - [x] `docker compose exec db pg_isready -U streamtube` → `accepting connections`.
  - [x] `docker compose exec nestjs-api npm install`.
  - [x] Migrations: `docker compose exec nestjs-api npm run migration:run` → sem pendências.
  - [x] Suíte atual: `npm test -- --runInBand` (144 passing) e `npm run test:e2e` (52 passing).
  - [x] `docker compose exec nestjs-api npx tsc --noEmit` → código 0.
  - [ ] `docker compose exec nestjs-api npm run lint` → **débito pré-existente** (ver observação 7; rastreado como tarefa separada, a resolver antes da DoD).
- [x] **MCP `context7`** adicionado ao [.mcp.json](.mcp.json) (`@upstash/context7-mcp`); requer reload do MCP/restart para valer na sessão. MCP `postgres` mantido em `localhost` (correto — roda no host via porta `5432` publicada; `db` é hostname só dentro da rede Docker).
- [x] Regras e skills revisadas (resumo gerado por agente): `.claude/rules/` (nestjs-*, typeorm-*, typescript-strict), skills `research`, `plan-context`, `plan-validate`, `plan-resolve`, `plan-build`, `plan-test-specs`, `implement` e `testing-guide-nestjs-project`.

---

## Etapa 1 — Research (decisões técnicas)

Executar a skill `research` e produzir [docs/decisions/technical-decisions-phase-03-videos.md](docs/decisions/technical-decisions-phase-03-videos.md), no mesmo formato dos TDs existentes (frontmatter + `TD-xx` com Scope/Capability/Context/Options/Pros/Cons/Recommendation/Decision). Decisões obrigatórias a fechar e justificar:

- [x] **TD — Tecnologia de fila** (a decisão de stack genuinamente aberta, hoje "TBD" no diagrama). Pesquisar opções e registrar trade-offs: BullMQ (+ Redis), RabbitMQ, Kafka, NATS, SQS, pg-boss. Justificar a escolha (o caminho mais idiomático para NestJS costuma ser BullMQ + Redis; registrar por quê). → **Decidido: BullMQ + Redis** (TD-01).
- [x] **TD — Estratégia de upload de 10GB sem travar a API**: upload direto ao storage via **URL pré-assinada** (presigned) e/ou multipart, em vez de passar o arquivo pela API. Registrar trade-offs (streaming via API vs presigned direct-to-storage vs multipart chunked). → **Decidido: presigned URL direct-to-storage** (TD-02).
- [x] **TD — Como o worker roda**: processo/container separado, e como extrai metadados e gera thumbnail com **FFmpeg/ffprobe** (fluent-ffmpeg vs exec direto; como instalar FFmpeg no container). → **Decidido: container separado NestJS standalone + ffmpeg-static/ffprobe-static + `child_process` direto** (TD-03). _Revisada na Etapa 2: o wrapper `fluent-ffmpeg` (arquivado/não mantido) foi descartado em favor de `child_process` direto._
- [x] **TD — URL única por vídeo**: estratégia de slug/identificador curto (nanoid / short-uuid / hash), colisões e índice único no banco. → **Decidido: `crypto.randomBytes` → base64url + índice UNIQUE** (TD-05).
- [x] **TD — Streaming**: requisições com `Range` / resposta `206 Partial Content`, streaming direto do storage (proxied vs redirect vs presigned GET). → **Decidido: presigned GET redirect (direto do storage)** (TD-06).
- [x] **TD — Ciclo de status do vídeo**: `draft → processing → ready/error` (e o que acontece em falha: retry, dead-letter, marcação de erro, cleanup). → **Decidido: `draft → processing → ready/error`, retry/dead-letter no BullMQ** (TD-07).
- [x] **TD — Uso do object storage** (S3/MinIO — a stack é dada): organização de buckets (ex.: `videos`, `thumbnails`), convenção de chaves/prefixos e presigned upload/download. → **Decidido: bucket único + prefixos `videos/<slug>/` e `thumbnails/<slug>`** (TD-04).
- [x] Registrar decisões auxiliares que surgirem: formato/colunas de metadados, tamanho máximo de thumbnail, políticas de expiração de presigned URL, etc. → **Decidido: metadados em colunas tipadas + `jsonb` (TD-08) e thumbnail 1280px + TTLs curtos (TD-09)**.
- [x] Garantir que **todas** as decisões tenham origem rastreável (plano do projeto ou código) — nada inventado. → Cada TD cita o bullet literal da Fase 03 em `docs/project-plan.md` (campo `Capability:`) ou o diagrama de arquitetura.

**Resultado:** 9 TDs fechadas (`status: decided`), cobrindo os 9 bullets de capability da Fase 03. Artefato entregue e commitado (`2342268`).

---

## Etapa 2 — Pipeline de planejamento (artefatos em `docs/phases/phase-03-videos/`)

Usar `docs/phases/phase-02-auth/` como referência de formato. Executar a pipeline na ordem, **iterando validate ↔ resolve até fechar `clean`**:

- [x] **`plan-context`** → [docs/phases/phase-03-videos/context.md](docs/phases/phase-03-videos/context.md) — consolidar escopo da fase, decisões herdadas, convenções a manter e dependências.
- [x] **`plan-validate`** → [docs/phases/phase-03-videos/validation.md](docs/phases/phase-03-videos/validation.md) — fechou com `status: clean` e `issue_count: 0` (todas as 9 TDs `decided`, sem gaps).
- [x] **`plan-resolve`** → [docs/phases/phase-03-videos/library-refs.md](docs/phases/phase-03-videos/library-refs.md) — libs novas fixadas com versão instalada registrada (bullmq, @nestjs/bullmq, ioredis, minio, ffmpeg-static, @ffprobe-installer/ffprobe — `ffprobe-static` trocado por `@ffprobe-installer/ffprobe` na implementação por falta de binário `linux/arm64`). O gerador de slug é `crypto.randomBytes` (zero-dep, TD-05). **Nota:** o MCP context7 estava adicionado ao `.mcp.json` mas não carregado nesta sessão — a consulta context7 obrigatória ficou registrada como pendência explícita para a Etapa 3 (implementação), conforme CLAUDE.md.
- [x] **`plan-build`** → [docs/phases/phase-03-videos/phase-03-videos.md](docs/phases/phase-03-videos/phase-03-videos.md) com:
  - [x] Step Implementations **SI-03.1 … SI-03.9** bem fatiadas.
  - [x] Technical Specifications: **Data Model**, **API Contracts**, **Authorization Matrix**, **Error Catalog** e **Events/Messages** (contrato da mensagem `video.process`).
  - [x] **Dependency Map** e **Deliverables**.
- [ ] **`plan-test-specs`** (opcional) → specs de teste, se útil para a fase. _— não necessário: os testes por SI (unit/integração/e2e) já estão especificados no plano._
- [x] Revisar criticamente cada saída antes de seguir; plano frouxo = implementação frouxa.

**Sugestão de fatiamento de SIs (ilustrativo — o fatiamento final é decisão do `plan-build`):**

- [ ] SI-03.1 — Dependências + namespaces de config (`storage`, `queue`) + serviços novos no [compose.yaml](nestjs-project/compose.yaml) (MinIO, Redis/fila, worker).
- [ ] SI-03.2 — Entidade `Video` + migration `CreateVideos`.
- [ ] SI-03.3 — Serviço de storage (buckets, presigned URL).
- [ ] SI-03.4 — Fila/eventos (producer + contratos de mensagem).
- [ ] SI-03.5 — Fluxo de upload (pré-cadastro em rascunho → presigned URL → confirmação → enfileira).
- [ ] SI-03.6 — Worker (consome job, ffprobe metadados, ffmpeg thumbnail, atualiza banco).
- [ ] SI-03.7 — Streaming (Range/206) + download.
- [ ] SI-03.8 — Ciclo de status + tratamento de falha (retry/dead-letter).
- [ ] SI-03.9 — e2e + fechamento de qualidade.

---

## Etapa 3 — Implementação (skill `implement`, SI a SI)

Conduzir pela skill `implement`, seguindo as convenções de [nestjs-project/src/auth/](nestjs-project/src/auth/) e as rules do projeto (separação de camadas, repository pattern, fila/eventos, transações). A cada SI: implementar → rodar testes do SI → só avançar com a suíte do SI verde → atualizar [docs/phases/phase-03-videos/progress.md](docs/phases/phase-03-videos/progress.md).

- [x] **SI-03.1 — Infra e dependências**
  - [x] Instalar libs novas (client MinIO/S3, lib da fila, ffmpeg-static/@ffprobe-installer/ffprobe) — **dentro do container**.
  - [x] Criar namespaces de config com `registerAs` + Joi (padrão do `auth`/`mail`).
  - [x] Adicionar ao [compose.yaml](nestjs-project/compose.yaml): serviço de object storage (MinIO), serviço da fila (Redis, se BullMQ) e serviço worker (com FFmpeg).
  - [x] Healthchecks e `depends_on` corretos, sempre com nome do serviço como host (`minio`, `redis`, `db`) — nunca `localhost`.
- [x] **SI-03.2 — Entidade `Video` + migration**
  - [x] Entidade em `src/videos/entities/` ligada ao canal (`@ManyToOne(() => Channel)`), com: id, dono (channel), título, status (`draft/processing/ready/error`), chave de storage do vídeo, chave de storage do thumbnail, duração, metadados (jsonb) e identificador único de URL (slug).
  - [x] Migration `src/database/migrations/<timestamp>-CreateVideos.ts` — revisar o SQL gerado (constraints, índice único no slug).
- [x] **SI-03.3 — Serviço de storage**
  - [x] Cliente S3/MinIO, criação de buckets, geração de **presigned URL** de upload/download, remoção de objetos.
- [x] **SI-03.4 — Fila e eventos**
  - [x] Producer/queue, definição das mensagens (`video.process` com payload do vídeo) e configuração de retry/dead-letter.
- [x] **SI-03.5 — Fluxo de upload**
  - [x] Endpoint de criação → **pré-cadastro como rascunho** ao iniciar o upload.
  - [x] Retorno de presigned URL (10GB via upload direto, sem travar a API).
  - [x] Endpoint de confirmação de upload → enfileira processamento.
- [x] **SI-03.6 — Worker de vídeo**
  - [x] Processo/container separado que consome a fila.
  - [x] Extração de duração/metadados com **ffprobe**.
  - [x] Geração de **thumbnail** a partir de um frame com **ffmpeg**.
  - [x] Persistência do resultado e atualização de status no banco.
- [x] **SI-03.7 — Streaming e download**
  - [x] Endpoint de streaming com suporte a `Range` → `206 Partial Content` (sem exigir download completo).
  - [x] Endpoint de download.
- [x] **SI-03.8 — Ciclo de status e falhas**
  - [x] Transições `draft → processing → ready/error` refletidas no banco.
  - [x] Tratamento de falha: retry, dead-letter e limpeza quando aplicável.
- [x] **Testes por SI** (conforme `.claude/rules/nestjs-testing.md` e sufixos `*.spec.ts` / `*.integration-spec.ts` / `*.e2e-spec.ts`):
  - [x] Unit para lógica pura (mocks).
  - [x] Integração com DB/serviços reais do Compose (entidades, repositories, storage, fila).
  - [x] e2e via supertest para o fluxo completo.
  - [x] **Não mockar** o que dá para testar de verdade com a infra do Compose (MinIO, fila, worker).
- [x] Atualizar [docs/phases/phase-03-videos/progress.md](docs/phases/phase-03-videos/progress.md) a cada SI (status + testes), como na Fase 02.

---

## Etapa 4 — Fechamento (Definition of Done + Critérios de Aceite)

- [x] **Definition of Done (tudo dentro do container):**
  - [x] Suíte relevante verde (unit + integração + e2e afetados).
  - [x] Suíte completa verde: `npm test -- --runInBand` (34 suítes, 183 testes) e `npm run test:e2e` (4 suítes, 61 testes).
  - [x] `npx tsc --noEmit` → código 0.
  - [ ] `npm run lint` → **débito pré-existente da Fase 02** (147 erros em `auth`/`channels`/`users`/`mail`/`common/filters` + `test/auth.e2e-spec.ts`); rastreado como tarefa separada (ver "Tarefa pendente — `fix-phase-02-lint-debt`" ao final deste arquivo) — todos os arquivos da Fase 03 estão lint-clean.
- [x] **Documentação de IA atualizada:**
  - [x] [CLAUDE.md](CLAUDE.md) (raiz) com a seção de vídeos.
  - [x] [nestjs-project/CLAUDE.md](nestjs-project/CLAUDE.md) refletindo o estado real: módulo `videos/`, endpoints, fila/worker e storage.
  - [x] Nenhuma citação de arquivo/comportamento inexistente.
- [x] **Critérios de Aceite — conferência item a item:**
  - [x] `technical-decisions-phase-03-videos.md` com decisões resolvidas e justificadas.
  - [x] Pasta `docs/phases/phase-03-videos/` completa (context, validation `clean`, plano, progress, library-refs).
  - [x] Plano no formato do projeto (SIs, Technical Specs com Events/Messages, Dependency Map, Deliverables).
  - [x] Upload 10GB sem travar + pré-cadastro em rascunho.
  - [x] Processamento automático (duração/metadados + thumbnail).
  - [x] URL única sem conflito; streaming (Range) e download.
  - [x] Ciclo de status refletido no banco.
  - [x] Storage + fila + worker subindo no `compose.yaml`.
  - [x] Migration da tabela de vídeos; entidade ligada ao canal.
  - [x] Testes verdes; Git Flow respeitado (DoD completa exceto o item de lint pré-existente acima).
- [x] **Guardar contra reprova automática** (conferir explicitamente):
  - [x] Workflow research → planejamento → implementação percorrido, com artefatos.
  - [x] `validation.md` fechou em `clean`.
  - [x] Nenhum arquivo de 10GB passou pela API.
  - [x] Fila, worker e storage reais no Compose.
  - [x] Sem erro de tsc/suíte (lint com débito pré-existente da Fase 02, fora do escopo).
  - [x] Sem commit direto em `main`.
- [ ] **Entrega:** commit em `feature/phase-03-videos`, push, abrir PR de `feature/phase-03-videos` → `dev` (Git Flow), com a descrição do PR encerrada conforme o padrão de atribuição do projeto.

---

## Tarefa pendente — `fix-phase-02-lint-debt` (fora do escopo da Fase 03)

**Status:** backlog

**Objetivo:** zerar o débito de lint pré-existente da Fase 02 que hoje impede o critério "lint verde" da Definition of Done. Nenhum arquivo alterado na Fase 03 tem erro de lint — todo o débito está em arquivos da Fase 02.

**Causa:** as regras type-aware do `recommendedTypeChecked` (ESLint flat config em `nestjs-project/eslint.config.mjs`) apontam erros em arquivos da Fase 02, majoritariamente mocks/repositórios tipados como `any` (→ `no-unsafe-*`), acessos a `res.body`/headers sem tipagem nos e2e, além de `require-await` e `no-unnecessary-type-assertion`.

**Levantamento** (`npx eslint "{src,apps,libs,test}/**/*.ts"` dentro do container):

| Arquivo | Errors |
|---|---|
| `test/auth.e2e-spec.ts` | 48 |
| `src/auth/auth.service.spec.ts` | 45 |
| `src/mail/mail.service.integration-spec.ts` | 16 |
| `src/channels/channels.service.spec.ts` | 15 |
| `src/auth/auth.service.integration-spec.ts` | 7 |
| `src/common/filters/domain-exception.filter.spec.ts` | 7 |
| `src/channels/channels.service.ts` | 6 ← único arquivo de produção |
| `src/common/filters/validation-exception.filter.spec.ts` | 2 |
| `src/users/users.service.integration-spec.ts` | 1 |
| **Total** | **147 errors / 40 warnings** |

**Escopo:**

- Corrigir os 147 errors (e, idealmente, os 40 warnings) nos 9 arquivos acima.
- **Não** alterar comportamento de produção nem tocar em escopo da Fase 03.
- Respeitar `strictNullChecks`, `import type` e `.claude/rules/typescript-strict.md`.

**Passos:**

1. Categorizar os erros por regra ESLint (`no-unsafe-member-access`, `no-unsafe-assignment`, `no-unsafe-argument`, `no-unsafe-call`, `require-await`, `no-unnecessary-type-assertion`, `unbound-method`, etc.).
2. Corrigir os arquivos de teste (`*.spec.ts` / `*.integration-spec.ts` / `*.e2e-spec.ts`) — substituir `any` por tipos concretos nos mocks e tipar `res.body`/headers nos e2e (evitar `eslint-disable` indiscriminado).
3. Corrigir `src/channels/channels.service.ts` (único arquivo de produção, 6 erros) — investigar se são `any` reais e atualizar o teste unitário afetado.
4. Fechamento: `npm run lint` → 0 errors (idealmente 0 warnings), `npx tsc --noEmit` → 0 e suíte completa verde.

**Critérios de aceite:**

- `docker compose exec nestjs-api npm run lint` → 0 errors (e 0 warnings, idealmente).
- `docker compose exec nestjs-api npx tsc --noEmit` → código 0.
- Suíte completa verde (unit + integração + e2e).
- Nenhuma regressão de comportamento em `channels.service.ts`.

**Branch:** partir de `dev` (Git Flow). Prefixo a alinhar à convenção (`bugfix/*` para a correção de produção, ou outro prefixo a definir — a convenção atual não prevê `chore/*`).
