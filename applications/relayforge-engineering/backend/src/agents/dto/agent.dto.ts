import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { AGENT_REGISTRATION_DEFAULTS, RUNTIME_TYPE_PATTERN } from '@relayforge/ack-core';

export const CAPABILITY_KEY_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/;

export class AgentCapabilityDto {
  @IsString()
  @Length(1, 64)
  @Matches(CAPABILITY_KEY_PATTERN)
  key!: string;

  @IsOptional()
  @IsString()
  @Length(1, 200)
  description?: string;

  @IsOptional()
  @IsString()
  @Length(1, 32)
  version?: string;
}

export class UpdateAgentRegistrationDto {
  @IsOptional()
  @IsString()
  @Length(1, 48)
  @Matches(RUNTIME_TYPE_PATTERN)
  runtimeType?: string;

  @IsOptional()
  @IsString()
  @Length(1, 64)
  runtimeVersion?: string;

  @IsOptional()
  @IsString()
  @Length(1, 32)
  version?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @ValidateNested({ each: true })
  @Type(() => AgentCapabilityDto)
  capabilities?: AgentCapabilityDto[];

  @IsOptional()
  @IsInt()
  @Min(AGENT_REGISTRATION_DEFAULTS.minHeartbeatIntervalSeconds)
  @Max(AGENT_REGISTRATION_DEFAULTS.maxHeartbeatIntervalSeconds)
  heartbeatIntervalSeconds?: number;
}
