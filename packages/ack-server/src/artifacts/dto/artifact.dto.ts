import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  ARTIFACT_CONTENT_TYPE_PATTERN,
  ARTIFACT_DEFAULTS,
  ARTIFACT_NAME_PATTERN,
  ARTIFACT_SHA256_PATTERN,
  ARTIFACT_TYPE_PATTERN,
  type ArtifactStatus,
} from '@relayforge/ack-core';
import { SkipIfUndefined } from '../../common/validation';

const LISTABLE_ARTIFACT_STATUSES = ['PENDING_UPLOAD', 'AVAILABLE', 'REJECTED'] as const;

export class CreateArtifactDto {
  @IsString()
  @Matches(ARTIFACT_NAME_PATTERN, {
    message: `name must be 1..${ARTIFACT_DEFAULTS.maxNameLength} characters without control characters`,
  })
  name!: string;

  @SkipIfUndefined()
  @IsString()
  @Matches(ARTIFACT_TYPE_PATTERN, {
    message: `artifactType must be 1..${ARTIFACT_DEFAULTS.maxTypeLength} lowercase characters of [a-z0-9._-]`,
  })
  artifactType?: string;

  @IsString()
  @Length(1, 127)
  @Matches(ARTIFACT_CONTENT_TYPE_PATTERN, {
    message: 'contentType must be a type/subtype MIME value',
  })
  contentType!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ARTIFACT_DEFAULTS.maxBytes)
  sizeBytes!: number;

  @IsString()
  @Matches(ARTIFACT_SHA256_PATTERN, { message: 'sha256 must be 64 lowercase hex characters' })
  sha256!: string;

  @SkipIfUndefined()
  @IsUUID('4')
  supersedesArtifactId?: string;

  @SkipIfUndefined()
  @IsUUID('4')
  workItemId?: string;

  @SkipIfUndefined()
  @IsUUID('4')
  executionId?: string;

  @SkipIfUndefined()
  @IsISO8601({ strict: true })
  retentionUntil?: string;
}

export class ListArtifactsQueryDto {
  @SkipIfUndefined()
  @IsIn(LISTABLE_ARTIFACT_STATUSES)
  status?: Exclude<ArtifactStatus, 'DELETED'>;

  @SkipIfUndefined()
  @IsString()
  @Matches(ARTIFACT_TYPE_PATTERN)
  artifactType?: string;

  @SkipIfUndefined()
  @IsUUID('4')
  workItemId?: string;

  @SkipIfUndefined()
  @IsUUID('4')
  executionId?: string;
}
