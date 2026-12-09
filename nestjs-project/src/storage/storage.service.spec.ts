import type { ConfigType } from '@nestjs/config';
import { Readable } from 'node:stream';
import storageConfig from '../config/storage.config';
import { StorageService } from './storage.service';

const mockClient = {
  presignedPutObject: jest.fn(),
  presignedGetObject: jest.fn(),
  removeObject: jest.fn(),
  getObject: jest.fn(),
  fPutObject: jest.fn(),
  bucketExists: jest.fn(),
  makeBucket: jest.fn(),
};

jest.mock('minio', () => ({
  Client: jest.fn().mockImplementation(() => mockClient),
}));

const config = {
  endpoint: 'minio',
  port: 9000,
  useSSL: false,
  accessKey: 'streamtube',
  secretKey: 'streamtube-secret',
  bucket: 'streamtube',
  uploadTtlSeconds: 1800,
  downloadTtlSeconds: 3600,
} as ConfigType<typeof storageConfig>;

describe('StorageService', () => {
  let service: StorageService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new StorageService(config);
  });

  describe('onModuleInit', () => {
    it('creates the bucket when it does not exist', async () => {
      mockClient.bucketExists.mockResolvedValue(false);
      mockClient.makeBucket.mockResolvedValue(undefined);

      await service.onModuleInit();

      expect(mockClient.bucketExists).toHaveBeenCalledWith('streamtube');
      expect(mockClient.makeBucket).toHaveBeenCalledWith('streamtube');
    });

    it('does not recreate the bucket when it already exists', async () => {
      mockClient.bucketExists.mockResolvedValue(true);

      await service.onModuleInit();

      expect(mockClient.makeBucket).not.toHaveBeenCalled();
    });
  });

  describe('getUploadUrl', () => {
    it('returns a presigned PUT url and an ISO expiry', async () => {
      mockClient.presignedPutObject.mockResolvedValue(
        'http://minio:9000/streamtube/key?signature',
      );

      const result = await service.getUploadUrl('videos/slug/source.mp4');

      expect(mockClient.presignedPutObject).toHaveBeenCalledWith(
        'streamtube',
        'videos/slug/source.mp4',
        1800,
      );
      expect(result.url).toBe('http://minio:9000/streamtube/key?signature');
      expect(Number.isNaN(Date.parse(result.expiresAt))).toBe(false);
    });
  });

  describe('getStreamUrl', () => {
    it('returns a presigned GET url', async () => {
      mockClient.presignedGetObject.mockResolvedValue(
        'http://minio:9000/streamtube/key?signature',
      );

      const url = await service.getStreamUrl('videos/slug/source.mp4');

      expect(mockClient.presignedGetObject).toHaveBeenCalledWith(
        'streamtube',
        'videos/slug/source.mp4',
        3600,
      );
      expect(url).toBe('http://minio:9000/streamtube/key?signature');
    });
  });

  describe('getDownloadUrl', () => {
    it('passes the attachment content-disposition header', async () => {
      mockClient.presignedGetObject.mockResolvedValue(
        'http://minio:9000/streamtube/key?download',
      );

      const url = await service.getDownloadUrl(
        'videos/slug/source.mp4',
        'my video.mp4',
      );

      expect(mockClient.presignedGetObject).toHaveBeenCalledWith(
        'streamtube',
        'videos/slug/source.mp4',
        3600,
        {
          'response-content-disposition': 'attachment; filename="my video.mp4"',
        },
      );
      expect(url).toBe('http://minio:9000/streamtube/key?download');
    });

    it('sanitizes quotes and control characters in the filename', async () => {
      mockClient.presignedGetObject.mockResolvedValue(
        'http://minio:9000/streamtube/key?download',
      );

      await service.getDownloadUrl(
        'videos/slug/source.mp4',
        'evil"\r\nX-Foo: bar.mp4',
      );

      expect(mockClient.presignedGetObject).toHaveBeenCalledWith(
        'streamtube',
        'videos/slug/source.mp4',
        3600,
        {
          'response-content-disposition':
            'attachment; filename="evil___X-Foo: bar.mp4"',
        },
      );
    });
  });

  describe('removeObject', () => {
    it('removes the object from the bucket', async () => {
      mockClient.removeObject.mockResolvedValue(undefined);

      await service.removeObject('videos/slug/source.mp4');

      expect(mockClient.removeObject).toHaveBeenCalledWith(
        'streamtube',
        'videos/slug/source.mp4',
      );
    });
  });

  describe('downloadToTemp', () => {
    it('streams the object to a temp file preserving the extension', async () => {
      mockClient.getObject.mockResolvedValue(Readable.from(['video-bytes']));

      const path = await service.downloadToTemp('videos/slug/source.mp4');

      expect(mockClient.getObject).toHaveBeenCalledWith(
        'streamtube',
        'videos/slug/source.mp4',
      );
      expect(path.endsWith('.mp4')).toBe(true);
    });
  });

  describe('uploadFile', () => {
    it('uploads a local file to the bucket', async () => {
      mockClient.fPutObject.mockResolvedValue(undefined);

      await service.uploadFile('thumbnails/slug.jpg', '/tmp/thumb.jpg');

      expect(mockClient.fPutObject).toHaveBeenCalledWith(
        'streamtube',
        'thumbnails/slug.jpg',
        '/tmp/thumb.jpg',
      );
    });
  });

  describe('error wrapping', () => {
    it('wraps client failures in StorageException without leaking internals', async () => {
      mockClient.presignedPutObject.mockRejectedValue(new Error('boom'));

      await expect(service.getUploadUrl('k')).rejects.toMatchObject({
        name: 'StorageException',
        message: 'Object storage operation failed',
      });
    });
  });
});
