import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

describe('StorageService (integration)', () => {
  let moduleRef: TestingModule;
  let service: StorageService;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();

    service = moduleRef.get(StorageService);
    await service.onModuleInit();
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  it('round-trips upload, stream, download and remove against real MinIO', async () => {
    const key = `videos/it-${Date.now()}/source.mp4`;
    const content = Buffer.from('hello world, this is a streamtube fixture');

    const { url: uploadUrl } = await service.getUploadUrl(key);
    const putRes = await fetch(uploadUrl, { method: 'PUT', body: content });
    expect(putRes.status).toBe(200);

    const streamUrl = await service.getStreamUrl(key);
    const rangeRes = await fetch(streamUrl, {
      headers: { Range: 'bytes=0-4' },
    });
    expect(rangeRes.status).toBe(206);
    expect(Buffer.from(await rangeRes.arrayBuffer()).toString()).toBe('hello');

    const downloadUrl = await service.getDownloadUrl(key, 'source.mp4');
    const downloadRes = await fetch(downloadUrl);
    expect(downloadRes.headers.get('content-disposition')).toContain(
      'attachment',
    );
    expect(Buffer.from(await downloadRes.arrayBuffer()).toString()).toBe(
      'hello world, this is a streamtube fixture',
    );

    await service.removeObject(key);
    const goneRes = await fetch(streamUrl);
    expect(goneRes.status).toBe(404);
  });

  it('creates the bucket idempotently on repeated module init', async () => {
    await expect(service.onModuleInit()).resolves.toBeUndefined();
  });
});
