import type { ConfigType } from '@nestjs/config';
import type { Queue } from 'bullmq';
import queueConfig from '../config/queue.config';
import { VIDEO_PROCESS_JOB } from './queue.constants';
import { VideoQueueService } from './video-queue.service';

describe('VideoQueueService', () => {
  let queue: { add: jest.Mock };
  let service: VideoQueueService;

  const config = {
    redisHost: 'redis',
    redisPort: 6379,
    attempts: 3,
    backoffType: 'exponential',
    backoffDelayMs: 5000,
  } as ConfigType<typeof queueConfig>;

  beforeEach(() => {
    queue = { add: jest.fn() };
    service = new VideoQueueService(queue as unknown as Queue, config);
  });

  it('enqueues a video.process job with retry and dead-letter options', async () => {
    queue.add.mockResolvedValue({ id: 'job-1' });

    await service.enqueueProcessVideo('video-uuid');

    expect(queue.add).toHaveBeenCalledWith(
      VIDEO_PROCESS_JOB,
      { videoId: 'video-uuid' },
      {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: true,
        removeOnFail: false,
      },
    );
  });

  it('wraps queue failures in QueueException without leaking internals', async () => {
    queue.add.mockRejectedValue(new Error('redis down'));

    await expect(
      service.enqueueProcessVideo('video-uuid'),
    ).rejects.toMatchObject({
      name: 'QueueException',
      message: 'Failed to enqueue processing job',
    });
  });
});
