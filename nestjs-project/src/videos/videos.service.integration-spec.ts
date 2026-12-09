import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { VideoQueueService } from '../queue/video-queue.service';
import { StorageModule } from '../storage/storage.module';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoNotFoundException } from './exceptions/video.exceptions';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration)', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let service: VideosService;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;
  let videoQueueService: { enqueueProcessVideo: jest.Mock };

  beforeAll(async () => {
    videoQueueService = { enqueueProcessVideo: jest.fn() };

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video, Channel]),
        StorageModule,
      ],
      providers: [
        VideosService,
        { provide: VideoQueueService, useValue: videoQueueService },
      ],
    }).compile();

    dataSource = moduleRef.get(DataSource);
    service = moduleRef.get(VideosService);
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    videoQueueService.enqueueProcessVideo.mockClear();
  });

  let counter = 0;
  async function createUserAndChannel(): Promise<{ userId: string }> {
    const user = await userRepository.save(
      userRepository.create({
        email: `vidsvc_${++counter}@example.com`,
        password: 'hashed',
      }),
    );
    await channelRepository.save(
      channelRepository.create({
        name: `channel${counter}`,
        nickname: `nick${counter}`,
        user_id: user.id,
      }),
    );
    return { userId: user.id };
  }

  it('persists a draft and returns a presigned upload URL', async () => {
    const { userId } = await createUserAndChannel();

    const result = await service.create(userId, {
      title: 'My video',
      filename: 'clip.mp4',
    });

    expect(result.slug).toHaveLength(16);
    expect(result.status).toBe(VideoStatus.DRAFT);
    expect(result.uploadUrl).toContain('minio');

    const persisted = await videoRepository.findOneBy({ id: result.id });
    expect(persisted).not.toBeNull();
    expect(persisted!.status).toBe(VideoStatus.DRAFT);
    expect(persisted!.storage_key).toBe(`videos/${result.slug}/source.mp4`);
  });

  it('confirms a draft, sets processing and enqueues a job', async () => {
    const { userId } = await createUserAndChannel();
    const { id } = await service.create(userId, {
      title: 'My video',
      filename: 'clip.mp4',
    });

    const result = await service.confirm(userId, id);

    expect(result.status).toBe(VideoStatus.PROCESSING);

    const persisted = await videoRepository.findOneBy({ id });
    expect(persisted!.status).toBe(VideoStatus.PROCESSING);

    expect(videoQueueService.enqueueProcessVideo).toHaveBeenCalledWith(id);
  });

  it('reverts the video to draft when enqueue fails', async () => {
    const { userId } = await createUserAndChannel();
    const { id } = await service.create(userId, {
      title: 'My video',
      filename: 'clip.mp4',
    });

    videoQueueService.enqueueProcessVideo.mockRejectedValueOnce(
      new Error('queue down'),
    );

    await expect(service.confirm(userId, id)).rejects.toThrow('queue down');

    const persisted = await videoRepository.findOneBy({ id });
    expect(persisted!.status).toBe(VideoStatus.DRAFT);
  });

  it('throws VideoNotFoundException when confirming a non-owned video', async () => {
    const { userId } = await createUserAndChannel();
    const { userId: otherUserId } = await createUserAndChannel();
    const { id } = await service.create(userId, {
      title: 'My video',
      filename: 'clip.mp4',
    });

    await expect(service.confirm(otherUserId, id)).rejects.toBeInstanceOf(
      VideoNotFoundException,
    );
  });
});
