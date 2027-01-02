import { Type } from 'class-transformer';
import { IsIn, IsInt, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { SkipIfUndefined } from '../../common/validation';
import { AUDIT_OUTCOMES, type AuditOutcome } from '@relayforge/ack-core';

export class ListAuditQueryDto {
  @SkipIfUndefined()
  @IsUUID()
  projectId?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 100)
  action?: string;

  @SkipIfUndefined()
  @IsIn(AUDIT_OUTCOMES)
  outcome?: AuditOutcome;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 64)
  resourceType?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 128)
  resourceId?: string;

  @SkipIfUndefined()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @SkipIfUndefined()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}
