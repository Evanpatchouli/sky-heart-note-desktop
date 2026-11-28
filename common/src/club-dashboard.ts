import type { CommissionBasis, DeliveryPeriodPreference, PricingPeriod } from './club-pricing';
import type { GiftDayAllocation, GiftWindow } from './club-gift-dispatch';
import type { GiftSuborder } from './club-gift-suborders';
import type { ServiceBusinessType } from './club-service-order';
import type { SettlementBusiness } from './club-settlement';

export type DashboardSource = "direct_dispatch" | "client_order";
export type DashboardMetric = "all" | "pending_dispatch" | "claimable" | "fulfilled" | "received" | "action_required" | "attention" | "ready_to_close";

export const dashboardOrderStatuses = {
  draft: '草稿', pending_assignment: '待分配派单人', pending_dispatch: '待派单', published: '已派发',
  in_progress: '履约中', fulfilled: '履约完成', price_review: '改价待人工核对', awaiting_customer: '改价待确认',
  awaiting_supplement: '改价待补款', needs_requote: '改价待重新核对', refund_pending: '待退款',
  refund_review: '退款待核对', refunded: '已退款', stopped: '已停送', withdrawn: '已撤回', closed: '已结单', cancelled: '已取消',
} as const;
export type DashboardOrderStatus = keyof typeof dashboardOrderStatuses;
type DashboardOrderPagination = {
  after?: string;
  limit?: number;
  page?: number;
  pageSize?: number;
};

export interface DashboardOrderRow {
  orderId: string;
  source: DashboardSource;
  dispatcherUserId: string | null;
  dispatcherNickname: string | null;
  customerUserId: string | null;
  customerName: string | null;
  title?: string;
  recipientGameAccount: string;
  dispatchStatus: string;
  status: DashboardOrderStatus;
  priceUnit: "gift_times" | "hearts";
  agreedGiftTimes: number | null;
  agreedHearts: number | null;
  claimableGiftTimes: number;
  deliveredGiftTimes: number | null;
  knownReceivedHearts: number;
  knownReceivedLines: number;
  unknownReceivedLines: number;
  pendingDispatch: boolean;
  actionLabel: string | null;
  receivedAmountCents?: number | null;
}

type OrderSupervisionField = 'orderId' | 'recipientGameAccount' | 'customerName' | 'customerUserId' |
  'dispatcherNickname' | 'dispatcherUserId' | 'source' | 'status';

type OrderFilters = {
  [Field in OrderSupervisionField]?: NonNullable<DashboardOrderRow[Field]>;
} & DashboardOrderPagination;

export type OrderSupervisionQuery = OrderFilters & { businessType?: SettlementBusiness };

export interface ServiceOrderSupervisionRow extends Pick<DashboardOrderRow, OrderSupervisionField | 'receivedAmountCents'> {
  businessType: ServiceBusinessType;
  units: number;
  acceptedUnits: number;
  startDate: string;
  scheduledStartAt?: string;
}

export type OrderSupervisionRow = (DashboardOrderRow & { businessType: 'heart_delivery' }) | ServiceOrderSupervisionRow;

export type OrderSupervisionList = Omit<DashboardOrderList, 'items'> & { items: OrderSupervisionRow[] };

export type DashboardOrderQuery = OrderFilters & {
  metric?: DashboardMetric;
  q?: string;
};

export interface DashboardOrderDetail extends DashboardOrderRow {
  suborders?: (GiftSuborder & { stoppedAt?: string })[];
  dispatchSegments: {
    segmentIndex: number;
    window?: GiftWindow;
    period?: PricingPeriod;
    dailyGiftTimes?: number;
    public: boolean;
    directed: { userId: string; nickname: string | null; amount: number; accepted: boolean; pendingSchedule?: GiftDayAllocation[] }[];
  }[];
  members: {
    userId: string;
    nickname: string | null;
    assigned: number;
    schedules: { segmentIndex: number; days: GiftDayAllocation[] }[];
    reportedGiftTimes: number | null;
    deliveredGiftTimes: number | null;
    knownReceivedHearts: number;
    knownReceivedLines: number;
    unknownReceivedLines: number;
  }[];
  reportedGiftTimes: number | null;
  pricing: {
    stage: 'published' | 'quote' | 'unquoted';
    revision: number | null;
    ruleVersion: number | null;
    basis: CommissionBasis | null;
    periodPreference: DeliveryPeriodPreference | null;
    segments: { period: PricingPeriod; paid: number; promotional: number; dailyGiftTimes?: number; unitPriceCents?: number }[];
    dispatchFeeCents?: number | null;
    clubFeeCents?: number | null;
  };
  finance?: {
    quoteCents: number | null;
    originalReceivedCents: number | null;
    continuationReceivedCents: number;
    supplementReceivedCents: number;
    refundDueCents: number | null;
    refundedCents: number | null;
    refundRemainingCents: number | null;
    netReceivedCents: number | null;
    changes: {
      id: string;
      suborderId?: string;
      amount: number | null;
      reason: string | null;
      originalPeriod?: PricingPeriod;
      targetPeriod?: PricingPeriod;
      originalUnitPriceCents?: number;
      targetUnitPriceCents?: number;
      supplementDueCents?: number | null;
      refundBasisCents?: number | null;
      refundedCents?: number;
      refundRemainingCents?: number;
    }[];
    hasSettlement: boolean;
  };
}

export interface DashboardSourceTotals {
  source: DashboardSource;
  orders: number;
  agreedGiftTimes: number;
  deliveredGiftTimes: number;
  knownReceivedHearts: number;
  knownReceivedLines: number;
  unknownReceivedLines: number;
}

export interface DashboardTrendData {
  date: string;
  newOrders: number;
  completedOrders: number;
  revenue: number;
}

export interface DashboardStatusStats {
  status: DashboardOrderStatus;
  count: number;
}

export interface DashboardMemberStats {
  userId: string;
  nickname: string | null;
  deliveredGiftTimes: number;
  knownReceivedHearts: number;
  ordersCount: number;
}

export interface DashboardHeatmapData {
  date: string;
  count: number;
}

export interface ClubDashboard {
  operations?: {
    pendingOrders: number;
    claimableGiftTimes: number;
    deliveredGiftTimes: number;
    knownReceivedHearts: number;
    knownReceivedLines: number;
    unknownReceivedLines: number;
    actionOrders: number;
    attentionOrders: number;
    sources: DashboardSourceTotals[];
    attention: DashboardOrderRow[];
  };
  finance?: {
    readyOrders: number;
    readyNetCents: number;
    clubBalanceCents: number;
    ready: { orderId: string; netReceivedCents: number }[];
  };
  analytics?: {
    trends: DashboardTrendData[];
    statusStats: DashboardStatusStats[];
    topMembers: DashboardMemberStats[];
    heatmap: DashboardHeatmapData[];
    fulfillmentRate: number;
    totalRevenue: number;
    averageOrderValue: number;
  };
}

export interface DashboardSnapshot extends Pick<ClubDashboard, 'operations' | 'finance'> {
  orderStats?: {
    statusStats: DashboardStatusStats[];
    fulfillment: { delivered: number; agreed: number };
    topMembers: DashboardMemberStats[];
  };
  receiptStats?: { totalRevenue: number; averageOrderValue: number };
}

export interface DashboardPeriod {
  startDate: string;
  endDate: string;
}

export interface DashboardAnalytics extends DashboardPeriod {
  orders?: {
    days: { date: string; newOrders: number; publishedOrders: number }[];
    hours: { weekday: number; hour: number; count: number }[];
    businesses: { businessType: SettlementBusiness; count: number }[];
    dispatchers: { userId: string; nickname: string | null; count: number }[];
    accounts: { account: string; count: number }[];
    funnel: { created: number; assigned: number; published: number; claimed: number };
  };
  finance?: {
    days: { date: string; receivedCents: number; receiptCount: number }[];
  };
}

export interface DashboardOrderList {
  items: DashboardOrderRow[];
  nextCursor: string | null;
  total?: number;
  page?: number;
}
