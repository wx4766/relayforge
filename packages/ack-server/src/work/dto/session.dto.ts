import { ArrayMaxSize, IsArray, IsObject, IsString, IsUUID, Length } from 'class-validator';
import { MAX_SESSION_PARTICIPANTS } from '@relayforge/ack-core';
import { SkipIfUndefined } from '../../common/validation';

export class CreateSessionDto {
  @IsString()
  @Length(1, 200)
  title!: string;

  @SkipIfUndefined()
  @IsObject()
  context?: Record<string, unknown>;

  @IsArray()
  @ArrayMaxSize(MAX_SESSION_PARTICIPANTS)
  @IsUUID('4', { each: true })
  participantPrincipalIds!: string[];
}

export class AddSessionParticipantDto {
  @IsUUID('4')
  principalId!: string;
}
