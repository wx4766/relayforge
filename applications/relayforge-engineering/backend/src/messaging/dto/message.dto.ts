import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';
import { ACK_MESSAGE_INTENTS, type AckMessageIntent } from '@relayforge/ack-core';

export class SendMessageDto {
  @IsIn(ACK_MESSAGE_INTENTS)
  intent!: AckMessageIntent;

  @IsOptional()
  @IsString()
  @Length(1, 128)
  schema?: string;

  @IsOptional()
  @IsString()
  @Length(1, 32)
  schemaVersion?: string;

  @IsObject()
  payload!: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  artifactRefs?: string[];

  @IsOptional()
  @IsUUID('4')
  correlationId?: string;

  @IsOptional()
  @IsUUID('4')
  causationId?: string;
}

export class ListMessagesQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}
