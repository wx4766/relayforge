import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type { Organization } from '@prisma/client';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import {
  CurrentPrincipal,
  getRequestContext,
} from '../common/decorators/current-principal.decorator';
import type { PublicPrincipal } from '../common/serializers';
import { UuidPipe } from '../common/uuid.pipe';
import {
  AddOrganizationMemberDto,
  CreateOrganizationDto,
  UpdateOrganizationDto,
  UpdateOrganizationMemberDto,
} from './dto/organization.dto';
import { OrganizationsService, type OrganizationMemberView } from './organizations.service';

@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly organizations: OrganizationsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Body() dto: CreateOrganizationDto,
    @Req() req: Request,
  ): Promise<Organization> {
    return this.organizations.create(actor, dto, getRequestContext(req));
  }

  @Get()
  listMine(@CurrentPrincipal() actor: AuthenticatedPrincipal): Promise<Organization[]> {
    return this.organizations.listMine(actor);
  }

  @Get(':organizationId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('organizationId', UuidPipe) organizationId: string,
    @Req() req: Request,
  ): Promise<Organization> {
    return this.organizations.get(actor, organizationId, getRequestContext(req));
  }

  @Patch(':organizationId')
  update(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('organizationId', UuidPipe) organizationId: string,
    @Body() dto: UpdateOrganizationDto,
    @Req() req: Request,
  ): Promise<Organization> {
    return this.organizations.update(actor, organizationId, dto, getRequestContext(req));
  }

  @Post(':organizationId/disable')
  @HttpCode(HttpStatus.OK)
  disable(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('organizationId', UuidPipe) organizationId: string,
    @Req() req: Request,
  ): Promise<Organization> {
    return this.organizations.disable(actor, organizationId, getRequestContext(req));
  }

  @Get(':organizationId/members')
  listMembers(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('organizationId', UuidPipe) organizationId: string,
    @Req() req: Request,
  ): Promise<OrganizationMemberView[]> {
    return this.organizations.listMembers(actor, organizationId, getRequestContext(req));
  }

  @Post(':organizationId/members')
  @HttpCode(HttpStatus.CREATED)
  addMember(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('organizationId', UuidPipe) organizationId: string,
    @Body() dto: AddOrganizationMemberDto,
    @Req() req: Request,
  ): Promise<OrganizationMemberView> {
    return this.organizations.addMember(actor, organizationId, dto, getRequestContext(req));
  }

  @Patch(':organizationId/members/:principalId')
  updateMember(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('organizationId', UuidPipe) organizationId: string,
    @Param('principalId', UuidPipe) principalId: string,
    @Body() dto: UpdateOrganizationMemberDto,
    @Req() req: Request,
  ): Promise<OrganizationMemberView> {
    return this.organizations.updateMember(
      actor,
      organizationId,
      principalId,
      dto,
      getRequestContext(req),
    );
  }

  @Delete(':organizationId/members/:principalId')
  removeMember(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('organizationId', UuidPipe) organizationId: string,
    @Param('principalId', UuidPipe) principalId: string,
    @Req() req: Request,
  ): Promise<OrganizationMemberView> {
    return this.organizations.removeMember(
      actor,
      organizationId,
      principalId,
      getRequestContext(req),
    );
  }

  @Get(':organizationId/principals')
  listPrincipals(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('organizationId', UuidPipe) organizationId: string,
    @Req() req: Request,
  ): Promise<PublicPrincipal[]> {
    return this.organizations.listPrincipals(actor, organizationId, getRequestContext(req));
  }
}
