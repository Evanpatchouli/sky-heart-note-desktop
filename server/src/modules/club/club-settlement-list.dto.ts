import { IsIn, Matches, ValidateIf } from 'class-validator';
import {
  settlementBusinessLabels, settlementOrderStatusLabels,
  type SettlementBusiness, type SettlementOrderListQuery, type SettlementOrderStatus,
} from '@sky-club/common';
import { NumberedPageQuery } from '../../common/dto/numbered-page.dto';

export class ClubSettlementListQuery extends NumberedPageQuery implements SettlementOrderListQuery {
  @ValidateIf((_, value) => value !== undefined)
  @Matches(/^[a-f\d]{1,24}$/i, { message: '订单 ID 须为完整标识或十六进制前缀' })
  orderId?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsIn(Object.keys(settlementBusinessLabels))
  businessType?: SettlementBusiness;

  @ValidateIf((_, value) => value !== undefined)
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  closedFrom?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  closedThrough?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsIn(Object.keys(settlementOrderStatusLabels))
  status?: SettlementOrderStatus;
}
