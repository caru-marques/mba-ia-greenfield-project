import { ApiProperty } from '@nestjs/swagger';
import { Video, VideoStatus } from '../entities/video.entity';

export class VideoResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ maxLength: 16 })
  slug: string;

  @ApiProperty({ maxLength: 255 })
  title: string;

  @ApiProperty({ required: false, nullable: true, type: String })
  original_filename: string | null;

  @ApiProperty({ enum: VideoStatus })
  status: VideoStatus;

  @ApiProperty({ required: false, nullable: true, type: String })
  storage_key: string | null;

  @ApiProperty({ required: false, nullable: true, type: String })
  thumbnail_key: string | null;

  @ApiProperty({ required: false, nullable: true, type: Number })
  duration_seconds: number | null;

  @ApiProperty({ required: false, nullable: true })
  metadata: Record<string, unknown> | null;

  @ApiProperty({ required: false, nullable: true, type: String })
  error_message: string | null;

  @ApiProperty({ format: 'date-time' })
  created_at: Date;

  @ApiProperty({ format: 'date-time' })
  updated_at: Date;

  static fromEntity(video: Video): VideoResponseDto {
    return {
      id: video.id,
      slug: video.slug,
      title: video.title,
      original_filename: video.original_filename,
      status: video.status,
      storage_key: video.storage_key,
      thumbnail_key: video.thumbnail_key,
      duration_seconds: video.duration_seconds,
      metadata: video.metadata,
      error_message: video.error_message,
      created_at: video.created_at,
      updated_at: video.updated_at,
    };
  }
}
