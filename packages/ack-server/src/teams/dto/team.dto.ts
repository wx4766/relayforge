import { IsString, IsUUID, Length, Matches } from 'class-validator';
import { SkipIfUndefined } from '../../common/validation';
import { SLUG_MESSAGE, SLUG_PATTERN } from '../../common/patterns';

export class CreateTeamDto {
  @IsString()
  @Length(2, 63)
  @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  slug!: string;

  @IsString()
  @Length(1, 120)
  name!: string;

  @SkipIfUndefined()
  @IsString()
  @Length(0, 1000)
  description?: string;
}

export class UpdateTeamDto {
  @SkipIfUndefined()
  @IsString()
  @Length(1, 120)
  name?: string;

  @SkipIfUndefined()
  @IsString()
  @Length(0, 1000)
  description?: string;
}

export class AddTeamMemberDto {
  @IsUUID()
  principalId!: string;
}
