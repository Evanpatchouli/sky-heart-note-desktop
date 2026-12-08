import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { giftSegmentTimes } from '@sky-club/common';
import type {
  GiftAllocationTotals, GiftClaimFilter, GiftClaimNoticeTarget, GiftClaimOrder, GiftClaimResult,
  GiftDispatchPreparation, GiftPriceSegment, GiftSegmentDispatchInput,
} from '@sky-club/common';
import { isObjectIdOrHexString, Model, QueryFilter, Types } from 'mongoose';
import { ClubDirectoryService } from './club-directory.service';
import { ClubDailyReportStore } from './club-daily-report.store';
import { numberedPage } from '../../common/dto/numbered-page.dto';
import { collectFilteredPage } from './club-list-pagination';
import type { ClubCursorPageQuery } from './club-order.dto';
import { eligiblePromotionalFacts, giftDayFacts } from './club-gift-delivery';
import {
  activeGiftSegments, awardGiftShare, buildGiftSegments, directedGiftDays, emptyGiftDispatch, giftClaimFields, giftDispatchFingerprint, giftOfferView,
  giftMemberAllocations, giftSegmentView, giftShareView, planGiftApplicants, publicGiftDays, resolveGiftDispatchSegments, transferGiftDays,
  type GiftDispatchState, type StoredGiftClaim,
} from './club-gift-allocation';
import type { ClaimGiftDispatchDto, ConfigureGiftDispatchDto, ReassignGiftDispatchDto } from './club-gift-dispatch.dto';
import { giftSubordersFor, resolveSuborderIndex, suborderIdAt } from './club-gift-suborders';
import { allGiftSubordersStopped, giftSuborderStoppedAt } from './club-gift-termination';
import { ClubOrder } from './club-order.schema';

import {
  acceptsGiftExecution, giftExecutionAccounts, giftHistoryScopes,
  publishedGiftOrder, saveGiftDispatch, writableGiftDispatch as claimable,
} from './club-gift-execution.service';
const concurrentChange = () => new ConflictException('订单分工或履约正在更新，请重新加载后重试');
const retryClaim = () => new ServiceUnavailableException('订单分工或履约正在更新，请重试本次领取');

function usesCandidateSelection(order: ClubOrder) {
  return order.giftCandidateSelection === true || order.giftDispatch?.manualSelection === true;
}

export type SelectionCommand =
  | { action: 'apply'; dailyGiftTimes: number; requestId: string; actualReceivedHearts?: number }
  | { action: 'select'; userId: string; selected: boolean; revision: number }
  | { action: 'auto'; revision: number }
  | { action: 'confirm'; revision: number; requestId: string };

function eligibleOrder(order: ClubOrder) {
  if (order.dispatchPricing?.priceUnit !== 'gift_times' || order.receipt?.quote.priceUnit !== 'gift_times' ||
      order.receipt.receivedAmountCents !== order.receipt.quote.totalAmountCents)
    throw new ConflictException('仅已核款并正式派发的按次订单可以分工');
  return activeGiftSegments(order);
}

function matchReplay(saved: { fingerprint: string }, fingerprint: string) {
  if (saved.fingerprint !== fingerprint) throw new ConflictException('相同提交标识已用于不同的操作内容');
}

function publicRequestBySegment(claims: StoredGiftClaim[], userId: string) {
  const requested = new Map<number, number>();
  for (const claim of claims) {
    if (claim.userId !== userId) continue;
    const [segmentIndex, kind, , dailyGiftTimes] = giftClaimFields(claim);
    if (kind === 'public' && dailyGiftTimes !== null) {
      requested.set(segmentIndex, Math.max(requested.get(segmentIndex) ?? 0, dailyGiftTimes));
    }
  }
  return requested;
}

function claimReceipt(order: ClubOrder, state: GiftDispatchState, saved: StoredGiftClaim): GiftClaimResult {
  const [segmentIndex, , offerId, dailyGiftTimes] = giftClaimFields(saved);
  const suborderId = suborderIdAt(order, segmentIndex);
  const { requestedDailyGiftTimes, schedule } = saved.result;
  if (requestedDailyGiftTimes !== undefined && schedule !== undefined)
    return { ...saved.result, suborderId, requestedDailyGiftTimes, schedule };
  const segment = state.segments.find(segment => segment.segmentIndex === segmentIndex);
  const offer = segment?.offers.find(offer => offer.id === offerId);
  const share = segment?.shares.find(share => share.id === saved.result.shareId);
  const historical = share && giftShareView(share, segment?.offers);
  return {
    ...saved.result, suborderId,
    requestedDailyGiftTimes: dailyGiftTimes ?? offer?.dailyGiftTimes ?? saved.result.dailyGiftTimes,
    schedule: historical?.originalSchedule ?? historical?.schedule ?? [],
  };
}

function claimBlockReason(order: ClubOrder & { dispatchWithdrawnAt?: Date; termination?: unknown; giftTermination?: unknown }) {
  if (order.dispatchWithdrawnAt || order.dispatchStatus !== 'published') return '这笔派单已撤回';
  if (order.giftTermination || order.termination || order.giftPriceAdjustmentState === 'stopped') return '这笔派单已停送';
  if (allGiftSubordersStopped(order)) return '这笔派单已停送';
  if (order.closedAt) return '这笔派单已结单';
  if (!acceptsGiftExecution(order)) return '这笔派单当前暂停接单';
}

function suborderClaimState(order: ClubOrder, suborderId: string, blockReason = claimBlockReason(order)) {
  const claimBlockReason = blockReason ?? (giftSuborderStoppedAt(order, suborderId) ? '该送心子订单已停送' : undefined);
  return { acceptingClaims: !claimBlockReason, claimBlockReason };
}

function requireActiveSuborder(order: ClubOrder, suborderId: string) {
  if (giftSuborderStoppedAt(order, suborderId)) throw new ConflictException('该送心子订单已停送');
}

function requireSuborderWindows(
  order: ClubOrder, segments: ReturnType<typeof resolveGiftDispatchSegments>,
) {
  const suborders = giftSubordersFor(order);
  for (const segment of segments) {
    const continuation = order.continuationQuotes?.find(item => item.receipt && item.segmentIndex === segment.segmentIndex)?.window;
    const suborder = suborders.find(item => item.id === segment.suborderId);
    if (continuation && (continuation.startDate !== segment.startDate || continuation.endDate !== segment.endDate))
      throw new BadRequestException('续段分工窗口须和已确认报价一致');
    if ((suborder?.startDate && segment.startDate < suborder.startDate) ||
        (suborder?.endDate && segment.endDate > suborder.endDate))
      throw new BadRequestException('分工窗口须在送心子订单约定日期内');
  }
}

function visibleGiftSegments(order: ClubOrder, userId: string) {
  const mayAccept = order.dispatchStatus === 'published' && acceptsGiftExecution(order);
  const closedSegments = new Set(order.giftSuborderTerminations?.map(stop => stop.segmentIndex));
  for (const child of order.giftSuborders ?? []) {
    if (!child.paidGiftTimes && !child.promotionalGiftTimes) closedSegments.add(child.segmentIndex);
  }
  return (order.giftDispatch?.segments ?? []).filter(segment =>
    order.dispatcherUserId === userId || segment.applicants?.some(applicant => applicant.userId === userId) ||
    segment.shares?.some(share => share.userId === userId) ||
    mayAccept && !closedSegments.has(segment.segmentIndex) &&
      (segment.openToClaim || segment.offers?.some(offer => offer.userId === userId)),
  );
}

// Watching a batch only needs membership and stop state. Offer and share schedules can be large.
const giftRoomProjection = {
  dispatchStatus: 1, dispatcherUserId: 1, dispatchWithdrawnAt: 1, closedAt: 1,
  termination: 1, giftTermination: 1, 'priceAdjustment.state': 1, giftPriceAdjustmentState: 1,
  'giftSuborderTerminations.segmentIndex': 1,
  'giftSuborders.segmentIndex': 1, 'giftSuborders.paidGiftTimes': 1, 'giftSuborders.promotionalGiftTimes': 1,
  'giftDispatch.segments.segmentIndex': 1, 'giftDispatch.segments.openToClaim': 1,
  'giftDispatch.segments.applicants.userId': 1, 'giftDispatch.segments.shares.userId': 1,
  'giftDispatch.segments.offers.userId': 1,
} as const;

function readOrder(order: ClubOrder, userId: string, authorizedSegments = visibleGiftSegments(order, userId)): GiftClaimOrder {
  const blockReason = claimBlockReason(order);
  const acceptingClaims = !blockReason;
  const accountsByShare = new Map<string, ReturnType<typeof giftExecutionAccounts>>();
  const accounts = giftExecutionAccounts(order, userId);
  for (const account of accounts) {
    for (const shareId of account.shareIds) {
      const linked = accountsByShare.get(shareId) ?? [];
      linked.push(account);
      accountsByShare.set(shareId, linked);
    }
  }
  const isDispatcher = order.dispatcherUserId === userId;
  const quotes = activeGiftSegments(order);
  const requested = publicRequestBySegment(order.giftDispatch?.claims ?? [], userId);
  const segments = authorizedSegments.map(segment => {
    const quote = quotes[segment.segmentIndex];
    const suborderId = suborderIdAt(order, segment.segmentIndex);
    const claimState = suborderClaimState(order, suborderId, blockReason);
    const view = giftSegmentView(segment, quote, userId, claimState.acceptingClaims && !segment.selectionRequestId, suborderId);
    // Candidate coverage is measured against the advertised daily target. The remaining
    // allocatable inventory still accounts for earlier assignments and directed offers.
    const unreportedDailyGiftTimes = view.publicRemainingGiftTimes === 0 ? 0
      : usesCandidateSelection(order) ? (segment.applicants ?? []).reduce(
        (gap, applicant) => Math.max(0, gap - applicant.dailyGiftTimes), quote.dailyGiftTimes,
      ) : view.publicDailyGiftTimes;
    return {
      ...view, ...claimState,
      quotePeriod: quote.period,
      agreedDailyGiftTimes: quote.dailyGiftTimes,
      unreportedDailyGiftTimes,
      agreedGiftTimes: giftSegmentTimes(quote),
      wageCents: quote.unitPriceCents - order.dispatchPricing!.dispatchFeeCents - order.dispatchPricing!.clubFeeCents,
      confirmed: !!segment.selectionRequestId,
      shares: view.shares.map(share => ({
        ...share, executionGameAccounts: (accountsByShare.get(share.id) ?? []).map(account => ({ ...account, suborderId })),
      })),
      myPublicRequestedDailyGiftTimes: requested.get(segment.segmentIndex) ?? 0,
    };
  });
  const hasOwnShare = segments.some(segment => segment.shares.length);
  const { estimatedReceivedHearts } = order.heartDelivery;
  const requestedGiftTimes = quotes.reduce((sum, quote) => sum + quote.paidGiftTimes, 0);
  const promotionalGiftTimes = quotes.reduce((sum, quote) => sum + (quote.promotionalGiftTimes ?? 0), 0);
  return {
    id: order._id.toHexString(), source: order.source, dispatcherUserId: order.dispatcherUserId!,
    title: order.title,
    requestedGiftTimes, ...(promotionalGiftTimes ? { promotionalGiftTimes } : {}),
    ...(estimatedReceivedHearts === undefined ? {} : { estimatedReceivedHearts }),
    ...(hasOwnShare || order.dispatcherUserId === userId
      ? { recipientGameAccount: order.recipientGameAccount } : {}),
    segments, acceptingClaims, claimBlockReason: blockReason, isDispatcher, manualSelection: usesCandidateSelection(order),
    specialRequirements: order.giftDispatch?.specialRequirements,
  };
}

export function locateGiftClaimOrder(order: ClubOrder, userId: string): GiftClaimNoticeTarget {
  const { clubId } = order;
  const reason = claimBlockReason(order);
  if (reason) return { status: 'stopped', clubId, reason };
  if (!order.giftDispatch?.segments.length) return { status: 'awaiting_times_allocation', clubId };
  const view = readOrder(order, userId);
  return view.segments.length
    ? { status: 'gift_located', clubId, orderId: view.id, order: view }
    : { status: 'directed_elsewhere', clubId };
}

function totalAllocation(
  total: GiftAllocationTotals, segment: GiftAllocationTotals,
): GiftAllocationTotals {
  return {
    paidGiftTimes: total.paidGiftTimes + segment.paidGiftTimes,
    ...((total.promotionalGiftTimes || segment.promotionalGiftTimes)
      ? { promotionalGiftTimes: (total.promotionalGiftTimes ?? 0) + (segment.promotionalGiftTimes ?? 0) } : {}),
    claimedGiftTimes: total.claimedGiftTimes + segment.claimedGiftTimes,
    directedPendingGiftTimes: total.directedPendingGiftTimes + segment.directedPendingGiftTimes,
    publicRemainingGiftTimes: total.publicRemainingGiftTimes + segment.publicRemainingGiftTimes,
    unconfiguredGiftTimes: total.unconfiguredGiftTimes + segment.unconfiguredGiftTimes,
    unallocatedGiftTimes: total.unallocatedGiftTimes + segment.unallocatedGiftTimes,
  };
}

@Injectable()
export class ClubGiftDispatchService {
  constructor(
    @InjectModel(ClubOrder.name) private readonly orders: Model<ClubOrder>,
    private readonly directory: ClubDirectoryService,
    private readonly dailyReports: ClubDailyReportStore,
  ) {}

  async prepareInitial(clubId: string, input: GiftSegmentDispatchInput[], quotes: GiftPriceSegment[], order: ClubOrder) {
    const resolved = resolveGiftDispatchSegments(order, input);
    for (const segment of resolved) requireActiveSuborder(order, segment.suborderId);
    requireSuborderWindows(order, resolved);
    const segments = buildGiftSegments(resolved, quotes);
    await this.requireCandidates(clubId, input);
    return { ...emptyGiftDispatch(), segments };
  }

  async candidates(clubId: string, userId: string) {
    await this.directory.requireMember(clubId, userId);
    const ids = await this.directory.eligibleGiftMembers(clubId);
    const names = await this.directory.memberNicknames(ids);
    return ids.map(userId => ({ userId, nickname: names.get(userId) ?? null }));
  }

  async preparation(clubId: string, userId: string, orderId: string): Promise<GiftDispatchPreparation> {
    await this.directory.requireMember(clubId, userId);
    const order = await this.getOrder(orderId, { ...publishedGiftOrder, clubId, dispatcherUserId: userId });
    const quotes = eligibleOrder(order);
    const acceptingClaims = !claimBlockReason(order);
    const suborders = giftSubordersFor(order);
    await this.dailyReports.flushPendingReport(order);
    const [candidates, facts] = await Promise.all([
      this.candidates(clubId, userId),
      giftDayFacts(this.orders.db.collection('club_daily_reports'), order),
    ]);
    const sentByShare = new Map<string, bigint>();
    for (const row of eligiblePromotionalFacts(order, facts)) {
      const id = row._id.shareId.toHexString();
      sentByShare.set(id, (sentByShare.get(id) ?? 0n) + (row.eligibleGiftTimes ?? BigInt(row.giftTimes.toString())));
    }
    const segments = (order.giftDispatch?.segments ?? []).map(segment => {
      const suborderId = suborderIdAt(order, segment.segmentIndex);
      const claimState = suborderClaimState(order, suborderId);
      const view = giftSegmentView(segment, quotes[segment.segmentIndex], undefined, claimState.acceptingClaims && !segment.selectionRequestId, suborderId);
      return {
        ...view, ...claimState,
        memberAllocations: giftMemberAllocations(segment.shares),
        shares: view.shares.map(share => {
          const sent = sentByShare.get(share.id) ?? 0n;
          return { ...share, deliveredGiftTimes: sent > BigInt(share.netGiftTimes) ? share.netGiftTimes : Number(sent) };
        }),
      };
    });
    const segmentsByIndex = new Map(segments.map(segment => [segment.segmentIndex, segment]));
    const segmentTotals = quotes.map((quote, segmentIndex) => {
      const suborderId = suborderIdAt(order, segmentIndex);
      const { paidGiftTimes, promotionalGiftTimes } = quote;
      const capacity = giftSegmentTimes(quote);
      const segment = segmentsByIndex.get(segmentIndex);
      const suborder = suborders.find(item => item.id === suborderId);
      const window = order.continuationQuotes?.find(quote => quote.receipt && quote.segmentIndex === segmentIndex)?.window
        ?? (suborder?.startDate && suborder.endDate ? { startDate: suborder.startDate, endDate: suborder.endDate } : undefined);
      const claimedGiftTimes = segment?.shares.reduce((sum, share) => sum + share.netGiftTimes, 0) ?? 0;
      const directedPendingGiftTimes = segment?.offers.reduce((sum, offer) => sum + (offer.accepted ? 0 : offer.giftTimes), 0) ?? 0;
      const publicRemainingGiftTimes = segment?.publicRemainingGiftTimes ?? 0;
      return {
        segmentIndex, suborderId, ...suborderClaimState(order, suborderId), configured: !!segment,
        paidGiftTimes, claimedGiftTimes, directedPendingGiftTimes, publicRemainingGiftTimes,
        ...(promotionalGiftTimes ? { promotionalGiftTimes } : {}),
        ...(window ? { window } : {}),
        unconfiguredGiftTimes: segment ? 0 : capacity,
        unallocatedGiftTimes: segment ? capacity - claimedGiftTimes - directedPendingGiftTimes - publicRemainingGiftTimes : 0,
      };
    });
    const totals = segmentTotals.reduce(totalAllocation, {
      paidGiftTimes: 0, claimedGiftTimes: 0, directedPendingGiftTimes: 0, publicRemainingGiftTimes: 0,
      unconfiguredGiftTimes: 0, unallocatedGiftTimes: 0,
    });
    return { quotes, segments, candidates, acceptingClaims, totals, segmentTotals, suborders };
  }

  async configure(clubId: string, userId: string, orderId: string, input: ConfigureGiftDispatchDto) {
    await this.directory.requireMember(clubId, userId);
    const scope = { ...claimable, clubId, dispatcherUserId: userId };
    for (let attempt = 0; attempt < 5; attempt++) {
      const order = await this.getOrder(orderId, scope);
      const quotes = eligibleOrder(order);
      const resolved = resolveGiftDispatchSegments(order, input.segments);
      const fingerprint = giftDispatchFingerprint(resolved);
      const state = order.giftDispatch ?? emptyGiftDispatch();
      const saved = state.configurations.find(item => item.requestId === input.requestId);
      if (saved) {
        matchReplay(saved, fingerprint);
        return this.preparation(clubId, userId, orderId);
      }
      if (resolved.some(next => state.segments.some(segment => next.segmentIndex === segment.segmentIndex)))
        throw new ConflictException('该报价段已完成派发，请在现有份额上改派');
      for (const segment of resolved) requireActiveSuborder(order, segment.suborderId);
      requireSuborderWindows(order, resolved);
      const segments = buildGiftSegments(resolved, quotes);
      await this.requireCandidates(clubId, input.segments);
      state.segments.push(...segments);
      state.configurations.push({ requestId: input.requestId, fingerprint, suborderIds: resolved.map(segment => segment.suborderId) });
      if (await saveGiftDispatch(this.orders, order, scope, state, segments)) return this.preparation(clubId, userId, orderId);
    }
    throw concurrentChange();
  }

  async list(clubId: string, userId: string, options: ClubCursorPageQuery & { filter?: GiftClaimFilter }) {
    await this.directory.requireMember(clubId, userId);
    const { filter = 'all', after } = options;
    const scope = filter === 'all' ? this.readScope(clubId, userId) : { ...claimable, clubId,
      ...(filter === 'public'
        ? { 'giftDispatch.segments.openToClaim': true }
        : { 'giftDispatch.segments.offers': { $elemMatch: { userId, accepted: false } } }),
    };
    // Capacity and stop state apply to each suborder independently.
    const page = collectFilteredPage<GiftClaimOrder>(options, 25, order => order.id);
    const cursor = this.orders.find({
      ...scope, ...(after && !numberedPage(options) ? { _id: { $lt: new Types.ObjectId(after) } } : {}),
    }).sort({ _id: -1 }).lean().cursor();
    try {
      for await (const order of cursor) {
        const view = readOrder(order, userId);
        const matches = filter === 'all' ? view.segments.length > 0
          : view.segments.some(segment => segment.acceptingClaims && (filter === 'public'
            ? segment.publicRemainingGiftTimes > 0
            : segment.offers.some(offer => !offer.accepted)));
        if (matches && page.add(view)) break;
      }
    } finally {
      await cursor.close();
    }
    return page.result();
  }

  async detail(clubId: string, userId: string, orderId: string) {
    const { order, segments } = await this.roomOrder(clubId, userId, orderId);
    const names = await this.directory.memberNicknames([order.dispatcherUserId, order.customerUserId].filter((id): id is string => !!id));
    return { ...readOrder(order, userId, segments), dispatcherNickname: names.get(order.dispatcherUserId!) ?? null,
      customerNickname: names.get(order.customerUserId!) ?? order.newCustomerNickname ?? order.customerLabel ?? null };
  }

  async roomOrder(clubId: string, userId: string, id: string) {
    await this.directory.requireMember(clubId, userId);
    const order = await this.getOrder(id, this.readScope(clubId, userId));
    const segments = visibleGiftSegments(order, userId);
    if (!segments.length) throw new NotFoundException('当前没有可操作的已派发按次订单');
    return { order, segments };
  }

  async roomOrders(clubId: string, userId: string, ids: string[]) {
    const orders = await this.orders.find({ ...this.readScope(clubId, userId),
      _id: { $in: ids.map(id => new Types.ObjectId(id)) } }).select(giftRoomProjection).lean();
    return orders.flatMap(order => visibleGiftSegments(order, userId).length ? [order._id.toHexString()] : []);
  }

  async selectionView(clubId: string, userId: string, id: string, suborderId?: string) {
    const { order, segments } = await this.roomOrder(clubId, userId, id);
    const index = suborderId === undefined ? undefined : resolveSuborderIndex(order, { suborderId });
    const stored = segments.filter(segment => segment.openToClaim && (index === undefined || segment.segmentIndex === index));
    const ids = stored.flatMap(segment => segment.applicants?.map(item => item.userId) ?? []);
    const names = await this.directory.memberNicknames([...new Set(ids)]);
    const quotes = activeGiftSegments(order);
    return { revision: order.fulfillmentRevision ?? 0, segments: stored.map(segment => {
      const suborderId = suborderIdAt(order, segment.segmentIndex);
      const { acceptingClaims, claimBlockReason } = suborderClaimState(order, suborderId);
      const plan = segment.selectionRequestId || !acceptingClaims
        ? undefined : planGiftApplicants(segment, quotes[segment.segmentIndex], false);
      const capacity = plan ? giftSegmentView(segment, quotes[segment.segmentIndex]).publicRemainingGiftTimes : 0;
      return { index: segment.segmentIndex, suborderId, capacity, claimBlockReason, confirmed: !!segment.selectionRequestId,
        closed: !segment.selectionRequestId && !acceptingClaims,
        locked: !!segment.selectionRequestId || capacity === 0 || !acceptingClaims,
        applicants: (segment.applicants ?? []).map(({ userId: id, selected, dailyGiftTimes }) => ({
          userId: id, nickname: names.get(id) ?? null, selected, dailyGiftTimes, awardedTotal: plan?.granted.get(id)?.total,
          awardedDaily: plan?.granted.get(id)?.daily ??
            (segment.selectionRequestId && selected ? segment.shares.findLast(share => share.userId === id && share.kind === 'public')?.dailyGiftTimes : undefined),
        })) };
    }) };
  }

  async selectApplicant(
    clubId: string, userId: string, id: string, selector: { suborderId?: string; segmentIndex?: number }, command: SelectionCommand,
  ) {
    for (let attempt = 0; attempt < 16; attempt++) {
      const { order, segments } = await this.roomOrder(clubId, userId, id);
      const index = resolveSuborderIndex(order, selector);
      const suborderId = suborderIdAt(order, index);
      const state = order.giftDispatch;
      const segment = segments.find(item => item.segmentIndex === index);
      if (!state || !usesCandidateSelection(order) || !segment?.openToClaim) throw new NotFoundException('本段未启用候选分配');
      const applicants = segment.applicants ??= [];
      const existing = applicants.find(item => item.userId === userId);
      if (command.action === 'apply' && existing) {
        if (existing.dailyGiftTimes !== command.dailyGiftTimes || existing.actualReceivedHearts !== command.actualReceivedHearts)
          throw new ConflictException('你已经报数');
        return;
      }
      if (command.action !== 'apply' && order.dispatcherUserId !== userId)
        throw new ForbiddenException('仅本单派单人可分配');
      if (command.action === 'confirm' && segment.selectionRequestId === command.requestId) return;
      requireActiveSuborder(order, suborderId);
      if (!acceptsGiftExecution(order) || segment.selectionRequestId) throw new ConflictException('本段接单已结束');
      segment.suborderId = suborderId;
      const quote = eligibleOrder(order)[index];
      if (!giftSegmentView(segment, quote).publicRemainingGiftTimes) throw new ConflictException('本段没有公开余量');
      if (command.action === 'apply') {
        if (applicants.length >= 500) throw new ConflictException('候选名单已满');
        applicants.push({ userId, suborderId, requestId: command.requestId, dailyGiftTimes: command.dailyGiftTimes, selected: false,
          ...(command.actualReceivedHearts === undefined ? {} : { actualReceivedHearts: command.actualReceivedHearts }) });
      } else {
        if ((order.fulfillmentRevision ?? 0) !== command.revision) throw concurrentChange();
        if (command.action === 'select') {
          const applicant = applicants.find(item => item.userId === command.userId);
          if (!applicant) throw new NotFoundException('候选人不存在');
          if (command.selected && !applicant.selected && !planGiftApplicants(segment, quote, false).remaining)
            throw new ConflictException('份额已足，请先取消一个选中项');
          applicant.selected = command.selected;
          if (command.selected) {
            const plan = planGiftApplicants(segment, quote, false);
            if (applicants.some(item => item.selected && !plan.granted.has(item.userId)))
              throw new ConflictException('选中此人会让另一位已选团员分不到份额，请先取消该团员');
          }
        } else if (command.action === 'auto') {
          const plan = planGiftApplicants(segment, quote, true);
          for (const applicant of applicants) applicant.selected = plan.granted.has(applicant.userId);
        } else {
          const plan = planGiftApplicants(segment, quote, false);
          if (plan.remaining || !plan.granted.size) throw new ConflictException('请先选够公开份额');
          for (const id of plan.granted.keys()) await this.directory.requireAssignmentCandidate(clubId, id);
          for (const applicant of applicants) applicant.selected = plan.granted.has(applicant.userId);
          segment.shares = plan.shares;
          segment.selectionRequestId = command.requestId;
        }
      }
      if (await this.save(order, { ...claimable, clubId }, state)) return;
    }
    throw concurrentChange();
  }

  async receipt(clubId: string, userId: string, orderId: string, requestId: string) {
    await this.directory.requireMember(clubId, userId);
    const scope = this.receiptScope(clubId, userId, requestId);
    const order = await this.getOrder(orderId, scope);
    const state = order.giftDispatch!;
    const saved = state.claims.find(item => item.requestId === requestId && item.userId === userId)!;
    return claimReceipt(order, state, saved);
  }

  async claim(clubId: string, userId: string, orderId: string, input: ClaimGiftDispatchDto) {
    await this.directory.requireMember(clubId, userId);
    const scope = this.claimScope(clubId, userId);
    const { requestId, kind, dailyGiftTimes, actualReceivedHearts } = input;
    const offerId = input.offerId?.toLowerCase();
    if (kind === 'public' && offerId !== undefined || kind === 'directed' && dailyGiftTimes !== undefined)
      throw new BadRequestException('公开抢单填写日量，定向接单确认指定份额');
    const fingerprint = (order: ClubOrder) => JSON.stringify([
      resolveSuborderIndex(order, input), kind, offerId, dailyGiftTimes, actualReceivedHearts,
    ]);
    const receiptScope = this.receiptScope(clubId, userId, requestId);
    for (let attempt = 0; attempt < 16; attempt++) {
      const order = await this.getOrder(orderId, { $or: [scope, receiptScope] });
      const state = order.giftDispatch!;
      const saved = state.claims.find(item => item.requestId === requestId && item.userId === userId);
      if (saved) {
        matchReplay(saved, fingerprint(order));
        return claimReceipt(order, state, saved);
      }
      if (order.pendingDailyReport) throw retryClaim();
      const quotes = eligibleOrder(order);
      const segmentIndex = resolveSuborderIndex(order, input);
      const suborderId = suborderIdAt(order, segmentIndex);
      requireActiveSuborder(order, suborderId);
      const segment = state.segments.find(item => item.segmentIndex === segmentIndex);
      if (!segment) throw new NotFoundException('该段还没有分工');
      segment.suborderId = suborderId;
      let days: ReturnType<typeof publicGiftDays>;
      let requestedDaily;
      let additionalDaily;
      if (kind === 'public') {
        if (usesCandidateSelection(order)) throw new ConflictException('本单须先报数，等待派单人确认分配');
        if (!segment.openToClaim) throw new ForbiddenException('此段仅接受定向承接');
        const previousDaily = publicRequestBySegment(state.claims, userId).get(segmentIndex) ?? 0;
        requestedDaily = dailyGiftTimes!;
        if (requestedDaily <= previousDaily)
          throw new ConflictException('追加领取须提高本段已申报的总日量，请刷新后确认');
        const increase = requestedDaily - previousDaily;
        additionalDaily = previousDaily ? increase : undefined;
        days = publicGiftDays(segment, quotes[segmentIndex], increase);
      } else {
        const offer = segment.offers.find(item => item.id === offerId && item.userId === userId);
        if (!offer) throw new ForbiddenException('本段没有此项指定给你的份额');
        if (offer.accepted) throw new ConflictException('你已确认承接此份额');
        requestedDaily = offer.dailyGiftTimes;
        days = directedGiftDays(offer);
      }
      const result = awardGiftShare(segment, kind, userId, days, requestedDaily, actualReceivedHearts, additionalDaily);
      state.claims.push({ requestId, userId, fingerprint: fingerprint(order), result });
      const writeScope = kind === 'public' ? { ...scope, giftCandidateSelection: { $ne: true } } : scope;
      if (await this.save(order, writeScope, state)) return result;
    }
    const finalOrder = await this.findOrder(orderId, receiptScope);
    const state = finalOrder?.giftDispatch;
    const saved = state?.claims.find(item => item.requestId === requestId && item.userId === userId);
    if (finalOrder && state && saved) {
      matchReplay(saved, fingerprint(finalOrder));
      return claimReceipt(finalOrder, state, saved);
    }
    throw retryClaim();
  }

  async reassign(clubId: string, userId: string, orderId: string, input: ReassignGiftDispatchDto) {
    await this.directory.requireMember(clubId, userId);
    const scope = { ...claimable, clubId, dispatcherUserId: userId };
    const shareId = input.shareId.toLowerCase();
    const fingerprint = JSON.stringify([shareId, input.userId, input.giftTimes]);
    for (let attempt = 0; attempt < 5; attempt++) {
      const order = await this.getOrder(orderId, scope);
      eligibleOrder(order);
      const state = order.giftDispatch ?? emptyGiftDispatch();
      const saved = state.transfers.find(item => item.requestId === input.requestId);
      if (saved) matchReplay(saved, fingerprint);
      const segment = state.segments.find(item => item.shares.some(share => share.id === shareId));
      const share = segment?.shares.find(item => item.id === shareId);
      if (!segment || !share) throw new NotFoundException('本单没有此按次承接份额');
      const index = resolveSuborderIndex(order, { segmentIndex: segment.segmentIndex, suborderId: input.suborderId });
      const suborderId = suborderIdAt(order, index);
      if (saved) return { ...saved.result, suborderId };
      requireActiveSuborder(order, suborderId);
      segment.suborderId = suborderId;
      share.suborderId = suborderId;
      if (share.userId === input.userId) throw new BadRequestException('请选择另一位接手团员');
      if (order.pendingDailyReport) {
        await this.dailyReports.flushPendingReport(order);
        continue;
      }
      await this.directory.requireAssignmentCandidate(clubId, input.userId);
      const sent = await this.sentGiftTimes(order, share.id, share.userId);
      const offer = transferGiftDays(share, sent, input.userId, input.giftTimes);
      const result = giftOfferView(offer);
      segment.offers.push(offer);
      state.transfers.push({ requestId: input.requestId, fingerprint, result });
      if (await this.save(order, scope, state)) return result;
    }
    throw concurrentChange();
  }

  private readScope(clubId: string, userId: string): QueryFilter<ClubOrder> {
    return { $or: [this.claimScope(clubId, userId), ...giftHistoryScopes(clubId, userId),
      {
        ...publishedGiftOrder, clubId, dispatcherUserId: userId, 'giftDispatch.segments.0': { $exists: true },
        $or: [{ dispatchWithdrawnAt: null }, { 'giftDispatch.manualSelection': true }, { giftCandidateSelection: true }],
      },
      { ...publishedGiftOrder, clubId, 'giftDispatch.segments.applicants.userId': userId },
    ] };
  }

  private claimScope(clubId: string, userId: string): QueryFilter<ClubOrder> {
    return {
      ...claimable, clubId,
      $or: [
        { 'giftDispatch.segments.openToClaim': true },
        { 'giftDispatch.segments.offers.userId': userId },
        { 'giftDispatch.segments.shares.userId': userId },
      ],
    };
  }

  private receiptScope(clubId: string, userId: string, requestId: string): QueryFilter<ClubOrder> {
    return { clubId, 'giftDispatch.claims': { $elemMatch: { userId, requestId } } };
  }

  private async getOrder(id: string, scope: QueryFilter<ClubOrder>) {
    const order = await this.findOrder(id, scope);
    if (!order) throw new NotFoundException('当前没有可操作的已派发按次订单');
    return order;
  }

  private findOrder(id: string, scope: QueryFilter<ClubOrder>) {
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('订单标识格式无效');
    return this.orders.findOne({ ...scope, _id: id }).lean();
  }

  private async requireCandidates(clubId: string, input: GiftSegmentDispatchInput[]) {
    const ids = [...new Set(input.flatMap(segment => segment.directed.map(item => item.userId)))];
    await Promise.all(ids.map(id => this.directory.requireAssignmentCandidate(clubId, id)));
  }

  private save(order: ClubOrder, scope: QueryFilter<ClubOrder>, state: GiftDispatchState) {
    return saveGiftDispatch(this.orders, order, scope, state);
  }

  private async sentGiftTimes(order: ClubOrder, shareId: string, userId: string) {
    const rows = await giftDayFacts(this.orders.db.collection('club_daily_reports'), order, new Types.ObjectId(shareId), userId);
    const counts = rows.map(row => [row._id.businessDate, Number(row.giftTimes.toString())] as const);
    const total = counts.reduce((sum, [, times]) => sum + times, 0);
    if (!Number.isSafeInteger(total) || counts.some(([, times]) => !Number.isSafeInteger(times) || times < 0))
      throw new ConflictException('该份额已送次数需要核对');
    return new Map(counts);
  }
}
