import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';
import { SkipIfUndefined } from '../../common/validation';
import { ACK_MESSAGE_INTENTS, type AckMessageIntent } from '@relayforge/ack-core';

export class SendMessageDto {
  @IsIn(ACK_MESSAGE_INTENTS)
  intent!: AckMessageIntent;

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

export class ListMessagesQueryDto {
  @SkipIfUndefined()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @SkipIfUndefined()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}
