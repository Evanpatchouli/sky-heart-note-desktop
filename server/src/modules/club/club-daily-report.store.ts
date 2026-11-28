import { BadRequestException, ConflictException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isObjectIdOrHexString, Model, QueryFilter, Types } from 'mongoose';
import { isDuplicateKey } from '../user-module/user-id';
import { dailyReportView } from './club-daily-report-view';
import type { DailyReportHistoryQuery } from './club-delivery.dto';
import { DailyReport } from './club-delivery.schema';
import { giftSubordersByShare } from './club-gift-allocation';
import { giftDayFacts } from './club-gift-delivery';
import { resolveSuborderIndex, suborderIdAt } from './club-gift-suborders';
import { allGiftSubordersStopped, couponCanBeReturned } from './club-gift-termination';
import { listByPage } from './club-list-pagination';
import { ClubOrder } from './club-order.schema';

const durable = { writeConcern: { w: 'majority', j: true } } as const;

export function reportObjectId(value: string) {
  if (!isObjectIdOrHexString(value))
    throw new BadRequestException('订单、份额或日报标识格式无效');
  return new Types.ObjectId(value);
}

@Injectable()
export class ClubDailyReportStore implements OnModuleInit {
  private readonly logger = new Logger(ClubDailyReportStore.name);

  constructor(
    @InjectModel(ClubOrder.name) private readonly orders: Model<ClubOrder>,
    @InjectModel(DailyReport.name) private readonly reports: Model<DailyReport>,
  ) {}

  async onModuleInit() {
    await this.reports.init();
    const pending = this.orders.find({ 'pendingDailyReport._id': { $exists: true } })
      .select({ pendingDailyReport: 1 }).lean().cursor();
    for await (const order of pending) {
      try {
        await this.flushPendingReport(order);
      } catch {
        this.logger.warn(`订单 ${order._id.toHexString()} 有日报待补写，将在访问该单时重试`);
      }
    }
  }

  async history(
    order: ClubOrder,
    userId: string,
    query: DailyReportHistoryQuery,
  ) {
    await this.flushPendingReport(order);
    const { businessDate, kind } = query;
    const subordersByShare = giftSubordersByShare(order);
    const suborderId = query.suborderId === undefined ? undefined
      : suborderIdAt(order, resolveSuborderIndex(order, query));
    const matchingShares = suborderId ? [...subordersByShare].flatMap(([shareId, id]) =>
      id === suborderId ? [new Types.ObjectId(shareId)] : [],
    ) : [];
    const { rows: current, ...pagination } = await listByPage(this.reports, {
      orderId: order._id,
      userId,
      ...(businessDate ? { businessDate } : {}),
      ...(kind ? { kind } : {}),
      ...(suborderId ? { $or: [
        { suborderId }, { 'lines.suborderId': suborderId },
        { suborderId: null, shareId: { $in: matchingShares } },
        { lines: { $elemMatch: { suborderId: null, shareId: { $in: matchingShares } } } },
      ] } : {}),
    }, query);
    const keys = current.flatMap((item) =>
      item.version > 1
        ? [{ originalId: item.originalId, version: item.version - 1 }]
        : [],
    );
    const roots = current.map((report) => report.originalId);
    const [preceding, latestVersions] = await Promise.all([
      keys.length
        ? this.reports.find({ orderId: order._id, userId, $or: keys }).lean()
        : [],
      current.length
        ? this.reports
            .aggregate<{
              _id: Types.ObjectId;
              version: number;
            }>([
              { $match: { orderId: order._id, userId, originalId: { $in: roots } } },
              { $group: { _id: '$originalId', version: { $max: '$version' } } },
            ])
            .exec()
        : [],
    ]);
    const versions = new Map(
      [...current, ...preceding].map((report) => [
        `${report.originalId}:${report.version}`,
        report,
      ]),
    );
    const latest = new Map<string, number>(
      latestVersions.map(
        (item) => [item._id.toHexString(), item.version] as const,
      ),
    );
    return {
      items: current.map((report) => ({
        ...dailyReportView(
          report,
          versions.get(`${report.originalId}:${report.version - 1}`),
          report.priceUnit === 'gift_times' || subordersByShare.has(report.shareId.toHexString()),
          subordersByShare,
        ),
        latestVersion: latest.get(report.originalId.toHexString()),
      })),
      ...pagination,
    };
  }

  async stage(order: ClubOrder, scope: QueryFilter<ClubOrder>, report: DailyReport,
    priceAdjustment?: Pick<ClubOrder, 'giftPriceAdjustments' | 'giftPriceAdjustmentState'>) {
    const returnedAt = order.promotionCouponReturnedAt;
    const couponId = report.priceUnit === 'gift_times' && !order.closedAt && returnedAt &&
      report.lines.some(line => line.giftTimes > 0)
      ? order.receipt?.quote.promotions?.platform?.couponId : undefined;
    // Reject an existing daily report before recording any associated quote or coupon change.
    if ((priceAdjustment || couponId) && report.version === 1) {
      const original = await this.reports.findOne({
        orderId: order._id, userId: report.userId, accountId: report.accountId, businessDate: report.businessDate, version: 1,
      }).select({ requestId: 1 }).lean();
      if (original) {
        if (original.requestId === report.requestId) return false;
        throw new ConflictException('该送心号在这一天已有日报，请查看原记录或更正');
      }
    }
    const { modifiedCount } = await this.orders.updateOne({
      ...scope,
      ...(couponId ? { closedAt: null, activePromotionCouponId: null, promotionCouponReturnedAt: returnedAt } : {}),
      _id: order._id,
      fulfillmentRevision: order.fulfillmentRevision ?? { $in: [null, 0] },
      pendingDailyReport: null,
    }, {
      $set: { pendingDailyReport: report, ...priceAdjustment, ...(couponId ? { activePromotionCouponId: couponId } : {}) },
      ...(couponId ? { $unset: { promotionCouponReturnedAt: 1 } } : {}),
      $inc: { fulfillmentRevision: 1 },
    }, durable).catch(error => {
      if (isDuplicateKey(error, 'activePromotionCouponId'))
        throw new ConflictException('原优惠券已被另一笔订单使用，请先核对优惠归属');
      throw error;
    });
    if (!modifiedCount) return false;
    await this.flushPendingReport({ _id: order._id, pendingDailyReport: report });
    return true;
  }

  // Serialize report admissions against repricing on the order document. The staged
  // fact can be copied again after a timeout or restart, using the same Mongo ID.
  async flushPendingReport({ _id, pendingDailyReport }: Pick<ClubOrder, '_id' | 'pendingDailyReport'>) {
    if (!pendingDailyReport) return;
    try {
      await this.reports.collection.insertOne(pendingDailyReport, durable);
    } catch (error) {
      if (
        !['_id', 'requestId', 'businessDate', 'originalId'].some((field) =>
          isDuplicateKey(error, field),
        )
      )
        throw error;
    }
    const scope = { _id, 'pendingDailyReport._id': pendingDailyReport._id };
    const stopped = pendingDailyReport.priceUnit === 'gift_times' && await this.orders.findOne({
      ...scope, activePromotionCouponId: { $type: 'string' },
      $or: [
        { giftTermination: { $exists: true } }, { giftPriceAdjustmentState: 'stopped' },
        { 'giftSuborderTerminations.0': { $exists: true } },
      ],
    }).lean();
    const refundedCoupon = stopped &&
      (stopped.giftTermination || stopped.giftPriceAdjustmentState === 'stopped' || allGiftSubordersStopped(stopped)) &&
      couponCanBeReturned(stopped, await giftDayFacts(this.reports.collection, stopped));
    await this.orders.updateOne(scope, {
      $unset: { pendingDailyReport: 1, ...(refundedCoupon ? { activePromotionCouponId: 1 } : {}) },
      ...(refundedCoupon ? { $set: { promotionCouponReturnedAt: new Date().toISOString() } } : {}),
    }, durable);
  }

  async replay(
    scope: { orderId: Types.ObjectId; userId: string; requestId: string },
    hash: string,
    isGiftReport?: boolean,
    subordersByShare?: ReadonlyMap<string, string>,
  ) {
    const report = await this.reports.findOne(scope).lean();
    if (!report) return null;
    if (report.requestHash !== hash)
      throw new ConflictException('相同提交标识已用于内容不同的日报请求');
    const previous =
      report.version === 1
        ? null
        : await this.reports
            .findOne({
              orderId: scope.orderId,
              userId: scope.userId,
              originalId: report.originalId,
              version: report.version - 1,
            })
            .lean();
    return dailyReportView(report, previous ?? undefined, isGiftReport, subordersByShare);
  }
}
