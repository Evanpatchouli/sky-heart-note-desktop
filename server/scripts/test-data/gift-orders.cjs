// Run from a server deployment with its compiled Nest providers and Mongo connection.
'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { getModelToken } = require('@nestjs/mongoose');
const { Types } = require('mongoose');
const { calculateGiftQuote } = require('@sky-club/common');
const { monthCalculationAtVersion } = require('./month-calculation.cjs');
const { withEmployeeDb } = require('../../dist/src/modules/employee/database');
const { ClubDirectoryService } = require('../../dist/src/modules/club/club-directory.service');
const {
  awardGiftShare, buildGiftSegments, directedGiftDays, emptyGiftDispatch, giftDispatchFingerprint,
  publicGiftDays,
} = require('../../dist/src/modules/club/club-gift-allocation');
const { giftDayFacts } = require('../../dist/src/modules/club/club-gift-delivery');
const { giftSuborderId, rebuildGiftSuborders } = require('../../dist/src/modules/club/club-gift-suborders');
const { calculateGiftSettlement, GIFT_SETTLEMENT_CALCULATION_VERSION } = require('../../dist/src/modules/club/club-gift-settlement');
const { settlementPostings } = require('../../dist/src/modules/club/club-settlement-close');
const { ClubSettlementEvidenceService } = require('../../dist/src/modules/club/club-settlement-evidence.service');

const day = 86_400_000;
const minute = 60_000;
const durable = { writeConcern: { w: 'majority', j: true } };
const clubId = 'club';
const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const businessDate = time => new Date(time + 8 * 60 * minute).toISOString().slice(0, 10);
const choose = (key, label, length) => parseInt(hash(key, label).slice(0, 8), 16) % length;

function requestId(key, label) {
  const bytes = Buffer.from(hash(key, label).slice(0, 32), 'hex');
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const id = bytes.toString('hex');
  return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join('-');
}

function objectId(key, label, time) {
  const seconds = Math.floor(time / 1000).toString(16).padStart(8, '0');
  return new Types.ObjectId(seconds + hash(key, label).slice(0, 16));
}

function planOrders(roster, namespace, through, now) {
  const end = Date.parse(through + 'T00:00:00+08:00');
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(through) && Number.isFinite(end) &&
    businessDate(end) === through && end <= now, 'through 必须为已开始的北京自然日');
  assert.ok(typeof namespace === 'string' && namespace.trim(), '需要固定的数据批次名称');
  const { members, dispatchers, customers } = roster;
  assert.equal(new Set(customers.map(item => item.id)).size, 500);
  assert.equal(customers.length, 500);
  assert.equal(new Set(dispatchers.map(item => item.id)).size, 10);
  const dispatchByPrefix = new Map(dispatchers.map(actor => [actor.prefix, actor.id]));
  assert.equal(dispatchByPrefix.size, 10);
  assert.equal(new Set(members.map(item => item.id)).size, members.length);
  assert.ok(members.length >= 4);
  const membersById = [...members].sort((a, b) => a.id.localeCompare(b.id));
  // Every calendar day gets 16 or 17 orders; hashing prevents prefix blocks from clustering.
  const ranked = customers.map(customer => ({ customer, rank: hash(namespace, customer.id, 'placement') }))
    .sort((a, b) => a.rank.localeCompare(b.rank));
  return ranked.map(({ customer }, index) => {
    assert.equal(customer.dispatcherId, dispatchByPrefix.get(customer.prefix), '客户与派单人的前缀不匹配');
    const key = hash(namespace, customer.id);
    const start = end - (29 - index % 30) * day;
    const length = 1 + choose(key, 'duration', 10);
    const last = start + (length - 1) * day;
    const daily = 1 + choose(key, 'daily', 20);
    const type = choose(key, 'stage', 100);
    let stage;
    if (start >= end - day && type < 35) stage = 'pending';
    else if (start >= end - 2 * day && type < 65) stage = 'open';
    else if (last >= end) stage = 'in_progress';
    else stage = type < 14 ? 'ready_to_close' : 'closed';
    const source = choose(key, 'source', 5) === 0 ? 'direct_dispatch' : 'client_order';
    const plannedMinute = (8 * 60 + choose(key, 'created-minute', 6 * 60)) * minute;
    // Only the current day's actions may need compressing if run before business hours.
    const available = Math.max(0, Math.min(day - 1, now - start));
    const stamp = offset => new Date(start + Math.min(offset, Math.floor(offset * available / (16 * 60 * minute))));
    const createdAt = stamp(plannedMinute);
    const at = offset => stamp(plannedMinute + offset * minute);
    const firstMember = choose(key, 'executor', members.length);
    const workers = [];
    for (let remaining = daily; remaining > 0; remaining -= 5)
      workers.push({ member: membersById[(firstMember + workers.length) % members.length], quantity: Math.min(5, remaining) });
    return {
      key, customer, workers, stage, source, start, last, length, daily, createdAt, at,
      // Preserve a stable ID even if a rerun occurs at a different time on the last day.
      id: objectId(key, 'order', start === end ? start : createdAt.getTime()),
      requestId: requestId(key, 'order'), period: 'normal',
      directed: choose(key, 'directed', 3) === 0 && stage !== 'open',
    };
  });
}

// Keep personal-account ID creation and its identity together, even with concurrent retries.
function personalAccount(namespace, member, since) {
  const stableId = hash(namespace, member.id, 'personal-account').slice(0, 32);
  const marker = 'gift-order-fixture:' + stableId;
  return withEmployeeDb(member.id, db => {
    db.exec('BEGIN IMMEDIATE');
    const lookup = db.prepare('SELECT i.stable_id AS id, CAST(a.id AS TEXT) AS localId, a.name, a.remark ' +
      'FROM songxinhao_identity i JOIN songxinhao a ON a.id=i.local_id WHERE i.stable_id=?');
    const existing = lookup.get(stableId);
    if (existing) {
      assert.equal(existing.remark, marker, '送心号标识已被占用');
      db.exec('COMMIT');
      return existing;
    }
    const timestamp = new Date(since).toISOString();
    const result = db.prepare('INSERT INTO songxinhao(name,candles,remark,created_at,updated_at) VALUES (?,0,?,?,?)')
      .run(member.nickname + '的送心号', marker, timestamp, timestamp);
    db.prepare('UPDATE songxinhao_identity SET stable_id=? WHERE local_id=?').run(stableId, result.lastInsertRowid);
    const account = lookup.get(stableId);
    assert.ok(account);
    db.exec('COMMIT');
    return account;
  });
}

function makeDocuments(plan, rule, through, accounts) {
  const { key, id, customer, period, daily, length, stage, source, createdAt, at } = plan;
  const dispatcher = customer.dispatcherId;
  const requestedGiftTimes = daily * length;
  const dispatchFeeCents = 3 + choose(key, 'dispatch-fee', 5);
  const unitPriceCents = Math.max(40, rule.clubFeeCents + dispatchFeeCents + 10) + 5 * choose(key, 'price', 7);
  const startDate = businessDate(plan.start);
  const endDate = businessDate(plan.last);
  const suborderId = giftSuborderId(id.toHexString(), 'paid', 0);
  const terms = { period, paidGiftTimes: requestedGiftTimes, dailyGiftTimes: daily, startDate, endDate };
  const giftSegments = [{ ...terms, unitPriceCents, suborderId }];
  const pricing = { basis: 'gift_times', priceUnit: 'gift_times', revision: 1, dispatchFeeCents, segments: [], giftSegments };
  const amount = calculateGiftQuote(giftSegments).amountCents;
  const direct = source === 'direct_dispatch';
  const order = {
    _id: id, clubId, source, businessType: 'heart_delivery', requestId: plan.requestId,
    createdAt, updatedAt: at(3), createdByUserId: direct ? dispatcher : customer.id,
    customerUserId: customer.id, customerLinkStatus: 'verified', recipientGameAccount: customer.nickname + '的光遇账号',
    dispatcherUserId: dispatcher, dispatchStatus: direct ? 'draft' : 'pending',
    ...(direct ? { dispatcherAssignment: 'creator', selectedCustomerUserId: customer.id } :
      { dispatcherAssignment: 'customer_selected', requestedDispatcherUserId: dispatcher }),
    heartDelivery: { requestedGiftTimes, requestedSuborders: [terms], deliveryPeriodPreference: period, agreedDeadline: endDate,
      estimatedReceivedHearts: requestedGiftTimes, estimatedReceivedHeartsDerived: true },
    shares: [], pricing: { ...pricing, ruleVersion: rule.version },
  };
  order.giftSuborders = rebuildGiftSuborders(order);
  const reports = [];
  if (stage === 'pending' && choose(key, 'awaiting-receipt', 2) === 0) return { order, reports };
  order.receipt = { requestId: requestId(key, 'receipt'), receivedByUserId: dispatcher, recordedByUserId: dispatcher,
    receivedAt: at(10), recordedAt: at(13), receivedAmountCents: amount,
    quote: { revision: 1, priceUnit: 'gift_times', segments: [], giftSegments, heartsAmountCents: amount, totalAmountCents: amount } };
  order.updatedAt = at(13);
  if (stage === 'pending') return { order, reports };
  delete order.pricing;
  order.dispatchStatus = 'published';
  order.dispatchPricing = { ...rule, ...pricing };
  order.publishedAt = at(19);
  order.updatedAt = order.publishedAt;
  order.giftPublicationRequestId = requestId(key, 'publication');
  // This is a historical fixture. Its publication can be referenced without queueing a device or inbox broadcast.
  order.publication = { id: objectId(key, 'publication', order.publishedAt), clubId, orderId: id,
    publishedAt: order.publishedAt, nextAttemptAt: order.publishedAt, pending: false, recipientUserIds: [] };
  const directed = plan.directed ? plan.workers.map(({ member, quantity }) =>
    ({ userId: member.id, dailyGiftTimes: quantity, startDate, endDate })) : [];
  const schedule = [{ segmentIndex: 0, suborderId, startDate, endDate, openToClaim: !plan.directed, directed }];
  order.giftPublicationScheduleFingerprint = giftDispatchFingerprint(schedule);
  const state = order.giftDispatch = { ...emptyGiftDispatch(), segments: buildGiftSegments(schedule, giftSegments) };
  const segment = state.segments[0];
  segment.offers.forEach((offer, i) => { offer.id = objectId(key, 'offer-' + i, order.publishedAt).toHexString(); });
  if (stage === 'open') return { order, reports };
  state.executionAccounts = [];
  for (const [i, { member, quantity }] of plan.workers.entries()) {
    const kind = plan.directed ? 'directed' : 'public';
    const offer = segment.offers[i];
    const days = plan.directed ? directedGiftDays(offer) : publicGiftDays(segment, giftSegments[0], quantity);
    const result = awardGiftShare(segment, kind, member.id, days, quantity);
    const linkedAt = at(30 + i);
    const share = segment.shares.at(-1);
    const shareId = objectId(key, 'share-' + i, linkedAt);
    share.id = result.shareId = shareId.toHexString();
    assert.equal(result.giftTimes, quantity * length);
    state.claims.push({ requestId: requestId(key, 'claim-' + i), userId: member.id,
      fingerprint: JSON.stringify([0, kind, offer?.id ?? null, plan.directed ? null : quantity, null]), result });
    const personal = accounts.get(member.id);
    const accountId = objectId(key, 'link-' + i, linkedAt);
    state.executionAccounts.push({ id: accountId.toHexString(), personalAccountId: personal.id, localAccountId: personal.localId,
      name: personal.name, linkedAt, shareIds: [share.id], userId: member.id, memberNickname: member.nickname,
      customerUserId: customer.id, customerNickname: customer.nickname, recipientGameAccount: order.recipientGameAccount });
    order.updatedAt = linkedAt;
    for (let date = plan.start; date <= plan.last && businessDate(date) < through; date += day) {
      const dateLabel = businessDate(date);
      const submittedAt = new Date(date + (17 * 60 + choose(key, dateLabel + member.id, 180)) * minute);
      const reportId = objectId(key, 'report-' + member.id + dateLabel, submittedAt);
      const requestHash = createHash('sha256').update(JSON.stringify([
        'daily', shareId, accountId, dateLabel, null, [[null, period, null, quantity, quantity]],
      ])).digest('hex');
      reports.push({ _id: reportId, originalId: reportId, version: 1, kind: 'daily', priceUnit: 'gift_times', clubId,
        orderId: id, userId: member.id, requestId: requestId(key, 'report-' + member.id + dateLabel), requestHash,
        shareId, suborderId, accountId, accountName: personal.name, accountLocalId: personal.localId, personalAccountId: personal.id,
        memberNickname: member.nickname, recipientGameAccount: order.recipientGameAccount, businessDate: dateLabel,
        submittedAt, lines: [{ shareId, suborderId, period, quoteSegment: 1, giftTimes: quantity, receivedHearts: quantity }], receivedHearts: quantity });
    }
  }
  order.fulfillmentRevision = 2 * plan.workers.length + reports.length;
  order.updatedAt = new Date(Math.max(+order.updatedAt, ...reports.map(report => +report.submittedAt)));
  return { order, reports };
}

async function validateRoster(models, directory, roster) {
  const [eligibleMembers, eligibleDispatchers, common] = await Promise.all([
    directory.eligibleGiftMembers(clubId), directory.eligibleDispatchers(clubId),
    models.orders.db.collection('roles').findOne({ role_code: 'common', status: 1 }),
  ]);
  assert.ok(common, '缺少普通用户角色');
  for (const { id } of roster.members) assert.ok(eligibleMembers.includes(id), '承接成员不可进入团员端 ' + id);
  for (const { id } of roster.dispatchers) assert.ok(eligibleDispatchers.includes(id), '指定派单人无效 ' + id);
  const users = await models.orders.db.collection('users').find({
    _id: { $in: roster.customers.map(customer => customer.id) }, status: 1, deleted_at: null, role_ids: [common._id],
  }, { projection: { nickname: 1 } }).toArray();
  const names = new Map(users.map(user => [user._id, user.nickname]));
  for (const { id, nickname } of roster.customers) assert.equal(names.get(id), nickname, '普通用户身份或昵称不匹配 ' + id);
}

async function persistReports(models, order, reports) {
  if (reports.length) {
    const operations = reports.map(report => ({ updateOne: {
      filter: { _id: report._id }, update: { $setOnInsert: report }, upsert: true,
    } }));
    await models.reports.collection.bulkWrite(operations, { ...durable, ordered: false });
  }
  const actual = await models.reports.find({ orderId: order._id }).sort({ _id: 1 }).lean();
  reports.sort((a, b) => a._id.toHexString().localeCompare(b._id.toHexString()));
  // An earlier interrupted batch may have staged v6 reports before their parent became visible.
  assert.equal(actual.length, reports.length, '历史日报数量与该批次不一致 ' + order._id);
  for (const [index, previous] of actual.entries()) {
    if (previous.suborderId !== undefined) continue;
    const { suborderId, lines, ...fields } = reports[index];
    const oldLines = lines.map(({ suborderId: _child, ...line }) => line);
    assert.deepEqual(previous, { ...fields, lines: oldLines }, '暂存的旧日报与该批次不一致 ' + order._id);
    await models.reports.collection.updateOne({ _id: previous._id, orderId: order._id, suborderId: { $exists: false }, lines: previous.lines },
      { $set: { suborderId, lines } }, durable);
    actual[index] = await models.reports.findById(previous._id).lean();
  }
  assert.deepEqual(actual, reports, '历史日报与该批次不一致 ' + order._id);
  return actual;
}

async function freezeCalculation(models, evidence, order, calculation) {
  assert.equal(calculation.status, 'ready_to_close');
  assert.equal(calculation.totals.differenceCents, 0);
  assert.deepEqual(calculation.issues, []);
  const version = GIFT_SETTLEMENT_CALCULATION_VERSION;
  const legacy = await models.calculations.findOne({ clubId, orderId: order._id, version: 6 }).lean();
  if (legacy) {
    const verified = await evidence.read(clubId, order._id, legacy._id);
    assert.deepEqual(verified.calculation, monthCalculationAtVersion(calculation, 6), '暂存的 v6 计算单与账务复算不符 ' + order._id);
    assert.equal(+legacy.calculatedAt, +order.updatedAt + 5 * minute);
    return { id: legacy._id, version: legacy.version, calculatedAt: legacy.calculatedAt };
  }
  // Same wire format as ClubSettlementEvidenceService.save. Supplying calculatedAt
  // here keeps the header immutable and historically dated from its first write.
  const bytes = Buffer.from(JSON.stringify(calculation));
  const id = createHash('sha256').update(version + ':').update(bytes).digest('hex');
  const calculatedAt = new Date(+order.updatedAt + 5 * minute);
  assert.ok(bytes.length <= 1024 * 1024, '样单证据超出单块上限');
  const chunk = { _id: id + ':0', calculationId: id, sequence: 0, bytes };
  const header = { _id: id, clubId, orderId: order._id, version, calculatedAt, chunkCount: 1 };
  await models.evidence.collection.updateOne({ _id: chunk._id }, { $setOnInsert: chunk }, { ...durable, upsert: true });
  await models.calculations.collection.updateOne({ _id: id }, { $setOnInsert: header }, { ...durable, upsert: true });
  const verified = await evidence.read(clubId, order._id, id);
  assert.equal(verified.finalCalculation.calculatedAt, calculatedAt.toISOString());
  return { id, version, calculatedAt };
}

async function writeOrder(models, evidence, plan, rule, through, accounts) {
  const built = makeDocuments(plan, rule, through, accounts);
  const document = new models.orders(built.order);
  await document.validate();
  // Cast subdocuments before creating evidence, so its calculation uses precisely
  // the same order field shapes and field order as the production lean() reader.
  const order = document.toObject();
  const reports = await persistReports(models, order, built.reports);
  if (plan.stage === 'closed' || plan.stage === 'ready_to_close') {
    const facts = await giftDayFacts(models.reports.collection, order);
    const calculation = calculateGiftSettlement(order, facts, reports, []);
    const frozen = await freezeCalculation(models, evidence, order, calculation);
    if (plan.stage === 'closed') {
      const closedAt = new Date(+frozen.calculatedAt + (15 + choose(plan.key, 'close-minute', 90)) * minute);
      const postings = settlementPostings(calculation);
      assert.equal(postings.reduce((sum, entry) => sum + entry.amountCents, 0), order.receipt.receivedAmountCents);
      order.updatedAt = order.closedAt = closedAt;
      order.settlementClose = { status: 'closed', closedAt: closedAt.toISOString(), closedByUserId: order.dispatcherUserId,
        requestId: requestId(plan.key, 'close'), calculationId: frozen.id, calculationVersion: frozen.version, postings };
      order.settlementPenaltyIds = [];
    }
  }
  // Publish the parent last. An interrupted staging run is invisible to order
  // readers. Identical retries reuse staged children and never update a live order.
  const added = await models.orders.collection.updateOne({ _id: order._id, requestId: order.requestId,
    customerUserId: order.customerUserId, clubId }, { $setOnInsert: order }, { ...durable, upsert: true });
  return added.upsertedCount;
}

async function seedGiftOrders(context, roster, { through, namespace, onProgress }) {
  const plans = planOrders(roster, namespace, through, Date.now());
  const model = name => context.get(getModelToken(name));
  const models = { orders: model('ClubOrder'), reports: model('DailyReport'), calculations: model('ClubSettlementCalculation'),
    evidence: model('ClubSettlementEvidence') };
  const directory = context.get(ClubDirectoryService);
  const evidence = context.get(ClubSettlementEvidenceService);
  const existing = await models.orders.find({ $or: [
    { _id: { $in: plans.map(plan => plan.id) } }, { requestId: { $in: plans.map(plan => plan.requestId) } },
  ] }).select({ _id: 1, requestId: 1, clubId: 1, customerUserId: 1, createdAt: 1, dispatchPricing: 1 }).lean();
  const byRequest = new Map(plans.map(plan => [plan.requestId, plan]));
  const done = new Set();
  const snapshots = [];
  for (const order of existing) {
    const plan = byRequest.get(order.requestId);
    assert.ok(plan && order._id.equals(plan.id) && order.clubId === clubId && order.customerUserId === plan.customer.id &&
      businessDate(+order.createdAt) === businessDate(plan.start), '批次键与已有订单不匹配 ' + order._id);
    done.add(plan.requestId);
    if (order.dispatchPricing) {
      const { basis, version, clubFeeCents } = order.dispatchPricing;
      snapshots.push({ basis, version, clubFeeCents });
    }
  }
  const pending = plans.filter(plan => !done.has(plan.requestId));
  const byStage = {};
  const samples = {};
  for (const plan of plans) {
    byStage[plan.stage] = (byStage[plan.stage] ?? 0) + 1;
    samples[plan.stage] ??= { id: plan.id.toHexString(), customerId: plan.customer.id, dispatcherId: plan.customer.dispatcherId };
  }
  const summary = { total: plans.length, inserted: 0, existing: done.size, byStage, samples };
  if (!pending.length) return summary;

  await validateRoster(models, directory, roster);
  const rule = snapshots[0] ?? await directory.readCommissionRule(clubId);
  assert.ok(rule?.basis === 'gift_times' && Number.isSafeInteger(rule.clubFeeCents) && rule.clubFeeCents >= 0,
    '需要已有的按次团费规则');
  for (const snapshot of snapshots) assert.deepEqual(snapshot, rule, '该批次的团费规则快照不同');
  const since = Math.min(...plans.map(plan => plan.start));
  const accounts = new Map();
  for (const plan of pending) {
    if (plan.stage === 'open' || plan.stage === 'pending') continue;
    for (const { member } of plan.workers)
      if (!accounts.has(member.id)) accounts.set(member.id, personalAccount(namespace, member, since));
  }
  for (let i = 0; i < pending.length; i += 12) {
    const results = await Promise.allSettled(pending.slice(i, i + 12).map(plan =>
      writeOrder(models, evidence, plan, rule, through, accounts)));
    for (const row of results) {
      if (row.status === 'rejected') throw row.reason;
      summary.inserted += row.value;
    }
    onProgress?.(Math.min(i + 12, pending.length), pending.length);
  }
  return summary;
}

module.exports = { seedGiftOrders };
