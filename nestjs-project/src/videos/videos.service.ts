import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'node:crypto';
import { extname } from 'node:path';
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

export interface CreatedVideo {
  id: string;
  slug: string;
  title: string;
  status: VideoStatus;
  uploadUrl: string;
  uploadExpiresAt: string;
}

export interface ConfirmedVideo {
  id: string;
  slug: string;
  status: VideoStatus;
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    @InjectRepository(Channel)
    private readonly channelRepository: Repository<Channel>,
    private readonly storageService: StorageService,
    private readonly videoQueueService: VideoQueueService,
  ) {}

  async create(userId: string, dto: CreateVideoDto): Promise<CreatedVideo> {
    const channel = await this.channelRepository.findOne({
      where: { user_id: userId },
    });
    if (!channel) {
      throw new ChannelNotFoundException();
    }

    const slug = randomBytes(12).toString('base64url');
    const storageKey = `videos/${slug}/source${extname(dto.filename)}`;
    const { url, expiresAt } =
      await this.storageService.getUploadUrl(storageKey);

    const video = this.videoRepository.create({
      slug,
      channel,
      title: dto.title,
      original_filename: dto.filename,
      status: VideoStatus.DRAFT,
      storage_key: storageKey,
    });
    await this.videoRepository.save(video);

    return {
      id: video.id,
      slug,
      title: video.title,
      status: video.status,
      uploadUrl: url,
      uploadExpiresAt: expiresAt,
    };
  }

  async findOneForOwner(userId: string, videoId: string): Promise<Video> {
    const channel = await this.channelRepository.findOne({
      where: { user_id: userId },
    });
    if (!channel) {
      throw new ChannelNotFoundException();
    }

    const video = await this.videoRepository.findOne({
      where: { id: videoId, channel: { id: channel.id } },
    });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  async confirm(userId: string, videoId: string): Promise<ConfirmedVideo> {
    const video = await this.findOneForOwner(userId, videoId);
    if (video.status !== VideoStatus.DRAFT) {
      throw new VideoNotInDraftException();
    }

    video.status = VideoStatus.PROCESSING;
    await this.videoRepository.save(video);
    try {
      await this.videoQueueService.enqueueProcessVideo(video.id);
    } catch (error) {
      video.status = VideoStatus.DRAFT;
      await this.videoRepository.save(video);
      throw error;
    }

    return { id: video.id, slug: video.slug, status: video.status };
  }

  async getStreamUrl(slug: string): Promise<string> {
    const video = await this.findBySlug(slug);
    if (video.status !== VideoStatus.READY || !video.storage_key) {
      throw new VideoNotReadyException();
    }
    return this.storageService.getStreamUrl(video.storage_key);
  }

  async getDownloadUrl(slug: string): Promise<string> {
    const video = await this.findBySlug(slug);
    if (video.status !== VideoStatus.READY || !video.storage_key) {
      throw new VideoNotReadyException();
    }
    const filename = video.original_filename ?? `${video.slug}.mp4`;
    return this.storageService.getDownloadUrl(video.storage_key, filename);
  }

  private async findBySlug(slug: string): Promise<Video> {
    const video = await this.videoRepository.findOne({ where: { slug } });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }
}
