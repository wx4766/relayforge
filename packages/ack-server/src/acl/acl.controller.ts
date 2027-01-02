import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Put,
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
import { AclService, type AclEntryView } from './acl.service';
import { ListAclQueryDto, UpsertAclDto } from './dto/acl.dto';

@Controller('projects/:projectId/acl')
export class AclController {
  constructor(private readonly acl: AclService) {}

  @Get()
  list(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Query() query: ListAclQueryDto,
    @Req() req: Request,
  ): Promise<AclEntryView[]> {
    return this.acl.list(actor, projectId, query, getRequestContext(req));
  }

  @Put()
  upsert(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Body() dto: UpsertAclDto,
    @Req() req: Request,
  ): Promise<AclEntryView> {
    return this.acl.upsert(actor, projectId, dto, getRequestContext(req));
  }

  @Delete(':aclId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('aclId', UuidPipe) aclId: string,
    @Req() req: Request,
  ): Promise<void> {
    await this.acl.remove(actor, projectId, aclId, getRequestContext(req));
  }
}
