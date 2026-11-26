import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsMongoId,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  COMMISSION_BASES,
  DELIVERY_PERIOD_PREFERENCES,
  USER_ID_PATTERN,
  serviceBusinessLabels,
  type CommissionBasis,
  type DeliveryPeriodPreference,
  type ServiceBusinessType,
} from '@sky-club/common';
import { ORDER_SOURCES, type OrderSource } from './club-order.schema';

export class OrderRequestDto {
  @Transform(({ value }) =>
    typeof value === 'string' ? value.toLowerCase() : value,
  )
  @IsUUID('4')
  requestId: string;
}

export class AssignDispatcherDto extends OrderRequestDto {
  @Matches(USER_ID_PATTERN)
  dispatcherUserId: string;
}

class CreateOrderDto extends OrderRequestDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 120)
  recipientGameAccount: string;

  @ValidateIf((order, value) => value !== undefined || order.requestedHearts === undefined)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  requestedGiftTimes?: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  requestedHearts?: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  estimatedReceivedHearts?: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsIn(DELIVERY_PERIOD_PREFERENCES)
  deliveryPeriodPreference?: DeliveryPeriodPreference;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  doubleGiftTimes?: number;
}

export class CreateDirectOrderDto extends CreateOrderDto {
  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 80)
  customerLabel?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Matches(USER_ID_PATTERN)
  existingCustomerUserId?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 100)
  newCustomerNickname?: string;
}

export class OrderCustomerQuery {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 100)
  q: string;
}

export class CreateClientOrderDto extends CreateOrderDto {
  @ValidateIf((_, value) => value !== undefined)
  @Matches(USER_ID_PATTERN)
  dispatcherUserId?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => typeof value === 'string' ? value.toLowerCase() : value)
  @IsUUID('4')
  platformCouponId?: string;

}

export class ClubOrderQuery {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(ORDER_SOURCES)
  source?: OrderSource;

  @ValidateIf((_, value) => value !== undefined)
  @IsMongoId()
  after?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class DispatchPricingQuery extends ClubOrderQuery {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(COMMISSION_BASES)
  basis?: CommissionBasis;

  @ValidateIf((_, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  version?: number;
}

export type MemberOrderBusiness = 'heart_delivery' | ServiceBusinessType;

export class MemberOrderQuery extends ClubOrderQuery {
  @IsIn(['dispatcher', 'executor'])
  responsibility: 'dispatcher' | 'executor';

  @IsIn(['heart_delivery', ...Object.keys(serviceBusinessLabels)])
  business: MemberOrderBusiness;
}

export class EmployeeClubOrderQuery extends ClubOrderQuery {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['dispatcher', 'executor'])
  responsibility?: 'dispatcher' | 'executor';

  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['pending', 'change'])
  dispatchFilter?: 'pending' | 'change';
}

export class ClaimBoardQuery extends ClubOrderQuery {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['public', 'directed'])
  claimKind?: 'public' | 'directed';
}
