import { NestFactory } from '@nestjs/core';
import { VideoWorkerModule } from './videos/worker/video-worker.module';

async function bootstrap(): Promise<void> {
  await NestFactory.createApplicationContext(VideoWorkerModule, {
    logger: ['error', 'warn', 'log'],
  });
}

void bootstrap();
