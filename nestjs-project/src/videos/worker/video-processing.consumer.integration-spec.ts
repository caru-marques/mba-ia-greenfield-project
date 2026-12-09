import { readFile } from 'node:fs/promises';
import type { Job } from 'bullmq';
import { Queue, Worker } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import queueConfig from '../../config/queue.config';
import storageConfig from '../../config/storage.config';
import { StorageService } from '../../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { generateTinyVideo } from '../../test/create-test-video';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from '../entities/video.entity';
import { VideoProcessingConsumer } from './video-processing.consumer';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoProcessingConsumer (integration)', () => {
  let dataSource: DataSource;
  let storageService: StorageService;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;
  let consumer: VideoProcessingConsumer;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();

    storageService = new StorageService(storageConfig());
    await storageService.onModuleInit();

    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
    consumer = new VideoProcessingConsumer(videoRepository, storageService);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function createChannel(
    email: string,
    name: string,
    nickname: string,
  ): Promise<Channel> {
    const user = await userRepository.save(
      userRepository.create({ email, password: 'hashed' }),
    );
    return channelRepository.save(
      channelRepository.create({ name, nickname, user_id: user.id }),
    );
  }

  async function createProcessingVideo(): Promise<Video> {
    const channel = await createChannel(
      'consumer@example.com',
      'consumer',
      'consumer_nick',
    );

    const fixturePath = await generateTinyVideo();
    const slug = 'abcdefghijklmnop';
    const storageKey = `videos/${slug}/source.mp4`;
    await storageService.uploadFile(storageKey, fixturePath);

    return videoRepository.save(
      videoRepository.create({
        slug,
        channel,
        title: 'fixture',
        original_filename: 'fixture.mp4',
        storage_key: storageKey,
        status: VideoStatus.PROCESSING,
      }),
    );
  }

  async function createProcessingVideoWithMissingSource(): Promise<Video> {
    const channel = await createChannel(
      'missing@example.com',
      'missing',
      'missing_nick',
    );
    const slug = 'zyxwvutsrqponmlk';

    return videoRepository.save(
      videoRepository.create({
        slug,
        channel,
        title: 'missing source',
        original_filename: 'missing.mp4',
        storage_key: `videos/${slug}/source.mp4`,
        status: VideoStatus.PROCESSING,
      }),
    );
  }

  it('processes a real fixture into a ready video with duration and thumbnail', async () => {
    const video = await createProcessingVideo();

    await consumer.process({ data: { videoId: video.id } } as Job<{
      videoId: string;
    }>);

    const updated = await videoRepository.findOneBy({ id: video.id });
    expect(updated).not.toBeNull();
    expect(updated!.status).toBe(VideoStatus.READY);
    expect(updated!.duration_seconds).toBeGreaterThan(0);
    expect(updated!.thumbnail_key).toBe(`thumbnails/${updated!.slug}.jpg`);
    expect(updated!.metadata).not.toBeNull();

    const thumbnailPath = await storageService.downloadToTemp(
      updated!.thumbnail_key!,
    );
    const magic = await readFile(thumbnailPath);
    expect(magic[0]).toBe(0xff);
    expect(magic[1]).toBe(0xd8);
    expect(magic[2]).toBe(0xff);
  });

  it('marks the video as error and lands the exhausted job in the failed set', async () => {
    const video = await createProcessingVideoWithMissingSource();
    const { redisHost, redisPort } = queueConfig();
    const connection = { host: redisHost, port: redisPort };
    const queueName = 'video-processing-consumer-test';

    const queue = new Queue(queueName, { connection });
    const worker = new Worker(
      queueName,
      (job: Job<{ videoId: string }>) => consumer.process(job),
      { connection },
    );

    const job = await queue.add(
      'video.process',
      { videoId: video.id },
      {
        attempts: 2,
        backoff: { type: 'fixed', delay: 10 },
        removeOnComplete: true,
        removeOnFail: false,
      },
    );

    const start = Date.now();
    let failedJob: Awaited<ReturnType<Queue['getFailed']>>[number] | undefined;
    while (Date.now() - start < 10000) {
      const failed = await queue.getFailed();
      failedJob = failed.find((j) => j.id === job.id);
      if (failedJob) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    expect(failedJob).toBeDefined();
    expect(failedJob!.id).toBe(job.id);

    const updated = await videoRepository.findOneBy({ id: video.id });
    expect(updated!.status).toBe(VideoStatus.ERROR);
    expect(updated!.error_message).toBeTruthy();

    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
  });
});
