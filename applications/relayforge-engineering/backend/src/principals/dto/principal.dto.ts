import { IsEmail, IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';
import { PRINCIPAL_KINDS, RUNTIME_TYPE_PATTERN, type PrincipalKind } from '@relayforge/ack-core';

export class CreatePrincipalDto {
  @IsIn(PRINCIPAL_KINDS)
  kind!: PrincipalKind;

  @IsString()
  @Length(1, 100)
  displayName!: string;

  @IsOptional()
  @IsEmail()
  @Length(3, 254)
  email?: string;

  @IsOptional()
  @IsString()
  @Length(1, 128)
  password?: string;

  @IsOptional()
  @IsString()
  @Length(1, 100)
  agentName?: string;

  /** Optional registry metadata for AGENT principals (M2-01). */
  @IsOptional()
  @IsString()
  @Length(1, 48)
  @Matches(RUNTIME_TYPE_PATTERN)
  runtimeType?: string;

  @IsOptional()
  @IsString()
  @Length(1, 32)
  version?: string;
}
