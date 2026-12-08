import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  let counter = 0;
  async function createChannel(): Promise<Channel> {
    const user = await userRepository.save(
      userRepository.create({
        email: `vid_ent_${++counter}@example.com`,
        password: 'hashed',
      }),
    );
    return channelRepository.save(
      channelRepository.create({
        name: `channel${counter}`,
        nickname: `nick${counter}`,
        user_id: user.id,
      }),
    );
  }

  it('defaults status to draft and leaves metadata columns nullable', async () => {
    const channel = await createChannel();

    const video = await videoRepository.save(
      videoRepository.create({
        slug: 'a'.repeat(16),
        channel,
        title: 'My video',
        original_filename: 'video.mp4',
        storage_key: 'videos/aaaaaaaaaaaaaaaa/source.mp4',
      }),
    );

    expect(video.id).toBeDefined();
    expect(video.status).toBe(VideoStatus.DRAFT);
    expect(video.duration_seconds).toBeNull();
    expect(video.metadata).toBeNull();
    expect(video.thumbnail_key).toBeNull();
    expect(video.error_message).toBeNull();
  });

  it('rejects a duplicate slug with a unique-constraint violation', async () => {
    const channel = await createChannel();
    const slug = 'b'.repeat(16);

    await videoRepository.save(
      videoRepository.create({ slug, channel, title: 'first' }),
    );

    await expect(
      videoRepository.save(
        videoRepository.create({ slug, channel, title: 'second' }),
      ),
    ).rejects.toThrow();
  });

  it('rejects an invalid status value at the enum constraint', async () => {
    const channel = await createChannel();

    await expect(
      videoRepository.save(
        videoRepository.create({
          slug: 'c'.repeat(16),
          channel,
          title: 'bad status',
          status: 'invalid' as VideoStatus,
        }),
      ),
    ).rejects.toThrow();
  });
});
