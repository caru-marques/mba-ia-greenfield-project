import { readFile } from 'node:fs/promises';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { generateTinyVideo } from '../src/test/create-test-video';

interface LoginResponse {
  access_token: string;
}

interface ErrorResponse {
  error: string;
}

interface VideoResponse {
  id: string;
  slug: string;
  uploadUrl: string;
  status: string;
  duration_seconds: number;
  thumbnail_key: string;
}

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
  });

  async function captureConfirmationToken(
    email: string,
    password = 'password123',
  ): Promise<string> {
    const mailService = app.get(MailService);
    let capturedToken = '';
    jest
      .spyOn(mailService, 'sendConfirmationEmail')
      .mockImplementationOnce((_e: string, _n: string, t: string) => {
        capturedToken = t;
        return Promise.resolve();
      });
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password });
    return capturedToken;
  }

  async function registerConfirmAndLogin(
    email: string,
    password = 'password123',
  ): Promise<string> {
    const token = await captureConfirmationToken(email, password);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token });
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password });
    return (res.body as LoginResponse).access_token;
  }

  async function createDraftVideo(email: string): Promise<{
    accessToken: string;
    id: string;
    slug: string;
    uploadUrl: string;
  }> {
    const accessToken = await registerConfirmAndLogin(email);
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ title: 'My video', filename: 'clip.mp4' })
      .expect(201);

    const body = res.body as VideoResponse;
    return {
      accessToken,
      id: body.id,
      slug: body.slug,
      uploadUrl: body.uploadUrl,
    };
  }

  async function uploadFixture(uploadUrl: string): Promise<void> {
    const path = await generateTinyVideo();
    const bytes = await readFile(path);
    const putRes = await fetch(uploadUrl, { method: 'PUT', body: bytes });
    expect(putRes.status).toBe(200);
  }

  async function waitForReady(
    accessToken: string,
    videoId: string,
    timeoutMs = 30000,
  ): Promise<VideoResponse> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const res = await request(app.getHttpServer())
        .get(`/videos/${videoId}`)
        .set('Authorization', `Bearer ${accessToken}`);
      if (res.status === 200) {
        const body = res.body as VideoResponse;
        if (body.status === 'ready' || body.status === 'error') {
          return body;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error('video did not reach a terminal status in time');
  }

  describe('POST /videos', () => {
    it('returns 201 with a draft and presigned upload URL', async () => {
      const { accessToken, id, slug, uploadUrl } =
        await createDraftVideo('create@example.com');

      expect(id).toBeDefined();
      expect(slug).toHaveLength(16);
      expect(uploadUrl).toContain('minio');

      const res = await request(app.getHttpServer())
        .get(`/videos/${id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      expect((res.body as VideoResponse).status).toBe('draft');
    });

    it('returns 400 VALIDATION_ERROR when filename is missing', async () => {
      const accessToken = await registerConfirmAndLogin('invalid@example.com');

      const res = await request(app.getHttpServer())
        .post('/videos')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ title: 'My video' })
        .expect(400);

      expect((res.body as ErrorResponse).error).toBe('VALIDATION_ERROR');
    });

    it('returns 400 VALIDATION_ERROR when filename lacks an extension', async () => {
      const accessToken = await registerConfirmAndLogin('noext@example.com');

      const res = await request(app.getHttpServer())
        .post('/videos')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ title: 'My video', filename: 'clip' })
        .expect(400);

      expect((res.body as ErrorResponse).error).toBe('VALIDATION_ERROR');
    });

    it('returns 401 without an Authorization header', async () => {
      await request(app.getHttpServer())
        .post('/videos')
        .send({ title: 'My video', filename: 'clip.mp4' })
        .expect(401);
    });
  });

  describe('POST /videos/:id/confirm', () => {
    it('returns 202 and moves a draft to processing', async () => {
      const { accessToken, id } = await createDraftVideo('confirm@example.com');

      const res = await request(app.getHttpServer())
        .post(`/videos/${id}/confirm`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(202);

      expect((res.body as VideoResponse).status).toBe('processing');
    });

    it('returns 409 VIDEO_NOT_IN_DRAFT when already confirmed', async () => {
      const { accessToken, id } = await createDraftVideo('dup@example.com');
      await request(app.getHttpServer())
        .post(`/videos/${id}/confirm`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(202);

      const res = await request(app.getHttpServer())
        .post(`/videos/${id}/confirm`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(409);

      expect((res.body as ErrorResponse).error).toBe('VIDEO_NOT_IN_DRAFT');
    });

    it('returns 404 VIDEO_NOT_FOUND for a non-owner', async () => {
      const { id } = await createDraftVideo('owner@example.com');
      const otherToken = await registerConfirmAndLogin('other@example.com');

      const res = await request(app.getHttpServer())
        .post(`/videos/${id}/confirm`)
        .set('Authorization', `Bearer ${otherToken}`)
        .expect(404);

      expect((res.body as ErrorResponse).error).toBe('VIDEO_NOT_FOUND');
    });
  });

  describe('streaming and download', () => {
    it('runs the full upload → process → stream/download flow', async () => {
      const { accessToken, id, slug, uploadUrl } =
        await createDraftVideo('flow@example.com');
      await uploadFixture(uploadUrl);

      await request(app.getHttpServer())
        .post(`/videos/${id}/confirm`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(202);

      const video = await waitForReady(accessToken, id);
      expect(video.status).toBe('ready');
      expect(video.duration_seconds).toBeGreaterThan(0);
      expect(video.thumbnail_key).toBeDefined();

      const streamRes = await request(app.getHttpServer())
        .get(`/videos/${slug}/stream`)
        .expect(302);
      const streamLocation = streamRes.headers.location;
      expect(streamLocation).toContain('minio');

      const rangeRes = await fetch(streamLocation, {
        headers: { Range: 'bytes=0-99' },
      });
      expect(rangeRes.status).toBe(206);

      const downloadRes = await request(app.getHttpServer())
        .get(`/videos/${slug}/download`)
        .expect(302);
      const downloadLocation = downloadRes.headers.location;
      expect(downloadLocation).toContain('minio');

      const downloadBody = await fetch(downloadLocation);
      expect(downloadBody.headers.get('content-disposition')).toContain(
        'attachment',
      );
    }, 60000);

    it('returns 404 VIDEO_NOT_FOUND for an unknown slug', async () => {
      const res = await request(app.getHttpServer())
        .get('/videos/unknown-slug/stream')
        .expect(404);

      expect((res.body as ErrorResponse).error).toBe('VIDEO_NOT_FOUND');
    });

    it('returns 409 VIDEO_NOT_READY for a non-ready slug', async () => {
      const { slug } = await createDraftVideo('notready@example.com');

      const res = await request(app.getHttpServer())
        .get(`/videos/${slug}/stream`)
        .expect(409);

      expect((res.body as ErrorResponse).error).toBe('VIDEO_NOT_READY');
    });
  });
});
