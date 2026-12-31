import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsUUID, Max, Min } from 'class-validator';
import { SkipIfUndefined } from '../../common/validation';

export class ListDeadLettersQueryDto {
  @SkipIfUndefined()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class ReplayDeadLettersDto {
  @SkipIfUndefined()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  outboxEventIds?: string[];

  @SkipIfUndefined()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  deliveryIds?: string[];
}
