import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { giftFulfillmentSegments, type GiftPriceSegment, type GiftSuborder, type GiftSuborderRequest, type GiftWindow } from '@sky-club/common';
import type { ClubOrder } from './club-order.schema';
import { giftPriceSegments } from './club-gift-price-basis';

// Historical slots have no ID. The same source always yields the same ID,
// including after an interrupted migration or when replaying a receipt.
export function giftSuborderId(parentId: string, kind: GiftSuborder['kind'], source: string | number) {
  return createHash('sha256').update(`gift-suborder:${parentId}:${kind}:${source}`).digest('hex').slice(0, 24);
}

export function requestedGiftSuborders(parentId: string, delivery: ClubOrder['heartDelivery']): GiftSuborder[] {
  const total = delivery.requestedGiftTimes;
  if (total === undefined) return [];
  const preference = delivery.deliveryPeriodPreference;
  const double = delivery.doubleGiftTimes;
  const terms = delivery.requestedSuborders ?? (preference === 'split' && double && double < total
    ? [{ period: 'double' as const, paidGiftTimes: double }, { period: 'normal' as const, paidGiftTimes: total - double }]
    : [{ paidGiftTimes: total, ...(preference && preference !== 'split' ? { period: preference } : {}) }]);
  return terms.map((term, segmentIndex) => ({
    id: giftSuborderId(parentId, 'paid', segmentIndex), kind: 'paid', segmentIndex, ...term,
  }));
}

export function rebuildGiftSuborders(order: ClubOrder): GiftSuborder[] {
  const parentId = order._id.toHexString();
  const quote = order.receipt?.quote ?? order.dispatchPricing ?? order.pricing;
  if (!quote?.giftSegments?.length) return requestedGiftSuborders(parentId, order.heartDelivery);
  const paidCount = quote.giftSegments.length;
  const gifts = quote.promotions?.gift?.segments ?? [];
  const prices = order.receipt?.quote?.giftSegments || order.dispatchPricing?.giftSegments ? giftPriceSegments(order).map(entry => entry.segment)
    : giftFulfillmentSegments(quote.giftSegments, quote.promotions);
  const byIndex = new Map(order.giftSuborders?.map(child => [child.segmentIndex, child]));
  const windows = new Map(order.giftDispatch?.segments.map(segment => [segment.segmentIndex, segment]));
  const continued = new Map(order.continuationQuotes?.filter(item => item.receipt).map(item => [item.segmentIndex, item]));
  const repriced = new Map(order.giftPriceAdjustments?.filter(item => item.newQuoteSegment)
    .map(item => [item.newQuoteSegment! - 1, item]));
  const children: GiftSuborder[] = [];
  for (const [segmentIndex, price] of prices.entries()) {
    const gift = gifts[segmentIndex - paidCount];
    const continuation = continued.get(segmentIndex);
    const amendment = repriced.get(segmentIndex);
    const kind = amendment ? 'adjustment' : continuation ? 'continuation' : gift ? 'promotion' : 'paid';
    const sourceIndex = amendment ? amendment.preview.quoteSegment - 1 : gift?.sourceSegmentIndex;
    const source = sourceIndex === undefined ? undefined : children[sourceIndex];
    const sourceSuborderId = source?.id;
    const stored = byIndex.get(segmentIndex);
    const existing = stored?.kind === kind ? stored : undefined;
    const initial = kind === 'paid' ? quote.giftSegments[segmentIndex] : undefined;
    const id = initial?.suborderId ?? (kind === 'paid' ? existing?.id : undefined) ??
      giftSuborderId(parentId, kind, amendment?.requestId ?? continuation?.requestId ?? sourceSuborderId ?? segmentIndex);
    const window = windows.get(segmentIndex);
    const agreedWindow = initial ?? continuation?.window ?? (amendment ? source : undefined);
    const startDate = agreedWindow?.startDate ?? window?.startDate;
    const endDate = agreedWindow?.endDate ?? window?.endDate;
    children.push({ id, kind, segmentIndex, ...(sourceSuborderId ? { sourceSuborderId } : {}),
      period: price.period, paidGiftTimes: price.paidGiftTimes, dailyGiftTimes: price.dailyGiftTimes,
      unitPriceCents: price.unitPriceCents, ...(price.promotionalGiftTimes ? { promotionalGiftTimes: price.promotionalGiftTimes } : {}),
      ...(startDate && endDate ? { startDate, endDate } : {}),
    });
  }
  return children;
}

export function giftSubordersFor(order: ClubOrder): GiftSuborder[] {
  return order.giftSuborders ?? rebuildGiftSuborders(order);
}

export function giftSuborderWindowUpdates(order: ClubOrder, dispatch: readonly (GiftWindow & { segmentIndex: number })[]) {
  const fields: Record<string, string> = {};
  for (const row of dispatch) {
    const child = order.giftSuborders?.[row.segmentIndex];
    if (child && !child.startDate) {
      fields[`giftSuborders.${row.segmentIndex}.startDate`] = row.startDate;
      fields[`giftSuborders.${row.segmentIndex}.endDate`] = row.endDate;
    }
  }
  return fields;
}

export function suborderIdAt(order: ClubOrder, segmentIndex: number): string {
  const rows = giftSubordersFor(order);
  const child = rows[segmentIndex];
  if (!child || child.segmentIndex !== segmentIndex) throw new BadRequestException('未找到本订单的送心子单');
  return child.id;
}

export function resolveSuborderIndex(order: ClubOrder, input: { suborderId?: string; segmentIndex?: number }): number {
  const rows = giftSubordersFor(order);
  const id = input.suborderId?.toLowerCase();
  const child = id !== undefined ? rows.find(item => item.id === id)
    : input.segmentIndex === undefined ? undefined : rows[input.segmentIndex];
  if (!child || (input.segmentIndex !== undefined && child.segmentIndex !== input.segmentIndex))
    throw new BadRequestException('所选送心子单与本订单不符');
  return child.segmentIndex;
}

export function suborderTerms(input: GiftSuborderRequest): GiftSuborderRequest {
  return { period: input.period, paidGiftTimes: input.paidGiftTimes, dailyGiftTimes: input.dailyGiftTimes,
    ...(input.startDate ? { startDate: input.startDate, endDate: input.endDate } : {}) };
}

export function agreedGiftPrice(child: GiftSuborder): GiftPriceSegment {
  if (child.period === undefined || child.unitPriceCents === undefined || child.dailyGiftTimes === undefined)
    throw new Error('已核款子单缺少计价约定');
  return { period: child.period, paidGiftTimes: child.paidGiftTimes, dailyGiftTimes: child.dailyGiftTimes,
    unitPriceCents: child.unitPriceCents, ...(child.promotionalGiftTimes ? { promotionalGiftTimes: child.promotionalGiftTimes } : {}) };
}
