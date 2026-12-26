import { IsEmail, IsIn, IsOptional, IsString, Length } from 'class-validator';
import { PRINCIPAL_KINDS, type PrincipalKind } from '@relayforge/ack-core';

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
}
