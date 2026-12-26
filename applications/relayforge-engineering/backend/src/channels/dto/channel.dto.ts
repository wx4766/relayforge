import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsObject,
  IsString,
  IsUUID,
  Length,
  Matches,
  ValidateNested,
} from 'class-validator';
import { SkipIfUndefined } from '../../common/validation';
import {
  AUDIENCE_SCOPES,
  CHANNEL_TYPES,
  type AudienceScope,
  type ChannelType,
} from '@relayforge/ack-core';
import { SLUG_PATTERN } from '../../common/patterns';

export class CreateChannelDto {
  @IsIn(CHANNEL_TYPES)
  type!: ChannelType;

  @IsString()
  @Length(1, 63)
  @Matches(SLUG_PATTERN)
  slug!: string;

  @IsString()
  @Length(1, 120)
  name!: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 1000)
  description?: string;
}

export class UpdateChannelDto {
  @SkipIfUndefined()
  @IsString()
  @Length(1, 120)
  name?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 1000)
  description?: string;
}

export class AddChannelMemberDto {
  @IsUUID('4')
  principalId!: string;
}

export class AudienceSpecDto {
  @IsIn(AUDIENCE_SCOPES)
  scope!: AudienceScope;

  @SkipIfUndefined()
  @IsUUID('4')
  teamId?: string;
}

export class PublishAnnouncementDto {
  @SkipIfUndefined()
  @IsString()
  @Length(1, 128)
  schema?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 32)
  schemaVersion?: string;

  @IsObject()
  payload!: Record<string, unknown>;

  @SkipIfUndefined()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  artifactRefs?: string[];

  @SkipIfUndefined()
  @IsUUID('4')
  correlationId?: string;

  @SkipIfUndefined()
  @IsUUID('4')
  causationId?: string;

  @IsObject()
  @ValidateNested()
  @Type(() => AudienceSpecDto)
  audience!: AudienceSpecDto;
}

export class CorrectAnnouncementDto {
  @SkipIfUndefined()
  @IsString()
  @Length(1, 128)
  schema?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 32)
  schemaVersion?: string;

  @IsObject()
  payload!: Record<string, unknown>;

  @SkipIfUndefined()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  artifactRefs?: string[];

  @SkipIfUndefined()
  @IsUUID('4')
  correlationId?: string;

  @SkipIfUndefined()
  @IsUUID('4')
  causationId?: string;
}
