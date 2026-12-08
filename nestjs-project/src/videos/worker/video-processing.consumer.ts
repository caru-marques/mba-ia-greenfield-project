import { Logger } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Job } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Repository } from 'typeorm';
import { VIDEO_PROCESSING_QUEUE } from '../../queue/queue.constants';
import { StorageService } from '../../storage/storage.service';
import { Video, VideoStatus } from '../entities/video.entity';
import { generateThumbnail, probeMetadata } from './ffmpeg.util';

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessingConsumer extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingConsumer.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
  ) {
    super();
  }

  @OnWorkerEvent('error')
  onWorkerError(error: Error): void {
    this.logger.error(
      `video-processing worker error: ${error.message}`,
      error.stack,
    );
  }

  async process(job: Job<{ videoId: string }>): Promise<void> {
    const { videoId } = job.data;
    const video = await this.videoRepository.findOneBy({ id: videoId });
    if (
      !video ||
      !video.storage_key ||
      video.status !== VideoStatus.PROCESSING
    ) {
      return;
    }

    let sourcePath: string | null = null;
    let thumbnailPath: string | null = null;

    try {
      sourcePath = await this.storageService.downloadToTemp(video.storage_key);
      const { durationSeconds, streams } = await probeMetadata(sourcePath);
      thumbnailPath = join(tmpdir(), `streamtube-${randomUUID()}.jpg`);
      await generateThumbnail(sourcePath, thumbnailPath);

      const thumbnailKey = `thumbnails/${video.slug}.jpg`;
      await this.storageService.uploadFile(thumbnailKey, thumbnailPath);

      video.duration_seconds = durationSeconds;
      video.metadata = { streams };
      video.thumbnail_key = thumbnailKey;
      video.status = VideoStatus.READY;
      video.error_message = null;
      await this.videoRepository.save(video);
    } catch (error) {
      const isFinalAttempt =
        (job.attemptsMade ?? 0) + 1 >= (job.opts?.attempts ?? 1);
      if (isFinalAttempt) {
        video.status = VideoStatus.ERROR;
        video.error_message =
          error instanceof Error ? error.message : String(error);
      } else {
        video.status = VideoStatus.PROCESSING;
        video.error_message = null;
      }
      await this.videoRepository.save(video);
      throw error;
    } finally {
      await Promise.allSettled([
        sourcePath ? unlink(sourcePath) : Promise.resolve(),
        thumbnailPath ? unlink(thumbnailPath) : Promise.resolve(),
      ]);
    }
  }
}
