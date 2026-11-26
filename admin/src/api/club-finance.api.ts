import type { ClubAdjustmentRecord, ClubFinanceOverview, ClubLedgerAccount, ClubLedgerPage, ClubPenaltyList, GiftSettlementClose, PublishClubPenalty } from "@sky-club/common";
import type Resp from "@/models/Resp";
import { createAppRequest } from "./request";

const request = createAppRequest("/admin/club");

export async function getClubPenalties(params: { page: number; pageSize: number; status?: ClubAdjustmentRecord["status"] }) {
  const response: Resp<ClubPenaltyList> = await request.get("/penalties", { params });
  const data = response.getData();
  if (!data) throw new Error("罚款记录加载失败");
  return data;
}

export async function publishClubPenalty(input: PublishClubPenalty) {
  const response: Resp<ClubAdjustmentRecord> = await request.post("/penalties", input);
  return response.getData();
}

export async function getClubFinanceOverview() {
  const response: Resp<ClubFinanceOverview> = await request.get("/finance/overview");
  const data = response.getData();
  if (!data) throw new Error("财务概览加载失败");
  return data;
}

export async function getClubLedger(params: { account: ClubLedgerAccount; memberUserId?: string; page: number; pageSize: number }) {
  const response: Resp<ClubLedgerPage> = await request.get("/finance/ledger", { params });
  const data = response.getData();
  if (!data) throw new Error("入账流水加载失败");
  return data;
}

export async function closeGiftSettlement(orderId: string, input: { requestId: string; calculationId: string }) {
  const response: Resp<GiftSettlementClose> = await request.post(`/orders/${encodeURIComponent(orderId)}/settlement/close`, input);
  return response.getData();
}
