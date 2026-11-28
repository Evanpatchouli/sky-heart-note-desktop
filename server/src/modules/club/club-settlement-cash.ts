import { ConflictException } from '@nestjs/common';
import type { GiftSettlementAdjustment, GiftSettlementCalculation, GiftSettlementIssue, GiftTermination, SettlementCashMovement, SettlementCashMovementKind } from '@sky-club/common';
import type { ClubOrder } from './club-order.schema';
import { giftPaidAmounts, giftPriceSegments } from './club-gift-price-basis';

const cashCategories = {
  original_receipt: 'originalReceivedCents',
  continuation_receipt: 'continuationReceivedCents',
  supplement: 'supplementReceivedCents',
  refund: 'refundedCents',
  compensation_refund: 'compensationRefundedCents',
} as const;
type CashCategory = (typeof cashCategories)[SettlementCashMovementKind];

export function cashMovements(order: ClubOrder, adjustments: readonly GiftSettlementAdjustment[] = []) {
  const movements = new Map<string, SettlementCashMovement>();
  const add = (kind: SettlementCashMovementKind, requestId: string, amount: number, occurredAt: string) => {
    movements.set(`${kind}:${requestId}`, { requestId, kind, originalAmountCents: amount, effectiveAmountCents: amount, revision: 1, occurredAt });
  };
  const { receipt } = order;
  if (receipt) add('original_receipt', receipt.requestId, receipt.receivedAmountCents, receipt.receivedAt.toISOString());
  for (const quote of order.continuationQuotes ?? []) {
    const payment = quote.receipt;
    if (payment) add('continuation_receipt', payment.requestId, payment.receivedAmountCents, payment.receivedAt.toISOString());
  }
  for (const contract of order.giftPriceAdjustments ?? []) {
    for (const payment of contract.payments) add(payment.kind, payment.requestId, payment.amountCents, payment.occurredAt);
  }
  for (const payment of order.giftTermination?.refunds ?? []) add('refund', payment.requestId, payment.amountCents, payment.occurredAt);
  for (const stop of order.giftSuborderTerminations ?? []) {
    for (const payment of stop.refunds) add('refund', payment.requestId, payment.amountCents, payment.occurredAt);
  }
  for (const adjustment of adjustments) {
    if (adjustment.kind !== 'customer_compensation' || adjustment.status !== 'approved') continue;
    for (const payment of adjustment.refunds)
      add('compensation_refund', payment.requestId, payment.amountCents, payment.occurredAt);
  }
  for (const correction of order.settlementCorrections ?? []) {
    if (correction.kind !== 'cash' || correction.status !== 'approved') continue;
    const movement = movements.get(`${correction.movement.kind}:${correction.movement.requestId}`);
    if (movement) {
      movement.effectiveAmountCents = correction.correctedAmountCents;
      movement.revision++;
    }
  }
  return [...movements.values()];
}

export function correctedTerminationRefunds(stop: GiftTermination, amounts: ReadonlyMap<string, number>): GiftTermination {
  if (!amounts.size) return stop;
  const refunds = stop.refunds.map(row => ({ ...row, amountCents: amounts.get(row.requestId) ?? row.amountCents }));
  const refundedCents = safeMoney(refunds.reduce((sum, row) => sum + BigInt(row.amountCents), 0n));
  return { ...stop, refunds, refundedCents, refundRemainingCents: Math.max(0, stop.refundDueCents - refundedCents),
    excessRefundCents: Math.max(0, refundedCents - stop.refundDueCents),
    netReceivedCents: safeMoney(BigInt(stop.netReceivedCents) + BigInt(stop.refundedCents) - BigInt(refundedCents)) };
}

// Each service refund must fit the order's recorded receipts after all previous service refunds.
export function requireGiftRefundCash(order: ClubOrder, amountCents: number) {
  let received = 0n;
  let refunded = 0n;
  for (const row of cashMovements(order)) {
    if (row.kind === 'refund') refunded += BigInt(row.effectiveAmountCents);
    else received += BigInt(row.effectiveAmountCents);
  }
  const contract = giftPriceSegments(order).reduce((sum, basis) =>
    sum + BigInt(giftPaidAmounts(basis, 0, basis.segment.paidGiftTimes).serviceCents), 0n);
  if (contract !== received) throw new ConflictException('锁定报价分摊与实收不符，请先核对退款依据');
  if (BigInt(amountCents) > received - refunded) throw new ConflictException('实退金额不能超过本单尚未退还的实收款');
}

export function effectiveSettlementCash(order: ClubOrder, calculation: GiftSettlementCalculation): GiftSettlementCalculation {
  if (!calculation.cash || !order.settlementCorrections?.some(row => row.kind === 'cash' && row.status === 'approved'))
    return calculation;
  const cash = { ...calculation.cash };
  const movements = cashMovements(order, calculation.adjustments);
  const amounts = new Map<string, number>();
  const differences = new Map<CashCategory, bigint>();
  for (const movement of movements) {
    const delta = BigInt(movement.effectiveAmountCents) - BigInt(movement.originalAmountCents);
    if (!delta) continue;
    const category = cashCategories[movement.kind];
    differences.set(category, (differences.get(category) ?? 0n) + delta);
    if (category === 'compensationRefundedCents') differences.set('refundedCents', (differences.get('refundedCents') ?? 0n) + delta);
    if (movement.kind === 'refund') amounts.set(movement.requestId, movement.effectiveAmountCents);
  }
  for (const [category, difference] of differences) cash[category] = safeMoney(BigInt(cash[category] ?? 0) + difference);
  const gross = BigInt(cash.originalReceivedCents) + BigInt(cash.continuationReceivedCents) + BigInt(cash.supplementReceivedCents);
  cash.netReceivedCents = safeMoney(gross - BigInt(cash.refundedCents ?? 0));
  const teamCorrection = -(differences.get('compensationRefundedCents') ?? 0n);
  const totals = { ...calculation.totals };
  if (teamCorrection) {
    totals.compensationCashCorrectionCents = safeMoney(teamCorrection);
    if (totals.clubNetCents !== null) totals.clubNetCents = safeMoney(BigInt(totals.clubNetCents) + teamCorrection);
    if (totals.allocatedCents !== null) totals.allocatedCents = safeMoney(BigInt(totals.allocatedCents) + teamCorrection);
  }
  totals.differenceCents = totals.allocatedCents === null ? null : safeMoney(BigInt(cash.netReceivedCents) - BigInt(totals.allocatedCents));
  const compensationRefundRemainingCents = Math.max(0, (cash.compensationRefundDueCents ?? 0) - (cash.compensationRefundedCents ?? 0));
  const hasChildren = calculation.segments.some(segment => segment.termination);
  let termination = calculation.termination ? correctedTerminationRefunds(calculation.termination, amounts) : null;
  if (termination && !hasChildren) termination = {
    ...termination, originalReceivedCents: cash.originalReceivedCents, continuationReceivedCents: cash.continuationReceivedCents,
    supplementReceivedCents: cash.supplementReceivedCents, netReceivedCents: safeMoney(gross - BigInt(termination.refundedCents)),
  };
  const segments = calculation.segments.map(segment =>
    segment.termination ? { ...segment, termination: correctedTerminationRefunds(segment.termination, amounts) } : segment);
  const stops = segments.flatMap(segment => segment.termination ?? []);
  if (termination) stops.push(termination);
  cash.refundRemainingCents = safeMoney(stops.reduce((sum, stop) => sum + BigInt(stop.refundRemainingCents), BigInt(compensationRefundRemainingCents)));
  cash.excessRefundCents = safeMoney(stops.reduce((sum, stop) => sum + BigInt(stop.excessRefundCents),
    BigInt(Math.max(0, (cash.compensationRefundedCents ?? 0) - (cash.compensationRefundDueCents ?? 0)))));
  if (cash.compensationRefundRemainingCents !== undefined) cash.compensationRefundRemainingCents = compensationRefundRemainingCents;
  const issues: GiftSettlementIssue[] = calculation.issues.filter(value => value !== 'unreconciled' && value !== 'refund_pending');
  if (totals.differenceCents) issues.push('unreconciled');
  if (cash.refundRemainingCents || cash.excessRefundCents) issues.push('refund_pending');
  return { ...calculation, cash, termination, segments, totals, issues };
}

function safeMoney(amount: bigint) {
  const cents = Number(amount);
  if (!Number.isSafeInteger(cents)) throw new ConflictException('更正后的金额超出安全整数范围');
  return cents;
}
