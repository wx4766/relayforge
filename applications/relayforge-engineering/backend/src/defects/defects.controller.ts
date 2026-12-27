import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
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
import { DefectsService, type DefectCaseDetailView, type DefectCaseView } from './defects.service';
import {
  AddDefectEvidenceDto,
  ClassifyDefectCaseDto,
  CreateDefectCaseDto,
  ListDefectCasesQueryDto,
  TransitionDefectCaseDto,
  UpdateDefectCaseDto,
} from './dto/defect.dto';

@Controller('projects/:projectId/defect-cases')
export class DefectsController {
  constructor(private readonly defects: DefectsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Body() dto: CreateDefectCaseDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<DefectCaseDetailView> {
    return this.defects.create(actor, projectId, dto, getRequestContext(req), idempotencyKey);
  }

  @Get()
  list(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Query() query: ListDefectCasesQueryDto,
    @Req() req: Request,
  ): Promise<DefectCaseView[]> {
    return this.defects.list(actor, projectId, query, getRequestContext(req));
  }

  @Get(':defectCaseId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('defectCaseId', UuidPipe) defectCaseId: string,
    @Req() req: Request,
  ): Promise<DefectCaseDetailView> {
    return this.defects.get(actor, projectId, defectCaseId, getRequestContext(req));
  }

  @Patch(':defectCaseId')
  update(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('defectCaseId', UuidPipe) defectCaseId: string,
    @Body() dto: UpdateDefectCaseDto,
    @Req() req: Request,
  ): Promise<DefectCaseDetailView> {
    return this.defects.update(actor, projectId, defectCaseId, dto, getRequestContext(req));
  }

  @Post(':defectCaseId/status')
  @HttpCode(HttpStatus.OK)
  transition(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('defectCaseId', UuidPipe) defectCaseId: string,
    @Body() dto: TransitionDefectCaseDto,
    @Req() req: Request,
  ): Promise<DefectCaseDetailView> {
    return this.defects.transition(actor, projectId, defectCaseId, dto, getRequestContext(req));
  }

  @Post(':defectCaseId/evidence')
  @HttpCode(HttpStatus.OK)
  addEvidence(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('defectCaseId', UuidPipe) defectCaseId: string,
    @Body() dto: AddDefectEvidenceDto,
    @Req() req: Request,
  ): Promise<DefectCaseDetailView> {
    return this.defects.addEvidence(actor, projectId, defectCaseId, dto, getRequestContext(req));
  }

  @Post(':defectCaseId/classify')
  @HttpCode(HttpStatus.OK)
  classify(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('defectCaseId', UuidPipe) defectCaseId: string,
    @Body() dto: ClassifyDefectCaseDto,
    @Req() req: Request,
  ): Promise<DefectCaseDetailView> {
    return this.defects.classify(actor, projectId, defectCaseId, dto, getRequestContext(req));
  }
}
