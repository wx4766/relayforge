import { Type } from 'class-transformer';
import { IsIn, IsInt, IsString, Max, MaxLength, Min } from 'class-validator';
import { INBOX_PAGE_DEFAULT_LIMIT, INBOX_PAGE_MAX_LIMIT } from '@relayforge/ack-core';
import { SkipIfUndefined } from '../../common/validation';

export const INBOX_ENTRY_STATUSES = ['PENDING', 'ACKNOWLEDGED', 'PROCESSED'] as const;
export type InboxEntryStatusValue = (typeof INBOX_ENTRY_STATUSES)[number];

export class ListInboxQueryDto {
  @SkipIfUndefined()
  @IsIn(INBOX_ENTRY_STATUSES)
  status?: InboxEntryStatusValue;

  @SkipIfUndefined()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(INBOX_PAGE_MAX_LIMIT)
  limit?: number = INBOX_PAGE_DEFAULT_LIMIT;

  /** Deprecated legacy offset pagination; prefer `cursor`. */
  @SkipIfUndefined()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  /** Opaque keyset cursor from a previous page's `nextCursor`. */
  @SkipIfUndefined()
  @IsString()
  @MaxLength(512)
  cursor?: string;
}
