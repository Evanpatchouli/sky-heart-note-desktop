import { Tag, Typography } from "antd";
import { clubSettlementPostingLabel, dashboardOrderStatuses, formatCentsAsYuan, servicePostingLabel, type ClubLedgerEntry, type DashboardMetric, type DashboardOrderRow, type DashboardOrderStatus, type DashboardSource } from "@sky-club/common";

export function postingLabel(entry: ClubLedgerEntry) {
  if ("businessType" in entry) return servicePostingLabel[entry.kind];
  if (entry.kind === "withdrawal_payment") return "提现实付";
  if (entry.kind === "member_penalty") return entry.memberUserId ? "责任扣款" : "罚款收入";
  if (entry.kind === "customer_compensation") return "额外补偿实退";
  if (entry.kind === "compensation_cash_correction") return "补偿实退更正";
  return `${clubSettlementPostingLabel[entry.kind]}${"correctionRequestId" in entry && entry.correctionRequestId ? "（日报更正）" : ""}`;
}

export const sourceLabels: Record<DashboardSource, string> = { direct_dispatch: "直接派单", client_order: "客户端下单" };
export const metricLabels: Record<DashboardMetric, string> = {
  all: "全部订单", pending_dispatch: "待派发（含草稿）", claimable: "可承接订单", fulfilled: "已有履约订单",
  received: "已有到账记录", action_required: "改价与退款待办", attention: "全部派单与履约待办", ready_to_close: "待结单订单",
};
export function dashboardOrderUrl(options: { metric: DashboardMetric; source?: DashboardSource; order?: string }) {
  const params = new URLSearchParams({ metric: options.metric });
  if (options.source) params.set("source", options.source);
  if (options.order) params.set("order", options.order);
  return `/dashboard?${params}`;
}
export function received(known: number, unknown: number, lines: number) {
  if (!lines) return unknown ? `待确认（${unknown} 条）` : "暂无记录";
  return `${known} 颗${unknown ? `（${unknown} 条到账待确认）` : ""}`;
}
const statusColors: Partial<Record<DashboardOrderStatus, string>> = {
  pending_assignment: "gold", pending_dispatch: "gold", published: "blue", in_progress: "processing",
  fulfilled: "cyan", closed: "success", price_review: "orange", awaiting_customer: "orange",
  awaiting_supplement: "orange", needs_requote: "orange", refund_pending: "volcano", refund_review: "volcano",
};

export function orderStatus({ status }: Pick<DashboardOrderRow, "status">, label: string = dashboardOrderStatuses[status]) {
  return <Tag color={statusColors[status]}>{label}</Tag>;
}

export function orderActionDetails(row: DashboardOrderRow) {
  if (!row.actionLabel || row.actionLabel === dashboardOrderStatuses[row.status]) return null;
  return <Typography.Text type="secondary">待办 {row.actionLabel}</Typography.Text>;
}

export function orderPerson(name: string | null, id: string | null, missing: string) {
  return name && id ? `${name}（${id}）` : name || id || missing;
}

export function orderProgress(row: DashboardOrderRow) {
  if (row.priceUnit === "gift_times") {
    return {
      label: `已履约 ${row.deliveredGiftTimes ?? 0} / ${row.agreedGiftTimes ?? "待确认"} 次`,
      percent: row.agreedGiftTimes ? progressPercent(row.deliveredGiftTimes ?? 0, row.agreedGiftTimes) : undefined,
    };
  }
  return {
    label: row.agreedHearts ? `约定 ${row.agreedHearts} 颗 · ${row.knownReceivedLines ? `已知到账 ${row.knownReceivedHearts} 颗` : row.unknownReceivedLines ? "到账待确认" : "暂无到账记录"}` : "历史按颗订单",
    percent: row.agreedHearts && row.knownReceivedLines ? progressPercent(row.knownReceivedHearts, row.agreedHearts) : undefined,
  };
}

export function progressPercent(done: number, total: number) {
  return total ? Math.min(100, Math.round(done / total * 100)) : 0;
}

export function orderMoney(cents: number | null | undefined) {
  return cents == null ? "待确认" : `${cents < 0 ? "−" : ""}¥${formatCentsAsYuan(Math.abs(cents))}`;
}
