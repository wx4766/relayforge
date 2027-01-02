import { IsEmail, IsString, IsUUID, Length } from 'class-validator';
import { SkipIfUndefined } from '../../common/validation';

export class LoginDto {
  @IsEmail()
  @Length(3, 254)
  email!: string;

  @IsString()
  @Length(1, 128)
  password!: string;
}

export class RefreshDto {
  @IsString()
  @Length(16, 512)
  refreshToken!: string;
}

export class LogoutDto {
  @SkipIfUndefined()
  @IsString()
  @Length(16, 512)
  refreshToken?: string;
}

export class AgentAuthDto {
  @IsUUID()
  credentialId!: string;

  @IsString()
  @Length(16, 512)
  secret!: string;
}
