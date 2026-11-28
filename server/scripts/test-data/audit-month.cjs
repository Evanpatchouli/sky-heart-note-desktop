'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { getModelToken } = require('@nestjs/mongoose');
const { Types } = require('mongoose');
const { calculateGiftQuote } = require('@sky-club/common');
const { monthCalculationAtVersion } = require('./month-calculation.cjs');
const { giftSuborderId } = require('../../dist/src/modules/club/club-gift-suborders');
const { ClubDirectoryService } = require('../../dist/src/modules/club/club-directory.service');
const { ClubFinancialAdjustmentService } = require('../../dist/src/modules/club/club-financial-adjustment.service');
const { ClubSettlementEvidenceService } = require('../../dist/src/modules/club/club-settlement-evidence.service');
const { adjustmentPostings } = require('../../dist/src/modules/club/club-adjustment-ledger');
const { giftClaimFields, giftSchedule } = require('../../dist/src/modules/club/club-gift-allocation');
const { factCounts, giftFactsForOrders } = require('../../dist/src/modules/club/club-gift-delivery');
const { financialAdjustmentView } = require('../../dist/src/modules/club/club-gift-settlement-adjustments');
const { calculateGiftSettlement, GIFT_SETTLEMENT_CALCULATION_VERSION } = require('../../dist/src/modules/club/club-gift-settlement');
const { serviceLedgerEntries } = require('../../dist/src/modules/club/club-service-order-accounting');
const { cashMovements, effectiveSettlementCash } = require('../../dist/src/modules/club/club-settlement-cash');
const { settlementLedgerEntries, settlementPostings } = require('../../dist/src/modules/club/club-settlement-close');
const { withdrawalLedgerEntry } = require('../../dist/src/modules/club/club-withdrawal.store');

const clubId = 'club';
const day = 86_400_000;
const utcOffset = 8 * 3_600_000;
const prefixes = Object.freeze({ Q: '青绡', A: '安然', B: '贝贝', C: '初曦', D: '嘀嗒', F: '风云', G: '故辞', H: '花花', J: '卷云', K: '开开' });
const sum = values => values.reduce((total, value) => total + value, 0);
const increment = (totals, key, value = 1) => totals.set(key, (totals.get(key) ?? 0) + value);
const add = (groups, key, value) => {
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(value);
};
const groupBy = (rows, key) => {
  const groups = new Map();
  for (const row of rows) add(groups, key(row), row);
  return groups;
};
const byKey = (left, right) => left.localeCompare(right);
const sortedCounts = groups => Object.fromEntries([...groups].sort(([left], [right]) => byKey(left, right)));
const orderKey = row => String(row.orderId);
const businessDate = time => new Date(time + utcOffset).toISOString().slice(0, 10);

function timestamp(value, label) {
  const time = value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : NaN;
  assert.ok(Number.isFinite(time), label + '时间无效');
  return time;
}

function dayStart(value) {
  assert.match(value, /^\d{4}-\d{2}-\d{2}$/);
  const time = timestamp(value + 'T00:00:00+08:00', value);
  assert.equal(businessDate(time), value);
  return time;
}

function positive(value, max, label) {
  assert.ok(Number.isSafeInteger(value) && value > 0 && value <= max, label + '超出允许范围');
  return value;
}

function observe(range, time) {
  range.min = Math.min(range.min, time);
  range.max = Math.max(range.max, time);
}

function batchRequestId(namespace, customerId) {
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  // The order submission UUID is the on-disk batch marker. Auditing does not reproduce placements or quantities.
  const bytes = Buffer.from(hash([hash([namespace, customerId]), 'order']).slice(0, 32), 'hex');
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const raw = bytes.toString('hex');
  return raw.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
}

async function auditRoster(context, db, roster) {
  const { customers, dispatchers, members } = roster;
  assert.equal(customers.length, 500, '需要恰好 500 位样本客户');
  assert.equal(new Set(customers.map(({ id }) => id)).size, 500, '样本客户 ID 重复');
  assert.equal(dispatchers.length, Object.keys(prefixes).length, '派单人数量不符');
  assert.equal(new Set(dispatchers.map(({ id }) => id)).size, dispatchers.length, '派单人 ID 重复');
  assert.equal(new Set(members.map(({ id }) => id)).size, members.length, '团员 ID 重复');
  assert.deepEqual(Object.fromEntries(dispatchers.map(({ prefix, nickname }) => [prefix, nickname])), prefixes, '派单人分组映射不符');
  const directory = context.get(ClubDirectoryService);
  const [eligibleDispatchers, eligibleMembers, roles, users] = await Promise.all([
    directory.eligibleDispatchers(clubId), directory.eligibleGiftMembers(clubId),
    db.collection('roles').find({ status: 1, role_code: { $in: ['admin', 'employee', 'common'] } }).toArray(),
    db.collection('users').find({
      _id: { $in: [...customers, ...members].map(({ id }) => id) }, status: 1, deleted_at: null,
    }, { projection: { nickname: 1, username: 1, role_ids: 1 } }).toArray(),
  ]);
  const rolesByCode = new Map(roles.map(role => [role.role_code, String(role._id)]));
  const usersById = new Map(users.map(user => [user._id, user]));
  assert.deepEqual(eligibleDispatchers.sort(byKey), dispatchers.map(({ id }) => id).sort(byKey), '数据库可派单账号不同');
  const memberIds = new Set(members.map(({ id }) => id));
  const eligible = new Set(eligibleMembers);
  for (const { id, nickname } of members) {
    assert.ok(eligible.has(id), '团员不可承接 ' + id);
    assert.equal(usersById.get(id)?.nickname, nickname, '团员昵称不符 ' + id);
  }
  const dispatcherByPrefix = new Map(dispatchers.map(dispatcher => [dispatcher.prefix, dispatcher]));
  const groups = {};
  for (const prefix of Object.keys(prefixes)) {
    const dispatcher = dispatcherByPrefix.get(prefix);
    assert.ok(memberIds.has(dispatcher.id), '派单人缺少团员资格 ' + dispatcher.id);
    const group = customers.filter(customer => customer.prefix === prefix);
    assert.ok(group.length, '客户分组为空 ' + prefix);
    const customerNames = new Set();
    for (const customer of group) {
      const user = usersById.get(customer.id);
      assert.ok(user && !memberIds.has(customer.id), '普通客户身份无效 ' + customer.id);
      assert.deepEqual(user.role_ids.map(String), [rolesByCode.get('common')], '客户拥有其他角色 ' + customer.id);
      assert.equal(user.username, customer.nickname, '客户用户名不符 ' + customer.id);
      assert.equal(user.nickname, customer.nickname, '客户昵称不符 ' + customer.id);
      assert.equal(customer.dispatcherId, dispatcher.id, '客户计划归属不符 ' + customer.id);
      customerNames.add(user.nickname);
    }
    assert.deepEqual(customerNames, new Set(Array.from({ length: group.length }, (_, index) => prefix + (index + 1))), '客户编号不连续 ' + prefix);
    groups[prefix] = { dispatcherUserId: dispatcher.id, dispatcherNickname: dispatcher.nickname, customers: group.length, orders: 0 };
  }
  assert.equal(sum(Object.values(groups).map(group => group.customers)), 500, '发现不支持的客户前缀');
  return { groups, memberIds, rolesByCode };
}

function auditOrder(order, customer, dates, namespace, maxima, shareOwners, accountOwners, memberIds) {
  const id = String(order._id);
  assert.equal(order.requestId, batchRequestId(namespace, customer.id), '订单批次提交键不符 ' + id);
  assert.equal(order.businessType, 'heart_delivery', '业务类型错误 ' + id);
  assert.equal(order.customerLinkStatus, 'verified', '客户未验证 ' + id);
  assert.equal(order.dispatcherUserId, customer.dispatcherId, '订单派单人不符 ' + id);
  assert.equal(order.recipientGameAccount, customer.nickname + '的光遇账号', '收心游戏号不符 ' + id);
  const direct = order.source === 'direct_dispatch';
  assert.ok(direct || order.source === 'client_order', '来源错误 ' + id);
  assert.equal(order.createdByUserId, direct ? customer.dispatcherId : customer.id, '订单创建人不匹配 ' + id);
  assert.equal(order.dispatcherAssignment, direct ? 'creator' : 'customer_selected', '派单来源不匹配 ' + id);
  assert.equal(direct ? order.selectedCustomerUserId : order.requestedDispatcherUserId, direct ? customer.id : customer.dispatcherId,
    '订单请求中的客户或派单人不匹配 ' + id);
  const created = timestamp(order.createdAt, id + ' 创建');
  const updated = timestamp(order.updatedAt, id + ' 更新');
  assert.ok(created >= dates.first && created <= dates.now && updated >= created && updated <= dates.now, '订单创建或更新顺序错误 ' + id);
  const published = order.dispatchStatus === 'published';
  assert.equal(order.dispatchStatus, published ? 'published' : direct ? 'draft' : 'pending', '订单派发状态不符 ' + id);
  const price = published ? order.dispatchPricing : order.pricing;
  assert.ok(price && price.basis === 'gift_times' && price.priceUnit === 'gift_times', '必须按次计价 ' + id);
  assert.equal(price.giftSegments.length, 1, '普通期样单应只有一段 ' + id);
  const [quote] = price.giftSegments;
  const suborderId = giftSuborderId(id, 'paid', 0);
  assert.equal(order.giftSuborders?.length, 1, '月度样单应持久保存一个付费子单 ' + id);
  const [child] = order.giftSuborders;
  assert.deepEqual([child.id, child.kind, child.segmentIndex, child.period, child.paidGiftTimes, child.dailyGiftTimes, child.unitPriceCents],
    [suborderId, 'paid', 0, quote.period, quote.paidGiftTimes, quote.dailyGiftTimes, quote.unitPriceCents], '子单与原报价或订单归属不符 ' + id);
  if (order.heartDelivery.requestedSuborders) {
    assert.equal(quote.suborderId, suborderId);
    assert.deepEqual(order.heartDelivery.requestedSuborders, [{ period: quote.period, paidGiftTimes: quote.paidGiftTimes,
      dailyGiftTimes: quote.dailyGiftTimes, startDate: child.startDate, endDate: child.endDate }], '子单与建单约定不符 ' + id);
    assert.deepEqual([quote.startDate, quote.endDate], [child.startDate, child.endDate]);
  }
  assert.equal(quote.period, 'normal', '样单应为普通期 ' + id);
  assert.equal(order.heartDelivery.deliveryPeriodPreference, quote.period, '时段偏好与计价不同 ' + id);
  const daily = positive(quote.dailyGiftTimes, 20, '订单每日次数 ' + id);
  const length = positive(quote.paidGiftTimes / daily, 10, '订单约定天数 ' + id);
  assert.equal(order.heartDelivery.requestedGiftTimes, quote.paidGiftTimes, '约定次数与请求不同 ' + id);
  assert.equal(order.heartDelivery.estimatedReceivedHearts, quote.paidGiftTimes, '普通期预计到账不符 ' + id);
  assert.ok(!quote.promotionalGiftTimes, '样单包含赠送次数 ' + id);
  const amount = calculateGiftQuote(price.giftSegments);
  assert.ok(amount && amount.amountCents > 0, '订单报价无效 ' + id);
  maxima.agreedDays = Math.max(maxima.agreedDays, length);
  maxima.agreedGiftTimesPerOrderDay = Math.max(maxima.agreedGiftTimesPerOrderDay, daily);

  let recorded = created;
  if (order.receipt) {
    const { quote: receiptQuote, receivedAmountCents, receivedByUserId, recordedByUserId } = order.receipt;
    const received = timestamp(order.receipt.receivedAt, id + ' 收款');
    recorded = timestamp(order.receipt.recordedAt, id + ' 登记实收');
    assert.ok(created <= received && received <= recorded && recorded <= updated, '实收时间顺序错误 ' + id);
    assert.equal(receivedByUserId, customer.dispatcherId, '收款人不符 ' + id);
    assert.equal(recordedByUserId, receivedByUserId, '实收登记人不符 ' + id);
    assert.equal(receiptQuote.revision, price.revision, '报价版本与原实收记录不符 ' + id);
    assert.equal(receiptQuote.priceUnit, 'gift_times');
    assert.deepEqual(receiptQuote.giftSegments, price.giftSegments, '实收快照与计价段不符 ' + id);
    assert.equal(receiptQuote.totalAmountCents, amount.amountCents, '快照金额与报价复算不符 ' + id);
    assert.equal(receivedAmountCents, amount.amountCents, '实际收款与原报价不符 ' + id);
  }
  const start = businessDate(created);
  if (!published) {
    assert.ok(!order.publishedAt && !order.giftDispatch && !order.closedAt, '未派发订单存在履约记录 ' + id);
    return { start, quote, length, accountIds: new Set(), assignedDays: new Map() };
  }
  assert.ok(order.receipt && order.publication, '派发缺少实收或发布快照 ' + id);
  const publishedAt = timestamp(order.publishedAt, id + ' 派发');
  assert.ok(recorded <= publishedAt && publishedAt <= updated, '派发早于实收或晚于更新 ' + id);
  assert.equal(timestamp(order.publication.publishedAt, id + ' 发布快照'), publishedAt);
  assert.equal(String(order.publication.orderId), id, '发布记录关联其他订单 ' + id);
  assert.equal(order.giftDispatch?.segments.length, 1, '派发段数与计价段数不符 ' + id);
  const [segment] = order.giftDispatch.segments;
  assert.equal(segment.suborderId, suborderId, '派发引用子单错误 ' + id);
  assert.deepEqual([child.startDate, child.endDate], [segment.startDate, segment.endDate], '子单与派发窗口不符 ' + id);
  assert.equal(segment.segmentIndex, 0);
  assert.equal(segment.startDate, start, '派发窗口开始日不符 ' + id);
  const last = dayStart(segment.endDate);
  assert.equal((last - dayStart(start)) / day + 1, length, '派发窗口与报价天数不符 ' + id);

  const assignedDays = new Map();
  const shareIds = new Set();
  const memberDays = new Map();
  for (const share of segment.shares) {
    assert.equal(share.suborderId, suborderId, '承接份额引用子单错误 ' + id);
    assert.ok(memberIds.has(share.userId), '订单份额不属于样本团员 ' + id);
    assert.ok(!shareOwners.has(share.id) && /^[a-f0-9]{24}$/.test(share.id), '份额 ID 无效或跨单复用 ' + share.id);
    assert.ok((share.transferredGiftTimes ?? 0) === 0, '样单份额已有转派 ' + share.id);
    const schedule = giftSchedule(share.days);
    assert.ok(schedule.size, '承接份额缺少日程 ' + share.id);
    const scheduleDays = [...schedule.keys()].sort(byKey);
    assert.equal(scheduleDays[0], share.startDate, '份额开始日期不符 ' + share.id);
    assert.equal(scheduleDays.at(-1), share.endDate, '份额结束日期不符 ' + share.id);
    assert.equal(sum([...schedule.values()]), share.giftTimes, '份额总量不等于其日程 ' + share.id);
    for (const [date, amount] of schedule) {
      assert.ok(date >= segment.startDate && date <= segment.endDate, '承接日程超出派发窗口 ' + share.id);
      positive(amount, 5, '份额日赠送上限 ' + share.id);
      increment(assignedDays, date, amount);
      increment(memberDays, share.userId + '/' + date, amount);
    }
    shareIds.add(share.id);
    shareOwners.set(share.id, { id, userId: share.userId, kind: share.kind, schedule, giftTimes: share.giftTimes });
  }
  const offers = new Map();
  const outstanding = new Map(assignedDays);
  for (const offer of segment.offers) {
    assert.equal(offer.suborderId, suborderId, '指定派单引用子单错误 ' + id);
    assert.ok(memberIds.has(offer.userId) && !offers.has(offer.id), '指定派发对象或标识错误 ' + id);
    const schedule = giftSchedule(offer.days);
    offers.set(offer.id, { offer, schedule });
    assert.equal(sum([...schedule.values()]), offer.giftTimes, '指定份额总量不符 ' + offer.id);
    for (const [date, amount] of schedule) {
      assert.ok(date >= segment.startDate && date <= segment.endDate, '指定份额超出派发窗口 ' + offer.id);
      positive(amount, 5, '指定份额日量 ' + offer.id);
      if (!offer.accepted) increment(outstanding, date, amount);
    }
  }
  for (const amount of outstanding.values()) positive(amount, daily, '每日派发或已承接合计 ' + id);
  for (const amount of assignedDays.values()) {
    maxima.assignedGiftTimesPerOrderDay = Math.max(maxima.assignedGiftTimesPerOrderDay, amount);
  }
  for (const amount of memberDays.values()) {
    positive(amount, 5, '每位团员每单每日承接量 ' + id);
    maxima.assignedGiftTimesPerMemberOrderDay = Math.max(maxima.assignedGiftTimesPerMemberOrderDay, amount);
  }
  if (shareIds.size) {
    assert.equal(assignedDays.size, length, '已承接样单日程未覆盖订单 ' + id);
    for (const amount of assignedDays.values()) assert.equal(amount, daily, '已承接样单未分足每日数量 ' + id);
  }
  const claimIds = new Set();
  const acceptedOffers = new Set();
  for (const claim of order.giftDispatch.claims) {
    assert.equal(claim.result.suborderId, suborderId, '承接回执引用子单错误 ' + id);
    const shareId = claim.result.shareId;
    assert.ok(shareIds.has(shareId) && !claimIds.has(shareId), '承接请求归属错误 ' + id);
    const share = shareOwners.get(shareId);
    assert.equal(claim.userId, share.userId, '承接请求人不符 ' + id);
    assert.equal(claim.result.giftTimes, share.giftTimes, '承接请求与份额数量不符 ' + id);
    const [segmentIndex, kind, offerId] = giftClaimFields(claim);
    assert.equal(segmentIndex, segment.segmentIndex, '承接请求引用了其他派发段 ' + id);
    assert.equal(kind, share.kind, '承接方式与份额不符 ' + id);
    if (kind === 'public') assert.ok(segment.openToClaim && offerId === null, '公开承接方式不正确 ' + id);
    else {
      const selected = offers.get(offerId);
      assert.ok(kind === 'directed' && selected?.offer.accepted && !acceptedOffers.has(offerId), '指定承接未匹配有效对象 ' + id);
      assert.equal(selected.offer.userId, share.userId, '指定承接人与派发对象不同 ' + id);
      assert.deepEqual(selected.schedule, share.schedule, '指定承接与派发对象的日程不同 ' + id);
      acceptedOffers.add(offerId);
    }
    claimIds.add(shareId);
  }
  assert.deepEqual(claimIds, shareIds, '存在没有承接请求的份额 ' + id);
  assert.deepEqual(acceptedOffers, new Set([...offers].filter(([, entry]) => entry.offer.accepted).map(([offerId]) => offerId)),
    '存在没有承接记录的已接受指派 ' + id);
  const accountIds = new Set();
  const linkedShares = new Set();
  for (const account of order.giftDispatch.executionAccounts ?? []) {
    assert.ok(!accountOwners.has(account.id) && /^[a-f0-9]{24}$/.test(account.id), '执行账号标识无效或跨单复用 ' + account.id);
    assert.equal(account.customerUserId, customer.id, '执行账号客户错误 ' + id);
    assert.equal(account.recipientGameAccount, order.recipientGameAccount, '执行账号绑定错误游戏号 ' + id);
    const linkedAt = timestamp(account.linkedAt, id + ' 绑定账号');
    assert.ok(linkedAt >= publishedAt && linkedAt <= updated, '执行账号绑定时间错误 ' + id);
    assert.ok(account.shareIds.length, '执行账号无关联份额 ' + account.id);
    for (const shareId of account.shareIds) {
      assert.ok(shareIds.has(shareId) && !linkedShares.has(shareId), '执行账号关联无效或跨单份额 ' + account.id);
      assert.equal(account.userId, shareOwners.get(shareId).userId, '执行账号与份额成员不符 ' + account.id);
      linkedShares.add(shareId);
    }
    accountIds.add(account.id);
    accountOwners.set(account.id, { id, account, linkedAt });
  }
  assert.deepEqual(linkedShares, shareIds, '已承接份额未绑定执行账号 ' + id);
  return { start, quote, length, publishedAt, accountIds, assignedDays, shareIds, last };
}

function auditReports(order, schedule, reports, facts, dates, maxima, shareOwners, accountOwners, ranges) {
  const id = String(order._id);
  const orderDays = new Map();
  const memberDays = new Map();
  const shareDays = new Map();
  let receivedHearts = 0;
  let latest = schedule.publishedAt ?? timestamp(order.createdAt, id + ' 创建');
  for (const report of reports) {
    const accountId = String(report.accountId);
    const shareId = String(report.shareId);
    const share = shareOwners.get(shareId);
    const account = accountOwners.get(accountId);
    assert.ok(account && account.id === id && schedule.accountIds.has(accountId), '日报使用异单账号 ' + report._id);
    assert.ok(share && share.id === id && account.account.shareIds.includes(shareId), '日报提交至异单或无关份额 ' + report._id);
    assert.equal(report.clubId, clubId);
    assert.equal(String(report.orderId), id);
    assert.equal(report.suborderId, order.giftSuborders[0].id, '日报引用子单错误 ' + report._id);
    assert.equal(report.userId, share.userId, '日报团员与份额不符 ' + report._id);
    assert.equal(report.userId, account.account.userId, '日报团员与绑定账号不符 ' + report._id);
    assert.equal(report.recipientGameAccount, order.recipientGameAccount, '日报收心账号不符 ' + report._id);
    assert.equal(report.personalAccountId, account.account.personalAccountId, '日报个人账号快照不符 ' + report._id);
    assert.equal(report.accountLocalId, account.account.localAccountId, '日报本地账号快照不符 ' + report._id);
    assert.equal(report.accountName, account.account.name, '日报账号名称快照不符 ' + report._id);
    assert.equal(report.priceUnit, 'gift_times', '日报计量口径不符 ' + report._id);
    assert.equal(report.kind, 'daily');
    assert.equal(report.version, 1);
    assert.equal(String(report.originalId), String(report._id));
    const date = report.businessDate;
    const submittedAt = timestamp(report.submittedAt, String(report._id) + ' 日报');
    assert.equal(businessDate(submittedAt), date, '日报提交日与北京业务日不同 ' + report._id);
    assert.ok(date >= schedule.start && date <= dates.through && share.schedule.has(date), '日报日期超出有效派发份额 ' + report._id);
    assert.ok(submittedAt >= account.linkedAt && submittedAt <= dates.now && submittedAt <= +order.updatedAt,
      '日报早于绑定、晚于更新或处于未来 ' + report._id);
    observe(ranges.reported, submittedAt);
    latest = Math.max(latest, submittedAt);
    assert.ok(report.lines.length, '日报明细为空 ' + report._id);
    let reportTimes = 0;
    let reportHearts = 0;
    for (const line of report.lines) {
      assert.equal(line.suborderId, report.suborderId, '日报行引用其他子单 ' + report._id);
      assert.equal(String(line.shareId), shareId, '日报明细转至其他份额 ' + report._id);
      assert.equal(line.quoteSegment, 1, '日报计价段不符 ' + report._id);
      assert.equal(line.period, schedule.quote.period, '日报既有期别与报价不符 ' + report._id);
      reportTimes += positive(line.giftTimes, 5, '日报实际赠送次数 ' + report._id);
      assert.equal(line.receivedHearts, line.giftTimes, '普通期实际到账不等于赠送次数 ' + report._id);
      reportHearts += line.receivedHearts;
    }
    assert.equal(report.receivedHearts, reportHearts, '日报到账总计不符 ' + report._id);
    const shareDay = shareId + '/' + date;
    assert.ok(!shareDays.has(shareDay), '份额在同一业务日重复报送 ' + report._id);
    assert.equal(reportTimes, share.schedule.get(date), '日报未完成承接日量 ' + report._id);
    shareDays.set(shareDay, { times: reportTimes, hearts: reportHearts, lines: report.lines.length });
    increment(orderDays, date, reportTimes);
    increment(memberDays, report.userId + '/' + date, reportTimes);
    receivedHearts += reportHearts;
  }
  for (const shareId of schedule.shareIds ?? []) {
    const { schedule: assigned } = shareOwners.get(shareId);
    for (const [date] of assigned) {
      if (date < dates.through) assert.ok(shareDays.has(shareId + '/' + date), '历史派发日缺日报 ' + id + '/' + date);
    }
  }
  for (const [date, amount] of orderDays) {
    positive(amount, schedule.quote.dailyGiftTimes, '订单实际赠送日量 ' + id);
    assert.ok(amount <= schedule.assignedDays.get(date), '订单实绩超过已承接日量 ' + id);
    maxima.actualGiftTimesPerOrderDay = Math.max(maxima.actualGiftTimesPerOrderDay, amount);
  }
  for (const amount of memberDays.values()) {
    positive(amount, 5, '每位团员每单每日实际赠送量 ' + id);
    maxima.actualGiftTimesPerMemberOrderDay = Math.max(maxima.actualGiftTimesPerMemberOrderDay, amount);
  }
  assert.equal(facts.length, shareDays.size, '正式日报聚合与原始份额日记录数量不同 ' + id);
  const observedFacts = new Set();
  for (const fact of facts) {
    const key = String(fact._id.shareId) + '/' + fact._id.businessDate;
    const original = shareDays.get(key);
    const counts = factCounts(fact);
    assert.ok(original && !observedFacts.has(key), '正式聚合出现未知或重复份额 ' + key);
    assert.deepEqual(counts, { times: BigInt(original.times), hearts: BigInt(original.hearts), known: original.lines, unknown: 0 },
      '正式聚合与原始日报不符 ' + key);
    observedFacts.add(key);
  }
  return { latest, giftTimes: sum([...orderDays.values()]), receivedHearts };
}

async function auditCalculation(order, schedule, original, reports, facts, adjustments, headers, evidence, dates, ranges) {
  const id = String(order._id);
  const cash = cashMovements(order, adjustments.map(adjustment => financialAdjustmentView(adjustment)));
  const refunded = cash.filter(entry => entry.kind === 'refund' || entry.kind === 'compensation_refund');
  const collected = cash.filter(entry => entry.kind === 'original_receipt' || entry.kind === 'continuation_receipt' || entry.kind === 'supplement');
  const collectedCents = sum(collected.map(entry => entry.effectiveAmountCents));
  const refundedCents = sum(refunded.map(entry => entry.effectiveAmountCents));
  const netReceivedCents = collectedCents - refundedCents;
  for (const entry of cash) {
    const time = timestamp(entry.occurredAt, id + ' 资金事件');
    assert.ok(time >= +order.createdAt && time <= dates.now, '收退款时间不符 ' + id);
  }
  if (order.dispatchStatus !== 'published') {
    assert.equal(headers.length, 0, '未派发单生成了结算计算单 ' + id);
    return { status: 'pending', collectedCents, refundedCents, netReceivedCents, postings: [] };
  }
  const { closedAt, settlementClose, settlementPenaltyIds, ...beforeClose } = order;
  const calculation = effectiveSettlementCash(beforeClose, calculateGiftSettlement(beforeClose, facts, reports, adjustments));
  assert.deepEqual(calculation.issues, [], '订单正式结算存在待核问题 ' + id);
  assert.equal(calculation.observedGiftTimes, original.giftTimes, '正式账单观测实绩与原始日报不符 ' + id);
  assert.equal(calculation.deliveredGiftTimes, original.giftTimes, '正式账单有效履约与原始日报不符 ' + id);
  assert.equal(calculation.knownReceivedHearts, original.receivedHearts, '正式账单实际到账不等于原始日报 ' + id);
  assert.deepEqual([calculation.cash.refundedCents, calculation.cash.netReceivedCents], [refundedCents, netReceivedCents], '收退款流水与正式计算不符 ' + id);

  const completed = original.giftTimes === schedule.quote.paidGiftTimes;
  assert.equal(calculation.status, completed ? 'ready_to_close' : 'in_progress', '结单状态与原始日报核对不符 ' + id);
  const versions = new Set(headers.map(header => header.version));
  assert.equal(versions.size, headers.length, '同一订单和版本存在重复冻结计算单 ' + id);
  assert.ok(completed ? headers.length > 0 : !headers.length, '冻结结算计算单数量不符 ' + id);
  if (headers.length > 1) {
    assert.deepEqual(versions, new Set([6, GIFT_SETTLEMENT_CALCULATION_VERSION]), '样单还有无法解释的冻结计算单 ' + id);
    const legacy = headers.find(header => header.version === 6);
    const current = headers.find(header => header.version === GIFT_SETTLEMENT_CALCULATION_VERSION);
    assert.ok(+current.calculatedAt >= +legacy.calculatedAt, '新版本计算时间早于历史冻结依据 ' + id);
    if (settlementClose) assert.equal(settlementClose.calculationId, current._id, '已冻结 v6 结单又新增计算依据 ' + id);
  }
  if (!completed) {
    assert.ok(!closedAt && !settlementClose, '订单未送完即结单 ' + id);
    const status = schedule.shareIds.size ? 'in_progress' : 'open';
    return { status, collectedCents, refundedCents, netReceivedCents, postings: [] };
  }
  assert.equal(calculation.totals.allocatedCents, netReceivedCents, '已完成订单净实收和分配总额不符 ' + id);
  assert.equal(calculation.totals.differenceCents, 0, '结算差额不为零 ' + id);
  for (const header of headers) {
    const calculatedAt = timestamp(header.calculatedAt, id + ' 计算');
    // Reading a migrated ready order may have added a current-version reference after the sample month.
    const versionRefresh = versions.has(6) && header.version === GIFT_SETTLEMENT_CALCULATION_VERSION;
    assert.ok(calculatedAt >= original.latest && calculatedAt <= (versionRefresh ? Date.now() : dates.now), '冻结计算单时间不符 ' + id);
    observe(ranges.calculated, calculatedAt);
    const frozen = await evidence.read(clubId, order._id, header._id);
    assert.equal(frozen.finalCalculation.calculatedAt, header.calculatedAt.toISOString());
    assert.deepEqual(frozen.calculation, monthCalculationAtVersion(calculation, header.version), '历史冻结依据与现有原始数据复算不符 ' + id);
  }
  if (!closedAt) {
    assert.ok(!settlementClose, '结单快照缺少结单时间 ' + id);
    return { status: 'ready_to_close', collectedCents, refundedCents, netReceivedCents, postings: [] };
  }

  const when = timestamp(closedAt, id + ' 结单');
  assert.ok(settlementClose, '已结单缺少结单快照 ' + id);
  const header = headers.find(record => record._id === settlementClose.calculationId);
  assert.ok(header, '结单引用了其他计算单 ' + id);
  assert.ok(when >= +header.calculatedAt && when <= +order.updatedAt && when <= dates.now, '正式结单时序不符 ' + id);
  observe(ranges.closed, when);
  assert.equal(settlementClose.status, 'closed');
  assert.equal(settlementClose.closedByUserId, order.dispatcherUserId, '结单人不是派单经办人 ' + id);
  assert.equal(timestamp(settlementClose.closedAt, id + ' 结单快照'), when);
  assert.equal(settlementClose.calculationId, header._id, '结单引用了其他计算单 ' + id);
  assert.equal(settlementClose.calculationVersion, header.version, '结单引用版本错误 ' + id);
  assert.deepEqual(settlementPenaltyIds ?? [], [], '出样结单纳入了额外罚款 ' + id);
  const postings = settlementPostings(calculation);
  assert.deepEqual(settlementClose.postings, postings, '已入账分录与正式重新计算不符 ' + id);
  assert.equal(sum(postings.map(entry => entry.amountCents)), netReceivedCents, '净实收未分配完毕 ' + id);
  return { status: 'closed', collectedCents, refundedCents, netReceivedCents, postings };
}

function entryValues(entries) {
  return entries.map(({ eventId, kind, amountCents, occurredAt }) => ({ eventId, kind, amountCents, occurredAt }))
    .sort((left, right) => byKey(left.eventId, right.eventId) || left.amountCents - right.amountCents);
}

async function auditBalances(context, db, memberIds, rolesByCode, orderLedgers) {
  const financePermission = 'CLUB_FINANCE_READ';
  const [authorized, closed, serviceOrders, adjustments, withdrawals] = await Promise.all([
    db.collection('club_members').find({ clubId, active: true, permissions: financePermission }).toArray(),
    db.collection('club_orders').find({ clubId, closedAt: { $type: 'date' } },
      { projection: { closedAt: 1, settlementClose: 1, settlementPenaltyIds: 1, settlementCorrections: 1 } }).toArray(),
    db.collection('club_service_orders').find({ clubId, 'close.closedAt': { $type: 'date' } }, { projection: { businessType: 1, close: 1 } }).toArray(),
    db.collection('club_financial_adjustments').find({ clubId, status: 'approved' }).toArray(),
    db.collection('club_withdrawal_events').find({ clubId, kind: 'payment' }).toArray(),
  ]);
  const candidates = await db.collection('users').find({
    _id: { $in: authorized.map(member => member.userId) }, status: 1, deleted_at: null,
  }, { projection: { username: 1, role_ids: 1 } }).toArray();
  const financeAccounts = candidates.filter(candidate => candidate.role_ids.map(String).includes(rolesByCode.get('admin')));
  const finance = financeAccounts.find(candidate => candidate.username === 'qa_finance') ?? financeAccounts[0];
  assert.ok(finance, '没有具备正式财务查看授权的有效账号');
  const authority = context.get(ClubFinancialAdjustmentService);
  const financeActor = { id: finance._id, app: 'admin', roles: ['admin'], permissions: [] };

  const settlements = new Map(closed.map(order => [String(order._id), {
    closedAt: order.closedAt, adjustmentIds: new Set((order.settlementPenaltyIds ?? []).map(String)),
  }]));
  const postings = [
    ...closed.flatMap(order => orderLedgers.get(String(order._id)) ?? settlementLedgerEntries(order)),
    ...serviceOrders.flatMap(serviceLedgerEntries),
    ...withdrawals.map(withdrawalLedgerEntry).filter(Boolean),
  ];
  const independentPenalties = [];
  for (const adjustment of adjustments) {
    const entries = adjustmentPostings(adjustment, settlements.get(String(adjustment.orderId)));
    postings.push(...entries);
    if (adjustment.kind !== 'member_penalty' || adjustment.orderId) continue;
    assert.equal(entries.length, 2, '已批准的独立罚款未形成两边分录 ' + adjustment._id);
    const memberEntry = entries.find(entry => entry.memberUserId === adjustment.memberUserId);
    const clubEntry = entries.find(entry => entry.memberUserId === null);
    assert.ok(clubEntry && memberEntry, '独立罚款账户归属错误 ' + adjustment._id);
    assert.equal(memberEntry.eventId, clubEntry.eventId, '独立罚款分录事件不匹配 ' + adjustment._id);
    assert.equal(memberEntry.amountCents, -adjustment.amountCents);
    assert.equal(clubEntry.amountCents, adjustment.amountCents);
    independentPenalties.push({
      id: String(adjustment._id), memberUserId: adjustment.memberUserId, amountCents: adjustment.amountCents,
      memberAmountCents: memberEntry.amountCents, clubAmountCents: clubEntry.amountCents,
      occurredAt: clubEntry.occurredAt, reason: adjustment.reason, eventId: clubEntry.eventId,
    });
  }
  const byAccount = groupBy(postings, posting => posting.memberUserId);
  const auditedAccounts = new Set([...memberIds, ...independentPenalties.map(penalty => penalty.memberUserId)]);
  function checkAccount(account, current) {
    const expected = byAccount.get(account) ?? [];
    assert.equal(current.balanceCents, sum(expected.map(entry => entry.amountCents)), '正式账户余额与独立账表不符 ' + (account ?? '团费'));
    assert.deepEqual(entryValues(current.entries), entryValues(expected), '正式账户分录与独立账表不符 ' + (account ?? '团费'));
    return { balanceCents: current.balanceCents, entries: current.entries.length };
  }
  const club = checkAccount(null, await authority.financeBalance(financeActor));
  const members = [];
  const ids = [...auditedAccounts].sort(byKey);
  for (let start = 0; start < ids.length; start += 8) {
    members.push(...await Promise.all(ids.slice(start, start + 8).map(async userId => {
      const current = await authority.personalBalance({ id: userId, app: 'employee', roles: [], permissions: [] });
      return { userId, ...checkAccount(userId, current) };
    })));
  }
  for (const userId of new Set(independentPenalties.map(penalty => penalty.memberUserId))) {
    checkAccount(userId, await authority.financeBalance(financeActor, userId));
  }
  return {
    club, members, personalBalanceTotalCents: sum(members.map(account => account.balanceCents)), independentPenalties,
    entries: postings.length,
  };
}

function formatRange({ min, max }) {
  return min === Infinity ? null : { first: new Date(min).toISOString(), last: new Date(max).toISOString() };
}

async function auditMonth(context, roster, { through, namespace }) {
  assert.ok(typeof namespace === 'string' && namespace.trim(), '需要待核账的数据批次名称');
  const end = dayStart(through);
  const now = Date.now();
  assert.ok(end <= now, '样本截止日期尚未开始');
  const first = end - 29 * day;
  const dates = { through, first, now: Math.min(now, end + day - 1) };
  const model = name => context.get(getModelToken(name));
  const ordersModel = model('ClubOrder');
  const reportsModel = model('DailyReport');
  const db = ordersModel.db.db;
  const evidence = context.get(ClubSettlementEvidenceService);
  const customers = new Map(roster.customers.map(customer => [customer.id, customer]));
  const customerScope = { clubId, customerUserId: { $in: [...customers.keys()] } };
  const [{ groups, memberIds, rolesByCode }, orders, otherServiceOrders] = await Promise.all([
    auditRoster(context, db, roster),
    ordersModel.find(customerScope).sort({ _id: 1 }).readConcern('majority').lean(),
    db.collection('club_service_orders').countDocuments(customerScope),
  ]);
  assert.equal(orders.length, customers.size, '样本客户送心订单总数不等于客户数');
  assert.equal(otherServiceOrders, 0, '样本客户存在额外代跑或陪玩订单');

  const maxima = {
    agreedDays: 0, agreedGiftTimesPerOrderDay: 0, assignedGiftTimesPerOrderDay: 0, assignedGiftTimesPerMemberOrderDay: 0,
    actualGiftTimesPerOrderDay: 0, actualGiftTimesPerMemberOrderDay: 0,
  };
  const ranges = Object.fromEntries(['created', 'published', 'reported', 'calculated', 'closed'].map(name => [name, { min: Infinity, max: -Infinity }]));
  const ordersPerBeijingDay = new Map();
  const periodCounts = new Map();
  const sourceCounts = new Map();
  const statusCounts = new Map();
  const shareOwners = new Map();
  const accountOwners = new Map();
  const schedules = new Map();
  const foundCustomers = new Set();
  const orderIds = orders.map(order => order._id);
  for (const order of orders) {
    const id = String(order._id);
    const customer = customers.get(order.customerUserId);
    assert.ok(customer && !foundCustomers.has(customer.id), '有客户未下单或重复下单 ' + order.customerUserId);
    foundCustomers.add(customer.id);
    const schedule = auditOrder(order, customer, dates, namespace, maxima, shareOwners, accountOwners, memberIds);
    groups[customer.prefix].orders++;
    increment(ordersPerBeijingDay, schedule.start);
    increment(periodCounts, schedule.quote.period);
    increment(sourceCounts, order.source);
    observe(ranges.created, +order.createdAt);
    if (schedule.publishedAt !== undefined) observe(ranges.published, schedule.publishedAt);
    schedules.set(id, schedule);
  }
  assert.deepEqual(foundCustomers, new Set(customers.keys()), '有样本客户缺少订单');
  const expectedDays = Array.from({ length: 30 }, (_, index) => businessDate(first + day * index));
  assert.deepEqual([...ordersPerBeijingDay.keys()].sort(byKey), expectedDays, '订单应覆盖连续 30 个北京自然日');

  const shareIds = [...shareOwners.keys()].map(id => new Types.ObjectId(id));
  const accountIds = [...accountOwners.keys()].map(id => new Types.ObjectId(id));
  const [rawReports, headers, adjustments] = await Promise.all([
    reportsModel.find({ $or: [
      { orderId: { $in: orderIds } }, { shareId: { $in: shareIds } },
      { 'lines.shareId': { $in: shareIds } }, { accountId: { $in: accountIds } },
    ] }).sort({ _id: 1 }).readConcern('majority').lean(),
    model('ClubSettlementCalculation').find({ clubId, orderId: { $in: orderIds } }).readConcern('majority').lean(),
    model('ClubFinancialAdjustment').find({ clubId, orderId: { $in: orderIds } }).sort({ _id: 1 }).readConcern('majority').lean(),
  ]);
  const reportsByOrder = groupBy(rawReports, orderKey);
  for (const id of reportsByOrder.keys()) assert.ok(schedules.has(id), '样本份额或执行账号被另一单日报引用 ' + id);
  const headersByOrder = groupBy(headers, orderKey);
  const adjustmentsByOrder = groupBy(adjustments, orderKey);
  const expectedChunks = sum(headers.map(header => header.chunkCount));
  const chunks = await model('ClubSettlementEvidence').countDocuments({ calculationId: { $in: headers.map(header => header._id) } }).readConcern('majority');
  assert.equal(chunks, expectedChunks, '冻结证据数据库分块数量不符');
  const orderLedgers = new Map();
  const sample = {};
  const postingKinds = new Map();
  const received = { orders: 0, collectedCents: 0, refundedCents: 0, netReceivedCents: 0 };
  const closed = { orders: 0, netReceivedCents: 0, dispatchFeeCents: 0, clubFeeCents: 0, memberRewardCents: 0, allocatedCents: 0 };
  const fulfillment = { assignedShares: shareOwners.size, executionAccounts: accountOwners.size, actualGiftTimes: 0, receivedHearts: 0 };
  const amounts = { dispatch_fee: 'dispatchFeeCents', club_fee: 'clubFeeCents', member_reward: 'memberRewardCents' };

  for (let start = 0; start < orders.length; start += 24) {
    const batch = orders.slice(start, start + 24);
    const facts = await giftFactsForOrders(reportsModel.collection, batch);
    const factsByOrder = groupBy(facts, fact => orderKey(fact._id));
    const batchResults = await Promise.all(batch.map(async order => {
      const id = String(order._id);
      const schedule = schedules.get(id);
      const reports = reportsByOrder.get(id) ?? [];
      const orderedFacts = factsByOrder.get(id) ?? [];
      const original = auditReports(order, schedule, reports, orderedFacts, dates, maxima, shareOwners, accountOwners, ranges);
      const calculation = await auditCalculation(order, schedule, original, reports, orderedFacts,
        adjustmentsByOrder.get(id) ?? [], headersByOrder.get(id) ?? [], evidence, dates, ranges);
      return { order, original, calculation };
    }));
    for (const { order, original, calculation } of batchResults) {
      const id = String(order._id);
      const { status, collectedCents, refundedCents, netReceivedCents, postings } = calculation;
      increment(statusCounts, status);
      sample[status] ??= { orderId: id, dispatcherUserId: order.dispatcherUserId, customerUserId: order.customerUserId };
      fulfillment.actualGiftTimes += original.giftTimes;
      fulfillment.receivedHearts += original.receivedHearts;
      received.orders += Number(!!order.receipt);
      received.collectedCents += collectedCents;
      received.refundedCents += refundedCents;
      received.netReceivedCents += netReceivedCents;
      if (status !== 'closed') continue;
      closed.orders++;
      closed.netReceivedCents += netReceivedCents;
      for (const entry of postings) {
        const bucket = amounts[entry.kind];
        assert.ok(bucket, '样本分录使用了非预期的款项分类 ' + entry.kind);
        closed[bucket] += entry.amountCents;
        closed.allocatedCents += entry.amountCents;
        increment(postingKinds, entry.kind);
      }
      orderLedgers.set(id, settlementLedgerEntries({ ...order, settlementClose: { ...order.settlementClose, postings } }));
    }
  }
  assert.equal(closed.netReceivedCents, closed.allocatedCents, '样本已结净实收与分配合计不符');
  assert.equal(received.netReceivedCents, received.collectedCents - received.refundedCents);
  const balances = await auditBalances(context, db, memberIds, rolesByCode, orderLedgers);
  return {
    namespace,
    counts: {
      customers: customers.size, orders: orders.length, dispatchers: roster.dispatchers.length, members: memberIds.size,
      reports: rawReports.length, reportLines: sum(rawReports.map(report => report.lines.length)),
      orderAdjustments: adjustments.length, settlementCalculations: headers.length,
      settlementEvidenceChunks: chunks, closedOrders: closed.orders, settlementPostings: sum([...postingKinds.values()]),
      approvedIndependentPenalties: balances.independentPenalties.length, entriesInAllAccounts: balances.entries,
    },
    groups,
    times: {
      zone: 'Asia/Shanghai', from: expectedDays[0], through, days: expectedDays.length,
      ...Object.fromEntries(Object.entries(ranges).map(([name, range]) => [name, formatRange(range)])),
    },
    ordersPerBeijingDay: sortedCounts(ordersPerBeijingDay),
    periods: sortedCounts(periodCounts),
    sources: sortedCounts(sourceCounts),
    statuses: sortedCounts(statusCounts),
    sample,
    maxima,
    fulfillment,
    finance: { received, closed, settlementPostingsByKind: sortedCounts(postingKinds), balances },
  };
}

module.exports = { auditMonth };
