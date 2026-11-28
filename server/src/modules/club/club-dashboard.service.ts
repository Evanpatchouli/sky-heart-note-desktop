import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClubDashboard, CommissionRule, DashboardAnalytics, DashboardMemberStats, DashboardMetric, DashboardOrderDetail, DashboardOrderList, DashboardOrderQuery, DashboardOrderRow, DashboardPeriod, DashboardSnapshot, DashboardSourceTotals, DashboardStatusStats, OrderSupervisionQuery } from '@sky-club/common';
import { isObjectIdOrHexString, Model, Types, type PipelineStage, type QueryFilter } from 'mongoose';
import type { SessionUser } from '../../auth/app-access';
import { numberedPage } from '../../common/dto/numbered-page.dto';
import { ClubDailyReportStore } from './club-daily-report.store';
import { type DashboardProjection, dashboardNumber, dashboardOrder, dashboardOrderNames, dashboardReadOrder, isDashboardGiftOrder, matchesDashboardMetric } from './club-dashboard';
import { dashboardOrderDetail, dashboardReceivedAmount, memberProgress } from './club-dashboard-detail';
import { dashboardWindow, dispatchStatus, orderPeriodStats, receiptPeriodStats, receiptSnapshot } from './club-dashboard-analytics';
import { DailyReport } from './club-delivery.schema';
import { ClubDirectoryService } from './club-directory.service';
import { ClubFinancialAdjustment } from './club-financial-adjustment.schema';
import { ClubFinancialAdjustmentService } from './club-financial-adjustment.service';
import { giftFactsForOrders } from './club-gift-delivery';
import { activeGiftSegments } from './club-gift-allocation';
import { giftSettlementOrders } from './club-gift-settlement.service';
import { calculateGiftSettlement } from './club-gift-settlement';
import { collectFilteredPage } from './club-list-pagination';
import { ClubOrder } from './club-order.schema';
import { ClubServiceOrder } from './club-service-order.schema';
import { orderSupervisionFilters, substringPattern } from './club-order-supervision.filters';
import { effectiveSettlementCash } from './club-settlement-cash';
import { CLUB_ID } from './club.schema';

const batchSize = 40;
const previewSize = 6;
const readyScope: QueryFilter<ClubOrder> = { $or: giftSettlementOrders, closedAt: null };

function isReadyCandidate(order: ClubOrder) {
  if (order.closedAt) return false;
  return order.dispatchStatus === 'published' && order.dispatchPricing?.priceUnit === 'gift_times' ||
    (order.dispatchStatus === 'draft' || order.dispatchStatus === 'pending') &&
    order.receipt?.quote?.priceUnit === 'gift_times' && !!(order.giftTermination?.id || order.giftSuborderTerminations?.length);
}

function groupByOrder<T extends { orderId?: Types.ObjectId }>(documents: readonly T[]) {
  const grouped = new Map<string, T[]>();
  for (const document of documents) {
    const id = document.orderId?.toHexString();
    if (!id) continue;
    const items = grouped.get(id) ?? [];
    items.push(document);
    grouped.set(id, items);
  }
  return grouped;
}

function emptySource(source: DashboardSourceTotals['source']): DashboardSourceTotals {
  return { source, orders: 0, agreedGiftTimes: 0, deliveredGiftTimes: 0, knownReceivedHearts: 0, knownReceivedLines: 0, unknownReceivedLines: 0 };
}

type DashboardReadOptions = {
  ready?: boolean;
  finance?: boolean;
  orderStats?: boolean;
  detail?: { currentRule: CommissionRule | null };
};

type DashboardReadResult = DashboardProjection & {
  detail?: DashboardOrderDetail;
  stats?: { status: DashboardStatusStats['status']; dispatchedGift: boolean; members: DashboardOrderDetail['members'] };
};

@Injectable()
export class ClubDashboardService {
  constructor(
    @InjectModel(ClubOrder.name) private readonly orders: Model<ClubOrder>,
    @InjectModel(DailyReport.name) private readonly reports: Model<DailyReport>,
    @InjectModel(ClubFinancialAdjustment.name) private readonly adjustments: Model<ClubFinancialAdjustment>,
    private readonly directory: ClubDirectoryService,
    private readonly financial: ClubFinancialAdjustmentService,
    private readonly dailyReports: ClubDailyReportStore,
    @InjectModel(ClubServiceOrder.name) private readonly serviceOrders: Model<ClubServiceOrder>,
  ) {}

  async periodAnalytics(actor: SessionUser, period: DashboardPeriod): Promise<DashboardAnalytics> {
    const { operations, finance } = await this.access(actor);
    if (!operations && !finance) throw new ForbiddenException('当前账号没有查看运营分析的权限');
    const window = dashboardWindow(period);
    const [orderData, receiptData] = await Promise.all([
      operations ? orderPeriodStats(this.orders, this.serviceOrders, this.directory, window) : undefined,
      finance ? receiptPeriodStats(this.orders, window) : undefined,
    ]);
    return { startDate: period.startDate, endDate: period.endDate, ...(orderData && { orders: orderData }),
      ...(receiptData && { finance: receiptData }) };
  }

  async dashboard(actor: SessionUser, view?: 'snapshot'): Promise<ClubDashboard & DashboardSnapshot> {
    const { operations, finance } = await this.access(actor);
    if (!operations && !finance) return {};
    if (!finance) return this.readDashboard(actor, operations, finance, view);

    // Closing posts the ledger and removes the order from the ready queue in
    // one write. Retry the summary if that marker changed during these reads.
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await this.closedOrderCount();
      const data = await this.readDashboard(actor, operations, finance, view);
      if (before === await this.closedOrderCount()) return data;
    }
    throw new ConflictException('订单正在结单，请刷新仪表盘后重试');
  }

  private closedOrderCount() {
    return this.orders.countDocuments({ clubId: CLUB_ID, closedAt: { $type: 'date' } }).readConcern('majority');
  }

  private async readDashboard(actor: SessionUser, operations: boolean, finance: boolean, view?: 'snapshot'): Promise<ClubDashboard & DashboardSnapshot> {
    const bySource = { direct_dispatch: emptySource('direct_dispatch'), client_order: emptySource('client_order') };
    let pendingOrders = 0;
    let claimableGiftTimes = 0n;
    let actionOrders = 0;
    let attentionOrders = 0;
    const attention: DashboardOrderRow[] = [];
    let readyOrders = 0;
    let readyNetCents = 0n;
    const ready: NonNullable<ClubDashboard['finance']>['ready'] = [];
    const statusCounts = new Map<DashboardStatusStats['status'], number>();
    const memberTotals = new Map<string, DashboardMemberStats>();
    const fulfillment = { delivered: 0, agreed: 0 };

    for await (const projection of this.projectedOrders(operations ? {} : readyScope, { ready: finance, orderStats: operations && view === 'snapshot' })) {
      const { row, readyNetCents: net, stats } = projection;
      if (stats) {
        statusCounts.set(stats.status, (statusCounts.get(stats.status) ?? 0) + 1);
        if (stats.dispatchedGift) {
          fulfillment.agreed = dashboardNumber(fulfillment.agreed + (row.agreedGiftTimes ?? 0));
          fulfillment.delivered = dashboardNumber(fulfillment.delivered + (row.deliveredGiftTimes ?? 0));
        }
        for (const member of stats.members) {
          const total = memberTotals.get(member.userId) ?? {
            userId: member.userId, nickname: null, deliveredGiftTimes: 0, knownReceivedHearts: 0, ordersCount: 0,
          };
          total.deliveredGiftTimes = dashboardNumber(total.deliveredGiftTimes + (member.deliveredGiftTimes ?? 0));
          total.knownReceivedHearts = dashboardNumber(total.knownReceivedHearts + member.knownReceivedHearts);
          total.ordersCount++;
          memberTotals.set(member.userId, total);
        }
      }
      if (operations) {
        const source = bySource[row.source];
        source.orders++;
        source.agreedGiftTimes = dashboardNumber(source.agreedGiftTimes + (row.agreedGiftTimes ?? 0));
        source.deliveredGiftTimes = dashboardNumber(source.deliveredGiftTimes + (row.deliveredGiftTimes ?? 0));
        source.knownReceivedHearts = dashboardNumber(source.knownReceivedHearts + row.knownReceivedHearts);
        source.knownReceivedLines += row.knownReceivedLines;
        source.unknownReceivedLines += row.unknownReceivedLines;
        if (row.pendingDispatch) pendingOrders++;
        claimableGiftTimes += BigInt(row.claimableGiftTimes);
        if (row.actionLabel) actionOrders++;
        if (matchesDashboardMetric(projection, 'attention')) {
          attentionOrders++;
          if (attention.length < previewSize) attention.push(row);
        }
      }
      if (finance && net !== null) {
        readyOrders++;
        readyNetCents += BigInt(net);
        if (ready.length < previewSize) ready.push({ orderId: row.orderId, netReceivedCents: net });
      }
    }

    const sources = Object.values(bySource);
    const result: ClubDashboard & DashboardSnapshot = {};
    if (operations) result.operations = {
      pendingOrders, claimableGiftTimes: dashboardNumber(claimableGiftTimes), actionOrders, attentionOrders, sources,
      deliveredGiftTimes: dashboardNumber(sources.reduce((sum, source) => sum + source.deliveredGiftTimes, 0)),
      knownReceivedHearts: dashboardNumber(sources.reduce((sum, source) => sum + source.knownReceivedHearts, 0)),
      knownReceivedLines: sources.reduce((sum, source) => sum + source.knownReceivedLines, 0),
      unknownReceivedLines: sources.reduce((sum, source) => sum + source.unknownReceivedLines, 0),
      attention: await this.withNames(attention),
    };
    if (finance) result.finance = {
      readyOrders, readyNetCents: dashboardNumber(readyNetCents), ready,
      clubBalanceCents: (await this.financial.financeBalance(actor)).balanceCents,
    };

    if (view === 'snapshot') {
      if (operations) {
        const topMembers = [...memberTotals.values()].sort((a, b) => b.deliveredGiftTimes - a.deliveredGiftTimes ||
          b.ordersCount - a.ordersCount || a.userId.localeCompare(b.userId)).slice(0, 10);
        const names = await this.directory.memberNicknames(topMembers.map(row => row.userId));
        result.orderStats = { statusStats: [...statusCounts].map(([status, count]) => ({ status, count })), fulfillment,
          topMembers: topMembers.map(row => ({ ...row, nickname: names.get(row.userId) ?? null })) };
      }
      if (finance) result.receiptStats = await receiptSnapshot(this.orders);
    } else if (operations && finance) {
      result.analytics = await this.generateAnalytics(actor, operations, finance);
    }

    return result;
  }

  private async generateAnalytics(actor: SessionUser, operations: boolean, finance: boolean) {
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    // 获取近30天的订单趋势
    const trends = await this.getOrderTrends(thirtyDaysAgo, now);

    // 获取订单状态统计
    const statusStats = await this.getStatusStats();

    // 获取团员贡献排行
    const topMembers = operations ? await this.getTopMembers(10) : [];

    // 获取热力图数据
    const heatmap = await this.getHeatmapData(thirtyDaysAgo, now);

    // 计算履约率
    const fulfillmentRate = await this.calculateFulfillmentRate();

    // 计算总收入和平均订单价值
    const { totalRevenue, averageOrderValue } = finance ? await this.calculateRevenueStats() : { totalRevenue: 0, averageOrderValue: 0 };

    return {
      trends,
      statusStats,
      topMembers,
      heatmap,
      fulfillmentRate,
      totalRevenue,
      averageOrderValue,
    };
  }

  private async getOrderTrends(startDate: Date, endDate: Date) {
    const pipeline: PipelineStage[] = [
      {
        $match: {
          clubId: CLUB_ID,
          createdAt: { $gte: startDate, $lte: endDate },
        },
      },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          newOrders: { $sum: 1 },
          completedOrders: {
            $sum: { $cond: [{ $eq: ['$dispatchStatus', 'published'] }, 1, 0] },
          },
        },
      },
      { $sort: { _id: 1 } },
    ];

    const results = await this.orders.aggregate(pipeline).exec();
    return results.map(r => ({
      date: r._id,
      newOrders: r.newOrders,
      completedOrders: r.completedOrders,
      revenue: 0,
    }));
  }

  private async getStatusStats() {
    const pipeline = [
      { $match: { clubId: CLUB_ID } },
      {
        $group: {
          _id: '$dispatchStatus',
          count: { $sum: 1 },
        },
      },
    ];

    const results = await this.orders.aggregate(pipeline).exec();
    return results.map(r => ({
      status: r._id,
      count: r.count,
    }));
  }

  private async getTopMembers(limit: number) {
    const pipeline: PipelineStage[] = [
      { $match: { clubId: CLUB_ID } },
      { $unwind: '$shares' },
      {
        $group: {
          _id: '$shares.userId',
          deliveredGiftTimes: { $sum: { $ifNull: ['$shares.deliveredGiftTimes', 0] } },
          knownReceivedHearts: { $sum: 0 },
          ordersCount: { $sum: 1 },
        },
      },
      { $sort: { deliveredGiftTimes: -1 } },
      { $limit: limit },
    ];

    const results = await this.orders.aggregate(pipeline).exec();
    const userIds = results.map(r => r._id);
    const names = await this.directory.memberNicknames(userIds);

    return results.map(r => ({
      userId: r._id,
      nickname: names.get(r._id) ?? null,
      deliveredGiftTimes: r.deliveredGiftTimes,
      knownReceivedHearts: r.knownReceivedHearts,
      ordersCount: r.ordersCount,
    }));
  }

  private async getHeatmapData(startDate: Date, endDate: Date) {
    const pipeline: PipelineStage[] = [
      {
        $match: {
          clubId: CLUB_ID,
          createdAt: { $gte: startDate, $lte: endDate },
        },
      },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ];

    const results = await this.orders.aggregate(pipeline).exec();
    return results.map(r => ({
      date: r._id,
      count: r.count,
    }));
  }

  private async calculateFulfillmentRate() {
    const pipeline = [
      { $match: { clubId: CLUB_ID, 'giftDispatch.segments': { $exists: true } } },
      {
        $project: {
          agreed: { $sum: '$giftDispatch.segments.dailyGiftTimes' },
          delivered: { $ifNull: ['$reportedGiftTimes', 0] },
        },
      },
      {
        $group: {
          _id: null,
          totalAgreed: { $sum: '$agreed' },
          totalDelivered: { $sum: '$delivered' },
        },
      },
    ];

    const results = await this.orders.aggregate(pipeline).exec();
    if (results.length === 0 || results[0].totalAgreed === 0) return 0;
    return Math.round((results[0].totalDelivered / results[0].totalAgreed) * 100);
  }

  private async calculateRevenueStats() {
    const pipeline = [
      {
        $match: {
          clubId: CLUB_ID,
          'receipt.receivedCents': { $exists: true },
        },
      },
      {
        $group: {
          _id: null,
          totalRevenue: { $sum: { $ifNull: ['$receipt.receivedCents', 0] } },
          count: { $sum: 1 },
        },
      },
    ];

    const results = await this.orders.aggregate(pipeline).exec();
    if (results.length === 0) return { totalRevenue: 0, averageOrderValue: 0 };

    const totalRevenue = results[0].totalRevenue;
    const averageOrderValue = results[0].count > 0 ? Math.round(totalRevenue / results[0].count) : 0;

    return { totalRevenue, averageOrderValue };
  }

  async list(actor: SessionUser, query: DashboardOrderQuery): Promise<DashboardOrderList> {
    const { metric = 'all', q } = query;
    const { operations, finance } = await this.access(actor);
    const needSettlement = metric === 'ready_to_close';
    if (needSettlement ? !finance : !operations) throw new ForbiddenException('当前账号没有查阅该仪表盘明细的权限');

    return this.readMatchingOrderList(query, { ready: needSettlement, finance }, { metric, q });
  }

  async supervisionRows(orders: ClubOrder[], finance: boolean) {
    const rows = (await this.projectBatch(orders, { finance })).map(({ row }) => row);
    return this.withNames(rows);
  }

  private async readMatchingOrderList(
    query: OrderSupervisionQuery, options: DashboardReadOptions, { metric = 'all', q }: Pick<DashboardOrderQuery, 'metric' | 'q'>,
  ): Promise<DashboardOrderList> {
    const { scope: fieldScope, filters, matches, hasIdentityFilters } = orderSupervisionFilters(query);
    const scopes = [this.filterScope(metric), fieldScope].filter(scope => Object.keys(scope).length);
    const scope = scopes.length > 1 ? { $and: scopes } : scopes[0] ?? {};
    const stages = q ? [...filters, ...this.searchFilters(q)] : filters;
    const read = () => this.readOrderList(query, scope, options, stages, metric);
    if (!hasIdentityFilters) return read();

    const page = !query.after && metric === 'all' && !query.status ? numberedPage(query) : undefined;
    // Orders and nicknames can change between the query and the final row projection.
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await read();
      const expected = page ? Math.max(0, Math.min((result.total ?? 0) - page.offset, page.size)) : result.items.length;
      if (result.items.length === expected && result.items.every(matches)) return result;
    }
    throw new ConflictException('订单正在更新，请刷新后重试');
  }

  private async readOrderList(
    query: Pick<OrderSupervisionQuery, 'status' | 'after' | 'limit' | 'page' | 'pageSize'>,
    scope: QueryFilter<ClubOrder>, options: DashboardReadOptions, filters: PipelineStage[], metric: DashboardMetric = 'all',
  ): Promise<DashboardOrderList> {
    const { status, after } = query;
    const pagination = numberedPage(query);
    if (pagination && !after && metric === 'all' && !status) {
      const filter = { clubId: CLUB_ID, ...scope };
      const { offset, size } = pagination;
      const [orders, total] = await this.orderPage(filter, offset, size, filters);
      const rows = (await this.projectBatch(orders, options)).map(({ row }) => row);
      return { items: await this.withNames(rows), nextCursor: offset + size < total ? rows.at(-1)?.orderId ?? null : null,
        total, page: query.page ?? 1 };
    }

    const page = collectFilteredPage<DashboardOrderRow>(query, 25, row => row.orderId);
    for await (const projection of this.projectedOrders(scope, options, pagination ? undefined : after, filters)) {
      if ((status && projection.row.status !== status) || !matchesDashboardMetric(projection, metric)) continue;
      if (page.add(projection.row)) break;
    }
    const result = page.result();
    return { ...result, items: await this.withNames(result.items) };
  }

  async detail(actor: SessionUser, id: string): Promise<DashboardOrderDetail> {
    const { operations, finance } = await this.access(actor);
    if (!operations) throw new ForbiddenException('当前账号没有查阅仪表盘订单的权限');
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('订单标识格式无效');
    const order = await this.orders.findOne({ _id: new Types.ObjectId(id), clubId: CLUB_ID }).readConcern('majority').lean();
    if (!order) throw new NotFoundException('本单不存在');
    const currentRule = isDashboardGiftOrder(order) && !order.dispatchPricing ? await this.directory.readCommissionRule(CLUB_ID) : null;
    const [projection] = await this.projectBatch([order], { finance, detail: { currentRule } });
    const detail = projection?.detail;
    if (!detail) throw new NotFoundException('本单不存在');
    const names = await this.names([detail], [
      ...detail.members.map(member => member.userId),
      ...detail.dispatchSegments.flatMap(segment => segment.directed.map(target => target.userId)),
    ]);
    return {
      ...dashboardOrderNames(detail, names),
      members: detail.members.map(member => ({ ...member, nickname: names.get(member.userId) ?? null })),
      dispatchSegments: detail.dispatchSegments.map(segment => ({
        ...segment, directed: segment.directed.map(target => ({ ...target, nickname: names.get(target.userId) ?? null })),
      })),
    };
  }

  private names(rows: DashboardOrderRow[], additionalIds: string[] = []) {
    const ids = new Set(additionalIds);
    for (const { customerUserId, dispatcherUserId } of rows) {
      if (customerUserId) ids.add(customerUserId);
      if (dispatcherUserId) ids.add(dispatcherUserId);
    }
    return this.directory.memberNicknames([...ids]);
  }

  private async withNames(rows: DashboardOrderRow[]) {
    const names = await this.names(rows);
    return rows.map(row => dashboardOrderNames(row, names));
  }

  private async access(actor: SessionUser) {
    const { permissions } = await this.directory.getAdminClub(actor);
    return { operations: permissions.includes('CLUB_ORDERS_READ'), finance: permissions.includes('CLUB_FINANCE_READ') };
  }

  private filterScope(metric: DashboardMetric): QueryFilter<ClubOrder> {
    if (metric === 'ready_to_close') return readyScope;
    if (metric === 'pending_dispatch') return { dispatcherUserId: { $type: 'string' }, $or: [
      { dispatchStatus: { $in: ['draft', 'pending'] } },
      { dispatchStatus: 'published', 'dispatchPricing.priceUnit': 'gift_times' },
    ] };
    if (metric === 'claimable') return { dispatchStatus: 'published', 'giftDispatch.segments.0': { $exists: true } };
    return {};
  }

  private async *projectedOrders(scope: QueryFilter<ClubOrder>, options: DashboardReadOptions, after?: string, filters: PipelineStage[] = []) {
    let next = after ? new Types.ObjectId(after) : undefined;
    for (;;) {
      const filter = { clubId: CLUB_ID, ...(next ? { $and: [scope, { _id: { $lt: next } }] } : scope) };
      const orders = filters.length ? await this.filteredOrders(filter, filters) : await this.orders.find(filter)
        .sort({ _id: -1 }).limit(batchSize).readConcern('majority').lean();
      if (!orders.length) return;
      yield* await this.projectBatch(orders, options);
      if (orders.length < batchSize) return;
      next = orders[orders.length - 1]._id;
    }
  }

  private async orderPage(scope: QueryFilter<ClubOrder>, offset: number, size: number, filters: PipelineStage[]): Promise<[ClubOrder[], number]> {
    if (!filters.length) return Promise.all([
      this.orders.find(scope).sort({ _id: -1 }).skip(offset).limit(size).readConcern('majority').lean().exec(),
      this.orders.countDocuments(scope).readConcern('majority').exec(),
    ]);
    const [result] = await this.orders.aggregate<{ items: { _id: Types.ObjectId }[]; totals: { count: number }[] }>([
      { $match: scope }, { $sort: { _id: -1 } }, ...filters, { $project: { _id: 1 } },
      { $facet: {
        items: [{ $skip: offset }, { $limit: size }],
        totals: [{ $count: 'count' }],
      } },
    ]).readConcern('majority').exec();
    const orders = result.items.length ? await this.orders.find({ $and: [scope, { _id: { $in: result.items.map(order => order._id) } }] })
      .sort({ _id: -1 }).readConcern('majority').lean().exec() : [];
    return [orders, result.totals[0]?.count ?? 0];
  }

  private filteredOrders(scope: QueryFilter<ClubOrder>, filters: PipelineStage[]) {
    return this.orders.aggregate<ClubOrder>([
      { $match: scope }, { $sort: { _id: -1 } }, ...filters,
      { $limit: batchSize },
    ]).readConcern('majority').exec();
  }

  private searchFilters(query: string): PipelineStage[] {
    const keyword = substringPattern(query);
    return [
      { $set: { dashboardSearchUsers: ['$customerUserId', '$selectedCustomerUserId', '$dispatcherUserId'] } },
      { $lookup: { from: 'users', localField: 'dashboardSearchUsers', foreignField: '_id', as: 'dashboardSearchNames', pipeline: [{ $project: { _id: 0, nickname: 1 } }] } },
      { $match: { $or: [
        { $expr: { $regexMatch: { input: { $toString: '$_id' }, regex: keyword } } },
        { recipientGameAccount: keyword }, { customerLabel: keyword }, { newCustomerNickname: keyword },
        { dashboardSearchUsers: keyword }, { 'dashboardSearchNames.nickname': keyword },
      ] } },
      { $unset: ['dashboardSearchUsers', 'dashboardSearchNames'] },
    ];
  }

  private async projectBatch(initial: ClubOrder[], options: DashboardReadOptions): Promise<DashboardReadResult[]> {
    const scope = { clubId: CLUB_ID, _id: { $in: initial.map(order => order._id) } };
    let orders = initial;
    for (let attempt = 0; attempt < 5; attempt++) {
      // Finish only commands already admitted by the normal writers before reading their facts.
      for (const order of orders) {
        if (order.pendingFinancialAdjustment) await this.financial.flushOrderAdjustment(order);
        if (order.pendingDailyReport) await this.dailyReports.flushPendingReport(order);
      }
      if (orders.some(order => order.pendingFinancialAdjustment || order.pendingDailyReport)) {
        orders = await this.orders.find(scope).sort({ _id: -1 }).readConcern('majority').lean();
        continue;
      }

      const result = await this.readBatch(orders, options);
      const revisions = await this.orders.find(scope).select({
        fulfillmentRevision: 1, continuationRevision: 1, financialRevision: 1, settlementCorrectionRevision: 1,
        updatedAt: 1, closedAt: 1, pendingDailyReport: 1, pendingFinancialAdjustment: 1,
      }).sort({ _id: -1 }).readConcern('majority').lean();
      if (orders.length === revisions.length && orders.every((order, idx) => {
        const revision = revisions[idx];
        return order._id.equals(revision._id) && !revision.pendingDailyReport && !revision.pendingFinancialAdjustment &&
          order.fulfillmentRevision === revision.fulfillmentRevision && order.continuationRevision === revision.continuationRevision &&
          order.financialRevision === revision.financialRevision && order.settlementCorrectionRevision === revision.settlementCorrectionRevision &&
          order.closedAt?.getTime() === revision.closedAt?.getTime() && order.updatedAt?.getTime() === revision.updatedAt?.getTime();
      })) return result;
      orders = await this.orders.find(scope).sort({ _id: -1 }).readConcern('majority').lean();
    }
    throw new ConflictException('仪表盘正在同步最新订单，请刷新后重试');
  }

  private async readBatch(orders: ClubOrder[], { ready, finance, detail, orderStats }: DashboardReadOptions) {
    const inputs = orders.map(dashboardReadOrder);
    const giftOrders = inputs.map(({ order }) => order).filter(isDashboardGiftOrder);
    const candidates = ready ? inputs.filter(({ order, incompleteReceipt }) =>
      !incompleteReceipt && isDashboardGiftOrder(order) && isReadyCandidate(order)).map(input => input.order) : [];
    const reportsScope: QueryFilter<DailyReport>[] = [];
    const legacyIds = orders.filter(order => !isDashboardGiftOrder(order) && order.shares?.length).map(order => order._id);
    if (legacyIds.length) reportsScope.push({ orderId: { $in: legacyIds }, kind: 'daily', priceUnit: null });
    const candidateShares = candidates.flatMap(order => this.giftShareIds(order).map(id => new Types.ObjectId(id)));
    if (candidates.length) reportsScope.push({ orderId: { $in: candidates.map(order => order._id) }, $or: [
      { priceUnit: 'gift_times' }, { priceUnit: null, $or: [{ shareId: { $in: candidateShares } }, { 'lines.shareId': { $in: candidateShares } }] },
    ] });

    const [facts, reports, adjustments] = await Promise.all([
      giftFactsForOrders(this.reports.collection, giftOrders),
      reportsScope.length ? this.reports.find({ $or: reportsScope }).sort({ _id: 1 }).readConcern('majority').lean() : [],
      giftOrders.length ? this.adjustments.find({
        clubId: CLUB_ID, orderId: { $in: giftOrders.map(order => order._id) },
        ...(ready ? {} : { kind: 'customer_compensation', status: 'approved' }),
      }).sort({ _id: 1 }).readConcern('majority').lean() : [],
    ]);
    const factsByOrder = groupByOrder(facts.map(fact => ({ orderId: fact._id.orderId, fact })));
    const reportsByOrder = groupByOrder(reports);
    const adjustmentsByOrder = groupByOrder(adjustments);

    return inputs.map(({ order, incompleteReceipt }): DashboardReadResult => {
      const id = order._id.toHexString();
      const shareIds = new Set(this.giftShareIds(order));
      const orderFacts = (factsByOrder.get(id) ?? []).flatMap(({ fact }) => shareIds.has(fact._id.shareId.toHexString()) ? [fact] : []);
      const orderReports = reportsByOrder.get(id) ?? [];
      const orderAdjustments = adjustmentsByOrder.get(id) ?? [];
      const gift = isDashboardGiftOrder(order);
      const readyCandidate = ready && !incompleteReceipt && isReadyCandidate(order);
      const needsCash = !!(order.giftTermination || order.giftSuborderTerminations?.length) || order.giftPriceAdjustmentState === 'stopped' ||
        orderAdjustments.some(item => item.kind === 'customer_compensation' && item.status === 'approved');
      const giftReports = readyCandidate ? orderReports.filter(report => report.priceUnit === 'gift_times' ||
        shareIds.has(report.shareId.toHexString()) || report.lines?.some(line => line.shareId && shareIds.has(line.shareId.toHexString())),
      ) : [];
      const calculation = gift && !incompleteReceipt && (readyCandidate || needsCash || detail && finance && order.receipt) ? effectiveSettlementCash(order,
        calculateGiftSettlement(order, orderFacts, giftReports, orderAdjustments)) : null;
      const row = dashboardOrder(order, orderFacts, orderReports, calculation?.cash?.refundRemainingCents ?? null);
      if (finance) row.receivedAmountCents = incompleteReceipt ? incompleteReceipt.amountCents : dashboardReceivedAmount(order, gift);
      const orderDetail = detail ? dashboardOrderDetail(order, row, orderFacts, orderReports, !!finance, calculation, detail.currentRule) : undefined;
      if (orderDetail?.finance && incompleteReceipt) {
        orderDetail.finance.originalReceivedCents = incompleteReceipt.amountCents;
        orderDetail.finance.netReceivedCents = null;
        orderDetail.finance.hasSettlement = false;
      }
      return {
        row, ...(orderDetail && { detail: orderDetail }),
        ...(orderStats && { stats: { status: dispatchStatus(order.dispatchStatus), dispatchedGift: gift && !!order.giftDispatch?.segments,
          members: memberProgress(order, gift ? activeGiftSegments(order) : null, orderFacts, orderReports, false) } }),
        readyNetCents: readyCandidate && calculation?.status === 'ready_to_close' ? calculation.cash?.netReceivedCents ?? null : null,
      };
    });
  }

  private giftShareIds(order: ClubOrder) {
    return order.giftDispatch?.segments.flatMap(segment => segment.shares.map(share => share.id)) ?? [];
  }
}
