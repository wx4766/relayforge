import { IsIn, IsObject, IsString, IsUUID, Length, ValidateIf } from 'class-validator';
import {
  WORK_ITEM_PRIORITIES,
  WORK_ITEM_STATUSES,
  type WorkItemPriority,
  type WorkItemStatus,
} from '@relayforge/ack-core';
import { SkipIfUndefined } from '../../common/validation';

export class CreateWorkItemDto {
  @IsString()
  @Length(1, 200)
  title!: string;

  /** `null` explicitly clears the description; omitted leaves it unchanged. */
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString()
  @Length(1, 4000)
  description?: string | null;

  @SkipIfUndefined()
  @IsIn(WORK_ITEM_PRIORITIES)
  priority?: WorkItemPriority;

  @SkipIfUndefined()
  @IsUUID('4')
  assigneePrincipalId?: string;

  @SkipIfUndefined()
  @IsObject()
  domainRef?: Record<string, unknown>;
}

export class UpdateWorkItemDto {
  @SkipIfUndefined()
  @IsString()
  @Length(1, 200)
  title?: string;

  /** `null` explicitly clears the description; omitted leaves it unchanged. */
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString()
  @Length(1, 4000)
  description?: string | null;

  @SkipIfUndefined()
  @IsIn(WORK_ITEM_PRIORITIES)
  priority?: WorkItemPriority;

  @SkipIfUndefined()
  @IsUUID('4')
  assigneePrincipalId?: string;

  @SkipIfUndefined()
  @IsIn(WORK_ITEM_STATUSES)
  status?: WorkItemStatus;

  @SkipIfUndefined()
  @IsObject()
  domainRef?: Record<string, unknown>;
}

export class ListWorkItemsQueryDto {
  @SkipIfUndefined()
  @IsIn(WORK_ITEM_STATUSES)
  status?: WorkItemStatus;

  @SkipIfUndefined()
  @IsIn(WORK_ITEM_PRIORITIES)
  priority?: WorkItemPriority;

  @SkipIfUndefined()
  @IsUUID('4')
  assigneePrincipalId?: string;
}
