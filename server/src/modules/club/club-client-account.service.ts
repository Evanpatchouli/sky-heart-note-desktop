import { Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ClubDirectoryService } from './club-directory.service';
import { reportObjectId } from './club-daily-report.store';
import { ClubFinancialAdjustment } from './club-financial-adjustment.schema';
import { financialAdjustmentView } from './club-gift-settlement-adjustments';
import { addCounts, emptyCounts, factCounts, giftDayFacts, receivedHearts } from './club-gift-delivery';
import { canContinueGiftOrder } from './club-gift-supervision';
import { ClubOrder } from './club-order.schema';
import { priceAdjustmentView } from './club-price-adjustment';
import { ClubServiceOrder } from './club-service-order.schema';
import { serviceOrderAccounting } from './club-service-order-accounting';
import { cashMovements } from './club-settlement-cash';
import { terminationView } from './club-termination';
import { CLUB_ID } from './club.schema';

@Injectable()
export class ClubClientAccountService {
  constructor(
    @InjectModel(ClubOrder.name) private readonly orders: Model<ClubOrder>,
    @InjectModel(ClubServiceOrder.name) private readonly services: Model<ClubServiceOrder>,
    @InjectModel(ClubFinancialAdjustment.name) private readonly adjustments: Model<ClubFinancialAdjustment>,
    private readonly directory: ClubDirectoryService,
  ) {}

  async activity(userId: string, orderId: string) {
    await this.directory.requireClub(CLUB_ID);
    const order = await this.orders.findOne({ _id: reportObjectId(orderId), clubId: CLUB_ID,
      customerUserId: userId, customerLinkStatus: 'verified' }).lean();
    if (!order) throw new NotFoundException('订单不存在或不归您查看');
    if (order.heartDelivery.requestedGiftTimes === undefined) return [];
    const facts = await giftDayFacts(this.orders.db.collection('club_daily_reports'), order);
    const days = new Map<string, ReturnType<typeof emptyCounts>>();
    for (const fact of facts) {
      const counts = days.get(fact._id.businessDate) ?? emptyCounts();
      addCounts(counts, factCounts(fact));
      days.set(fact._id.businessDate, counts);
    }
    return [...days].sort(([a], [b]) => b.localeCompare(a)).map(([businessDate, counts]) => ({
      businessDate, reportedGiftTimes: counts.times.toString(), ...receivedHearts(counts),
    }));
  }

  async summary(userId: string) {
    await this.directory.requireClub(CLUB_ID);
    const [orders, services] = await Promise.all([
      this.orders.find({ clubId: CLUB_ID, customerUserId: userId, customerLinkStatus: 'verified' }).lean(),
      this.services.find({ clubId: CLUB_ID, customerUserId: userId }).lean(),
    ]);
    // Do not show a stale cash figure while the durable adjustment is still being applied.
    if (orders.some(order => order.pendingFinancialAdjustment)) {
      throw new ServiceUnavailableException('款项记录正在同步，请稍后刷新');
    }
    const adjustments = orders.length ? await this.adjustments.find({
      clubId: CLUB_ID, orderId: { $in: orders.map(order => order._id) }, kind: 'customer_compensation', status: 'approved',
    }).lean() : [];
    const byOrder = new Map<string, ClubFinancialAdjustment[]>();
    for (const adjustment of adjustments) {
      const id = adjustment.orderId?.toHexString();
      if (!id) continue;
      const rows = byOrder.get(id) ?? [];
      rows.push(adjustment);
      byOrder.set(id, rows);
    }
    let netPaid = 0n;
    let unknownCashOrders = 0;
    const pending: { orderId: string; business: 'heart_delivery' | 'daily_run' | 'companionship'; name: string; actions: string[] }[] = [];
    for (const order of orders) {
      const orderId = order._id.toHexString();
      if (order.heartDelivery.requestedGiftTimes !== undefined) {
        const movements = cashMovements(order, (byOrder.get(orderId) ?? []).map(record => financialAdjustmentView(record)));
        for (const movement of movements) {
          const amount = BigInt(movement.effectiveAmountCents);
          netPaid += movement.kind === 'refund' || movement.kind === 'compensation_refund' ? -amount : amount;
        }
      } else {
        const stopped = terminationView(order);
        const amount = stopped ? stopped.netReceivedCents : priceAdjustmentView(order)?.netReceivedCents ?? order.receipt?.receivedAmountCents ?? 0;
        if (amount === null) unknownCashOrders++; else netPaid += BigInt(amount);
      }
      const actions: string[] = [];
      if ((!order.closedAt && !order.giftTermination && order.giftPriceAdjustmentState === 'awaiting_decision') ||
          (!order.termination && order.priceAdjustment?.state === 'awaiting_customer')) actions.push('待确认补差');
      if (canContinueGiftOrder(order) && order.continuationQuotes?.some(quote => quote.window && !quote.acceptance && !quote.receipt)) {
        actions.push('待确认续段报价');
      }
      if (order.termination?.change && !order.termination.change.customerConfirmedAt) actions.push('待确认退款约定');
      if (actions.length) pending.push({ orderId, business: 'heart_delivery', name: order.recipientGameAccount, actions });
    }
    for (const order of services) {
      netPaid += BigInt(serviceOrderAccounting(order).netReceivedCents);
      if (order.status === 'claimed' && order.deliveries.some(delivery => !delivery.acceptedAt)) {
        pending.push({ orderId: order._id.toHexString(), business: order.businessType, name: order.recipientGameAccount, actions: ['待确认交付'] });
      }
    }
    pending.sort((a, b) => b.orderId.localeCompare(a.orderId));
    return { orderCount: orders.length + services.length, netPaidCents: netPaid.toString(), unknownCashOrders, pending };
  }
}
