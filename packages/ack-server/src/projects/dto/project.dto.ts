import { IsIn, IsString, IsUUID, Length, Matches } from 'class-validator';
import { SkipIfUndefined } from '../../common/validation';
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

  @SkipIfUndefined()
  @IsString()
  @Length(0, 1000)
  description?: string;
}

export class UpdateProjectDto {
  @SkipIfUndefined()
  @IsString()
  @Length(1, 120)
  name?: string;

  @SkipIfUndefined()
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
