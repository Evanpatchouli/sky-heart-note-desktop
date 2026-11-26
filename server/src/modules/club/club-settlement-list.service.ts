import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { SettlementBusiness, SettlementOrderListItem, SettlementOrderListPage } from '@sky-club/common';
import { Model, Types, type PipelineStage } from 'mongoose';
import type { SessionUser } from '../../auth/app-access';
import { numberedPage } from '../../common/dto/numbered-page.dto';
import { ClubDirectoryService } from './club-directory.service';
import { ClubGiftSettlementService } from './club-gift-settlement.service';
import { ClubOrder } from './club-order.schema';
import { serviceOrderAccounting } from './club-service-order-accounting';
import { ClubServiceOrder } from './club-service-order.schema';
import { financeServiceOrders } from './club-service-order.service';
import type { ClubSettlementListQuery } from './club-settlement-list.dto';
import { ClubSettlementService, isGiftOrder, settlementOrders } from './club-settlement.service';

const batchSize = 50;
const dayMs = 24 * 60 * 60 * 1000;
type Candidate = Pick<ClubOrder, '_id'> & { businessType: SettlementBusiness };

function beijingDayStart(value: string) {
  const utc = new Date(value + 'T00:00:00.000Z');
  if (!Number.isFinite(+utc) || utc.toISOString().slice(0, 10) !== value)
    throw new BadRequestException('请输入有效的结单日期');
  return new Date(value + 'T00:00:00+08:00');
}

function idFilter(prefix: string) {
  if (prefix.length === 24) return new Types.ObjectId(prefix);
  return {
    $gte: new Types.ObjectId(prefix.padEnd(24, '0')),
    $lte: new Types.ObjectId(prefix.padEnd(24, 'f')),
  };
}

@Injectable()
export class ClubSettlementListService {
  constructor(
    @InjectModel(ClubOrder.name) private readonly hearts: Model<ClubOrder>,
    @InjectModel(ClubServiceOrder.name) private readonly services: Model<ClubServiceOrder>,
    private readonly directory: ClubDirectoryService,
    private readonly gifts: ClubGiftSettlementService,
    private readonly settlements: ClubSettlementService,
  ) {}

  async list(clubId: string, actor: SessionUser, query: ClubSettlementListQuery): Promise<SettlementOrderListPage> {
    await this.directory.requireAdminPermission(clubId, actor, 'CLUB_FINANCE_READ');
    const { orderId, businessType, closedFrom, closedThrough, status } = query;
    const { offset, size } = numberedPage(query) ?? { offset: 0, size: 10 };
    const start = closedFrom ? beijingDayStart(closedFrom) : undefined;
    const end = closedThrough ? new Date(+beijingDayStart(closedThrough) + dayMs) : undefined;
    if (start && end && start >= end) throw new BadRequestException('结单开始日期不能晚于结束日期');

    const hasCloseRange = !!(start || end);
    const closed = status === 'closed';
    const checkStatus = !!status && !closed;
    if (checkStatus && hasCloseRange) return { items: [], total: 0 };
    const closedAt = hasCloseRange || closed ? {
      $type: 'date' as const,
      ...(start ? { $gte: start } : {}),
      ...(end ? { $lt: end } : {}),
    } : checkStatus ? null : undefined;
    const includeHearts = (!businessType || businessType === 'heart_delivery') && status !== 'refund_pending' && status !== 'void';
    const includeServices = businessType !== 'heart_delivery' && status !== 'review_required' && status !== 'legacy_calculated';
    if (!includeHearts && !includeServices) return { items: [], total: 0 };

    const scope = { clubId, ...(orderId ? { _id: idFilter(orderId) } : {}) };
    const hearts: PipelineStage[] = [
      { $match: { ...scope, ...settlementOrders, ...(closedAt !== undefined ? { closedAt } : {}) } },
      { $project: { businessType: { $literal: 'heart_delivery' } } },
    ];
    const services: (PipelineStage.Match | PipelineStage.Project)[] = [
      { $match: {
        ...scope, ...financeServiceOrders,
        ...(businessType ? { businessType } : {}),
        ...(closedAt !== undefined ? { 'close.closedAt': closedAt } : {}),
        ...(status === 'refund_pending' || status === 'void' ? { status: 'stopped' } : {}),
        ...(status === 'ready_to_close' ? { status: { $in: ['stopped', 'completed'] } } : {}),
      } },
      { $project: { businessType: 1 } },
    ];
    const pipeline: PipelineStage[] = includeHearts ? hearts : [...services];
    if (includeHearts && includeServices) {
      pipeline.push({ $unionWith: { coll: this.services.collection.name, pipeline: services } });
    }
    pipeline.push({ $sort: { _id: -1, businessType: 1 } });
    const model = includeHearts ? this.hearts : this.services;
    if (checkStatus) {
      // Open statuses depend on live accounting. Count every match while retaining only the requested page.
      const cursor = model.aggregate<Candidate>(pipeline).readConcern('majority').allowDiskUse(true).cursor({ batchSize });
      let total = 0;
      const items: SettlementOrderListItem[] = [];
      let batch: Candidate[] = [];
      const accept = async (candidates: Candidate[]) => {
        for (const row of await this.rows(clubId, candidates)) {
          if (row.status !== status) continue;
          if (total >= offset && items.length < size) items.push(row);
          total++;
        }
      };
      try {
        for await (const candidate of cursor) {
          batch.push(candidate);
          if (batch.length < batchSize) continue;
          await accept(batch);
          batch = [];
        }
        if (batch.length) await accept(batch);
      } finally {
        await cursor.close();
      }
      return { items, total };
    }

    pipeline.push({ $facet: {
      page: [...(offset ? [{ $skip: offset }] : []), { $limit: size }],
      count: [{ $count: 'total' }],
    } });
    const [result] = await model.aggregate<{ page: Candidate[]; count: { total: number }[] }>(pipeline)
      .readConcern('majority').allowDiskUse(true);
    return { items: await this.rows(clubId, result.page), total: result.count[0]?.total ?? 0 };
  }

  private async rows(clubId: string, candidates: Candidate[]): Promise<SettlementOrderListItem[]> {
    const heartIds = candidates.filter(row => row.businessType === 'heart_delivery').map(row => row._id);
    const serviceIds = candidates.filter(row => row.businessType !== 'heart_delivery').map(row => row._id);
    const [hearts, services] = await Promise.all([
      heartIds.length ? this.hearts.find({ clubId, _id: { $in: heartIds } }).readConcern('majority').lean<ClubOrder[]>() : [],
      serviceIds.length ? this.services.find({ clubId, _id: { $in: serviceIds } }).select({
        businessType: 1, source: 1, publishedAt: 1, units: 1, status: 1, quote: 1, close: 1, dispatcherUserId: 1,
        executorUserId: 1, 'receipt.amountCents': 1, 'deliveries.acceptedAt': 1, 'refunds.amountCents': 1,
      }).readConcern('majority').lean<ClubServiceOrder[]>() : [],
    ]);
    const [gifts, legacy] = await Promise.all([
      this.gifts.listRows(clubId, hearts.filter(isGiftOrder)),
      this.settlements.legacyRows(clubId, hearts.filter(order => !isGiftOrder(order))),
    ]);
    const heartsById = new Map<string, ClubOrder>(hearts.map(order => [order._id.toHexString(), order] as const));
    const servicesById = new Map<string, ClubServiceOrder>(services.map(order => [order._id.toHexString(), order] as const));
    return candidates.flatMap(({ _id, businessType }): SettlementOrderListItem[] => {
      const orderId = _id.toHexString();
      if (businessType !== 'heart_delivery') {
        const order = servicesById.get(orderId);
        if (!order) return [];
        const accounting = serviceOrderAccounting(order);
        return [{
          orderId, businessType, source: order.source, publishedAt: order.publishedAt?.toISOString() ?? null,
          closedAt: accounting.closedAt ?? null, status: accounting.status,
          agreedQuantity: order.units, actualQuantity: accounting.acceptedUnits,
          unit: businessType === 'daily_run' ? 'days' : 'slots',
          receivedCents: accounting.receivedCents, netReceivedCents: accounting.netReceivedCents, clubNetCents: accounting.clubFeeCents,
        }];
      }
      const order = heartsById.get(orderId);
      const gift = gifts.get(orderId);
      const previous = legacy.get(orderId);
      const row = gift ?? previous;
      if (!order || !row) return [];
      const { amounts } = row;
      return [{
        orderId, businessType, source: row.source, publishedAt: row.publishedAt, closedAt: order.closedAt?.toISOString() ?? null,
        status: order.closedAt ? 'closed' : gift?.status ?? (previous?.finalCalculation ? 'legacy_calculated' : 'review_required'),
        agreedQuantity: gift?.agreedGiftTimes ?? previous?.fulfillmentHearts ?? previous?.requestedHearts ?? 0,
        unit: gift ? 'gift_times' : 'hearts',
        actualQuantity: amounts?.actualReceivedHearts ?? null, knownReceivedHearts: amounts?.knownReceivedHearts,
        receivedCents: amounts?.receivedCents ?? null, netReceivedCents: amounts?.netReceivedCents ?? null,
        clubNetCents: amounts?.clubNetCents ?? null,
      }];
    });
  }
}
