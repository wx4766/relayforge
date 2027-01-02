import { IsEmail, IsIn, IsString, Length, Matches } from 'class-validator';
import { SkipIfUndefined } from '../../common/validation';
import { PRINCIPAL_KINDS, RUNTIME_TYPE_PATTERN, type PrincipalKind } from '@relayforge/ack-core';

export class CreatePrincipalDto {
  @IsIn(PRINCIPAL_KINDS)
  kind!: PrincipalKind;

  @IsString()
  @Length(1, 100)
  displayName!: string;

  @SkipIfUndefined()
  @IsEmail()
  @Length(3, 254)
  email?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 128)
  password?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 100)
  agentName?: string;

  /** Optional registry metadata for AGENT principals (M2-01). */
  @SkipIfUndefined()
  @IsString()
  @Length(1, 48)
  @Matches(RUNTIME_TYPE_PATTERN)
  runtimeType?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 32)
  version?: string;
}
