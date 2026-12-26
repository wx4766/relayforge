import { IsIn, IsString, IsUUID, Length } from 'class-validator';
import { SkipIfUndefined } from '../../common/validation';
import {
  ACL_CONTROLLABLE_PERMISSIONS,
  ACL_EFFECTS,
  ACL_RESOURCE_TYPES,
  type AclEffect,
  type AclResourceType,
  type PermissionKey,
} from '@relayforge/ack-core';

export class ListAclQueryDto {
  @SkipIfUndefined()
  @IsIn(ACL_RESOURCE_TYPES)
  resourceType?: AclResourceType;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 100)
  resourceId?: string;
}

export class UpsertAclDto {
  @IsIn(ACL_RESOURCE_TYPES)
  resourceType!: AclResourceType;

  @IsString()
  @Length(1, 100)
  resourceId!: string;

  @IsUUID()
  principalId!: string;

  @IsIn(ACL_CONTROLLABLE_PERMISSIONS)
  permission!: PermissionKey;

  @IsIn(ACL_EFFECTS)
  effect!: AclEffect;
}
