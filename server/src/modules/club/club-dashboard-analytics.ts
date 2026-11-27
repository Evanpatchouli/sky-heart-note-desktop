import { BadRequestException } from '@nestjs/common';
import type { DashboardAnalytics, DashboardPeriod, DashboardSnapshot, DashboardStatusStats, ServiceBusinessType } from '@sky-club/common';
import type { Model, PipelineStage } from 'mongoose';
import { dashboardNumber } from './club-dashboard';
import type { ClubDirectoryService } from './club-directory.service';
import type { ClubOrder } from './club-order.schema';
import type { ClubServiceOrder } from './club-service-order.schema';
import { CLUB_ID } from './club.schema';

const dayMs = 86_400_000;
const timeZone = 'Asia/Shanghai';
const initialReceipt = { $ifNull: ['$receipt.receivedAmountCents', '$receipt.receivedCents'] };
const dayKey = (date: string) => ({ $dateToString: { date, timezone: timeZone, format: '%Y-%m-%d' } });

export function dashboardWindow({ startDate, endDate }: DashboardPeriod) {
  // Validate the natural day before applying the Beijing UTC offset (Date normalizes invalid days).
  const midnight = (date: string) => {
    const value = new Date(date + 'T00:00:00.000Z');
    if (!Number.isFinite(value.getTime()) || value.toISOString().slice(0, 10) !== date)
      throw new BadRequestException('日期无效');
    return value.getTime();
  };
  const start = midnight(startDate);
  const end = midnight(endDate);
  const length = (end - start) / dayMs + 1;
  if (length < 1 || length > 90) throw new BadRequestException('请选择连续的 1 至 90 个自然日');
  return {
    dates: Array.from({ length }, (_, index) => new Date(start + index * dayMs).toISOString().slice(0, 10)),
    range: { $gte: new Date(start - 8 * 3_600_000), $lt: new Date(end + dayMs - 8 * 3_600_000) },
  };
}

type Window = ReturnType<typeof dashboardWindow>;
type Count = { _id: string; count: number };
type Funnel = NonNullable<DashboardAnalytics['orders']>['funnel'];

function topFive(field: string): PipelineStage.FacetPipelineStage[] {
  return [
    { $match: { [field]: { $type: 'string', $ne: '' } } },
    { $group: { _id: '$' + field, count: { $sum: 1 } } },
    { $sort: { count: -1, _id: 1 } }, { $limit: 5 },
  ];
}

export async function orderPeriodStats(
  orders: Model<ClubOrder>, services: Model<ClubServiceOrder>, directory: ClubDirectoryService, { dates, range }: Window,
): Promise<NonNullable<DashboardAnalytics['orders']>> {
  const filter = { clubId: CLUB_ID, createdAt: range };
  const assigned = { $and: [
    { $eq: [{ $type: '$dispatcherUserId' }, 'string'] }, { $ne: ['$dispatcherUserId', ''] },
  ] };
  const published = { $and: [assigned, { $eq: [{ $type: '$publishedAt' }, 'date'] }] };
  const claimed = { $and: [published, { $or: [
    { $gt: [{ $size: { $ifNull: ['$shares', []] } }, 0] },
    { $anyElementTrue: [{ $map: { input: { $ifNull: ['$giftDispatch.segments', []] }, as: 'segment',
      in: { $gt: [{ $size: { $ifNull: ['$$segment.shares', []] } }, 0] } } }] },
  ] }] };
  const [[cohort], serviceCounts] = await Promise.all([
    orders.aggregate<{
      days: { _id: string; newOrders: number; publishedOrders: number }[];
      hours: { _id: { weekday: number; hour: number }; count: number }[];
      dispatchers: Count[]; accounts: Count[]; funnel: Funnel[];
    }>([
      { $match: filter },
      { $facet: {
        days: [{ $group: { _id: dayKey('$createdAt'), newOrders: { $sum: 1 },
          publishedOrders: { $sum: { $cond: [{ $eq: ['$dispatchStatus', 'published'] }, 1, 0] } } } }],
        hours: [{ $group: { _id: {
          weekday: { $isoDayOfWeek: { date: '$createdAt', timezone: timeZone } },
          hour: { $hour: { date: '$createdAt', timezone: timeZone } },
        }, count: { $sum: 1 } } }, { $sort: { '_id.weekday': 1, '_id.hour': 1 } }],
        dispatchers: topFive('dispatcherUserId'), accounts: topFive('recipientGameAccount'),
        funnel: [{ $group: { _id: null, created: { $sum: 1 },
          assigned: { $sum: { $cond: [assigned, 1, 0] } }, published: { $sum: { $cond: [published, 1, 0] } },
          claimed: { $sum: { $cond: [claimed, 1, 0] } },
        } }, { $unset: '_id' }],
      } },
    ]).readConcern('majority').exec(),
    services.aggregate<{ _id: ServiceBusinessType; count: number }>([
      { $match: { ...filter, businessType: { $in: ['daily_run', 'companionship'] } } },
      { $group: { _id: '$businessType', count: { $sum: 1 } } },
    ]).readConcern('majority').exec(),
  ]);
  const names = await directory.memberNicknames(cohort.dispatchers.map(row => row._id));
  const funnel = cohort.funnel[0] ?? { created: 0, assigned: 0, published: 0, claimed: 0 };
  const byDate = new Map(cohort.days.map(row => [row._id, row]));
  return {
    days: dates.map(date => ({ date, newOrders: byDate.get(date)?.newOrders ?? 0,
      publishedOrders: byDate.get(date)?.publishedOrders ?? 0 })),
    hours: cohort.hours.map(({ _id, count }) => ({ ..._id, count })),
    dispatchers: cohort.dispatchers.map(({ _id, count }) => ({ userId: _id, nickname: names.get(_id) ?? null, count })),
    accounts: cohort.accounts.map(({ _id, count }) => ({ account: _id, count })),
    businesses: [
      { businessType: 'heart_delivery', count: funnel.created },
      ...(['daily_run', 'companionship'] as const).map(businessType => ({
        businessType, count: serviceCounts.find(row => row._id === businessType)?.count ?? 0,
      })),
    ],
    funnel,
  };
}

function receiptSums(orders: Model<ClubOrder>, range?: Window['range']) {
  return orders.aggregate<{ _id: string | null; receivedCents: number; receiptCount: number }>([
    { $match: { clubId: CLUB_ID, ...(range ? { 'receipt.receivedAt': range } : { receipt: { $exists: true } }) } },
    { $project: { amount: initialReceipt, date: range ? dayKey('$receipt.receivedAt') : { $literal: null } } },
    { $match: { amount: { $type: 'number', $gte: 0 } } },
    { $group: { _id: '$date', receivedCents: { $sum: '$amount' }, receiptCount: { $sum: 1 } } },
  ]).readConcern('majority').exec();
}

export async function receiptPeriodStats(orders: Model<ClubOrder>, { dates, range }: Window) {
  const totals = new Map((await receiptSums(orders, range)).map(row => [row._id, row]));
  return { days: dates.map(date => ({ date, receivedCents: dashboardNumber(totals.get(date)?.receivedCents ?? 0),
    receiptCount: totals.get(date)?.receiptCount ?? 0 })) };
}

export async function receiptSnapshot(orders: Model<ClubOrder>): Promise<NonNullable<DashboardSnapshot['receiptStats']>> {
  const [summary] = await receiptSums(orders);
  const totalRevenue = dashboardNumber(summary?.receivedCents ?? 0);
  return { totalRevenue, averageOrderValue: summary ? Math.round(totalRevenue / summary.receiptCount) : 0 };
}

export function dispatchStatus(status: ClubOrder['dispatchStatus']): DashboardStatusStats['status'] {
  return status === 'pending' ? 'pending_dispatch' : status;
}
