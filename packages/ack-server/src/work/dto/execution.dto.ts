import { Type } from 'class-transformer';
import { IsInt, IsObject, IsString, Length, Max, Min } from 'class-validator';
import { EXECUTION_LEASE_DEFAULTS } from '@relayforge/ack-core';
import { SkipIfUndefined } from '../../common/validation';

export class StartExecutionDto {
  @SkipIfUndefined()
  @Type(() => Number)
  @IsInt()
  @Min(EXECUTION_LEASE_DEFAULTS.minTtlSeconds)
  @Max(EXECUTION_LEASE_DEFAULTS.maxTtlSeconds)
  leaseTtlSeconds?: number;
}

export class RenewLeaseDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  fencingToken!: number;

  @SkipIfUndefined()
  @Type(() => Number)
  @IsInt()
  @Min(EXECUTION_LEASE_DEFAULTS.minTtlSeconds)
  @Max(EXECUTION_LEASE_DEFAULTS.maxTtlSeconds)
  leaseTtlSeconds?: number;
}

export class CompleteExecutionDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  fencingToken!: number;

  @SkipIfUndefined()
  @IsObject()
  result?: Record<string, unknown>;
}

export class FailExecutionDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  fencingToken!: number;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 2000)
  error?: string;
}
