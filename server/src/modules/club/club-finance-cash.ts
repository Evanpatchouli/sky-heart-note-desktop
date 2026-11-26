import { priceAdjustmentView } from './club-price-adjustment';
import { terminationView } from './club-termination';
import type { ClubOrder } from './club-order.schema';

export function legacyFinanceCash(order: ClubOrder) {
  const termination = terminationView(order);
  if (termination?.originalReceivedCents != null) return {
    receivedCents: termination.originalReceivedCents + termination.supplementReceivedCents,
    netReceivedCents: termination.netReceivedCents,
  };
  const adjustment = priceAdjustmentView(order, order.priceAdjustment ?? order.priceAdjustmentHistory?.at(-1));
  const received = order.receipt?.receivedAmountCents ?? null;
  return {
    receivedCents: adjustment?.cumulativeReceivedCents ?? received,
    netReceivedCents: adjustment?.netReceivedCents ?? received,
  };
}

export function groupByOrder<T>(documents: readonly T[], orderId: (document: T) => string | undefined) {
  const groups = new Map<string, T[]>();
  for (const document of documents) {
    const id = orderId(document);
    if (!id) continue;
    const items = groups.get(id) ?? [];
    items.push(document);
    groups.set(id, items);
  }
  return groups;
}
