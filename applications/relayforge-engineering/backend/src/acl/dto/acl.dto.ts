import { IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import {
  ACL_CONTROLLABLE_PERMISSIONS,
  ACL_EFFECTS,
  ACL_RESOURCE_TYPES,
  type AclEffect,
  type AclResourceType,
  type PermissionKey,
} from '@relayforge/ack-core';

export class ListAclQueryDto {
  @IsOptional()
  @IsIn(ACL_RESOURCE_TYPES)
  resourceType?: AclResourceType;

  @IsOptional()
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
