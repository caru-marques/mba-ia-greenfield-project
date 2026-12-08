import { Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { ChannelNotFoundException } from '../channels/exceptions/channel.exceptions';
import { VideoQueueService } from '../queue/video-queue.service';
import { StorageService } from '../storage/storage.service';
import type { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';
import {
  VideoNotFoundException,
  VideoNotInDraftException,
  VideoNotReadyException,
} from './exceptions/video.exceptions';
import { VideosService } from './videos.service';

describe('VideosService', () => {
  let videoRepository: {
    create: jest.Mock;
    save: jest.Mock;
    findOne: jest.Mock;
  };
  let channelRepository: { findOne: jest.Mock };
  let storageService: {
    getUploadUrl: jest.Mock;
    getStreamUrl: jest.Mock;
    getDownloadUrl: jest.Mock;
  };
  let videoQueueService: { enqueueProcessVideo: jest.Mock };
  let service: VideosService;

  beforeEach(() => {
    videoRepository = {
      create: jest.fn((data: Partial<Video>) => ({ id: 'video-1', ...data })),
      save: jest.fn((v: Video) => v),
      findOne: jest.fn(),
    };
    channelRepository = { findOne: jest.fn() };
    storageService = {
      getUploadUrl: jest.fn(),
      getStreamUrl: jest.fn(),
      getDownloadUrl: jest.fn(),
    };
    videoQueueService = { enqueueProcessVideo: jest.fn() };

    service = new VideosService(
      videoRepository as unknown as Repository<Video>,
      channelRepository as unknown as Repository<Channel>,
      storageService as unknown as StorageService,
      videoQueueService as unknown as VideoQueueService,
    );
  });

  describe('create', () => {
    it('creates a draft, resolves the channel, and returns a presigned URL', async () => {
      channelRepository.findOne.mockResolvedValue({
        id: 'channel-1',
      } as Channel);
      storageService.getUploadUrl.mockResolvedValue({
        url: 'http://minio:9000/upload',
        expiresAt: '2026-01-01T00:00:00.000Z',
      });

      const dto: CreateVideoDto = { title: 'My video', filename: 'clip.mp4' };
      const result = await service.create('user-1', dto);

      expect(channelRepository.findOne).toHaveBeenCalledWith({
        where: { user_id: 'user-1' },
      });
      expect(result.slug).toHaveLength(16);
      expect(result.title).toBe('My video');
      expect(result.status).toBe(VideoStatus.DRAFT);
      expect(result.uploadUrl).toBe('http://minio:9000/upload');
      expect(result.uploadExpiresAt).toBe('2026-01-01T00:00:00.000Z');
      expect(storageService.getUploadUrl).toHaveBeenCalledWith(
        `videos/${result.slug}/source.mp4`,
      );
      expect(videoRepository.save).toHaveBeenCalledTimes(1);
    });

    it('throws ChannelNotFoundException when the caller has no channel', async () => {
      channelRepository.findOne.mockResolvedValue(null);

      await expect(
        service.create('user-1', { title: 't', filename: 'f.mp4' }),
      ).rejects.toBeInstanceOf(ChannelNotFoundException);
    });
  });

  describe('findOneForOwner', () => {
    it('returns the video scoped to the caller channel', async () => {
      channelRepository.findOne.mockResolvedValue({
        id: 'channel-1',
      } as Channel);
      videoRepository.findOne.mockResolvedValue({ id: 'video-1' });

      const video = await service.findOneForOwner('user-1', 'video-1');

      expect(videoRepository.findOne).toHaveBeenCalledWith({
        where: { id: 'video-1', channel: { id: 'channel-1' } },
      });
      expect(video.id).toBe('video-1');
    });

    it('throws VideoNotFoundException when the video is missing', async () => {
      channelRepository.findOne.mockResolvedValue({
        id: 'channel-1',
      } as Channel);
      videoRepository.findOne.mockResolvedValue(null);

      await expect(
        service.findOneForOwner('user-1', 'video-1'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('throws ChannelNotFoundException when the caller has no channel', async () => {
      channelRepository.findOne.mockResolvedValue(null);

      await expect(
        service.findOneForOwner('user-1', 'video-1'),
      ).rejects.toBeInstanceOf(ChannelNotFoundException);
    });
  });

  describe('confirm', () => {
    it('moves a draft to processing and enqueues it', async () => {
      channelRepository.findOne.mockResolvedValue({
        id: 'channel-1',
      } as Channel);
      const video = {
        id: 'video-1',
        slug: 'abc',
        status: VideoStatus.DRAFT,
      } as Video;
      videoRepository.findOne.mockResolvedValue(video);

      const result = await service.confirm('user-1', 'video-1');

      expect(video.status).toBe(VideoStatus.PROCESSING);
      expect(videoQueueService.enqueueProcessVideo).toHaveBeenCalledWith(
        'video-1',
      );
      expect(result).toEqual({
        id: 'video-1',
        slug: 'abc',
        status: VideoStatus.PROCESSING,
      });
    });

    it('reverts the video to draft when enqueue fails', async () => {
      channelRepository.findOne.mockResolvedValue({
        id: 'channel-1',
      } as Channel);
      const video = {
        id: 'video-1',
        slug: 'abc',
        status: VideoStatus.DRAFT,
      } as Video;
      videoRepository.findOne.mockResolvedValue(video);
      videoQueueService.enqueueProcessVideo.mockRejectedValue(
        new Error('queue down'),
      );

      await expect(service.confirm('user-1', 'video-1')).rejects.toThrow(
        'queue down',
      );

      expect(video.status).toBe(VideoStatus.DRAFT);
      expect(videoRepository.save).toHaveBeenCalledTimes(2);
    });

    it('throws VideoNotInDraftException when the video is not draft', async () => {
      channelRepository.findOne.mockResolvedValue({
        id: 'channel-1',
      } as Channel);
      videoRepository.findOne.mockResolvedValue({
        id: 'video-1',
        slug: 'abc',
        status: VideoStatus.READY,
      } as Video);

      await expect(service.confirm('user-1', 'video-1')).rejects.toBeInstanceOf(
        VideoNotInDraftException,
      );
    });
  });

  describe('getStreamUrl', () => {
    it('returns a stream URL for a ready video', async () => {
      videoRepository.findOne.mockResolvedValue({
        slug: 'abc',
        status: VideoStatus.READY,
        storage_key: 'videos/abc/source.mp4',
      } as Video);
      storageService.getStreamUrl.mockResolvedValue('http://minio:9000/stream');

      const url = await service.getStreamUrl('abc');

      expect(storageService.getStreamUrl).toHaveBeenCalledWith(
        'videos/abc/source.mp4',
      );
      expect(url).toBe('http://minio:9000/stream');
    });

    it('throws VideoNotReadyException for a non-ready video', async () => {
      videoRepository.findOne.mockResolvedValue({
        slug: 'abc',
        status: VideoStatus.PROCESSING,
        storage_key: 'videos/abc/source.mp4',
      } as Video);

      await expect(service.getStreamUrl('abc')).rejects.toBeInstanceOf(
        VideoNotReadyException,
      );
    });

    it('throws VideoNotFoundException for an unknown slug', async () => {
      videoRepository.findOne.mockResolvedValue(null);

      await expect(service.getStreamUrl('abc')).rejects.toBeInstanceOf(
        VideoNotFoundException,
      );
    });
  });

  describe('getDownloadUrl', () => {
    it('returns a download URL using the original filename', async () => {
      videoRepository.findOne.mockResolvedValue({
        slug: 'abc',
        status: VideoStatus.READY,
        storage_key: 'videos/abc/source.mp4',
        original_filename: 'clip.mp4',
      } as Video);
      storageService.getDownloadUrl.mockResolvedValue(
        'http://minio:9000/download',
      );

      const url = await service.getDownloadUrl('abc');

      expect(storageService.getDownloadUrl).toHaveBeenCalledWith(
        'videos/abc/source.mp4',
        'clip.mp4',
      );
      expect(url).toBe('http://minio:9000/download');
    });
  });
});
