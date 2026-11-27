import type { DashboardAnalytics, DashboardPeriod, DashboardSnapshot, DashboardOrderDetail, DashboardOrderList, DashboardOrderQuery, OrderSupervisionList, OrderSupervisionQuery } from "@sky-club/common";
import type Resp from "@/models/Resp";
import { createAppRequest } from "./request";

const request = createAppRequest("/admin/club/dashboard");
const supervisionRequest = createAppRequest("/admin/club/supervision");

export async function getDashboardSnapshot(signal: AbortSignal) {
  const response: Resp<DashboardSnapshot> = await request.get("", { params: { view: "snapshot" }, signal });
  const data = response.getData();
  if (!data) throw new Error("仪表盘数据为空");
  return data;
}

export async function getDashboardAnalytics(params: DashboardPeriod, signal: AbortSignal) {
  const response: Resp<DashboardAnalytics> = await request.get("/analytics", { params, signal });
  const data = response.getData();
  if (!data) throw new Error("周期分析数据为空");
  return data;
}

export async function getDashboardOrders(params: DashboardOrderQuery) {
  const response: Resp<DashboardOrderList> = await request.get("/orders", { params });
  const data = response.getData();
  if (!data) throw new Error("订单清单数据为空");
  return data;
}

export async function getSupervisionOrders(params: OrderSupervisionQuery) {
  const response: Resp<OrderSupervisionList> = await supervisionRequest.get("/orders", { params });
  const data = response.getData();
  if (!data) throw new Error("订单清单数据为空");
  return data;
}

export async function getDashboardOrder(id: string) {
  const response: Resp<DashboardOrderDetail> = await request.get(`/orders/${encodeURIComponent(id)}`);
  const data = response.getData();
  if (!data) throw new Error("订单详情数据为空");
  return data;
}
