import { IsIn, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import { PROJECT_ROLES, type SystemRoleKey } from '@relayforge/ack-core';
import { SLUG_MESSAGE, SLUG_PATTERN } from '../../common/patterns';

export class CreateProjectDto {
  @IsString()
  @Length(2, 63)
  @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  slug!: string;

  @IsString()
  @Length(1, 120)
  name!: string;

  @IsOptional()
  @IsString()
  @Length(0, 1000)
  description?: string;
}

export class UpdateProjectDto {
  @IsOptional()
  @IsString()
  @Length(1, 120)
  name?: string;

  @IsOptional()
  @IsString()
  @Length(0, 1000)
  description?: string;
}

export class AddProjectMemberDto {
  @IsUUID()
  principalId!: string;

  @IsIn(PROJECT_ROLES)
  roleKey!: SystemRoleKey;
}

export class UpdateProjectMemberDto {
  @IsIn(PROJECT_ROLES)
  roleKey!: SystemRoleKey;
}
