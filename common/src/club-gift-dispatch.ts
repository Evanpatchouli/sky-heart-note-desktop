import type { GiftPriceSegment } from './club-pricing';
import type { GiftSuborder } from './club-gift-suborders';

export interface GiftWindow {
  startDate: string;
  endDate: string;
}

export interface GiftDirectedAssignment extends GiftWindow {
  userId: string;
  dailyGiftTimes: number;
}

export interface GiftSegmentDispatchInput extends GiftWindow {
  segmentIndex?: number;
  suborderId?: string;
  openToClaim: boolean;
  directed: GiftDirectedAssignment[];
}

export interface GiftDayAllocation extends GiftWindow {
  dailyGiftTimes: number;
}

export interface GiftOffer extends GiftDirectedAssignment {
  suborderId?: string;
  schedule: GiftDayAllocation[];
  id: string;
  giftTimes: number;
  transferredFromShareId?: string;
  accepted: boolean;
}

export interface GiftExecutionAccount {
  id: string;
  personalAccountId: string;
  localAccountId: string;
  name: string;
  userId: string;
  memberNickname: string | null;
  recipientGameAccount: string;
  linkedAt: string;
  shareIds: string[];
  suborderId?: string;
  suborderIds?: string[];
}

export interface GiftShare extends GiftDirectedAssignment {
  suborderId?: string;
  schedule: GiftDayAllocation[];
  id: string;
  kind: 'public' | 'directed';
  giftTimes: number;
  netGiftTimes: number;
  originalSchedule?: GiftDayAllocation[];
  actualReceivedHearts?: number;
  transferredGiftTimes?: number;
  deliveredGiftTimes?: number;
  executionGameAccounts?: GiftExecutionAccount[];
}

export interface GiftClaimResult {
  suborderId?: string;
  shareId?: string;
  requestedDailyGiftTimes: number;
  additionalRequestedDailyGiftTimes?: number;
  dailyGiftTimes: number;
  giftTimes: number;
  schedule: GiftDayAllocation[];
  actualReceivedHearts?: number;
}

export interface GiftDispatchSegment extends GiftWindow {
  agreedDailyGiftTimes?: number;
  unreportedDailyGiftTimes?: number;
  agreedGiftTimes?: number;
  wageCents?: number;
  confirmed?: boolean;
  segmentIndex: number;
  suborderId?: string;
  acceptingClaims?: boolean;
  claimBlockReason?: string;
  quotePeriod?: GiftPriceSegment['period'];
  promotionalGiftTimes?: number;
  openToClaim: boolean;
  publicDailyGiftTimes: number;
  publicRemainingGiftTimes: number;
  publicSchedule: GiftDayAllocation[];
  myPublicRequestedDailyGiftTimes?: number;
  offers: GiftOffer[];
  shares: GiftShare[];
}

export interface GiftAllocationTotals {
  paidGiftTimes: number;
  promotionalGiftTimes?: number;
  claimedGiftTimes: number;
  directedPendingGiftTimes: number;
  publicRemainingGiftTimes: number;
  unconfiguredGiftTimes: number;
  unallocatedGiftTimes: number;
}

export interface GiftDispatchPreparation {
  quotes: GiftPriceSegment[];
  suborders: GiftSuborder[];
  segments: (GiftDispatchSegment & {
    memberAllocations: { userId: string; giftTimes: number; schedule: GiftDayAllocation[] }[];
  })[];
  acceptingClaims: boolean;
  totals: GiftAllocationTotals;
  segmentTotals: (GiftAllocationTotals & {
    segmentIndex: number;
    suborderId: string;
    configured: boolean;
    acceptingClaims: boolean;
    claimBlockReason?: string;
    window?: GiftWindow;
  })[];
  candidates: { userId: string; nickname: string | null }[];
}

export interface GiftClaimOrder {
  manualSelection?: boolean;
  isDispatcher?: boolean;
  dispatcherNickname?: string | null;
  customerNickname?: string | null;
  specialRequirements?: string;
  id: string;
  title?: string;
  source: 'direct_dispatch' | 'client_order';
  dispatcherUserId: string;
  requestedGiftTimes: number;
  promotionalGiftTimes?: number;
  estimatedReceivedHearts?: number;
  recipientGameAccount?: string;
  acceptingClaims?: boolean;
  claimBlockReason?: string;
  segments: GiftDispatchSegment[];
}

export type GiftClaimFilter = 'all' | 'public' | 'directed';

export type GiftClaimNoticeTarget =
  | { status: 'gift_located'; clubId: string; orderId: string; order: GiftClaimOrder }
  | { status: 'withdrawn' | 'directed_elsewhere' | 'awaiting_times_allocation'; clubId: string }
  | { status: 'stopped'; clubId: string; reason: string }
  | { status: 'missing' | 'unavailable'; clubId?: string };
