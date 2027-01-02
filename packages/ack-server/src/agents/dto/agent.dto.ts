import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { SkipIfUndefined } from '../../common/validation';
import {
  AGENT_REGISTRATION_DEFAULTS,
  CAPABILITY_KEY_PATTERN,
  CAPABILITY_NETWORK_EGRESS,
  CAPABILITY_SCHEMA_LIMITS,
  CAPABILITY_TRUST_LEVELS,
  RUNTIME_TYPE_PATTERN,
} from '@relayforge/ack-core';

export { CAPABILITY_KEY_PATTERN };

export class CapabilityRuntimeDto {
  @IsString()
  @Length(1, 48)
  @Matches(RUNTIME_TYPE_PATTERN)
  type!: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 64)
  version?: string;
}

export class CapabilityResourceConstraintsDto {
  @SkipIfUndefined()
  @IsInt()
  @Min(1)
  @Max(CAPABILITY_SCHEMA_LIMITS.maxConstraintValue)
  maxConcurrentExecutions?: number;

  @SkipIfUndefined()
  @IsInt()
  @Min(1)
  @Max(CAPABILITY_SCHEMA_LIMITS.maxConstraintValue)
  maxMemoryMb?: number;

  @SkipIfUndefined()
  @IsInt()
  @Min(1)
  @Max(CAPABILITY_SCHEMA_LIMITS.maxConstraintValue)
  maxRuntimeSeconds?: number;

  @SkipIfUndefined()
  @IsIn([...CAPABILITY_NETWORK_EGRESS])
  networkEgress?: (typeof CAPABILITY_NETWORK_EGRESS)[number];
}

export class AgentCapabilityDto {
  @IsString()
  @Length(1, 64)
  @Matches(CAPABILITY_KEY_PATTERN)
  key!: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 200)
  description?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 32)
  version?: string;

  /** Bounded JSON Schema subset validated by normalizeCapabilityDeclaration. */
  @SkipIfUndefined()
  @IsObject()
  inputSchema?: Record<string, unknown>;

  @SkipIfUndefined()
  @IsObject()
  outputSchema?: Record<string, unknown>;

  @SkipIfUndefined()
  @ValidateNested()
  @Type(() => CapabilityRuntimeDto)
  runtime?: CapabilityRuntimeDto;

  @SkipIfUndefined()
  @ValidateNested()
  @Type(() => CapabilityResourceConstraintsDto)
  resourceConstraints?: CapabilityResourceConstraintsDto;

  /** Agent-declared trust level; metadata only, never grants permissions. */
  @SkipIfUndefined()
  @IsIn([...CAPABILITY_TRUST_LEVELS])
  trustLevel?: (typeof CAPABILITY_TRUST_LEVELS)[number];
}

export class UpdateAgentRegistrationDto {
  @SkipIfUndefined()
  @IsString()
  @Length(1, 48)
  @Matches(RUNTIME_TYPE_PATTERN)
  runtimeType?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 64)
  runtimeVersion?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 32)
  version?: string;

  @SkipIfUndefined()
  @IsArray()
  @ArrayMaxSize(64)
  @ValidateNested({ each: true })
  @Type(() => AgentCapabilityDto)
  capabilities?: AgentCapabilityDto[];

  @SkipIfUndefined()
  @IsInt()
  @Min(AGENT_REGISTRATION_DEFAULTS.minHeartbeatIntervalSeconds)
  @Max(AGENT_REGISTRATION_DEFAULTS.maxHeartbeatIntervalSeconds)
  heartbeatIntervalSeconds?: number;
}

/** Deterministic, human-only capability-based Agent selection (F3 / T-13). */
export class SelectAgentCapabilityDto {
  @IsString()
  @Length(1, 64)
  @Matches(CAPABILITY_KEY_PATTERN)
  capabilityKey!: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 32)
  capabilityVersion?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 48)
  @Matches(RUNTIME_TYPE_PATTERN)
  runtimeType?: string;

  @SkipIfUndefined()
  @IsBoolean()
  requireOnline?: boolean;

  @IsUUID()
  selectedPrincipalId!: string;

  @IsString()
  @Length(1, CAPABILITY_SCHEMA_LIMITS.maxReasonLength)
  reason!: string;
}
