import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsString,
  IsUUID,
  Length,
} from 'class-validator';
import { SkipIfUndefined } from '../../common/validation';
import { CONVERSATION_TYPES, type ConversationType } from '@relayforge/ack-core';

export class CreateConversationDto {
  @IsIn(CONVERSATION_TYPES)
  type!: ConversationType;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 120)
  title?: string;

  /** Other participants (the creator is always added by the server). */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(99)
  @IsUUID('4', { each: true })
  memberPrincipalIds!: string[];
}

export class AddConversationMemberDto {
  @IsUUID('4')
  principalId!: string;
}
