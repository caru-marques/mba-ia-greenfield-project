import type { Job } from 'bullmq';
import { Repository } from 'typeorm';
import { StorageService } from '../../storage/storage.service';
import { Video, VideoStatus } from '../entities/video.entity';
import { generateThumbnail, probeMetadata } from './ffmpeg.util';
import { VideoProcessingConsumer } from './video-processing.consumer';

jest.mock('./ffmpeg.util', () => ({
  probeMetadata: jest.fn(),
  generateThumbnail: jest.fn(),
}));

const mockProbeMetadata = probeMetadata as jest.Mock;
const mockGenerateThumbnail = generateThumbnail as jest.Mock;

describe('VideoProcessingConsumer', () => {
  let videoRepository: { findOneBy: jest.Mock; save: jest.Mock };
  let storageService: { downloadToTemp: jest.Mock; uploadFile: jest.Mock };
  let consumer: VideoProcessingConsumer;

  beforeEach(() => {
    jest.clearAllMocks();
    videoRepository = { findOneBy: jest.fn(), save: jest.fn() };
    storageService = { downloadToTemp: jest.fn(), uploadFile: jest.fn() };
    consumer = new VideoProcessingConsumer(
      videoRepository as unknown as Repository<Video>,
      storageService as unknown as StorageService,
    );
  });

  function makeVideo(overrides: Partial<Video> = {}): Video {
    return {
      id: 'video-1',
      slug: 'abcdefghijklmnop',
      storage_key: 'videos/abcdefghijklmnop/source.mp4',
      status: VideoStatus.PROCESSING,
      duration_seconds: null,
      metadata: null,
      thumbnail_key: null,
      error_message: null,
      ...overrides,
    } as Video;
  }

  function makeJob(
    videoId: string,
    attempts: { attempts?: number; attemptsMade?: number } = {},
  ): Job<{ videoId: string }> {
    return {
      data: { videoId },
      attemptsMade: attempts.attemptsMade ?? 0,
      opts: { attempts: attempts.attempts ?? 1 },
    } as Job<{ videoId: string }>;
  }

  it('processes a job into a ready video with duration and thumbnail', async () => {
    const video = makeVideo();
    videoRepository.findOneBy.mockResolvedValue(video);
    storageService.downloadToTemp.mockResolvedValue('/tmp/source.mp4');
    mockProbeMetadata.mockResolvedValue({
      durationSeconds: 12,
      streams: [{ codec_type: 'video' }],
    });
    mockGenerateThumbnail.mockResolvedValue(undefined);
    storageService.uploadFile.mockResolvedValue(undefined);
    videoRepository.save.mockImplementation((v: Video) => v);

    await consumer.process(makeJob('video-1'));

    expect(videoRepository.findOneBy).toHaveBeenCalledWith({ id: 'video-1' });
    expect(storageService.downloadToTemp).toHaveBeenCalledWith(
      'videos/abcdefghijklmnop/source.mp4',
    );
    expect(storageService.uploadFile).toHaveBeenCalledWith(
      'thumbnails/abcdefghijklmnop.jpg',
      expect.any(String),
    );
    expect(video.status).toBe(VideoStatus.READY);
    expect(video.duration_seconds).toBe(12);
    expect(video.thumbnail_key).toBe('thumbnails/abcdefghijklmnop.jpg');
    expect(video.error_message).toBeNull();
  });

  it('marks the video as error and rethrows on the final attempt', async () => {
    const video = makeVideo();
    videoRepository.findOneBy.mockResolvedValue(video);
    storageService.downloadToTemp.mockResolvedValue('/tmp/source.mp4');
    mockProbeMetadata.mockRejectedValue(new Error('probe failed'));
    videoRepository.save.mockImplementation((v: Video) => v);

    await expect(
      consumer.process(makeJob('video-1', { attempts: 3, attemptsMade: 2 })),
    ).rejects.toThrow('probe failed');

    expect(video.status).toBe(VideoStatus.ERROR);
    expect(video.error_message).toBe('probe failed');
  });

  it('keeps the video processing on an interim failed attempt', async () => {
    const video = makeVideo();
    videoRepository.findOneBy.mockResolvedValue(video);
    storageService.downloadToTemp.mockResolvedValue('/tmp/source.mp4');
    mockProbeMetadata.mockRejectedValue(new Error('probe failed'));
    videoRepository.save.mockImplementation((v: Video) => v);

    await expect(
      consumer.process(makeJob('video-1', { attempts: 3, attemptsMade: 0 })),
    ).rejects.toThrow('probe failed');

    expect(video.status).toBe(VideoStatus.PROCESSING);
    expect(video.error_message).toBeNull();
  });

  it('returns early when the video is not processing', async () => {
    const video = makeVideo({ status: VideoStatus.READY });
    videoRepository.findOneBy.mockResolvedValue(video);

    await consumer.process(makeJob('video-1'));

    expect(storageService.downloadToTemp).not.toHaveBeenCalled();
    expect(videoRepository.save).not.toHaveBeenCalled();
  });

  it('returns early without processing when the video is missing', async () => {
    videoRepository.findOneBy.mockResolvedValue(null);

    await consumer.process(makeJob('video-1'));

    expect(storageService.downloadToTemp).not.toHaveBeenCalled();
    expect(videoRepository.save).not.toHaveBeenCalled();
  });
});
