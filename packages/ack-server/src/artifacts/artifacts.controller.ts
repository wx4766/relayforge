import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import {
  CurrentPrincipal,
  getRequestContext,
} from '../common/decorators/current-principal.decorator';
import { UuidPipe } from '../common/uuid.pipe';
import {
  ArtifactsService,
  type ArtifactDownloadTicket,
  type ArtifactUploadTicket,
  type ArtifactView,
} from './artifacts.service';
import { CreateArtifactDto, ListArtifactsQueryDto } from './dto/artifact.dto';

@Controller('projects/:projectId/artifacts')
export class ArtifactsController {
  constructor(private readonly artifacts: ArtifactsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Body() dto: CreateArtifactDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<ArtifactUploadTicket> {
    return this.artifacts.create(actor, projectId, dto, getRequestContext(req), idempotencyKey);
  }

  @Get()
  list(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Query() query: ListArtifactsQueryDto,
    @Req() req: Request,
  ): Promise<ArtifactView[]> {
    return this.artifacts.list(actor, projectId, query, getRequestContext(req));
  }

  @Get(':artifactId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('artifactId', UuidPipe) artifactId: string,
    @Req() req: Request,
  ): Promise<ArtifactView> {
    return this.artifacts.get(actor, projectId, artifactId, getRequestContext(req));
  }

  @Post(':artifactId/finalize')
  @HttpCode(HttpStatus.OK)
  finalize(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('artifactId', UuidPipe) artifactId: string,
    @Req() req: Request,
  ): Promise<ArtifactView> {
    return this.artifacts.finalize(actor, projectId, artifactId, getRequestContext(req));
  }

  @Post(':artifactId/upload-url')
  @HttpCode(HttpStatus.OK)
  refreshUploadUrl(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('artifactId', UuidPipe) artifactId: string,
    @Req() req: Request,
  ): Promise<ArtifactUploadTicket> {
    return this.artifacts.refreshUploadTicket(actor, projectId, artifactId, getRequestContext(req));
  }

  @Post(':artifactId/download-url')
  @HttpCode(HttpStatus.OK)
  createDownloadUrl(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('artifactId', UuidPipe) artifactId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<ArtifactDownloadTicket> {
    return this.artifacts.createDownloadUrl(
      actor,
      projectId,
      artifactId,
      getRequestContext(req),
      idempotencyKey,
    );
  }

  @Delete(':artifactId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('artifactId', UuidPipe) artifactId: string,
    @Req() req: Request,
  ): Promise<void> {
    await this.artifacts.remove(actor, projectId, artifactId, getRequestContext(req));
  }
}
