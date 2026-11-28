import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { isObjectIdOrHexString, Model, type QueryFilter, Types } from 'mongoose';
import { ClubDailyReportStore } from './club-daily-report.store';
import { ClubDirectoryService } from './club-directory.service';
import { deliveredGiftTimesBySegment, giftDayFacts, type GiftDayFact } from './club-gift-delivery';
import { ClubGiftPriceAdjustmentService } from './club-gift-price-adjustment.service';
import {
  allGiftSubordersStopped, canTerminateGiftOrder, canTerminateGiftSuborder, couponCanBeReturned, customerGiftTermination,
  giftSuborderTerminationView, giftTerminationView, remainingContractedGiftTimes,
  type GiftTerminationRequest, type StoredGiftTermination,
} from './club-gift-termination';
import { giftPriceSegments } from './club-gift-price-basis';
import { requireGiftRefundCash } from './club-settlement-cash';
import { resolveSuborderIndex, suborderIdAt } from './club-gift-suborders';
import type { RequestGiftTerminationDto, RecordGiftTerminationChangeDto, RecordGiftTerminationRefundDto } from './club-gift-termination.dto';
import { ClubOrder } from './club-order.schema';

const durable = { writeConcern: { w: 'majority', j: true } } as const;

function operation(id: string, ...facts: unknown[]) {
  return { id, hash: createHash('sha256').update(JSON.stringify(facts)).digest('hex') };
}

function wasRecorded(order: ClubOrder, request: GiftTerminationRequest) {
  const saved = order.giftTermination?.requests.find(item => item.id === request.id) ??
    order.giftSuborderTerminations?.flatMap(stop => stop.requests).find(item => item.id === request.id);
  if (saved && saved.hash !== request.hash ||
      order.giftPriceAdjustments?.some(item => item.requests.some(action => action.id === request.id)))
    throw new ConflictException('同一请求标识已用于本单的其他操作');
  return !!saved;
}

@Injectable()
export class ClubGiftTerminationService {
  constructor(
    @InjectModel(ClubOrder.name) private readonly orders: Model<ClubOrder>,
    private readonly reports: ClubDailyReportStore,
    private readonly directory: ClubDirectoryService,
    private readonly amendments: ClubGiftPriceAdjustmentService,
  ) {}

  async handles(clubId: string, orderId: string) {
    return isObjectIdOrHexString(orderId) && !!await this.orders.exists({
      clubId, _id: orderId, 'heartDelivery.requestedGiftTimes': { $exists: true },
    });
  }

  private async find(scope: QueryFilter<ClubOrder>, orderId: string): Promise<ClubOrder> {
    if (!isObjectIdOrHexString(orderId)) throw new NotFoundException('未找到订单');
    const order = await this.orders.findOne({ ...scope, _id: orderId, 'heartDelivery.requestedGiftTimes': { $exists: true } }).lean();
    if (!order) throw new NotFoundException('未找到按次订单');
    if (!order.pendingDailyReport) return order;
    await this.reports.flushPendingReport(order);
    return this.find(scope, orderId);
  }

  private facts(order: ClubOrder) {
    return giftDayFacts(this.orders.db.collection('club_daily_reports'), order);
  }

  private async view(order: ClubOrder, suborderId?: string) {
    const delivered = deliveredGiftTimesBySegment(order, await this.facts(order));
    return (suborderId ? giftSuborderTerminationView(order, delivered, suborderId) : giftTerminationView(order, delivered))!;
  }

  private start(order: ClubOrder, delivered: ReadonlyMap<number, number>,
    origin: StoredGiftTermination['origin'], reason?: string, suborderId?: string): StoredGiftTermination {
    if (!(suborderId ? canTerminateGiftSuborder(order, delivered, suborderId) :
      canTerminateGiftOrder(order, remainingContractedGiftTimes(order, delivered))))
      throw new ConflictException('只有已核款、尚未结单且有剩余次数的订单可停送');
    return { id: new Types.ObjectId().toHexString(), stoppedAt: new Date().toISOString(),
      origin, ...(reason ? { reason } : {}), refunds: [], requests: [] };
  }

  async request(clubId: string, userId: string, orderId: string, { requestId, reason }: RequestGiftTerminationDto, suborderId?: string) {
    await this.directory.requireClub(clubId);
    const scope = { clubId, customerUserId: userId, customerLinkStatus: 'verified' as const };
    const order = await this.find(scope, orderId);
    const request = operation(requestId, 'stop', userId, reason || undefined, ...(suborderId ? [suborderId] : []));
    if (wasRecorded(order, request)) return customerGiftTermination(await this.view(order, suborderId));
    const facts = await this.facts(order);
    const delivered = deliveredGiftTimesBySegment(order, facts);
    const stopped = this.start(order, delivered, 'customer_request', reason, suborderId);
    return customerGiftTermination(await this.save(scope, order, stopped, request, suborderId, facts));
  }

  async change(clubId: string, userId: string, orderId: string, input: RecordGiftTerminationChangeDto, suborderId?: string) {
    await this.directory.requireMember(clubId, userId);
    const scope = { clubId, dispatcherUserId: userId };
    const order = await this.find(scope, orderId);
    const { requestId, expectedRevision, reason, customerRequestReference } = input;
    const request = operation(requestId, 'change', userId, expectedRevision, reason, customerRequestReference, ...(suborderId ? [suborderId] : []));
    if (wasRecorded(order, request)) return this.view(order, suborderId);
    const existing = suborderId ? order.giftSuborderTerminations?.find(stop => stop.suborderId === suborderId) : order.giftTermination;
    if (expectedRevision !== (existing ? order.fulfillmentRevision : 0) || order.closedAt ||
        (!existing && order.giftPriceAdjustmentState === 'stopped'))
      throw new ConflictException('订单或停送记录已变化，请刷新后核对');
    if (existing ? !!customerRequestReference : !customerRequestReference)
      throw new ConflictException(existing ? '本单已登记停送来源' : '请登记老板在线下提出停送的依据');
    if (existing?.change) throw new ConflictException('本单已登记停送原因');
    const change = { reason, recordedByUserId: userId, recordedAt: new Date().toISOString() };
    if (existing) return this.save(scope, order, { ...existing, change }, request, suborderId);
    const facts = await this.facts(order);
    const stopped = this.start(order, deliveredGiftTimesBySegment(order, facts), 'reported_customer_request', undefined, suborderId);
    return this.save(scope, order, { ...stopped, customerRequestReference, change }, request, suborderId, facts);
  }

  async refund(clubId: string, userId: string, orderId: string, input: RecordGiftTerminationRefundDto, suborderId?: string) {
    await this.directory.requireMember(clubId, userId);
    const scope = { clubId, dispatcherUserId: userId };
    const order = await this.find(scope, orderId);
    const { requestId, expectedRevision, amountCents } = input;
    const terminationId = input.terminationId.toLowerCase();
    if (!suborderId && !order.giftTermination && order.giftPriceAdjustmentState === 'stopped') {
      if (order.giftPriceAdjustments?.at(-1)?.id !== terminationId)
        throw new NotFoundException('本单没有该项停送记录');
      await this.amendments.payment(clubId, userId, orderId, {
        requestId, expectedRevision, adjustmentId: terminationId, kind: 'refund', amountCents, occurredAt: input.occurredAt,
      });
      return this.view(await this.find(scope, orderId));
    }
    const stop = suborderId ? order.giftSuborderTerminations?.find(item => item.suborderId === suborderId) : order.giftTermination;
    if (!stop || stop.id !== terminationId) throw new NotFoundException('本单没有该项停送记录');
    const actual = new Date(input.occurredAt);
    const now = new Date();
    if (!Number.isFinite(actual.getTime()) || actual > now || actual < order.receipt!.receivedAt)
      throw new BadRequestException('实际退款时间须在原收款与当前时间之间');
    const occurredAt = actual.toISOString();
    const request = operation(requestId, 'refund', userId, terminationId, expectedRevision, amountCents, occurredAt);
    if (wasRecorded(order, request)) return this.view(order, suborderId);
    if (order.closedAt || order.fulfillmentRevision !== expectedRevision || !stop.change)
      throw new ConflictException('已结单或退款依据已变化，请核对停送原因和当前款项');
    if (stop.refunds.some(item => item.amountCents === amountCents && item.occurredAt === occurredAt))
      throw new ConflictException('此时间及金额的退款已登记，请勿重复记录');
    const view = await this.view(order, suborderId);
    if (amountCents > view.refundRemainingCents) throw new ConflictException('实退金额不能超过本单待退金额');
    requireGiftRefundCash(order, amountCents);
    const payment = {
      kind: 'refund' as const, requestId, amountCents, occurredAt, recordedAt: now.toISOString(),
      recordedByUserId: userId, reason: stop.change.reason, refundDueAtRecordingCents: view.refundDueCents,
    };
    return this.save(scope, order, { ...stop, refunds: [...stop.refunds, payment] }, request, suborderId);
  }

  private async save(scope: QueryFilter<ClubOrder>, order: ClubOrder, stop: StoredGiftTermination, request: GiftTerminationRequest,
    suborderId?: string, initialFacts?: GiftDayFact[]) {
    const saved = { ...stop, requests: [...stop.requests, request] };
    const changes: Partial<ClubOrder> = {};
    if (suborderId) {
      const segmentIndex = resolveSuborderIndex(order, { suborderId });
      const remaining = (order.giftSuborderTerminations ?? []).filter(item => item.suborderId !== suborderId);
      changes.giftSuborderTerminations = [...remaining, { ...saved, suborderId, segmentIndex }];
      if (initialFacts) {
        const basis = giftPriceSegments(order);
        const delivered = deliveredGiftTimesBySegment(order, initialFacts);
        if (basis[segmentIndex].segment.paidGiftTimes) {
          // An unfinished paid commitment makes the remaining promotional deliveries ineligible.
          for (const [index, { segment }] of basis.entries()) {
            if (!(segment.promotionalGiftTimes && segment.promotionalGiftTimes > (delivered.get(index) ?? 0)) ||
              remaining.some(item => item.segmentIndex === index)) continue;
            changes.giftSuborderTerminations.push({ ...stop, id: new Types.ObjectId().toHexString(),
              suborderId: suborderIdAt(order, index), segmentIndex: index,
              reason: '关联付费子单已停送，剩余赠送次数不再履约' });
          }
        }
        const history = order.giftPriceAdjustments ?? [];
        const last = history.at(-1);
        if (last && last.preview.quoteSegment - 1 === segmentIndex &&
          ['needs_requote', 'awaiting_supplement', 'awaiting_decision'].includes(last.state)) {
          changes.giftPriceAdjustments = [...history.slice(0, -1), { ...last, state: 'superseded', revision: last.revision + 1 }];
          changes.giftPriceAdjustmentState = 'superseded';
        }
      }
    } else changes.giftTermination = saved;
    const returnCoupon = initialFacts && couponCanBeReturned(order, initialFacts) &&
      (!suborderId || allGiftSubordersStopped({ ...order, ...changes }));
    const updated = await this.orders.findOneAndUpdate({
      ...scope, _id: order._id, dispatchStatus: order.dispatchStatus,
      customerUserId: order.customerUserId ?? null, customerLinkStatus: order.customerLinkStatus,
      closedAt: null, pendingDailyReport: null,
      giftPriceAdjustmentState: order.giftPriceAdjustmentState ?? null,
      'giftTermination.id': order.giftTermination?.id ?? null,
      'receipt.quote.revision': order.receipt?.quote.revision,
      'receipt.receivedAmountCents': order.receipt?.receivedAmountCents,
      fulfillmentRevision: order.fulfillmentRevision ?? { $in: [null, 0] },
      continuationRevision: order.continuationRevision ?? { $in: [null, 0] },
    }, {
      $set: { ...changes,
        ...(returnCoupon ? { promotionCouponReturnedAt: stop.stoppedAt } : {}) },
      ...(returnCoupon ? { $unset: { activePromotionCouponId: 1 } } : {}),
      $inc: { fulfillmentRevision: 1 },
    }, { ...durable, returnDocument: 'after' }).lean();
    if (updated) return this.view(updated, suborderId);
    const latest = await this.find(scope, order._id.toHexString());
    if (wasRecorded(latest, request)) return this.view(latest, suborderId);
    throw new ConflictException('订单、实绩或款项已更新，请刷新后核对');
  }
}
