import type { PricingPeriod } from './club-pricing';

export const MAX_GIFT_SUBORDERS_PER_ORDER = 100;

export interface GiftSuborderRequest {
  period: PricingPeriod;
  paidGiftTimes: number;
  dailyGiftTimes: number;
  startDate?: string;
  endDate?: string;
}

export interface GiftSuborder {
  id: string;
  segmentIndex: number;
  kind: 'paid' | 'promotion' | 'continuation' | 'adjustment';
  paidGiftTimes: number;
  period?: PricingPeriod;
  dailyGiftTimes?: number;
  unitPriceCents?: number;
  promotionalGiftTimes?: number;
  startDate?: string;
  endDate?: string;
  sourceSuborderId?: string;
}
