import type { AdminGiftSettlement, AdminSettlement, ClubPromotionPolicy, CommissionBasis, CommissionRule, DispatchPricing, GiftSettlementRow, PlatformPromotionSource, ServiceBusinessType, SettlementOrderRow } from "@sky-club/common";
import type Resp from "@/models/Resp";
import { createAppRequest } from "./request";

const request = createAppRequest("/admin/club");

export interface AdminClub {
  name: string;
  permissions: string[];
  canDecideAdjustments: boolean;
}

type OrderSource = "direct_dispatch" | "client_order";

export type DispatchPricingRow = CommissionRule & Partial<Pick<DispatchPricing, "dispatchFeeCents" | "segments" | "giftSegments" | "priceUnit" | "revision">> & {
  id: string;
  source: OrderSource;
  recipientGameAccount: string;
  dispatcherUserId: string | null;
  dispatcherNickname: string | null;
  publishedAt: string | null;
};

export type MemberOrderBusiness = "heart_delivery" | ServiceBusinessType;
export type MemberOrderResponsibility = "dispatcher" | "executor";
export interface ClubMember {
  userId: string;
  nickname: string | null;
  active: boolean;
  dispatcher: boolean;
  orderCounts: Record<MemberOrderBusiness, Record<MemberOrderResponsibility, number>>;
}

export interface MemberOrderRecord {
  id: string;
  source: OrderSource;
  status: string;
  createdAt: string;
  publishedAt: string | null;
}

export async function getClubMembers() {
  const response: Resp<ClubMember[]> = await request.get("/members");
  return response.getData() ?? [];
}

export async function setClubMemberDispatcher(userId: string, dispatcher: boolean) {
  return request.patch(`/members/${encodeURIComponent(userId)}/dispatcher`, { dispatcher });
}

export async function getClubMemberOrders(userId: string, business: MemberOrderBusiness, responsibility: MemberOrderResponsibility, after?: string) {
  const response: Resp<{ items: MemberOrderRecord[]; nextCursor: string | null }> = await request.get(
    `/members/${encodeURIComponent(userId)}/orders`, { params: { business, responsibility, after } },
  );
  return response.getData() ?? { items: [], nextCursor: null };
}

export async function getAdminClub() {
  const response: Resp<AdminClub> = await request.get("");
  return response.getData();
}

export async function getCommissionRule() {
  const response: Resp<CommissionRule | null> = await request.get("/commission-rule");
  return response.getData() ?? null;
}

export async function saveCommissionRule(input: { expectedVersion: number; clubFeeCents: number }) {
  const response: Resp<CommissionRule> = await request.patch("/commission-rule", input);
  return response.getData() ?? null;
}

export async function getDispatchHistory(query: { source?: OrderSource; basis?: CommissionBasis; version?: number; after?: string }) {
  const response: Resp<{ items: DispatchPricingRow[]; nextCursor: string | null }> = await request.get("/dispatch-pricing", { params: { limit: 5, ...query } });
  return response.getData() ?? { items: [], nextCursor: null };
}

export async function getClubPromotions() {
  const response: Resp<ClubPromotionPolicy> = await request.get("/promotions");
  return response.getData();
}

export async function saveClubPromotions(input: { expectedVersion: number; activityName?: string; activityPayableBasisPoints?: number }) {
  const response: Resp<ClubPromotionPolicy> = await request.patch("/promotions", input);
  return response.getData();
}

export async function issueClubCoupon(input: {
  requestId: string; customerUserId: string; name: string; kind: "rate_coupon" | "threshold_coupon";
  payableBasisPoints?: number; thresholdCents?: number; discountCents?: number;
}) {
  const response: Resp<PlatformPromotionSource> = await request.post("/promotions/coupons", input);
  return response.getData();
}

export async function getSettlements(after?: string) {
  const response: Resp<{ items: (SettlementOrderRow | GiftSettlementRow)[]; nextCursor: string | null }> =
    await request.get("/settlements", { params: { after } });
  return response.getData() ?? { items: [], nextCursor: null };
}

export async function getSettlement(orderId: string, calculationId?: string) {
  const route = `/orders/${orderId}/settlement`;
  const response: Resp<AdminSettlement | AdminGiftSettlement> = await request.get(calculationId
    ? `${route}/calculations/${calculationId}` : route);
  return response.getData();
}
