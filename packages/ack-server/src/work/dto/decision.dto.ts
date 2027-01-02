import { Type } from 'class-transformer';
import { IsIn, IsInt, IsObject, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { DECISION_STATUSES, type DecisionStatus } from '@relayforge/ack-core';
import { SkipIfUndefined } from '../../common/validation';

export class CreateDecisionDto {
  @SkipIfUndefined()
  @IsString()
  @Length(1, 128)
  decisionType?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 200)
  title?: string;

  @IsString()
  @Length(1, 128)
  resourceType!: string;

  @IsString()
  @Length(1, 256)
  resourceId!: string;

  @IsString()
  @Length(1, 128)
  action!: string;

  @SkipIfUndefined()
  @IsUUID('4')
  workItemId?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 2000)
  reason?: string;

  @SkipIfUndefined()
  @IsObject()
  payload?: Record<string, unknown>;

  @SkipIfUndefined()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(86400)
  expiresInSeconds?: number;
}

export class ResolveDecisionDto {
  @SkipIfUndefined()
  @IsString()
  @Length(1, 2000)
  note?: string;
}

export class ListDecisionsQueryDto {
  @SkipIfUndefined()
  @IsIn(DECISION_STATUSES)
  status?: DecisionStatus;

  @SkipIfUndefined()
  @IsUUID('4')
  workItemId?: string;

  @SkipIfUndefined()
  @IsUUID('4')
  workflowInstanceId?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 128)
  resourceType?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 256)
  resourceId?: string;
}
