import { Type } from 'class-transformer';
import { IsIn, IsInt, IsObject, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { WORKFLOW_INSTANCE_STATUSES, type WorkflowInstanceStatus } from '@relayforge/ack-core';
import { SkipIfUndefined } from '../../common/validation';

export class CreateWorkflowInstanceDto {
  @IsString()
  @Length(1, 128)
  definitionKey!: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 32)
  definitionVersion?: string;

  @SkipIfUndefined()
  @IsUUID('4')
  workItemId?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 200)
  title?: string;

  @SkipIfUndefined()
  @IsObject()
  context?: Record<string, unknown>;

  @SkipIfUndefined()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(86400)
  expiresInSeconds?: number;
}

export class WorkflowEventDto {
  @IsString()
  @Length(1, 128)
  eventName!: string;

  @SkipIfUndefined()
  @IsObject()
  payload?: Record<string, unknown>;
}

export class CancelWorkflowDto {
  @SkipIfUndefined()
  @IsString()
  @Length(1, 500)
  reason?: string;
}

export class ListWorkflowsQueryDto {
  @SkipIfUndefined()
  @IsUUID('4')
  workItemId?: string;

  @SkipIfUndefined()
  @IsIn(WORKFLOW_INSTANCE_STATUSES)
  status?: WorkflowInstanceStatus;
}
