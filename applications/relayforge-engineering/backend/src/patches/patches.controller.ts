import {
  Body,
  Controller,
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
  CompleteVerificationDto,
  CreateMergeAuthorizationDto,
  CreatePatchProposalDto,
  CreateVerificationDto,
  ListPatchProposalsQueryDto,
} from './dto/patch.dto';
import {
  MergeAuthorizationService,
  type MergeAuthorizationView,
  type MergeSyncView,
} from './merge-authorization.service';
import {
  PatchesService,
  type PatchProposalDetailView,
  type PatchProposalView,
  type VerificationRunView,
} from './patches.service';

@Controller('projects/:projectId/patch-proposals')
export class PatchesController {
  constructor(
    private readonly patches: PatchesService,
    private readonly mergeAuthorizations: MergeAuthorizationService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Body() dto: CreatePatchProposalDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<PatchProposalDetailView> {
    return this.patches.create(actor, projectId, dto, getRequestContext(req), idempotencyKey);
  }

  @Get()
  list(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Query() query: ListPatchProposalsQueryDto,
    @Req() req: Request,
  ): Promise<PatchProposalView[]> {
    return this.patches.list(actor, projectId, query, getRequestContext(req));
  }

  @Get(':patchProposalId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('patchProposalId', UuidPipe) patchId: string,
    @Req() req: Request,
  ): Promise<PatchProposalDetailView> {
    return this.patches.get(actor, projectId, patchId, getRequestContext(req));
  }

  @Post(':patchProposalId/verifications')
  @HttpCode(HttpStatus.CREATED)
  createVerification(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('patchProposalId', UuidPipe) patchId: string,
    @Body() dto: CreateVerificationDto,
    @Req() req: Request,
  ): Promise<VerificationRunView> {
    return this.patches.createVerification(actor, projectId, patchId, dto, getRequestContext(req));
  }

  @Post(':patchProposalId/verifications/:verificationId/complete')
  @HttpCode(HttpStatus.OK)
  completeVerification(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('patchProposalId', UuidPipe) patchId: string,
    @Param('verificationId', UuidPipe) verificationId: string,
    @Body() dto: CompleteVerificationDto,
    @Req() req: Request,
  ): Promise<VerificationRunView> {
    return this.patches.completeVerification(
      actor,
      projectId,
      patchId,
      verificationId,
      dto,
      getRequestContext(req),
    );
  }

  @Post(':patchProposalId/merge-authorizations')
  @HttpCode(HttpStatus.CREATED)
  createMergeAuthorization(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('patchProposalId', UuidPipe) patchId: string,
    @Body() dto: CreateMergeAuthorizationDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<MergeAuthorizationView> {
    return this.mergeAuthorizations.create(
      actor,
      projectId,
      patchId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }

  @Post(':patchProposalId/merge-authorizations/:decisionId/sync')
  @HttpCode(HttpStatus.OK)
  syncMergeAuthorization(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('patchProposalId', UuidPipe) patchId: string,
    @Param('decisionId', UuidPipe) decisionId: string,
    @Req() req: Request,
  ): Promise<MergeSyncView> {
    return this.mergeAuthorizations.sync(
      actor,
      projectId,
      patchId,
      decisionId,
      getRequestContext(req),
    );
  }
}
