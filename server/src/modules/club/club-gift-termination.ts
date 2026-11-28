import type { CustomerGiftTermination, GiftPricePayment, GiftTermination, GiftTerminationChange } from '@sky-club/common';
import { factCounts, type GiftDayFact } from './club-gift-delivery';
import { giftPaidAmounts, giftPriceSegments } from './club-gift-price-basis';
import { giftSegmentTimes } from '@sky-club/common';
import type { ClubOrder } from './club-order.schema';
import { resolveSuborderIndex } from './club-gift-suborders';
import { correctedTerminationRefunds } from './club-settlement-cash';

export type GiftTerminationRequest = { id: string; hash: string };

export type StoredGiftTermination = Pick<GiftTermination, 'id' | 'stoppedAt' | 'reason' | 'customerRequestReference'> & {
  origin: 'customer_request' | 'reported_customer_request';
  change?: GiftTerminationChange;
  refunds: GiftPricePayment[];
  requests: GiftTerminationRequest[];
};

export type StoredGiftSuborderTermination = StoredGiftTermination & { suborderId: string; segmentIndex: number };

export function giftSuborderStoppedAt(order: ClubOrder, suborderId: string) {
  return order.giftSuborderTerminations?.find(stop => stop.suborderId === suborderId)?.stoppedAt;
}

export function allGiftSubordersStopped(order: ClubOrder) {
  if (!order.giftSuborderTerminations?.length) return false;
  const stopped = new Set(order.giftSuborderTerminations.map(stop => stop.segmentIndex));
  return giftPriceSegments(order).every(({ segment }, index) => !giftSegmentTimes(segment) || stopped.has(index));
}

export function remainingContractedGiftTimes(order: ClubOrder, delivered: ReadonlyMap<number, number>) {
  const stopped = new Set(order.giftSuborderTerminations?.map(stop => stop.segmentIndex));
  return giftPriceSegments(order).reduce((total, { segment }, index) =>
    stopped.has(index) ? total : total + giftSegmentTimes(segment) - (delivered.get(index) ?? 0), 0);
}

export function canTerminateGiftOrder(order: ClubOrder, remainingGiftTimes: number) {
  return (order.dispatchStatus === 'published' || order.dispatchStatus === 'pending' || order.dispatchStatus === 'draft') &&
    !!order.dispatcherUserId && order.receipt?.quote.priceUnit === 'gift_times' &&
    order.receipt.receivedAmountCents === order.receipt.quote.totalAmountCents &&
    !order.closedAt && !order.giftTermination && order.giftPriceAdjustmentState !== 'stopped' && remainingGiftTimes > 0;
}

export function canTerminateGiftSuborder(order: ClubOrder, delivered: ReadonlyMap<number, number>, suborderId: string) {
  if (giftSuborderStoppedAt(order, suborderId) || !canTerminateGiftOrder(order, 1)) return false;
  const index = resolveSuborderIndex(order, { suborderId });
  const basis = giftPriceSegments(order)[index];
  return !!basis && giftSegmentTimes(basis.segment) > (delivered.get(index) ?? 0);
}

// Use observed gift times even if the number of hearts received is unknown.
export function couponCanBeReturned(order: ClubOrder, facts: GiftDayFact[]) {
  return !!order.activePromotionCouponId && !order.promotionCouponReturnedAt &&
    facts.every(fact => factCounts(fact).times === 0n);
}

export function customerGiftTermination({ customerRequestReference: _evidence, change, refunds, ...summary }: GiftTermination): CustomerGiftTermination {
  return {
    ...summary, ...(change ? { change: { reason: change.reason } } : {}),
    refunds: refunds.map(({ amountCents, occurredAt }) => ({ amountCents, occurredAt })),
  };
}

export function giftTerminationView(order: ClubOrder, deliveredBySegment: ReadonlyMap<number, number>): GiftTermination | undefined {
  return terminationView(order, deliveredBySegment);
}

export function giftSuborderTerminationView(order: ClubOrder, deliveredBySegment: ReadonlyMap<number, number>, suborderId: string, includeCashCorrections = true) {
  const stop = order.giftSuborderTerminations?.find(item => item.suborderId === suborderId);
  const view = stop && terminationView(order, deliveredBySegment, stop);
  if (!view || !includeCashCorrections || !order.settlementCorrections?.length) return view;
  const amounts = new Map(order.settlementCorrections.flatMap(row =>
    row.kind === 'cash' && row.status === 'approved' && row.movement.kind === 'refund'
      ? [[row.movement.requestId, row.correctedAmountCents] as const] : []));
  return correctedTerminationRefunds(view, amounts);
}

function terminationView(order: ClubOrder, deliveredBySegment: ReadonlyMap<number, number>, child?: StoredGiftSuborderTermination): GiftTermination | undefined {
  const stop = child ?? order.giftTermination;
  const refused = order.giftPriceAdjustmentState === 'stopped' ? order.giftPriceAdjustments?.at(-1) : undefined;
  const receipt = order.receipt;
  if ((!stop && !refused?.decision) || !receipt) return undefined;

  const sums = {
    deliveredGiftTimes: 0, stoppedPaidGiftTimes: 0, stoppedPromotionalGiftTimes: 0,
    fulfilledServiceCents: 0, fulfilledPersonalDiscountCents: 0, fulfilledPlatformDiscountCents: 0, refundDueCents: 0,
  };
  let originalReceivedCents = 0;
  let continuationReceivedCents = 0;
  let supplementReceivedCents = 0;
  const stoppedIndices = new Set(order.giftSuborderTerminations?.map(item => item.segmentIndex));
  for (const [index, basis] of giftPriceSegments(order).entries()) {
    if (child ? index !== child.segmentIndex : stoppedIndices.has(index)) continue;
    const sent = deliveredBySegment.get(index) ?? 0;
    sums.deliveredGiftTimes += sent;
    if (basis.segment.promotionalGiftTimes) {
      sums.stoppedPromotionalGiftTimes += basis.segment.promotionalGiftTimes - sent;
      continue;
    }
    const contracted = basis.segment.paidGiftTimes;
    const contract = giftPaidAmounts(basis, 0, contracted).serviceCents;
    const extra = (basis.segment.unitPriceCents - basis.paid!.discount.unitPriceCents) * contracted;
    if (basis.paid!.continuation) continuationReceivedCents += contract - extra;
    else originalReceivedCents += contract - extra;
    supplementReceivedCents += extra;
    const fulfilled = giftPaidAmounts(basis, 0, sent);
    sums.stoppedPaidGiftTimes += contracted - sent;
    sums.fulfilledServiceCents += fulfilled.serviceCents;
    sums.fulfilledPersonalDiscountCents += fulfilled.personalDiscountCents;
    sums.fulfilledPlatformDiscountCents += fulfilled.platformDiscountCents;
    sums.refundDueCents += giftPaidAmounts(basis, sent, contracted).serviceCents;
  }
  const refunds = stop?.refunds ?? refused!.payments.filter(payment => payment.kind === 'refund');
  const refundedCents = refunds.reduce((sum, payment) => sum + payment.amountCents, 0);
  const identity = stop ? {
    id: stop.id, revision: order.fulfillmentRevision ?? 0, origin: stop.origin, stoppedAt: stop.stoppedAt,
    reason: stop.reason, customerRequestReference: stop.customerRequestReference, change: stop.change,
  } : {
    id: refused!.id, revision: refused!.revision, origin: 'declined_adjustment' as const,
    stoppedAt: refused!.decision!.recordedAt, reason: refused!.reason,
  };
  return {
    ...identity, ...sums, stoppedGiftTimes: sums.stoppedPaidGiftTimes + sums.stoppedPromotionalGiftTimes,
    originalReceivedCents, continuationReceivedCents, supplementReceivedCents, refundedCents, refunds,
    refundRemainingCents: Math.max(0, sums.refundDueCents - refundedCents),
    excessRefundCents: Math.max(0, refundedCents - sums.refundDueCents),
    netReceivedCents: originalReceivedCents + continuationReceivedCents + supplementReceivedCents - refundedCents,
    ...(receipt.quote.promotions?.platform?.couponId ? {
      couponStatus: order.promotionCouponReturnedAt ? 'returned' : 'used',
      couponReturnedAt: order.promotionCouponReturnedAt,
    } : {}),
  };
}
