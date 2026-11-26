import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { DashboardOrderStatus, OrderSupervisionList, OrderSupervisionQuery, OrderSupervisionRow, ServiceOrderSupervisionRow, SettlementBusiness } from '@sky-club/common';
import { Model, Types, type PipelineStage, type QueryFilter } from 'mongoose';
import type { SessionUser } from '../../auth/app-access';
import { numberedPage } from '../../common/dto/numbered-page.dto';
import { ClubDashboardService } from './club-dashboard.service';
import { ClubDirectoryService } from './club-directory.service';
import { collectFilteredPage } from './club-list-pagination';
import { orderSupervisionFilters } from './club-order-supervision.filters';
import { ClubOrder } from './club-order.schema';
import { serviceOrderAccounting } from './club-service-order-accounting';
import { ClubServiceOrder } from './club-service-order.schema';
import { CLUB_ID } from './club.schema';

const batchSize = 40;
const defaultLimit = 25;
type Candidate = { _id: Types.ObjectId; businessType: SettlementBusiness };

function pageCursor(last: OrderSupervisionRow, nextId: string) {
  return last.orderId === nextId ? `${last.orderId}.${last.businessType}` : last.orderId;
}

function cursorFilter(after: string): PipelineStage.Match {
  const [orderId, businessType] = after.toLowerCase().split('.');
  const id = new Types.ObjectId(orderId);
  const lower = { _id: { $lt: id } };
  return { $match: businessType ? { $or: [lower, { _id: id, businessType: { $gt: businessType } }] } : lower };
}

function serviceStatusScope(status?: DashboardOrderStatus): QueryFilter<ClubServiceOrder> | null {
  switch (status) {
    case undefined: return {};
    case 'pending_assignment':
    case 'pending_dispatch':
    case 'published': return { status };
    case 'in_progress': return { status: 'claimed' };
    case 'fulfilled': return { status: 'completed', 'close.closedAt': null };
    case 'closed': return { 'close.closedAt': { $type: 'date' } };
    case 'refund_pending':
    case 'refunded':
    case 'stopped': return { status: 'stopped', 'close.closedAt': null };
    default: return null;
  }
}

function serviceStatus(order: ClubServiceOrder): DashboardOrderStatus {
  if (order.close?.closedAt) return 'closed';
  switch (order.status) {
    case 'claimed': return 'in_progress';
    case 'completed': return 'fulfilled';
    case 'stopped': {
      const { status, refundedCents } = serviceOrderAccounting(order);
      if (status === 'refund_pending') return status;
      return refundedCents ? 'refunded' : 'stopped';
    }
    default: return order.status;
  }
}

@Injectable()
export class ClubOrderSupervisionService {
  constructor(
    @InjectModel(ClubOrder.name) private readonly hearts: Model<ClubOrder>,
    @InjectModel(ClubServiceOrder.name) private readonly services: Model<ClubServiceOrder>,
    private readonly directory: ClubDirectoryService,
    private readonly dashboard: ClubDashboardService,
  ) {}

  async list(actor: SessionUser, query: OrderSupervisionQuery): Promise<OrderSupervisionList> {
    const { permissions } = await this.directory.getAdminClub(actor);
    if (!permissions.includes('CLUB_ORDERS_READ')) throw new ForbiddenException('当前账号没有查阅监管订单的权限');
    const finance = permissions.includes('CLUB_FINANCE_READ');
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await this.read(query, finance);
      if (result) return result;
    }
    throw new ConflictException('订单正在更新，请刷新后重试');
  }

  private async read(query: OrderSupervisionQuery, finance: boolean): Promise<OrderSupervisionList | undefined> {
    const { businessType, status, after } = query;
    const pagination = numberedPage(query);
    const page = collectFilteredPage<OrderSupervisionRow>(query, defaultLimit, row => row.orderId, {
      next: (last, next) => pageCursor(last, next.orderId),
      isAfter: ({ orderId, businessType }, anchor) => {
        const [anchorId, anchorBusiness] = anchor.split('.');
        return orderId < anchorId || orderId === anchorId && !!anchorBusiness && businessType > anchorBusiness;
      },
    });
    const identityQuery = { ...query, status: undefined };
    const heartOrders = orderSupervisionFilters(identityQuery);
    const serviceOrders = orderSupervisionFilters(identityQuery, true);
    const statusScope = serviceStatusScope(status);
    const includeHearts = !businessType || businessType === 'heart_delivery';
    const includeServices = businessType !== 'heart_delivery' && statusScope !== null;
    if (!includeHearts && !includeServices) return page.result();

    const club = { clubId: CLUB_ID };
    const anchor = after && !pagination ? [cursorFilter(after)] : [];
    const heartScope: QueryFilter<ClubOrder> = { ...club, ...heartOrders.scope };
    const serviceScope: QueryFilter<ClubServiceOrder> = { ...club, ...serviceOrders.scope, ...statusScope,
      ...(businessType && businessType !== 'heart_delivery' ? { businessType } : {}) };
    const hearts: PipelineStage[] = [
      { $match: heartScope }, ...heartOrders.filters,
      { $project: { businessType: { $literal: 'heart_delivery' } } }, ...anchor,
    ];
    const services: (PipelineStage.Project | (typeof serviceOrders.filters)[number])[] = [
      { $match: serviceScope }, ...anchor, ...serviceOrders.filters, { $project: { businessType: 1 } },
    ];
    const pipeline = includeHearts ? hearts : [...services];
    if (includeHearts && includeServices) pipeline.push({ $unionWith: { coll: this.services.collection.name, pipeline: services } });
    pipeline.push({ $sort: { _id: -1, businessType: 1 } });
    if (!pagination && !status) pipeline.push({ $limit: (query.limit ?? defaultLimit) + 1 });
    const model = includeHearts ? this.hearts : this.services;
    const readRows = async (candidates: Candidate[]) => {
      const rows = await this.rows(candidates, finance);
      return rows.length === candidates.length && rows.every(row =>
        (row.businessType === 'heart_delivery' ? heartOrders : serviceOrders).matches(row)) ? rows : undefined;
    };

    if (pagination && !status && !after) {
      const { offset, size } = pagination;
      const [result] = await model.aggregate<{ items: Candidate[]; count: { total: number }[] }>([...pipeline, {
        $facet: { items: [{ $skip: offset }, { $limit: size + 1 }], count: [{ $count: 'total' }] },
      }]).readConcern('majority').allowDiskUse(true);
      const next = result.items.length > size ? result.items.pop() : undefined;
      const items = await readRows(result.items);
      if (!items) return;
      const total = result.count[0]?.total ?? 0;
      const last = items.at(-1);
      return { items, total, page: query.page ?? 1, nextCursor: last && next ? pageCursor(last, next._id.toHexString()) : null };
    }

    // Operational states can depend on fulfillment and refund facts. Project just enough rows for cursor pages.
    const cursor = model.aggregate<Candidate>(pipeline).readConcern('majority').allowDiskUse(true).cursor({ batchSize });
    let batch: Candidate[] = [];
    const addBatch = async () => {
      const rows = await readRows(batch);
      if (!rows) return 'retry';
      for (const row of rows) if ((!status || row.status === status) && page.add(row)) return 'done';
    };
    try {
      for await (const candidate of cursor) {
        batch.push(candidate);
        if (batch.length < batchSize) continue;
        const state = await addBatch();
        if (state) return state === 'done' ? page.result() : undefined;
        batch = [];
      }
      if (batch.length && await addBatch() === 'retry') return;
      return page.result();
    } finally {
      await cursor.close();
    }
  }

  private async rows(candidates: Candidate[], finance: boolean): Promise<OrderSupervisionRow[]> {
    const heartIds = candidates.filter(row => row.businessType === 'heart_delivery').map(row => row._id);
    const serviceIds = candidates.filter(row => row.businessType !== 'heart_delivery').map(row => row._id);
    const [heartRows, serviceRows] = await Promise.all([this.heartRows(heartIds, finance), this.serviceRows(serviceIds, finance)]);
    const heartById = new Map(heartRows.map(row => [row.orderId, row] as const));
    const serviceById = new Map(serviceRows.map(row => [row.orderId, row] as const));
    return candidates.flatMap(({ _id, businessType }) => {
      const orderId = _id.toHexString();
      const row = (businessType === 'heart_delivery' ? heartById : serviceById).get(orderId);
      return row?.businessType === businessType ? [row] : [];
    });
  }

  private async heartRows(ids: Types.ObjectId[], finance: boolean) {
    if (!ids.length) return [];
    const orders = await this.hearts.find({ clubId: CLUB_ID, _id: { $in: ids } }).sort({ _id: -1 }).readConcern('majority').lean();
    return (await this.dashboard.supervisionRows(orders, finance)).map(row => ({ ...row, businessType: 'heart_delivery' as const }));
  }

  private async serviceRows(ids: Types.ObjectId[], finance: boolean): Promise<ServiceOrderSupervisionRow[]> {
    if (!ids.length) return [];
    const orders = await this.services.find({ clubId: CLUB_ID, _id: { $in: ids } }).select({
      businessType: 1, source: 1, customerUserId: 1, dispatcherUserId: 1, recipientGameAccount: 1,
      executorUserId: 1, units: 1, startDate: 1, scheduledStartAt: 1, status: 1, quote: 1, 'receipt.amountCents': 1,
      'deliveries.acceptedAt': 1, 'refunds.amountCents': 1, 'close.closedAt': 1, 'close.acceptedUnits': 1,
    }).readConcern('majority').lean();
    const userIds = new Set(orders.flatMap(({ customerUserId, dispatcherUserId }) =>
      dispatcherUserId ? [customerUserId, dispatcherUserId] : [customerUserId]));
    const names = await this.directory.memberNicknames([...userIds]);
    return orders.map(order => {
      const { businessType, source, recipientGameAccount, units, startDate, scheduledStartAt, customerUserId, dispatcherUserId, close, deliveries } = order;
      return {
        orderId: order._id.toHexString(), businessType, source, recipientGameAccount, units, customerUserId, startDate,
        ...(scheduledStartAt ? { scheduledStartAt: scheduledStartAt.toISOString() } : {}),
        customerName: names.get(customerUserId) ?? null,
        dispatcherUserId: dispatcherUserId ?? null, dispatcherNickname: dispatcherUserId ? names.get(dispatcherUserId) ?? null : null,
        acceptedUnits: close?.acceptedUnits ?? deliveries.filter(delivery => delivery.acceptedAt).length,
        status: serviceStatus(order), ...(finance ? { receivedAmountCents: order.receipt?.amountCents ?? null } : {}),
      };
    });
  }
}
