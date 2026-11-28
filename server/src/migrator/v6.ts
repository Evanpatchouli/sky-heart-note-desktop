import mongoose from 'mongoose';
import type { DailyReport } from '../modules/club/club-delivery.schema';
import { giftClaimFields, type GiftDispatchState } from '../modules/club/club-gift-allocation';
import { rebuildGiftSuborders } from '../modules/club/club-gift-suborders';
import type { ClubOrder } from '../modules/club/club-order.schema';
import type { GiftSuborder } from '@sky-club/common';

function linkDispatch(state: GiftDispatchState, children: GiftSuborder[]) {
  const shares = new Map<string, string>();
  const offers = new Map<string, string>();
  for (const segment of state.segments) {
    const id = children[segment.segmentIndex].id;
    segment.suborderId = id;
    for (const share of segment.shares) {
      share.suborderId = id;
      shares.set(share.id, id);
    }
    for (const offer of segment.offers) {
      offer.suborderId = id;
      offers.set(offer.id, id);
    }
    for (const applicant of segment.applicants ?? []) applicant.suborderId = id;
  }
  for (const claim of state.claims) {
    const [index] = giftClaimFields(claim);
    claim.result.suborderId = children[index].id;
  }
  for (const transfer of state.transfers) {
    const { id, transferredFromShareId } = transfer.result;
    const owner = offers.get(id) ?? (transferredFromShareId && shares.get(transferredFromShareId));
    if (!owner) throw new Error(`转派回执 ${transfer.requestId} 无法对应送心子单`);
    transfer.result.suborderId = owner;
  }
  return shares;
}

function reportLinks(report: DailyReport, children: GiftSuborder[], shares: ReadonlyMap<string, string>) {
  const locate = (share: DailyReport['shareId'], quoteSegment?: number) => {
    const id = shares.get(share.toHexString()) ?? (quoteSegment ? children[quoteSegment - 1]?.id : undefined) ??
      (children.length === 1 ? children[0].id : undefined);
    if (!id) throw new Error(`日报 ${report._id} 的份额无法对应送心子单`);
    return id;
  };
  return {
    suborderId: locate(report.shareId),
    lines: report.lines.map(line => ({ ...line, suborderId: locate(line.shareId ?? report.shareId, line.quoteSegment) })),
  };
}

export async function v6() {
  const orders = mongoose.connection.collection<ClubOrder>('club_orders');
  const reports = mongoose.connection.collection<DailyReport>('club_daily_reports');
  const unmigrated = { 'heartDelivery.requestedGiftTimes': { $exists: true }, giftSuborders: { $exists: false } };
  const durable = { writeConcern: { w: 'majority', j: true } } as const;
  for await (const order of orders.find(unmigrated)) {
    const children = rebuildGiftSuborders(order);
    const shares = order.giftDispatch ? linkDispatch(order.giftDispatch, children) : new Map<string, string>();
    const pending = order.pendingDailyReport;
    if (pending && (pending.priceUnit === 'gift_times' || shares.has(pending.shareId.toHexString())))
      Object.assign(pending, reportLinks(pending, children, shares));
    const batch: mongoose.mongo.AnyBulkWriteOperation<DailyReport>[] = [];
    for await (const report of reports.find({ orderId: order._id })) {
      if (report.priceUnit !== 'gift_times' && !shares.has(report.shareId.toHexString())) continue;
      batch.push({ updateOne: { filter: { _id: report._id }, update: { $set: reportLinks(report, children, shares) } } });
      if (batch.length === 250) await reports.bulkWrite(batch.splice(0), durable);
    }
    if (batch.length) await reports.bulkWrite(batch, durable);
    // Publishing the children last makes the per-order migration restartable on standalone MongoDB.
    await orders.updateOne({ _id: order._id, ...unmigrated }, { $set: {
      giftSuborders: children, ...(order.giftDispatch ? { giftDispatch: order.giftDispatch } : {}),
      ...(pending ? { pendingDailyReport: pending } : {}),
    } }, durable);
  }
}
