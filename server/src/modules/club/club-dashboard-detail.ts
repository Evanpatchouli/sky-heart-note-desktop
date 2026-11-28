import { giftFulfillmentSegments, type CommissionRule, type DashboardOrderDetail, type DashboardOrderRow, type GiftPriceSegment, type GiftSettlementCalculation } from '@sky-club/common';
import { dashboardNumber, giftReceived, legacyReportCounts } from './club-dashboard';
import type { DailyReport } from './club-delivery.schema';
import { activeGiftSegments, giftMemberAllocations } from './club-gift-allocation';
import { giftSubordersFor } from './club-gift-suborders';
import { giftSuborderStoppedAt } from './club-gift-termination';
import { addCounts, eligiblePromotionalFacts, emptyCounts, giftFactsByShare, giftSharePerformance, type GiftDayFact } from './club-gift-delivery';
import { calculateCustomerQuote } from './club-order-pricing';
import type { ClubOrder } from './club-order.schema';
import { cashMovements } from './club-settlement-cash';
import { terminationView } from './club-termination';

type Finance = NonNullable<DashboardOrderDetail['finance']>;

function historicalCash(order: ClubOrder) {
  const termination = terminationView(order);
  const originalReceivedCents = termination?.originalReceivedCents ?? order.receipt?.receivedAmountCents ?? null;
  const supplementReceivedCents = termination?.supplementReceivedCents ?? legacyAmendments(order).reduce((sum, item) =>
    sum + (item.supplement?.amountCents ?? 0), 0);
  return { originalReceivedCents, supplementReceivedCents, continuationReceivedCents: 0 };
}

function legacyAmendments(order: ClubOrder) {
  return [...(order.priceAdjustmentHistory ?? []), ...(order.priceAdjustment ? [order.priceAdjustment] : [])];
}

export function dashboardReceivedAmount(order: ClubOrder, gift: boolean) {
  if (gift) {
    if (!order.receipt) return null;
    return dashboardNumber(cashMovements(order).reduce((sum, movement) =>
      movement.kind === 'original_receipt' || movement.kind === 'continuation_receipt' || movement.kind === 'supplement'
        ? sum + BigInt(movement.effectiveAmountCents) : sum, 0n));
  }
  const cash = historicalCash(order);
  return cash.originalReceivedCents === null ? null : dashboardNumber(cash.originalReceivedCents + cash.supplementReceivedCents);
}

function dashboardFinance(order: ClubOrder, row: DashboardOrderRow, calculation: GiftSettlementCalculation | null): Finance {
  const quoteCents = (order.receipt?.quote ?? calculateCustomerQuote(order.dispatchPricing ?? order.pricing))?.totalAmountCents ?? null;
  if (row.priceUnit === 'gift_times') {
    const cash = calculation?.cash;
    const changes: Finance['changes'] = (order.giftPriceAdjustments ?? []).map(({ id, preview, reason }) => ({
      id, amount: preview.giftTimes, reason, originalPeriod: preview.originalPeriod, targetPeriod: preview.targetPeriod,
      originalUnitPriceCents: preview.originalUnitPriceCents, targetUnitPriceCents: preview.targetUnitPriceCents,
      supplementDueCents: preview.differenceCents, refundBasisCents: preview.refundIfDeclinedCents,
    }));
    if (order.giftTermination && calculation?.termination) changes.push({
      id: order.giftTermination.id, amount: calculation.termination.stoppedGiftTimes, reason: order.giftTermination.reason ?? null,
      refundBasisCents: calculation.termination.refundDueCents,
    });
    for (const segment of calculation?.segments ?? []) {
      const stop = segment.termination;
      if (!stop || !segment.suborderId) continue;
      changes.push({
        id: stop.id, suborderId: segment.suborderId, amount: stop.stoppedGiftTimes,
        reason: stop.change?.reason ?? stop.reason ?? null, refundBasisCents: stop.refundDueCents,
        refundedCents: stop.refundedCents, refundRemainingCents: stop.refundRemainingCents,
      });
    }
    for (const adjustment of calculation?.adjustments ?? []) {
      if (adjustment.kind === 'customer_compensation' && adjustment.status === 'approved') changes.push({
        id: adjustment.id, amount: null, reason: adjustment.reason, refundBasisCents: adjustment.amountCents,
      });
    }
    return {
      quoteCents, originalReceivedCents: cash?.originalReceivedCents ?? null,
      continuationReceivedCents: cash?.continuationReceivedCents ?? 0, supplementReceivedCents: cash?.supplementReceivedCents ?? 0,
      refundDueCents: cash ? cash.refundDueCents : 0, refundedCents: cash ? cash.refundedCents : 0,
      refundRemainingCents: cash ? cash.refundRemainingCents : 0, netReceivedCents: cash?.netReceivedCents ?? null, changes,
      hasSettlement: order.dispatchStatus === 'published' && order.dispatchPricing?.priceUnit === 'gift_times' ||
        ['draft', 'pending'].includes(order.dispatchStatus) && !!(order.giftTermination || order.giftSuborderTerminations?.length) && order.receipt?.quote.priceUnit === 'gift_times',
    };
  }

  const cash = historicalCash(order);
  const stop = terminationView(order);
  const changes: Finance['changes'] = legacyAmendments(order).map(item => ({
    id: item.id, amount: item.shift.hearts, reason: item.reason, originalPeriod: item.originalPeriod, targetPeriod: item.shift.targetPeriod,
    originalUnitPriceCents: item.originalUnitPriceCents, targetUnitPriceCents: item.shift.targetUnitPriceCents,
    supplementDueCents: item.differenceCents, refundBasisCents: item.refundIfDeclinedCents,
  }));
  if (row.status === 'price_review') {
    for (const review of order.priceAdjustmentReviews ?? []) changes.push({
      id: review.id, amount: review.shift?.hearts ?? null, reason: review.reason,
      targetPeriod: review.shift?.targetPeriod, targetUnitPriceCents: review.shift?.targetUnitPriceCents,
      supplementDueCents: review.proposal?.differenceCents,
    });
  }
  if (stop && !changes.some(item => item.id === stop.id)) changes.push({
    id: stop.id, amount: stop.stoppedHearts, reason: stop.reason, refundBasisCents: stop.refundDueCents,
  });
  return {
    quoteCents, ...cash,
    refundDueCents: stop ? stop.refundDueCents : 0, refundedCents: stop?.refundedCents ?? 0,
    refundRemainingCents: stop ? stop.refundRemainingCents : 0,
    netReceivedCents: stop ? stop.netReceivedCents : row.receivedAmountCents ?? null, changes,
    hasSettlement: order.dispatchStatus === 'published' && order.heartDelivery.requestedHearts !== undefined,
  };
}

type MemberSchedules = DashboardOrderDetail['members'][number]['schedules'];

export function memberProgress(order: ClubOrder, quotes: GiftPriceSegment[] | null, facts: GiftDayFact[], reports: DailyReport[], schedules = true) {
  const members = new Map<string, { assigned: number; delivered: number; counts: ReturnType<typeof emptyCounts>; schedules: MemberSchedules }>();
  function share(userId: string, assigned: number, delivered: number, counts: ReturnType<typeof emptyCounts>) {
    const values = members.get(userId) ?? { assigned: 0, delivered: 0, counts: emptyCounts(), schedules: [] };
    values.assigned += assigned;
    values.delivered += delivered;
    addCounts(values.counts, counts);
    members.set(userId, values);
  }
  if (quotes) {
    const byShare = giftFactsByShare(eligiblePromotionalFacts(order, facts));
    for (const segment of order.giftDispatch?.segments ?? []) {
      for (const item of segment.shares) {
        const assigned = item.giftTimes - (item.transferredGiftTimes ?? 0);
        const performance = giftSharePerformance(byShare.get(item.id) ?? [], assigned, quotes[segment.segmentIndex]?.unitPriceCents ?? 0);
        share(item.userId, assigned, performance.delivered, performance.counts);
      }
      if (schedules) for (const { userId, schedule } of giftMemberAllocations(segment.shares)) {
        if (schedule.length) members.get(userId)!.schedules.push({ segmentIndex: segment.segmentIndex, days: schedule });
      }
    }
  } else {
    const byShare = new Map<string, ReturnType<typeof emptyCounts>>();
    for (const report of reports) {
      const id = report.shareId.toHexString();
      const counts = byShare.get(id) ?? emptyCounts();
      addCounts(counts, legacyReportCounts(report));
      byShare.set(id, counts);
    }
    for (const item of order.shares ?? []) share(item.userId, item.hearts, 0, byShare.get(item._id.toHexString()) ?? emptyCounts());
  }
  return [...members].map(([userId, { assigned, delivered, counts, schedules }]) => ({
    userId, nickname: null, assigned: dashboardNumber(assigned), schedules: schedules.sort((a, b) => a.segmentIndex - b.segmentIndex),
    reportedGiftTimes: quotes ? dashboardNumber(counts.times) : null, deliveredGiftTimes: quotes ? dashboardNumber(delivered) : null,
    knownReceivedHearts: dashboardNumber(counts.hearts), knownReceivedLines: counts.known, unknownReceivedLines: counts.unknown,
  }));
}

export function dashboardOrderDetail(
  order: ClubOrder, row: DashboardOrderRow, facts: GiftDayFact[], reports: DailyReport[],
  finance: boolean, calculation: GiftSettlementCalculation | null, currentRule: CommissionRule | null,
): DashboardOrderDetail {
  const gift = row.priceUnit === 'gift_times';
  const activeQuotes = gift ? activeGiftSegments(order) : null;
  const dispatchSegments: DashboardOrderDetail['dispatchSegments'] = activeQuotes ? (order.giftDispatch?.segments ?? []).map(segment => ({
    segmentIndex: segment.segmentIndex, public: segment.openToClaim, window: { startDate: segment.startDate, endDate: segment.endDate },
    period: activeQuotes[segment.segmentIndex]?.period, dailyGiftTimes: activeQuotes[segment.segmentIndex]?.dailyGiftTimes,
    directed: segment.offers.map(offer => ({ userId: offer.userId, nickname: null, amount: offer.giftTimes, accepted: !!offer.accepted,
      ...(!offer.accepted ? { pendingSchedule: offer.days.map(({ startDate, endDate, dailyGiftTimes }) => ({ startDate, endDate, dailyGiftTimes })) } : {}),
    })),
  })) : order.allocation ? [{
    segmentIndex: 0, public: order.allocation.publicHearts > 0,
    directed: order.allocation.directed.map(item => ({ userId: item.userId, nickname: null, amount: item.hearts,
      accepted: !!order.shares?.some(share => share.userId === item.userId && share.claimKind === 'directed') })),
  }] : [];
  const locked = order.dispatchPricing;
  const quoted = order.receipt?.quote ?? order.pricing;
  const quote = locked ?? quoted;
  const commission = order.commissionReview ?? order.pricing;
  const version = locked?.version ?? commission?.ruleVersion ?? currentRule?.version ?? null;
  const snapshot = gift ? giftFulfillmentSegments(quote?.giftSegments ?? [], quote?.promotions).map(segment => ({
    period: segment.period, paid: segment.paidGiftTimes, promotional: segment.promotionalGiftTimes ?? 0, dailyGiftTimes: segment.dailyGiftTimes,
    ...(finance ? { unitPriceCents: segment.unitPriceCents } : {}),
  })) : (quote?.segments ?? []).map(segment => ({
    period: segment.period, paid: segment.hearts, promotional: segment.giftHearts ?? 0,
    ...(finance ? { unitPriceCents: segment.unitPriceCents } : {}),
  }));
  const suborders = gift ? giftSubordersFor(order).map(suborder => {
    const { unitPriceCents, ...contract } = suborder;
    const stoppedAt = giftSuborderStoppedAt(order, suborder.id);
    return { ...contract, ...(finance && unitPriceCents !== undefined ? { unitPriceCents } : {}),
      ...(stoppedAt ? { stoppedAt } : {}) };
  }) : undefined;
  return {
    ...row, dispatchSegments, members: memberProgress(order, activeQuotes, facts, reports),
    ...(suborders?.length ? { suborders } : {}),
    reportedGiftTimes: gift ? dashboardNumber(giftReceived(facts).times) : null,
    pricing: {
      stage: locked ? 'published' : quoted ? 'quote' : 'unquoted', revision: quote?.revision ?? null,
      ruleVersion: version, basis: locked?.basis ?? commission?.basis ?? currentRule?.basis ?? null,
      periodPreference: order.heartDelivery.deliveryPeriodPreference ?? null, segments: snapshot,
      ...(finance ? {
        dispatchFeeCents: locked?.dispatchFeeCents ?? commission?.dispatchFeeCents ?? null,
        clubFeeCents: locked?.clubFeeCents ?? (currentRule?.version === version ? currentRule?.clubFeeCents ?? null : null),
      } : {}),
    },
    ...(finance ? { finance: dashboardFinance(order, row, calculation) } : {}),
  };
}
