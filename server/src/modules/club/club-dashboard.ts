import { ConflictException } from '@nestjs/common';
import { dashboardOrderStatuses, giftFulfillmentSegments, giftSegmentTimes, type DashboardMetric, type DashboardOrderRow, type DashboardOrderStatus } from '@sky-club/common';
import type { DailyReport } from './club-delivery.schema';
import { activeGiftSegments, giftSegmentView } from './club-gift-allocation';
import { addCounts, deliveredGiftTimesBySegment, emptyCounts, factCounts, type GiftDayFact } from './club-gift-delivery';
import { acceptsGiftExecution } from './club-gift-execution.service';
import { allGiftSubordersStopped, giftSuborderStoppedAt } from './club-gift-termination';
import { suborderIdAt } from './club-gift-suborders';
import { deliveryTarget } from './club-order-pricing';
import type { ClubOrder } from './club-order.schema';
import { terminationView } from './club-termination';

export function dashboardNumber(value: bigint | number) {
  const count = Number(value);
  if (!Number.isSafeInteger(count)) throw new ConflictException('仪表盘汇总超出安全整数范围');
  return count;
}

export function isDashboardGiftOrder(order: ClubOrder) {
  return order.dispatchPricing?.priceUnit === 'gift_times' || order.receipt?.quote?.priceUnit === 'gift_times' ||
    order.pricing?.priceUnit === 'gift_times' || order.heartDelivery?.requestedGiftTimes != null;
}

// Early receipts may store only an amount. Keep that observation separate from settlement evidence.
export function dashboardReadOrder(order: ClubOrder) {
  const receipt: (NonNullable<ClubOrder['receipt']> & { receivedCents?: number }) | undefined = order.receipt;
  if (!receipt || (receipt.quote && receipt.receivedAt instanceof Date && Number.isSafeInteger(receipt.receivedAmountCents)))
    return { order };
  const amount = receipt.receivedAmountCents ?? receipt.receivedCents;
  return {
    order: receipt.quote ? order : { ...order, receipt: undefined },
    incompleteReceipt: { amountCents: amount != null && Number.isSafeInteger(amount) && amount >= 0 ? amount : null },
  };
}

export type DashboardProjection = { row: DashboardOrderRow; readyNetCents: number | null };

export function dashboardOrderNames<T extends DashboardOrderRow>(row: T, names: ReadonlyMap<string, string>): T {
  return {
    ...row,
    customerName: row.customerName ?? (row.customerUserId ? names.get(row.customerUserId) ?? null : null),
    dispatcherNickname: row.dispatcherUserId ? names.get(row.dispatcherUserId) ?? null : null,
  };
}

export function dashboardOrder(order: ClubOrder, facts: GiftDayFact[], legacyReports: DailyReport[], refundRemainingCents: number | null): DashboardOrderRow {
  const gift = isDashboardGiftOrder(order);
  const accepting = acceptsGiftExecution(order);
  const counts = gift ? giftReceived(facts) : legacyReceived(order, legacyReports);
  const active = gift ? activeGiftSegments(order) : [];
  const pricing = order.receipt?.quote ?? order.pricing;
  const quotes = gift && !active.length ? giftFulfillmentSegments(pricing?.giftSegments ?? [], pricing?.promotions) : active;
  const configured = new Set((order.giftDispatch?.segments ?? []).map(segment => segment.segmentIndex));
  const hasUnpublishedGiftSuborder = gift && order.dispatchStatus === 'published' && active.some((child, index) =>
    giftSegmentTimes(child) > 0 && !configured.has(index) && !giftSuborderStoppedAt(order, suborderIdAt(order, index)));
  const claimableGiftTimes = gift && order.dispatchStatus === 'published' && accepting
    ? (order.giftDispatch?.segments ?? []).reduce((sum, segment) => {
      const quote = quotes[segment.segmentIndex];
      if (!quote || giftSuborderStoppedAt(order, suborderIdAt(order, segment.segmentIndex))) return sum;
      const directed = segment.offers.reduce((total, offer) => total + (offer.accepted ? 0 : offer.giftTimes), 0);
      return sum + giftSegmentView(segment, quote).publicRemainingGiftTimes + directed;
    }, 0) : 0;
  const deliveredGiftTimes = gift ? [...deliveredGiftTimesBySegment(order, facts).values()].reduce((sum, times) => sum + times, 0) : null;
  const agreedGiftTimes = quotes.length ? quotes.reduce((sum, segment) => sum + giftSegmentTimes(segment), 0)
    : gift ? order.heartDelivery?.requestedGiftTimes ?? null : null;
  const agreedHearts = gift ? null : deliveryTarget(order) || null;
  const actions = orderActions(order, gift, refundRemainingCents);
  const status = orderStatus(order, actions, counts, agreedGiftTimes, deliveredGiftTimes, agreedHearts);

  return {
    orderId: order._id.toHexString(), source: order.source, dispatcherUserId: order.dispatcherUserId ?? null,
    dispatcherNickname: null, customerUserId: order.customerUserId ?? order.selectedCustomerUserId ?? null,
    customerName: order.customerLabel ?? order.newCustomerNickname ?? null,
    title: order.title,
    recipientGameAccount: order.recipientGameAccount, dispatchStatus: order.dispatchStatus, status,
    priceUnit: gift ? 'gift_times' : 'hearts',
    agreedGiftTimes: agreedGiftTimes === null ? null : dashboardNumber(agreedGiftTimes),
    agreedHearts,
    claimableGiftTimes: dashboardNumber(claimableGiftTimes),
    deliveredGiftTimes: deliveredGiftTimes === null ? null : dashboardNumber(deliveredGiftTimes),
    knownReceivedHearts: dashboardNumber(counts.hearts), knownReceivedLines: counts.known, unknownReceivedLines: counts.unknown,
    pendingDispatch: !!order.dispatcherUserId && accepting && !allGiftSubordersStopped(order) &&
      (order.dispatchStatus === 'draft' || order.dispatchStatus === 'pending' || hasUnpublishedGiftSuborder),
    actionLabel: actions.length ? actions.map(action => dashboardOrderStatuses[action]).join('、') : null,
  };
}

export function giftReceived(facts: readonly GiftDayFact[]) {
  const counts = emptyCounts();
  for (const fact of facts) addCounts(counts, factCounts(fact));
  return counts;
}

function legacyReceived(order: ClubOrder, reports: readonly DailyReport[]) {
  const shares = new Set((order.shares ?? []).map(share => share._id.toHexString()));
  const counts = emptyCounts();
  for (const report of reports) {
    if (report.kind !== 'daily' || report.priceUnit === 'gift_times' || !shares.has(report.shareId.toHexString())) continue;
    // On historical heart orders, supplements and corrections remain under review.
    addCounts(counts, legacyReportCounts(report));
  }
  return counts;
}

export function legacyReportCounts(report: DailyReport) {
  const counts = emptyCounts();
  const lines = report.lines?.length ? report.lines : [{ receivedHearts: report.receivedHearts }];
  for (const line of lines) {
    if (line.receivedHearts == null) counts.unknown++;
    else {
      counts.known++;
      counts.hearts += BigInt(line.receivedHearts);
    }
  }
  return counts;
}

function orderActions(order: ClubOrder, gift: boolean, refundRemainingCents: number | null) {
  if (order.dispatchStatus === 'cancelled') return [];
  const priceState = gift ? order.giftPriceAdjustmentState : order.priceAdjustment?.state;
  const legacyTermination = gift ? undefined : terminationView(order);
  const actions: DashboardOrderStatus[] = [];
  if (!order.closedAt && !order.giftTermination && !legacyTermination && priceState !== 'refund_due' && priceState !== 'refunded') {
    if (priceState === 'awaiting_decision' || priceState === 'awaiting_customer') actions.push('awaiting_customer');
    if (priceState === 'awaiting_supplement') actions.push('awaiting_supplement');
    if (priceState === 'needs_requote') actions.push('needs_requote');
    if (!gift && !actions.length && hasPendingLegacyPriceReview(order)) actions.push('price_review');
  }
  const remaining = gift ? refundRemainingCents : legacyTermination?.refundRemainingCents;
  if ((remaining ?? 0) > 0 || !gift && remaining === undefined && priceState === 'refund_due') actions.push('refund_pending');
  else if (!gift && remaining === null) actions.push('refund_review');
  return actions;
}

function orderStatus(
  order: ClubOrder, actions: DashboardOrderStatus[], counts: ReturnType<typeof emptyCounts>,
  agreedGiftTimes: number | null, deliveredGiftTimes: number | null, agreedHearts: number | null,
): DashboardOrderStatus {
  if (order.dispatchStatus === 'cancelled') return 'cancelled';
  if (actions.length) return actions[0];
  if (order.closedAt) return 'closed';
  const legacyStop = terminationView(order);
  const giftStopped = order.giftTermination || order.giftPriceAdjustmentState === 'stopped' || allGiftSubordersStopped(order);
  const recordedGiftRefund = order.giftTermination?.refunds.length ||
    (giftStopped && order.giftSuborderTerminations?.some(stop => stop.refunds.length > 0)) ||
    (giftStopped && order.giftPriceAdjustments?.at(-1)?.payments.some(payment => payment.kind === 'refund'));
  if (giftStopped || legacyStop || order.priceAdjustment?.state === 'refunded') {
    return recordedGiftRefund || legacyStop?.refundedCents || order.priceAdjustment?.state === 'refunded' ? 'refunded' : 'stopped';
  }
  if (order.dispatchWithdrawnAt) return 'withdrawn';
  if (order.dispatchStatus === 'pending') return 'pending_dispatch';
  if (order.dispatchStatus !== 'published') return order.dispatchStatus;
  if (agreedGiftTimes != null && deliveredGiftTimes === agreedGiftTimes ||
      agreedHearts != null && counts.hearts >= BigInt(agreedHearts)) return 'fulfilled';
  const hasShare = order.giftDispatch?.segments.some(segment => segment.shares.length) || order.shares?.length;
  return hasShare || counts.times > 0n || counts.known + counts.unknown > 0 ? 'in_progress' : 'published';
}

function hasPendingLegacyPriceReview(order: ClubOrder) {
  const reviews = order.priceAdjustmentReviews;
  if (!reviews?.length || order.dispatchStatus !== 'published' || order.dispatchWithdrawnAt) return false;
  const amendments = [...(order.priceAdjustmentHistory ?? []), order.priceAdjustment];
  return reviews.some(({ shift, submittedAt }) => !shift || !amendments.some(amendment =>
    amendment?.state === 'continuing' && amendment.shift && amendment.submittedAt >= submittedAt &&
    amendment.shift.quoteSegment === shift.quoteSegment &&
    amendment.shift.hearts === shift.hearts && amendment.shift.targetPeriod === shift.targetPeriod &&
    amendment.shift.targetUnitPriceCents === shift.targetUnitPriceCents,
  ));
}

export function matchesDashboardMetric({ row, readyNetCents }: DashboardProjection, metric: DashboardMetric) {
  switch (metric) {
    case 'all': return true;
    case 'pending_dispatch': return row.pendingDispatch;
    case 'claimable': return row.claimableGiftTimes > 0;
    case 'fulfilled': return (row.deliveredGiftTimes ?? 0) > 0;
    case 'received': return row.knownReceivedLines > 0 || row.unknownReceivedLines > 0;
    case 'action_required': return row.actionLabel !== null;
    case 'attention': return row.actionLabel !== null || row.pendingDispatch || row.status === 'pending_assignment';
    case 'ready_to_close': return readyNetCents !== null;
  }
}
