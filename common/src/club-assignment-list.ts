type Count = number | string;
type GiftRow = { giftProgress: {
  stopped: boolean; reportSyncPending: boolean; excessGiftTimes: Count; pendingPromotionalGiftTimes?: Count;
  remainingGiftTimes: number; canSubmitDaily: boolean; deliveredGiftTimes: number; observedGiftTimes: Count;
  acceptedGiftTimes: number; knownReceivedHearts: Count;
} };
type HistoricalRow = { shares: { hearts: number }[]; delivery?: {
  myStoppedHearts?: number; myPendingReports?: number; myReportSyncPending?: boolean; myExcessHearts: Count;
  myRemainingHearts: number; holdReason?: string | null; myObservedHearts: Count; myGiftTimes: Count;
} };
type ProgressRow = GiftRow | HistoricalRow;
type SortableRow = ProgressRow & { recipientGameAccount: string; personalSchedule: { endDate: string | null } };

export const personalAssignmentStatuses = {
  ready: "未开始", active: "进行中", review: "待核对", waiting: "待协商", stopped: "已停送", done: "份额已完成",
} as const;
export const personalAssignmentSortKeys = ["name", "hearts", "observed", "endDate"] as const;
export type PersonalAssignmentSortKey = (typeof personalAssignmentSortKeys)[number];

export function personalAssignmentStatus(order: ProgressRow): keyof typeof personalAssignmentStatuses {
  if ("giftProgress" in order) {
    const p = order.giftProgress;
    if (p.stopped) return "stopped";
    if (p.reportSyncPending || Number(p.excessGiftTimes) > 0 || Number(p.pendingPromotionalGiftTimes) > 0) return "review";
    if (!p.remainingGiftTimes) return "done";
    if (!p.canSubmitDaily) return "waiting";
    return p.deliveredGiftTimes || Number(p.observedGiftTimes) ? "active" : "ready";
  }
  const delivery = order.delivery;
  if (delivery?.myStoppedHearts) return "stopped";
  if (delivery?.myPendingReports || delivery?.myReportSyncPending || Number(delivery?.myExcessHearts) > 0) return "review";
  if (delivery?.myRemainingHearts === 0) return "done";
  if (delivery?.holdReason) return "waiting";
  return delivery?.myObservedHearts || delivery?.myGiftTimes ? "active" : "ready";
}

export function personalAssignmentHearts(order: Pick<HistoricalRow, "shares">) {
  return order.shares.reduce((sum, share) => sum + share.hearts, 0);
}

function compareRows(first: SortableRow, second: SortableRow, key: PersonalAssignmentSortKey) {
  switch (key) {
    case "name": return first.recipientGameAccount.localeCompare(second.recipientGameAccount, "zh-CN");
    case "hearts": {
      if ("giftProgress" in first) return "giftProgress" in second ? first.giftProgress.acceptedGiftTimes - second.giftProgress.acceptedGiftTimes : -1;
      return "giftProgress" in second ? 1 : personalAssignmentHearts(first) - personalAssignmentHearts(second);
    }
    case "observed": {
      const received = (row: SortableRow) => BigInt("giftProgress" in row ? row.giftProgress.knownReceivedHearts : row.delivery?.myObservedHearts ?? 0);
      const a = received(first), b = received(second);
      return a > b ? 1 : a < b ? -1 : 0;
    }
    case "endDate": return (first.personalSchedule.endDate ?? "").localeCompare(second.personalSchedule.endDate ?? "");
  }
}

export function comparePersonalAssignments(first: SortableRow, second: SortableRow, key: PersonalAssignmentSortKey, descending: boolean) {
  if (key === "endDate" && !!first.personalSchedule.endDate !== !!second.personalSchedule.endDate) return first.personalSchedule.endDate ? -1 : 1;
  return (descending ? -1 : 1) * compareRows(first, second, key);
}
