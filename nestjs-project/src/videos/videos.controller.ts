import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import {
  type ConfirmedVideo,
  type CreatedVideo,
  VideosService,
} from './videos.service';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Create a video draft',
    description:
      'Pre-registers a video as draft and returns a presigned upload URL to storage.',
  })
  @ApiResponse({
    status: 201,
    description: 'Video draft created with upload URL',
    schema: {
      properties: {
        id: { type: 'string', format: 'uuid' },
        slug: { type: 'string' },
        title: { type: 'string' },
        status: { type: 'string', example: 'draft' },
        uploadUrl: { type: 'string' },
        uploadExpiresAt: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<CreatedVideo> {
    return this.videosService.create(user.sub, dto);
  }

  @Get(':id')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get a video owned by the caller',
    description: 'Returns the video state for a video owned by the caller.',
  })
  @ApiResponse({
    status: 200,
    description: 'Video found',
    schema: { $ref: getSchemaPath(VideoResponseDto) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async findOne(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<VideoResponseDto> {
    const video = await this.videosService.findOneForOwner(user.sub, id);
    return VideoResponseDto.fromEntity(video);
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Confirm upload',
    description:
      'Marks the draft as processing and enqueues the video for processing.',
  })
  @ApiResponse({
    status: 202,
    description: 'Processing enqueued',
    schema: {
      properties: {
        id: { type: 'string', format: 'uuid' },
        slug: { type: 'string' },
        status: { type: 'string', example: 'processing' },
      },
    },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video not in draft state',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async confirm(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<ConfirmedVideo> {
    return this.videosService.confirm(user.sub, id);
  }

  @Public()
  @Get(':slug/stream')
  @ApiOperation({
    summary: 'Stream a ready video',
    description:
      'Redirects to a presigned storage URL for streaming the video.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to stream URL' })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async stream(
    @Param('slug') slug: string,
    @Res() res: Response,
  ): Promise<void> {
    const url = await this.videosService.getStreamUrl(slug);
    res.redirect(url);
  }

  @Public()
  @Get(':slug/download')
  @ApiOperation({
    summary: 'Download a ready video',
    description:
      'Redirects to a presigned storage URL that forces a file download.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to download URL' })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async download(
    @Param('slug') slug: string,
    @Res() res: Response,
  ): Promise<void> {
    const url = await this.videosService.getDownloadUrl(slug);
    res.redirect(url);
  }
}
