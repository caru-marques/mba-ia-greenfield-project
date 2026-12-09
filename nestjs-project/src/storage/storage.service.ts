import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Client } from 'minio';
import { createWriteStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import storageConfig from '../config/storage.config';
import { StorageException } from './storage.exception';

export interface UploadUrl {
  url: string;
  expiresAt: string;
}

@Injectable()
export class StorageService implements OnModuleInit {
  private readonly client: Client;
  private readonly logger = new Logger(StorageService.name);

  constructor(
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
  ) {
    this.client = new Client({
      endPoint: config.endpoint,
      port: config.port,
      useSSL: config.useSSL,
      accessKey: config.accessKey,
      secretKey: config.secretKey,
    });
  }

  async onModuleInit(): Promise<void> {
    await this.ensureBucket();
  }

  async getUploadUrl(storageKey: string): Promise<UploadUrl> {
    return this.run(async () => {
      const url = await this.client.presignedPutObject(
        this.config.bucket,
        storageKey,
        this.config.uploadTtlSeconds,
      );
      const expiresAt = new Date(
        Date.now() + this.config.uploadTtlSeconds * 1000,
      ).toISOString();
      return { url, expiresAt };
    });
  }

  async getStreamUrl(storageKey: string): Promise<string> {
    return this.run(() =>
      this.client.presignedGetObject(
        this.config.bucket,
        storageKey,
        this.config.downloadTtlSeconds,
      ),
    );
  }

  async getDownloadUrl(storageKey: string, filename: string): Promise<string> {
    const safeFilename = this.sanitizeFilename(filename);
    return this.run(() =>
      this.client.presignedGetObject(
        this.config.bucket,
        storageKey,
        this.config.downloadTtlSeconds,
        {
          'response-content-disposition': `attachment; filename="${safeFilename}"`,
        },
      ),
    );
  }

  async removeObject(storageKey: string): Promise<void> {
    await this.run(() =>
      this.client.removeObject(this.config.bucket, storageKey),
    );
  }

  async downloadToTemp(storageKey: string): Promise<string> {
    return this.run(async () => {
      const localPath = join(
        tmpdir(),
        `streamtube-${randomUUID()}${extname(storageKey)}`,
      );
      const stream = await this.client.getObject(
        this.config.bucket,
        storageKey,
      );
      await pipeline(stream, createWriteStream(localPath));
      return localPath;
    });
  }

  async uploadFile(storageKey: string, filePath: string): Promise<void> {
    await this.run(() =>
      this.client.fPutObject(this.config.bucket, storageKey, filePath),
    );
  }

  private async ensureBucket(): Promise<void> {
    await this.run(async () => {
      const exists = await this.client.bucketExists(this.config.bucket);
      if (!exists) {
        await this.client.makeBucket(this.config.bucket);
      }
    });
  }

  private sanitizeFilename(filename: string): string {
    // Strip control characters, quotes and backslashes that would break or
    // inject into the Content-Disposition header value.
    // eslint-disable-next-line no-control-regex
    return filename.replace(/[\u0000-\u001f\u007f"\\]/g, '_');
  }

  private async run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      this.logger.error(
        'Object storage operation failed',
        error instanceof Error ? error.stack : String(error),
      );
      throw new StorageException();
    }
  }
}
