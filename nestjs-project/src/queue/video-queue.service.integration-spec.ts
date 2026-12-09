import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import type { ConfigType } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import queueConfig from '../config/queue.config';
import { VIDEO_PROCESS_JOB } from './queue.constants';
import { VideoQueueService } from './video-queue.service';

const TEST_QUEUE = 'video-processing-test';

describe('VideoQueueService (integration)', () => {
  let moduleRef: TestingModule;
  let service: VideoQueueService;
  let queue: Queue;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        BullModule.forRootAsync({
          inject: [queueConfig.KEY],
          useFactory: (config: ConfigType<typeof queueConfig>) => ({
            connection: { host: config.redisHost, port: config.redisPort },
          }),
        }),
        BullModule.registerQueue({ name: TEST_QUEUE }),
      ],
      providers: [
        {
          provide: VideoQueueService,
          inject: [getQueueToken(TEST_QUEUE), queueConfig.KEY],
          useFactory: (queue: Queue, config: ConfigType<typeof queueConfig>) =>
            new VideoQueueService(queue, config),
        },
      ],
    }).compile();

    service = moduleRef.get(VideoQueueService);
    queue = moduleRef.get<Queue>(getQueueToken(TEST_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await moduleRef.close();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
  });

  it('lands a job in Redis with the correct name, payload and options', async () => {
    await service.enqueueProcessVideo('video-uuid-123');

    const jobs = await queue.getJobs(['waiting']);
    expect(jobs).toHaveLength(1);

    const job = jobs[0];
    expect(job.name).toBe(VIDEO_PROCESS_JOB);
    expect(job.data).toEqual({ videoId: 'video-uuid-123' });
    expect(job.opts.attempts).toBe(3);
    expect(job.opts.backoff).toMatchObject({
      type: 'exponential',
      delay: 5000,
    });
    expect(job.opts.removeOnComplete).toBe(true);
    expect(job.opts.removeOnFail).toBe(false);
  });
});
