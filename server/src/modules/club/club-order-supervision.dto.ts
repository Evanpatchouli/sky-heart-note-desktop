import { dashboardOrderStatuses, USER_ID_PATTERN, type DashboardOrderStatus, type OrderSupervisionQuery } from '@sky-club/common';
import { Transform } from 'class-transformer';
import { IsIn, IsString, Length, Matches, ValidateIf } from 'class-validator';
import { ClubOrderQuery } from './club-order.dto';

export class ClubOrderSupervisionQuery extends ClubOrderQuery implements OrderSupervisionQuery {
  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => typeof value === 'string' ? value.trim().toLowerCase() : value)
  @Matches(/^[0-9a-f]{1,24}$/)
  orderId?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 120)
  recipientGameAccount?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 120)
  customerName?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => typeof value === 'string' ? value.trim().toUpperCase() : value)
  @Matches(USER_ID_PATTERN)
  customerUserId?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 120)
  dispatcherNickname?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => typeof value === 'string' ? value.trim().toUpperCase() : value)
  @Matches(USER_ID_PATTERN)
  dispatcherUserId?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsIn(Object.keys(dashboardOrderStatuses))
  status?: DashboardOrderStatus;
}
