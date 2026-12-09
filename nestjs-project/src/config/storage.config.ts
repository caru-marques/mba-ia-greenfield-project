import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => ({
  endpoint: process.env.STORAGE_ENDPOINT || 'minio',
  port: parseInt(process.env.STORAGE_PORT || '9000', 10),
  useSSL: process.env.STORAGE_USE_SSL === 'true',
  accessKey: process.env.STORAGE_ACCESS_KEY!,
  secretKey: process.env.STORAGE_SECRET_KEY!,
  bucket: process.env.STORAGE_BUCKET || 'streamtube',
  uploadTtlSeconds: parseInt(
    process.env.STORAGE_UPLOAD_TTL_SECONDS || '1800',
    10,
  ),
  downloadTtlSeconds: parseInt(
    process.env.STORAGE_DOWNLOAD_TTL_SECONDS || '3600',
    10,
  ),
}));
