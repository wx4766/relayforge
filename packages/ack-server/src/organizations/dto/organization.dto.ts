import { IsIn, IsString, IsUUID, Length, Matches } from 'class-validator';
import { SkipIfUndefined } from '../../common/validation';
import { ORGANIZATION_ROLES, type SystemRoleKey } from '@relayforge/ack-core';
import { SLUG_MESSAGE, SLUG_PATTERN } from '../../common/patterns';

export class CreateOrganizationDto {
  @IsString()
  @Length(2, 63)
  @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  slug!: string;

  @IsString()
  @Length(1, 120)
  name!: string;
}

export class UpdateOrganizationDto {
  @SkipIfUndefined()
  @IsString()
  @Length(1, 120)
  name?: string;
}

export class AddOrganizationMemberDto {
  @IsUUID()
  principalId!: string;

  @IsIn(ORGANIZATION_ROLES)
  roleKey!: SystemRoleKey;
}

export class UpdateOrganizationMemberDto {
  @IsIn(ORGANIZATION_ROLES)
  roleKey!: SystemRoleKey;
}
