import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClubFinanceOverview, ClubLedgerAccount, ClubLedgerEntry, ClubLedgerPage } from '@sky-club/common';
import type { Model } from 'mongoose';
import type { SessionUser } from '../../auth/app-access';
import { numberedPage, type NumberedPageQuery } from '../../common/dto/numbered-page.dto';
import { adjustmentPostings } from './club-adjustment-ledger';
import { ClubDirectoryService } from './club-directory.service';
import { ClubFinancialAdjustment } from './club-financial-adjustment.schema';
import { ClubFinancialAdjustmentService } from './club-financial-adjustment.service';
import { groupByOrder, legacyFinanceCash } from './club-finance-cash';
import { financialAdjustmentView, hasConfirmedAdjustment, type PostedOrderPenalties } from './club-gift-settlement-adjustments';
import { ClubGiftSettlementService, giftSettlementOrders } from './club-gift-settlement.service';
import { ClubOrder, incompleteCustomerLink } from './club-order.schema';
import { serviceLedgerEntries, serviceOrderAccounting } from './club-service-order-accounting';
import { ClubServiceOrder } from './club-service-order.schema';
import { cashMovements } from './club-settlement-cash';
import { settlementLedgerEntries } from './club-settlement-close';
import { CLUB_WITHDRAWAL_EVENT_MODEL, type ClubWithdrawalEvent } from './club-withdrawal.schema';
import { withdrawalLedgerEntry } from './club-withdrawal.store';
import { CLUB_ID } from './club.schema';

type LedgerPosition = Pick<ClubLedgerEntry, 'occurredAt' | 'eventId' | 'memberUserId'>;

function compareLedger(a: LedgerPosition, b: LedgerPosition) {
  return b.occurredAt.localeCompare(a.occurredAt) || a.eventId.localeCompare(b.eventId) ||
    (a.memberUserId ?? '').localeCompare(b.memberUserId ?? '');
}

// Sources are streamed independently. Retain only the best entries through the
// end of the requested window; the least recent entry is at the heap root.
function addToLedgerWindow(rows: ClubLedgerEntry[], entry: ClubLedgerEntry, capacity: number) {
  if (rows.length < capacity) {
    let index = rows.length;
    rows.push(entry);
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (compareLedger(rows[parent], entry) >= 0) break;
      rows[index] = rows[parent];
      index = parent;
    }
    rows[index] = entry;
    return;
  }
  if (compareLedger(entry, rows[0]) >= 0) return;
  let index = 0;
  while (index * 2 + 1 < rows.length) {
    const left = index * 2 + 1;
    const right = left + 1;
    const child = right < rows.length && compareLedger(rows[right], rows[left]) > 0 ? right : left;
    if (compareLedger(rows[child], entry) <= 0) break;
    rows[index] = rows[child];
    index = child;
  }
  rows[index] = entry;
}

function ledgerCursor(after?: string): LedgerPosition | undefined {
  if (!after) return;
  try {
    const [occurredAt, eventId, memberUserId] = JSON.parse(Buffer.from(after, 'base64url').toString('utf8'));
    if (typeof occurredAt === 'string' && new Date(occurredAt).toISOString() === occurredAt &&
      typeof eventId === 'string' && (memberUserId === null || typeof memberUserId === 'string')) return { occurredAt, eventId, memberUserId };
  } catch { /* Invalid cursor. */ }
  throw new BadRequestException('流水分页标识无效');
}

function moneyNumber(value: bigint) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount)) throw new ConflictException('财务汇总超出可记录金额范围');
  return amount;
}

@Injectable()
export class ClubAdminFinanceService {
  constructor(
    private readonly directory: ClubDirectoryService,
    private readonly gift: ClubGiftSettlementService,
    private readonly financial: ClubFinancialAdjustmentService,
    @InjectModel(ClubOrder.name) private readonly hearts: Model<ClubOrder>,
    @InjectModel(ClubServiceOrder.name) private readonly services: Model<ClubServiceOrder>,
    @InjectModel(ClubFinancialAdjustment.name) private readonly adjustments: Model<ClubFinancialAdjustment>,
    @InjectModel(CLUB_WITHDRAWAL_EVENT_MODEL) private readonly withdrawals: Model<ClubWithdrawalEvent>,
  ) {}

  async overview(actor: SessionUser): Promise<ClubFinanceOverview> {
    await this.directory.requireAdminPermission(CLUB_ID, actor, 'CLUB_FINANCE_READ');
    const closeCount = async () => {
      const [gift, service] = await Promise.all([
        this.hearts.countDocuments({ clubId: CLUB_ID, closedAt: { $type: 'date' } }).readConcern('majority'),
        this.services.countDocuments({ clubId: CLUB_ID, 'close.closedAt': { $type: 'date' } }).readConcern('majority'),
      ]);
      return gift + service;
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await closeCount();
      const [heart, service, clubBalance] = await Promise.all([this.heartTotals(), this.serviceTotals(), this.clubBalance()]);
      if (before !== await closeCount()) continue;
      return {
        receivedCents: moneyNumber(heart.received + service.received), netReceivedCents: moneyNumber(heart.net + service.net),
        readyOrders: heart.readyOrders + service.readyOrders, readyNetCents: moneyNumber(heart.readyNet + service.readyNet),
        clubBalanceCents: moneyNumber(clubBalance),
      };
    }
    throw new ConflictException('订单正在结单，请刷新财务概览');
  }

  async ledger(actor: SessionUser, query: NumberedPageQuery & {
    account?: ClubLedgerAccount; memberUserId?: string; limit?: number; after?: string;
  }): Promise<ClubLedgerPage> {
    const { account = 'all', memberUserId, limit = 25, after } = query;
    await this.directory.requireAdminPermission(CLUB_ID, actor, 'CLUB_FINANCE_READ');
    if (memberUserId && account !== 'member') throw new BadRequestException('请选择个人账户再按团员筛选');
    const pagination = numberedPage(query);
    const position = pagination ? undefined : ledgerCursor(after);
    const rows: ClubLedgerEntry[] = [];
    const capacity = pagination ? pagination.offset + pagination.size : limit + 1;
    let balance = 0n;
    let total = 0;
    for await (const entry of this.postings(account, memberUserId)) {
      if (account === 'club' || memberUserId) balance += BigInt(entry.amountCents);
      if (position && compareLedger(entry, position) <= 0) continue;
      total++;
      addToLedgerWindow(rows, entry, capacity);
    }
    const offset = pagination?.offset ?? 0;
    const size = pagination?.size ?? limit;
    const items = offset < total ? rows.sort(compareLedger).slice(offset, offset + size) : [];
    const tail = items.at(-1);
    const nextCursor = !pagination && total > limit && tail ? Buffer.from(JSON.stringify([tail.occurredAt, tail.eventId, tail.memberUserId])).toString('base64url') : null;
    const ids = [...new Set(items.flatMap(entry => entry.memberUserId ? [entry.memberUserId] : []))];
    return {
      items, nextCursor, ...(pagination ? { total } : {}), balanceCents: account === 'club' || memberUserId ? moneyNumber(balance) : null,
      memberNames: Object.fromEntries(await this.directory.memberNicknames(ids)),
    };
  }

  private async *postings(account: ClubLedgerAccount, memberUserId?: string) {
    const include = (row: ClubLedgerEntry) => account === 'club' ? row.memberUserId === null :
      account === 'member' ? row.memberUserId !== null && (!memberUserId || row.memberUserId === memberUserId) : true;
    const settlements = new Map<string, PostedOrderPenalties>();
    const scopedUser = account === 'club' ? null : memberUserId;
    const hearts = this.hearts.find({ clubId: CLUB_ID, closedAt: { $type: 'date' }, ...(memberUserId ? { $or: [
      { 'settlementClose.postings.memberUserId': memberUserId }, { 'settlementCorrections.postings.memberUserId': memberUserId },
    ] } : {}) })
      .select({ settlementClose: 1, settlementCorrections: 1, closedAt: 1, settlementPenaltyIds: 1 }).readConcern('majority').lean().cursor({ batchSize: 100 });
    for await (const order of hearts) {
      if (!memberUserId && order.settlementPenaltyIds?.length) settlements.set(order._id.toHexString(), {
        closedAt: order.closedAt!, adjustmentIds: new Set(order.settlementPenaltyIds.map(value => value.toHexString())),
      });
      yield* settlementLedgerEntries(order, scopedUser).filter(include);
    }
    const services = this.services.find({ clubId: CLUB_ID, 'close.closedAt': { $type: 'date' },
      ...(memberUserId ? { 'close.postings.memberUserId': memberUserId } : {}) })
      .select({ businessType: 1, close: 1 }).readConcern('majority').lean().cursor({ batchSize: 100 });
    for await (const order of services) yield* serviceLedgerEntries(order, scopedUser).filter(include);
    const adjustments = this.adjustments.find({ clubId: CLUB_ID, status: 'approved',
      ...(account === 'member' ? { kind: 'member_penalty', ...(memberUserId ? { memberUserId } : {}) } : {}),
    }).readConcern('majority').lean().cursor({ batchSize: 100 });
    const linkedPenalties: ClubFinancialAdjustment[] = [];
    for await (const row of adjustments) {
      if (memberUserId && row.orderId) {
        linkedPenalties.push(row);
        if (linkedPenalties.length >= 100) yield* await this.memberPenaltyPostings(linkedPenalties.splice(0), memberUserId);
      } else {
        yield* adjustmentPostings(row, settlements.get(row.orderId?.toHexString() ?? '')).filter(include);
      }
    }
    if (memberUserId && linkedPenalties.length) yield* await this.memberPenaltyPostings(linkedPenalties, memberUserId);
    if (account === 'club') return;
    const payments = this.withdrawals.find({ clubId: CLUB_ID, kind: 'payment', ...(memberUserId ? { memberUserId } : {}) })
      .readConcern('majority').lean().cursor({ batchSize: 100 });
    for await (const payment of payments) {
      const entry = withdrawalLedgerEntry(payment);
      if (entry) yield entry;
    }
  }

  private async memberPenaltyPostings(records: ClubFinancialAdjustment[], memberUserId: string) {
    // A member can have a frozen penalty on an order with no settlement postings for their account.
    const settlements = await this.financial.settlementsFor(records);
    return records.flatMap(record => adjustmentPostings(record, settlements.get(record.orderId?.toHexString() ?? '')))
      .filter(entry => entry.memberUserId === memberUserId);
  }

  private async clubBalance() {
    let total = 0n;
    for await (const entry of this.postings('club')) total += BigInt(entry.amountCents);
    return total;
  }

  private async serviceTotals() {
    const totals = { received: 0n, net: 0n, readyOrders: 0, readyNet: 0n };
    const orders = this.services.find({ clubId: CLUB_ID, 'receipt.amountCents': { $gte: 0 } }).readConcern('majority').lean().cursor({ batchSize: 100 });
    for await (const order of orders) {
      const { receivedCents, netReceivedCents, status } = serviceOrderAccounting(order);
      totals.received += BigInt(receivedCents);
      totals.net += BigInt(netReceivedCents);
      if (status === 'ready_to_close') {
        totals.readyOrders++;
        totals.readyNet += BigInt(netReceivedCents);
      }
    }
    return totals;
  }

  private async heartTotals() {
    const totals = { received: 0n, net: 0n, readyOrders: 0, readyNet: 0n };
    const cash = this.hearts.find({ clubId: CLUB_ID, $nor: [incompleteCustomerLink], 'receipt.receivedAmountCents': { $gte: 0 } })
      .select({
        receipt: 1, continuationQuotes: 1, giftPriceAdjustments: 1, giftTermination: 1, giftSuborderTerminations: 1, settlementCorrections: 1,
        'heartDelivery.requestedHearts': 1, 'dispatchPricing.segments': 1, 'pricing.segments': 1, 'pricing.discountedHeartsAmountCents': 1,
        priceAdjustment: 1, priceAdjustmentHistory: 1, termination: 1, customerUserId: 1, customerLinkStatus: 1,
      })
      .readConcern('majority').lean().cursor({ batchSize: 80 });
    await cash.eachAsync(async orders => {
      const byOrder = groupByOrder(await this.adjustments.find({ clubId: CLUB_ID, orderId: { $in: orders.map(order => order._id) },
        kind: 'customer_compensation', status: 'approved' }).readConcern('majority').lean(), record => record.orderId?.toHexString());
      for (const order of orders) {
        if (order.receipt?.quote?.priceUnit === 'gift_times') {
          const adjustments = (byOrder.get(order._id.toHexString()) ?? []).filter(hasConfirmedAdjustment).map(record => financialAdjustmentView(record));
          for (const movement of cashMovements(order, adjustments)) {
            const amount = BigInt(movement.effectiveAmountCents);
            if (movement.kind === 'refund' || movement.kind === 'compensation_refund') totals.net -= amount;
            else { totals.received += amount; totals.net += amount; }
          }
        } else {
          const { receivedCents, netReceivedCents } = legacyFinanceCash(order);
          totals.received += BigInt(receivedCents ?? 0);
          totals.net += BigInt(netReceivedCents ?? 0);
        }
      }
    }, { batchSize: 80 });

    const candidates = this.hearts.find({ clubId: CLUB_ID, $or: giftSettlementOrders, closedAt: null, 'receipt.receivedAmountCents': { $gte: 0 } })
      .readConcern('majority').lean().cursor({ batchSize: 40 });
    await candidates.eachAsync(async orders => {
      const eligible = await this.gift.readyBatch(CLUB_ID, orders);
      totals.readyOrders += eligible.length;
      for (const cents of eligible) totals.readyNet += BigInt(cents);
    }, { batchSize: 40 });
    return totals;
  }
}
