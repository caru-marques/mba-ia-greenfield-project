import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { ConfigType } from '@nestjs/config';
import type { Queue } from 'bullmq';
import queueConfig from '../config/queue.config';
import { VIDEO_PROCESSING_QUEUE, VIDEO_PROCESS_JOB } from './queue.constants';
import { QueueException } from './queue.exception';

@Injectable()
export class VideoQueueService {
  private readonly logger = new Logger(VideoQueueService.name);

  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue,
    @Inject(queueConfig.KEY)
    private readonly config: ConfigType<typeof queueConfig>,
  ) {}

  async enqueueProcessVideo(videoId: string): Promise<void> {
    try {
      await this.queue.add(
        VIDEO_PROCESS_JOB,
        { videoId },
        {
          attempts: this.config.attempts,
          backoff: {
            type: this.config.backoffType as 'exponential' | 'fixed',
            delay: this.config.backoffDelayMs,
          },
          removeOnComplete: true,
          removeOnFail: false,
        },
      );
    } catch (error) {
      this.logger.error(
        'Failed to enqueue processing job',
        error instanceof Error ? error.stack : String(error),
      );
      throw new QueueException();
    }
  }
}
