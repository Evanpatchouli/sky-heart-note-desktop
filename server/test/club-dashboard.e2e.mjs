import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { dashboardOrderStatuses } from '@sky-club/common';
import mongoose from 'mongoose';
import { ClubDashboardService } from '../dist/src/modules/club/club-dashboard.service.js';
import { startClubSystem } from './club-test-system.mjs';

test('运营总览按权限、来源和业务状态汇总，并与订单及资金明细一致', { timeout: 120_000 }, async (t) => {
  const { api, db, administrator, register, seedClub } = await startClubSystem(t, {
    database: 'club_dashboard_e2e', adminUsername: 'dashboard_admin',
    extraFixtures: `
      const { ClubDashboardService } = require('./dist/src/modules/club/club-dashboard.service.js');
      const withNames = ClubDashboardService.prototype.withNames;
      ClubDashboardService.prototype.withNames = async function (rows) {
        for (const row of rows) {
          const userId = row.recipientGameAccount === '筛选后更新派单昵称' ? row.dispatcherUserId :
            row.recipientGameAccount === '筛选后更新老板昵称' ? row.customerUserId : null;
          if (userId) await this.orders.db.collection('users').updateOne({ _id: userId }, { $set: { nickname: '监管新昵称' } });
        }
        return withNames.call(this, rows);
      };
      const projectBatch = ClubDashboardService.prototype.projectBatch;
      ClubDashboardService.prototype.projectBatch = async function (orders, options) {
        const changed = orders.find(order => order.recipientGameAccount === '筛选后更新游戏号');
        if (changed) await this.orders.collection.updateOne({ _id: changed._id }, {
          $set: { recipientGameAccount: '监管新游戏号', updatedAt: new Date() },
        });
        return projectBatch.call(this, orders, options);
      };
    `,
  });
  const dispatcher = await register('dashboard_dispatcher', 'employee');
  const worker = await register('dashboard_worker', 'employee');
  const customer = await register('dashboard_customer', 'client');
  const operations = await register('dashboard_operations', 'admin');
  const finance = await register('dashboard_finance', 'admin');
  for (const actor of [administrator, operations, finance, worker]) await seedClub('member', actor.id, 'active', 'member');

  const get = (app, actor, path, status = 200) => api(app, path, { token: actor.token, status });
  const write = (app, actor, path, body, method = 'POST') => api(app, path, {
    token: actor.token, body, method, status: method === 'POST' ? 201 : 200,
  });
  const dashboardPath = '/admin/club/dashboard';
  const dashboard = (actor = administrator, status) => get('admin', actor, dashboardPath, status);
  const snapshotV2 = (actor = administrator) => get('admin', actor, dashboardPath + '?view=snapshot');
  const period = (actor, startDate, endDate, status = 200) => get('admin', actor,
    dashboardPath + '/analytics?' + new URLSearchParams({ startDate, endDate }), status);
  const list = (query = {}, actor = administrator, status) => get('admin', actor,
    `${dashboardPath}/orders?${new URLSearchParams(query)}`, status);
  const supervisionPath = '/admin/club/supervision/orders';
  const supervision = (query = {}, actor = operations, status) => get('admin', actor,
    `${supervisionPath}?${new URLSearchParams(query)}`, status);
  const detail = (id, actor = administrator, status) => get('admin', actor, `${dashboardPath}/orders/${id}`, status);
  const settlement = (id, actor = administrator, status) => get('admin', actor, `/admin/club/orders/${id}/settlement`, status);
  const metricRows = async (metric, actor) => (await list({ metric }, actor)).items;
  const ids = rows => rows.map(row => row.orderId).sort();
  async function detailRow(id, actor = operations) {
    const { dispatchSegments, suborders, members, reportedGiftTimes, pricing, finance, ...row } = await detail(id, actor);
    return row;
  }

  assert.deepEqual(await dashboard(), {});
  assert.deepEqual(await snapshotV2(), {});
  await period(administrator, '2026-11-01', '2026-11-30', 403);
  await list({}, operations, 403);
  await supervision({}, operations, 403);
  await seedClub('grant', administrator.id, 'CLUB_ORDERS_READ');
  await seedClub('grant', administrator.id, 'CLUB_FINANCE_READ');
  await seedClub('grant', administrator.id, 'CLUB_COMMISSION_MANAGE');
  await seedClub('grant', operations.id, 'CLUB_ORDERS_READ');
  await seedClub('grant', finance.id, 'CLUB_FINANCE_READ');
  await supervision({}, finance, 403);
  for (const query of [{ q: '检索' }, { metric: 'all' }, { customerUserId: 'AB' }, { dispatcherUserId: 'ABCDE' },
    { orderId: 'non-hex' }, { dispatcherNickname: ' ' }, { status: 'attention' }, { source: 'other' }, { pageSize: 101 }]) {
    await supervision(query, operations, 400);
  }
  await supervision({ metric: 'pending_dispatch', q: '检索', dispatcherNickname: '派单' }, operations, 400);
  await write('admin', administrator, '/admin/club/commission-rule', { expectedVersion: 0, clubFeeCents: 5 }, 'PATCH');
  const emptySources = ['client_order', 'direct_dispatch'].map(source => ({
    source, orders: 0, agreedGiftTimes: 0, deliveredGiftTimes: 0, knownReceivedHearts: 0, knownReceivedLines: 0, unknownReceivedLines: 0,
  }));
  const empty = await dashboard();
  assert.deepEqual({ ...empty.operations, sources: empty.operations.sources.toSorted((a, b) => a.source.localeCompare(b.source)) }, {
    pendingOrders: 0, claimableGiftTimes: 0, deliveredGiftTimes: 0, knownReceivedHearts: 0,
    knownReceivedLines: 0, unknownReceivedLines: 0, actionOrders: 0, attentionOrders: 0, sources: emptySources, attention: [],
  });
  assert.deepEqual(empty.finance, { readyOrders: 0, readyNetCents: 0, clubBalanceCents: 0, ready: [] });
  assert.deepEqual(await list(), { items: [], nextCursor: null });
  assert.deepEqual(await list({ page: 2, pageSize: 10 }), { items: [], nextCursor: null, total: 0, page: 2 });
  await list({ page: 0, pageSize: 10 }, administrator, 400);
  await list({ page: 1, pageSize: 101 }, administrator, 400);
  assert.deepEqual(await get('admin', finance, '/admin/club/balance'), { balanceCents: 0, entries: [] });
  assert.deepEqual(await dashboard(operations), { operations: empty.operations });
  assert.deepEqual(await dashboard(finance), { finance: empty.finance });
  assert.deepEqual((await snapshotV2()).orderStats, { statusStats: [], fulfillment: { delivered: 0, agreed: 0 }, topMembers: [] });
  for (const [start, end] of [['2026-02-30', '2026-03-01'], ['2026-03-01', '2026-02-28'], ['2026-01-01', '2026-04-01']]) {
    await period(operations, start, end, 400);
  }
  assert.equal((await period(operations, '2026-01-01', '2026-03-31')).orders.days.length, 90);
  await list({ metric: 'ready_to_close' }, operations, 403);
  await list({ metric: 'claimable' }, finance, 403);
  await list({ metric: 'unknown' }, administrator, 400);
  await list({ status: 'unknown' }, administrator, 400);
  await list({ q: '  ' }, administrator, 400);
  await list({ after: 'invalid' }, administrator, 400);

  const employeeOrders = '/employee/club/orders';
  const clientOrders = '/client/orders';
  const orderPath = id => `${employeeOrders}/${id}`;
  const requested = (recipientGameAccount, requestedGiftTimes) => ({ requestId: randomUUID(), recipientGameAccount, requestedGiftTimes });
  const unassigned = await write('client', customer, clientOrders, requested('尚未分配派单人', 1));
  assert.equal(unassigned.dispatchStatus, 'pending_assignment');
  assert.equal((await detail(unassigned.id)).pendingDispatch, false);
  assert.deepEqual(await metricRows('pending_dispatch'), []);
  assert.equal((await dashboard()).operations.pendingOrders, 0);
  assert.deepEqual(ids(await metricRows('attention', operations)), [unassigned.id]);
  await seedClub('member', dispatcher.id, 'active', 'dispatcher');
  await db.collection('users').updateOne({ _id: dispatcher.id }, { $set: { nickname: '派单昵称.+检索' } });
  await db.collection('users').updateOne({ _id: customer.id }, { $set: { nickname: '老板昵称检索' } });

  const normal = await write('employee', dispatcher, employeeOrders, {
    ...requested('直接派单核对', 4), existingCustomerUserId: customer.id,
  });
  const refused = await write('client', customer, clientOrders, {
    ...requested('客户端拒补停送', 100), dispatcherUserId: dispatcher.id, deliveryPeriodPreference: 'double',
  });
  const pendingRows = await metricRows('pending_dispatch', operations);
  assert.deepEqual(ids(pendingRows), [normal.id, refused.id].sort());
  assert.equal((await dashboard()).operations.pendingOrders, pendingRows.length);
  assert.deepEqual((await list({ metric: 'pending_dispatch', source: 'direct_dispatch' }, operations)).items,
    [await detailRow(normal.id)]);
  const pendingDirect = { metric: 'pending_dispatch', source: 'direct_dispatch' };
  assert.deepEqual(ids((await list({ ...pendingDirect, dispatcherNickname: '派单昵称.+', customerUserId: customer.id.toLowerCase() }, operations)).items), [normal.id]);
  assert.deepEqual((await list({ ...pendingDirect, dispatcherNickname: '老板昵称' }, operations)).items, []);
  assert.deepEqual(ids((await list({ ...pendingDirect, q: '老板昵称' }, operations)).items), [normal.id]);
  assert.deepEqual((await list({ ...pendingDirect, q: '其他值', dispatcherNickname: '派单昵称.+' }, operations)).items, []);
  await list({ ...pendingDirect, dispatcherUserId: 'AB' }, operations, 400);
  assert.deepEqual(ids(await metricRows('attention', operations)), [unassigned.id, normal.id, refused.id].sort());
  const identity = await detail(normal.id, operations);
  assert.deepEqual(identity.suborders, normal.suborders);
  assert.equal(identity.status, 'draft');
  assert.deepEqual((await supervision({ status: 'draft' })).items, [{ ...await detailRow(normal.id), businessType: 'heart_delivery' }]);
  assert.deepEqual(ids((await supervision({ status: 'pending_dispatch' })).items), [refused.id]);
  assert.deepEqual(ids((await supervision({ status: 'pending_assignment' })).items), [unassigned.id]);
  assert.equal(identity.dispatcherNickname, '派单昵称.+检索');
  assert.equal(identity.customerName, '老板昵称检索');
  assert.equal(identity.pricing.ruleVersion, 1);
  assert.equal(identity.pricing.basis, 'gift_times');
  assert.equal(identity.pricing.stage, 'unquoted');
  assert.equal((await detail(normal.id)).pricing.clubFeeCents, 5);
  for (const q of [normal.id.toUpperCase(), '派单昵称.+', dispatcher.id.toLowerCase(), '老板昵称', '直接派单核对']) {
    const result = await list({ q, status: identity.status, source: 'direct_dispatch', metric: 'attention', limit: '1' }, operations);
    assert.deepEqual(ids(result.items), [normal.id]);
    assert.equal(result.nextCursor, null);
  }
  assert.deepEqual((await list({ q: '派单昵称.*' }, operations)).items, []);
  assert.deepEqual((await list({ q: normal.id, status: 'cancelled' }, operations)).items, []);
  await detail(normal.id, finance, 403);
  await detail('0'.repeat(24), operations, 404);
  await settlement(normal.id, operations, 403);
  await get('employee', dispatcher, dashboardPath, 403);

  await write('employee', worker, '/employee/songxinhao', { name: '仪表盘验收送心号' });
  const [personalAccount] = await get('employee', worker, '/employee/songxinhao/linkable');
  const firstDay = '2026-11-20';
  const nextDay = '2026-11-21';
  async function payAndPublish(id, paidGiftTimes, dailyGiftTimes, period, endDate, directed = []) {
    const path = orderPath(id);
    const { quote } = await write('employee', dispatcher, `${path}/pricing`, {
      expectedRevision: 0, ruleVersion: 1, dispatchFeeCents: 5,
      giftSegments: [{ period, paidGiftTimes, dailyGiftTimes, unitPriceCents: 50 }],
    }, 'PATCH');
    await write('employee', dispatcher, `${path}/receipts`, {
      requestId: randomUUID(), pricingRevision: 1, receivedAmountCents: quote.totalAmountCents, receivedAt: '2026-11-19T08:00:00+08:00',
    });
    await write('employee', dispatcher, `${path}/publish`, {
      requestId: randomUUID(), pricingRevision: 1, ruleVersion: 1, commissionReviewRevision: 0,
      giftDispatchSegments: [{ segmentIndex: 0, startDate: firstDay, endDate, openToClaim: true, directed }],
    });
  }
  async function claim(id, dailyGiftTimes) {
    const { shareId } = await write('employee', worker, `/employee/club/gift-claims/${id}`, {
      requestId: randomUUID(), kind: 'public', segmentIndex: 0, dailyGiftTimes,
    });
    const path = `${orderPath(id)}/shares/${shareId}/execution-accounts`;
    const execution = await write('employee', worker, path, { personalAccountId: personalAccount.id });
    return `${path}/${execution.id}/daily-reports`;
  }
  const report = (path, businessDate, period, giftTimes, receivedHearts) => write('employee', worker, path, {
    requestId: randomUUID(), kind: 'daily', businessDate, lines: [{ period, giftTimes, receivedHearts }],
  });

  await payAndPublish(normal.id, 4, 2, 'normal', nextDay);
  const published = (await dashboard()).operations;
  assert.equal(published.pendingOrders, 1);
  assert.equal(published.claimableGiftTimes, 4);
  const claimableRow = await detailRow(normal.id);
  assert.equal(claimableRow.status, 'published');
  assert.equal(claimableRow.claimableGiftTimes, published.claimableGiftTimes);
  assert.deepEqual(await metricRows('claimable', operations), [claimableRow]);
  const normalReports = await claim(normal.id, 2);
  assert.equal((await detail(normal.id, operations)).status, 'in_progress');
  assert.equal((await dashboard()).operations.claimableGiftTimes, 0);
  assert.deepEqual(await metricRows('claimable', operations), []);
  await report(normalReports, firstDay, 'normal', 2, null);
  const firstReport = (await dashboard()).operations;
  assert.deepEqual([firstReport.deliveredGiftTimes, firstReport.knownReceivedHearts, firstReport.knownReceivedLines,
    firstReport.unknownReceivedLines], [2, 0, 0, 1]);
  assert.deepEqual(await metricRows('fulfilled', operations), [await detailRow(normal.id)]);
  assert.deepEqual(await metricRows('received', operations), [await detailRow(normal.id)]);
  assert.deepEqual(ids((await supervision({ status: 'in_progress' })).items), [normal.id]);
  assert.deepEqual((await supervision({ status: 'fulfilled' })).items, []);
  await report(normalReports, nextDay, 'normal', 2, 2);
  const delivered = await detail(normal.id);
  assert.equal(delivered.status, 'fulfilled');
  assert.deepEqual(ids((await supervision({ status: 'fulfilled' })).items), [normal.id]);
  assert.doesNotMatch(JSON.stringify((await supervision({ orderId: normal.id })).items), /"[^"]*Cents":/);
  assert.equal((await supervision({ orderId: normal.id }, administrator)).items[0].receivedAmountCents, 200);
  assert.equal(delivered.reportedGiftTimes, 4);
  assert.equal(delivered.pricing.stage, 'published');
  assert.equal(delivered.pricing.segments[0].unitPriceCents, 50);
  assert.equal(delivered.receivedAmountCents, 200);
  assert.equal(delivered.finance.netReceivedCents, 200);
  const v2Current = await snapshotV2();
  assert.deepEqual(v2Current.orderStats.fulfillment, { delivered: 4, agreed: 4 });
  assert.deepEqual(v2Current.orderStats.topMembers.map(m => [m.userId, m.deliveredGiftTimes, m.knownReceivedHearts, m.ordersCount]),
    [[worker.id, 4, 2, 1]]);
  assert.deepEqual(v2Current.receiptStats, { totalRevenue: 200, averageOrderValue: 200 });
  assert.deepEqual(Object.keys(await snapshotV2(finance)).sort(), ['finance', 'receiptStats']);
  assert.deepEqual(Object.keys(await snapshotV2(operations)).sort(), ['operations', 'orderStats']);
  assert.deepEqual(delivered.dispatchSegments, [{
    segmentIndex: 0, public: true, window: { startDate: firstDay, endDate: nextDay }, period: 'normal', dailyGiftTimes: 2, directed: [],
  }]);
  assert.equal(delivered.pricing.segments[0].dailyGiftTimes, 2);
  assert.deepEqual(delivered.members[0].schedules, [{ segmentIndex: 0, days: [{ startDate: firstDay, endDate: nextDay, dailyGiftTimes: 2 }] }]);
  assert.deepEqual(delivered.members.map(member => [member.userId, member.assigned, member.reportedGiftTimes, member.knownReceivedHearts, member.unknownReceivedLines]),
    [[worker.id, 4, 4, 2, 1]]);
  assert.deepEqual((await dashboard(finance)).finance, {
    readyOrders: 1, readyNetCents: 200, clubBalanceCents: 0, ready: [{ orderId: normal.id, netReceivedCents: 200 }],
  });
  assert.deepEqual(ids(await metricRows('ready_to_close', finance)), [normal.id]);
  const readyMetric = { metric: 'ready_to_close', customerUserId: customer.id };
  assert.deepEqual(ids((await list(readyMetric, finance)).items), [normal.id]);
  assert.deepEqual((await list({ ...readyMetric, customerUserId: dispatcher.id }, finance)).items, []);
  await list(readyMetric, operations, 403);
  assert.equal((await settlement(normal.id, finance)).cash.netReceivedCents, 200);

  async function proposePriceChange(id) {
    await payAndPublish(id, 100, 100, 'double', firstDay);
    await report(await claim(id, 100), firstDay, 'double', 95, 190);
    const path = orderPath(id);
    const shift = { quoteSegment: 1, giftTimes: 5, targetPeriod: 'normal', targetUnitPriceCents: 60 };
    const preview = await write('employee', dispatcher, `${path}/fulfillment/price-preview`, shift);
    return write('employee', dispatcher, `${path}/price-adjustment`, {
      ...shift, requestId: randomUUID(), expectedVersion: preview.adjustmentReview.version, reason: '跨期剩余五次的约定单价',
    });
  }
  const decide = (id, proposal, decision) => write('client', customer, `${clientOrders}/${id}/price-adjustment/decision`, {
    requestId: randomUUID(), adjustmentId: proposal.id, expectedRevision: proposal.revision, decision,
  });
  const recordAdjustmentPayment = (id, adjustment, kind, amountCents) => write('employee', dispatcher,
    `${orderPath(id)}/price-adjustment/payments`, {
      requestId: randomUUID(), adjustmentId: adjustment.id, expectedRevision: adjustment.revision, kind, amountCents,
      occurredAt: '2026-11-21T08:00:00+08:00',
    });
  async function assertAction(id) {
    const row = await detailRow(id);
    assert.ok(row.actionLabel);
    const { operations: snapshot } = await dashboard(operations);
    assert.equal(snapshot.actionOrders, 1);
    assert.deepEqual(snapshot.attention.find(item => item.orderId === id), row);
    assert.deepEqual(await metricRows('action_required', operations), [row]);
    return row.actionLabel;
  }

  const proposal = await proposePriceChange(refused.id);
  const priceAction = await assertAction(refused.id);
  assert.deepEqual(ids((await supervision({ status: 'awaiting_customer' })).items), [refused.id]);
  assert.deepEqual(ids((await supervision({ status: 'in_progress' })).items), []);
  const declined = await decide(refused.id, proposal, 'decline');
  assert.equal(declined.refundDueCents, 250);
  const refundAction = await assertAction(refused.id);
  assert.notEqual(refundAction, priceAction);
  const partiallyRefunded = await recordAdjustmentPayment(refused.id, declined, 'refund', 100);
  assert.equal(await assertAction(refused.id), refundAction);
  const { finance: refundFinance, status: refundStatus } = await detail(refused.id);
  assert.equal(refundStatus, 'refund_pending');
  assert.deepEqual([refundFinance.originalReceivedCents, refundFinance.refundDueCents, refundFinance.refundedCents,
    refundFinance.refundRemainingCents, refundFinance.netReceivedCents], [5000, 250, 100, 150, 4900]);
  assert.deepEqual(refundFinance.changes.map(({ amount, reason, supplementDueCents, refundBasisCents }) =>
    [amount, reason, supplementDueCents, refundBasisCents]), [[5, '跨期剩余五次的约定单价', 50, 250]]);
  await recordAdjustmentPayment(refused.id, partiallyRefunded, 'refund', 150);
  const afterRefund = await dashboard();
  assert.equal(afterRefund.operations.actionOrders, 0);
  assert.deepEqual(await metricRows('action_required', operations), []);
  assert.deepEqual(afterRefund.operations.sources.toSorted((a, b) => a.source.localeCompare(b.source)), [
    { source: 'client_order', orders: 2, agreedGiftTimes: 101, deliveredGiftTimes: 95, knownReceivedHearts: 190, knownReceivedLines: 1, unknownReceivedLines: 0 },
    { source: 'direct_dispatch', orders: 1, agreedGiftTimes: 4, deliveredGiftTimes: 4, knownReceivedHearts: 2, knownReceivedLines: 1, unknownReceivedLines: 1 },
  ]);
  assert.deepEqual([afterRefund.operations.deliveredGiftTimes, afterRefund.operations.knownReceivedHearts,
    afterRefund.operations.knownReceivedLines, afterRefund.operations.unknownReceivedLines], [99, 192, 2, 1]);
  for (const source of afterRefund.operations.sources) {
    const { items: all } = await list({ source: source.source }, operations);
    const { items: fulfilled } = await list({ metric: 'fulfilled', source: source.source }, operations);
    const { items: received } = await list({ metric: 'received', source: source.source }, operations);
    assert.equal(fulfilled.reduce((sum, row) => sum + row.deliveredGiftTimes, 0), source.deliveredGiftTimes);
    assert.equal(all.reduce((sum, row) => sum + row.agreedGiftTimes, 0), source.agreedGiftTimes);
    assert.equal(received.reduce((sum, row) => sum + row.knownReceivedHearts, 0), source.knownReceivedHearts);
    assert.equal(received.reduce((sum, row) => sum + row.unknownReceivedLines, 0), source.unknownReceivedLines);
  }
  assert.deepEqual([afterRefund.finance.readyOrders, afterRefund.finance.readyNetCents], [2, 4950]);
  assert.deepEqual(ids(await metricRows('ready_to_close', finance)), [normal.id, refused.id].sort());
  assert.equal((await settlement(refused.id, finance)).cash.netReceivedCents, 4750);

  const supplemented = await write('client', customer, clientOrders, {
    ...requested('客户端同意补款', 100), dispatcherUserId: dispatcher.id, deliveryPeriodPreference: 'double',
  });
  const supplementProposal = await proposePriceChange(supplemented.id);
  const accepted = await decide(supplemented.id, supplementProposal, 'accept');
  assert.equal(accepted.state, 'awaiting_supplement');
  await assertAction(supplemented.id);
  await recordAdjustmentPayment(supplemented.id, accepted, 'supplement', 50);
  assert.equal((await dashboard()).operations.actionOrders, 0);
  assert.deepEqual(await metricRows('action_required', operations), []);
  assert.equal((await settlement(supplemented.id, finance)).cash.supplementReceivedCents, 50);

  const newerPending = await write('client', customer, clientOrders, {
    ...requested('尚未派发的分页订单', 1), dispatcherUserId: dispatcher.id,
  });
  assert.deepEqual(ids(await metricRows('pending_dispatch', operations)), [newerPending.id]);
  const firstPage = await list({ metric: 'received', source: 'client_order', limit: '1' }, operations);
  assert.equal(firstPage.items.length, 1);
  assert.ok(firstPage.nextCursor);
  const secondPage = await list({ metric: 'received', source: 'client_order', limit: '1', after: firstPage.nextCursor }, operations);
  assert.deepEqual(ids([...firstPage.items, ...secondPage.items]), [refused.id, supplemented.id].sort());
  assert.equal(secondPage.nextCursor, null);
  for (const item of [...firstPage.items, ...secondPage.items]) assert.deepEqual(item, await detailRow(item.orderId));

  for (const [id, clubBalanceCents, readyNetCents] of [[normal.id, 20, 4750], [refused.id, 495, 0]]) {
    const { finalCalculation } = await settlement(id, finance);
    await write('employee', dispatcher, `${orderPath(id)}/settlement/close`, { requestId: randomUUID(), calculationId: finalCalculation.id });
    const financial = (await dashboard(finance)).finance;
    assert.equal(financial.clubBalanceCents, clubBalanceCents);
    assert.equal(financial.readyNetCents, readyNetCents);
    const readyIds = readyNetCents ? [refused.id] : [];
    assert.equal(financial.readyOrders, readyIds.length);
    assert.deepEqual(ids(financial.ready), readyIds);
    assert.deepEqual(ids(await metricRows('ready_to_close', finance)), readyIds);
    const balance = await get('admin', finance, '/admin/club/balance');
    assert.equal(financial.clubBalanceCents, balance.balanceCents);
    assert.deepEqual(balance.entries.filter(entry => entry.orderId === id).map(entry => entry.calculationId), [finalCalculation.id]);
  }
  assert.deepEqual(ids((await supervision({ status: 'closed' })).items), [normal.id, refused.id].sort());
  assert.deepEqual((await supervision({ status: 'fulfilled' })).items, []);
  assert.ok((await metricRows('fulfilled', operations)).some(row => row.orderId === normal.id && row.status === 'closed'));

  // Current order creation uses gift times. Restore an order in the historical heart-based format.
  const legacyOrderId = new mongoose.Types.ObjectId();
  const legacyId = legacyOrderId.toHexString();
  const legacyOrders = db.collection('club_orders');
  const legacyPublishedAt = new Date('2026-11-04T11:40:00Z');
  const legacySegments = [{ period: 'normal', hearts: 4, unitPriceCents: 50 }];
  await legacyOrders.insertOne({
    _id: legacyOrderId, clubId: 'club', source: 'direct_dispatch', businessType: 'heart_delivery',
    createdByUserId: dispatcher.id, dispatcherUserId: dispatcher.id, dispatcherAssignment: 'creator',
    requestId: randomUUID(), recipientGameAccount: '历史按颗价差', customerLabel: '旧单线下老板', customerLinkStatus: 'pending_verification',
    dispatchStatus: 'published', publishedAt: legacyPublishedAt, createdAt: legacyPublishedAt, shares: [],
    heartDelivery: { requestedHearts: 4 },
    dispatchPricing: { revision: 1, version: 1, basis: 'received_hearts', dispatchFeeCents: 5, clubFeeCents: 5, segments: legacySegments },
    allocation: { requestId: randomUUID(), publicHearts: 4, publicRemainingHearts: 4, directed: [] },
    receipt: {
      requestId: randomUUID(), pricingRevision: 1, receivedAt: legacyPublishedAt, recordedAt: legacyPublishedAt,
      receivedAmountCents: 200, recordedByUserId: dispatcher.id, receivedByUserId: dispatcher.id,
      quote: { revision: 1, segments: legacySegments, heartsAmountCents: 200, totalAmountCents: 200 },
    },
  });
  assert.equal((await detail(legacyId, operations)).actionLabel, null);
  assert.deepEqual(ids((await list({ q: '旧单线下老板' }, operations)).items), [legacyId]);
  const legacyShift = { quoteSegment: 1, hearts: 2, targetPeriod: 'double', targetUnitPriceCents: 60 };
  const legacyAdjustment = `${orderPath(legacyId)}/historical-price-adjustment`;
  const legacyPreview = () => write('employee', dispatcher, `${orderPath(legacyId)}/fulfillment/historical-price-preview`, legacyShift);
  const manualPreview = await legacyPreview();
  const legacyReview = await write('employee', dispatcher, `${legacyAdjustment}/reviews`, {
    requestId: randomUUID(), expectedVersion: manualPreview.manualReviewVersion, reason: '旧单需先核对客户归属', shift: legacyShift,
  });
  assert.equal(await assertAction(legacyId), '改价待人工核对');
  const historicalDetail = await detail(legacyId, operations);
  assert.equal(historicalDetail.priceUnit, 'hearts');
  assert.deepEqual(historicalDetail.dispatchSegments, [{ segmentIndex: 0, public: true, directed: [] }]);
  assert.equal(historicalDetail.pricing.segments[0].dailyGiftTimes, undefined);
  assert.equal((await detail(legacyId)).finance.quoteCents, 200);
  assert.equal((await detail(legacyId)).finance.hasSettlement, true);
  assert.equal((await settlement(legacyId, finance)).orderId, legacyId);

  await legacyOrders.updateOne({ _id: legacyOrderId }, { $set: { customerUserId: customer.id, customerLinkStatus: 'verified' } });
  const formalPreview = await legacyPreview();
  const legacyProposal = await write('employee', dispatcher, legacyAdjustment, {
    ...legacyShift, requestId: randomUUID(), expectedVersion: formalPreview.adjustmentReview.version, reason: '客户已确认旧单归属',
  });
  assert.equal(await assertAction(legacyId), '改价待确认');
  const legacyAccepted = await write('client', customer, `${clientOrders}/${legacyId}/historical-price-adjustment/decision`, {
    requestId: randomUUID(), adjustmentId: legacyProposal.id, expectedRevision: legacyProposal.revision, decision: 'accept',
  });
  assert.equal(await assertAction(legacyId), '改价待补款');
  await write('employee', dispatcher, `${legacyAdjustment}/payments`, {
    requestId: randomUUID(), adjustmentId: legacyProposal.id, expectedRevision: legacyAccepted.revision,
    kind: 'supplement', amountCents: 20, occurredAt: '2026-11-05T08:00:00+08:00',
  });
  assert.equal((await legacyOrders.findOne({ _id: legacyOrderId })).priceAdjustmentReviews[0].id, legacyReview.id);
  assert.equal((await detail(legacyId, operations)).actionLabel, null);
  assert.equal((await detail(legacyId)).finance.supplementReceivedCents, 20);
  assert.deepEqual(await metricRows('action_required', operations), []);

  const partitioned = await Promise.all(Object.keys(dashboardOrderStatuses).map(async status => {
    const { items, total } = await supervision({ status, page: 1, pageSize: 20 });
    assert.equal(total, items.length);
    assert.ok(items.every(item => item.status === status));
    return items;
  }));
  assert.deepEqual(ids(partitioned.flat()), ids((await supervision()).items));

  const opsOnly = await dashboard(operations);
  assert.deepEqual(Object.keys(opsOnly), ['operations']);
  assert.deepEqual(opsOnly.operations, (await dashboard()).operations);
  assert.deepEqual([opsOnly.operations.deliveredGiftTimes, opsOnly.operations.knownReceivedHearts,
    opsOnly.operations.unknownReceivedLines], [194, 382, 1]);
  assert.doesNotMatch(JSON.stringify([opsOnly, await list({}, operations), await detail(refused.id, operations)]), /"[^"]*Cents":/);
  await settlement(refused.id, operations, 403);
  await seedClub('revoke', administrator.id, 'CLUB_FINANCE_READ');
  assert.deepEqual(await dashboard(), opsOnly);
  await list({ metric: 'ready_to_close' }, administrator, 403);
  await get('admin', administrator, '/admin/club/balance', 403);
  await seedClub('revoke', administrator.id, 'CLUB_ORDERS_READ');
  assert.deepEqual(await dashboard(), {});
  await list({}, administrator, 403);
  await detail(normal.id, administrator, 403);

  const sampledOrders = [];
  const sampledReports = [];
  const sampledIds = [];
  for (let i = 0; i < 500; i++) {
    const _id = new mongoose.Types.ObjectId();
    const source = i % 2 ? 'direct_dispatch' : 'client_order';
    const published = i % 4 < 2;
    const accountName = `批量核验汇总-${i}`;
    const order = {
      _id, clubId: 'club', source, businessType: 'heart_delivery', createdByUserId: dispatcher.id,
      requestId: randomUUID(), dispatcherUserId: dispatcher.id, customerUserId: customer.id, customerLinkStatus: 'verified',
      recipientGameAccount: accountName, dispatchStatus: published ? 'published' : 'pending', createdAt: legacyPublishedAt,
      heartDelivery: { requestedGiftTimes: 4 }, shares: [],
    };
    if (published) {
      const window = { startDate: firstDay, endDate: firstDay };
      const shares = [dispatcher.id, worker.id].map((userId, index) => {
        const giftTimes = index + 1;
        const reportId = new mongoose.Types.ObjectId();
        const shareId = new mongoose.Types.ObjectId();
        sampledReports.push({
          _id: reportId, originalId: reportId, orderId: _id, userId, shareId, accountId: new mongoose.Types.ObjectId(),
          accountName, businessDate: firstDay, requestId: randomUUID(), version: 1, submittedAt: legacyPublishedAt,
          kind: 'daily', priceUnit: 'gift_times', lines: [{ period: 'normal', giftTimes, receivedHearts: index ? null : 1 }],
        });
        return { id: shareId.toHexString(), userId, kind: index ? 'public' : 'directed', giftTimes, dailyGiftTimes: giftTimes,
          ...window, days: [{ ...window, dailyGiftTimes: giftTimes }] };
      });
      order.dispatchPricing = { priceUnit: 'gift_times', basis: 'gift_times', version: 1, revision: 1,
        dispatchFeeCents: 5, clubFeeCents: 5, segments: [], giftSegments: [{ period: 'normal', paidGiftTimes: 4, dailyGiftTimes: 4, unitPriceCents: 50 }] };
      order.publishedAt = legacyPublishedAt;
      order.giftDispatch = { segments: [{ ...window, segmentIndex: 0, openToClaim: true, shares,
        offers: [{ ...shares[0], id: new mongoose.Types.ObjectId().toHexString(), accepted: true }] }] };
    } else if (source === 'direct_dispatch') sampledIds.push(_id.toHexString());
    sampledOrders.push(order);
  }
  await legacyOrders.insertMany(sampledOrders);
  await db.collection('club_daily_reports').insertMany(sampledReports);
  const progressDetail = await detail(sampledOrders[0]._id, operations);
  assert.deepEqual(progressDetail.members.map(member => [member.userId, member.assigned, member.reportedGiftTimes, member.knownReceivedHearts, member.unknownReceivedLines]),
    [[dispatcher.id, 1, 1, 1, 0], [worker.id, 2, 2, 0, 1]]);
  assert.deepEqual(progressDetail.dispatchSegments[0].directed,
    [{ userId: dispatcher.id, nickname: '派单昵称.+检索', amount: 1, accepted: true }]);

  await seedClub('grant', administrator.id, 'CLUB_ORDERS_READ');
  await seedClub('grant', administrator.id, 'CLUB_FINANCE_READ');
  const startedAt = performance.now();
  const { operations: largeDashboard, finance: largeFinance } = await dashboard();
  const dashboardMs = performance.now() - startedAt;
  assert.ok(dashboardMs < 8_000, `500 笔订单仪表盘耗时 ${dashboardMs.toFixed()} ms`);
  assert.equal(largeDashboard.attention.length, 6);
  assert.equal(largeDashboard.attentionOrders, opsOnly.operations.attentionOrders + 250);
  assert.equal(largeDashboard.deliveredGiftTimes, opsOnly.operations.deliveredGiftTimes + 750);
  assert.equal(largeDashboard.unknownReceivedLines, opsOnly.operations.unknownReceivedLines + 250);
  assert.ok(largeFinance.ready.length <= 6);
  const v2Start = performance.now();
  const largeSnapshot = await snapshotV2();
  const v2Ms = performance.now() - v2Start;
  assert.ok(v2Ms < 8_000, `500 笔订单驾驶舱快照耗时 ${v2Ms.toFixed()} ms`);
  assert.equal(largeSnapshot.orderStats.fulfillment.delivered, largeDashboard.deliveredGiftTimes);
  assert.equal(largeSnapshot.orderStats.topMembers.reduce((sum, row) => sum + row.deliveredGiftTimes, 0), largeDashboard.deliveredGiftTimes);
  t.diagnostic(`500 笔增量样单的 V2 快照 ${v2Ms.toFixed()} ms`);
  const paginatedIds = [];
  let after;
  const searchStartedAt = performance.now();
  do {
    const query = { q: '批量核验汇总', metric: 'attention', source: 'direct_dispatch', status: 'pending_dispatch', limit: '20' };
    const page = await list({ ...query, ...(after ? { after } : {}) }, operations);
    assert.ok(page.items.length <= 20);
    paginatedIds.push(...ids(page.items));
    after = page.nextCursor;
  } while (after);
  const searchMs = performance.now() - searchStartedAt;
  assert.deepEqual(paginatedIds.sort(), sampledIds.sort());
  t.diagnostic(`500 笔订单、500 条日报的仪表盘 ${dashboardMs.toFixed()} ms，组合搜索遍历 ${paginatedIds.length} 笔共 ${searchMs.toFixed()} ms`);

  const search = { q: '批量核验汇总', source: 'direct_dispatch' };
  const lastSearchPage = await list({ ...search, page: 13, pageSize: 20 }, operations);
  const expectedSearch = sampledOrders.filter(order => order.source === search.source).map(order => order._id.toHexString()).toSorted().reverse();
  assert.equal(lastSearchPage.total, expectedSearch.length);
  assert.deepEqual(lastSearchPage.items.map(row => row.orderId), expectedSearch.slice(240));
  const derived = await list({ ...search, metric: 'attention', status: 'pending_dispatch', page: 6, pageSize: 20 }, operations);
  assert.equal(derived.total, sampledIds.length);
  assert.deepEqual(derived.items.map(row => row.orderId), sampledIds.toReversed().slice(100, 120));
  assert.doesNotMatch(JSON.stringify(derived.items), /"[^"]*Cents":/);
  const beyond = await list({ ...search, page: 14, pageSize: 20 }, operations);
  assert.equal(beyond.total, expectedSearch.length);
  assert.deepEqual(beyond.items, []);

  const memberPath = '/admin/club/members';
  const memberRecords = (query, actor = administrator, status) => get('admin', actor,
    `${memberPath}/${dispatcher.id}/orders?${new URLSearchParams({ business: 'heart_delivery', responsibility: 'dispatcher', source: 'direct_dispatch', ...query })}`, status);
  await memberRecords({ page: 1 }, operations, 403);
  await seedClub('grant', administrator.id, 'CLUB_MEMBERS_MANAGE');
  const memberQuery = new URLSearchParams({ q: '.+检索', dispatcher: 'marked', sort: 'dispatcher-desc', page: 1, pageSize: 10 });
  const memberPage = await get('admin', administrator, `${memberPath}?${memberQuery}`);
  assert.equal(memberPage.total, 1);
  assert.equal(memberPage.items[0].userId, dispatcher.id);
  const [memberFirst, memberSecond] = await Promise.all([memberRecords({ limit: 10 }), memberRecords({ page: 2, pageSize: 10 })]);
  assert.ok(memberSecond.total >= expectedSearch.length);
  assert.deepEqual(memberSecond.items, (await memberRecords({ limit: 10, after: memberFirst.nextCursor })).items);
  assert.ok(memberSecond.items.every(item => item.source === 'direct_dispatch'));

  const snapshot = query => get('admin', administrator, `/admin/club/dispatch-pricing?${new URLSearchParams({ source: 'direct_dispatch', basis: 'gift_times', version: 1, ...query })}`);
  const snapshotFirst = await snapshot({ limit: 10 });
  const snapshotSecond = await snapshot({ page: 2, pageSize: 10 });
  assert.ok(snapshotSecond.total >= 125);
  assert.deepEqual(snapshotSecond.items, (await snapshot({ limit: 10, after: snapshotFirst.nextCursor })).items);
  assert.ok(snapshotSecond.items.every(item => item.source === 'direct_dispatch' && item.basis === 'gift_times' && item.version === 1));

  const scheduled = await write('employee', dispatcher, employeeOrders, {
    ...requested('核对团员每日排期', 10), existingCustomerUserId: customer.id,
  });
  const directedDays = [{ startDate: firstDay, endDate: firstDay, dailyGiftTimes: 3 }];
  await payAndPublish(scheduled.id, 10, 5, 'normal', nextDay, [{ userId: dispatcher.id, ...directedDays[0] }]);
  const unclaimed = await detail(scheduled.id, operations);
  assert.equal(unclaimed.pricing.segments[0].dailyGiftTimes, 5);
  assert.deepEqual(unclaimed.dispatchSegments[0].directed, [{
    userId: dispatcher.id, nickname: '派单昵称.+检索', amount: 3, accepted: false, pendingSchedule: directedDays,
  }]);
  const claims = `/employee/club/gift-claims/${scheduled.id}`;
  const offer = (await get('employee', dispatcher, claims)).segments[0].offers[0];
  await write('employee', dispatcher, claims, { requestId: randomUUID(), kind: 'directed', segmentIndex: 0, offerId: offer.id });
  await write('employee', worker, claims, { requestId: randomUUID(), kind: 'public', segmentIndex: 0, dailyGiftTimes: 5 });
  const acceptedSchedule = await detail(scheduled.id, operations);
  assert.deepEqual(Object.fromEntries(acceptedSchedule.members.map(member => [member.userId, [member.assigned, member.schedules]])), {
    [dispatcher.id]: [3, [{ segmentIndex: 0, days: directedDays }]],
    [worker.id]: [7, [{ segmentIndex: 0, days: [
      { startDate: firstDay, endDate: firstDay, dailyGiftTimes: 2 },
      { startDate: nextDay, endDate: nextDay, dailyGiftTimes: 5 },
    ] }]],
  });
  assert.equal(acceptedSchedule.dispatchSegments[0].directed[0].pendingSchedule, undefined);
  assert.doesNotMatch(JSON.stringify(acceptedSchedule), /"[^"]*Cents":/);

  await t.test('监管字段只匹配各自显示值，并在组合筛选后分页', async () => {
    const fixtureId = (prefix, suffix) => new mongoose.Types.ObjectId(prefix + suffix.padStart(20, '0'));
    const confirmed = fixtureId('65ab', '5');
    const historical = fixtureId('65ab', '3');
    const swapped = fixtureId('65ab', '4');
    const staged = fixtureId('65ab', '2');
    const elsewhere = fixtureId('65aa', 'f');
    const crossClub = fixtureId('65ab', '6');
    const fixture = (_id, properties = {}) => ({
      _id, clubId: 'club', source: 'direct_dispatch', businessType: 'heart_delivery', createdByUserId: dispatcher.id,
      requestId: randomUUID(), recipientGameAccount: 'Scope.+Player', customerLinkStatus: 'pending_verification',
      selectedCustomerUserId: customer.id, dispatcherUserId: dispatcher.id, dispatchStatus: 'pending',
      createdAt: legacyPublishedAt, heartDelivery: { requestedGiftTimes: 1 }, shares: [], ...properties,
    });
    await legacyOrders.insertMany([
      fixture(confirmed, { customerUserId: customer.id, selectedCustomerUserId: dispatcher.id,
        customerLabel: 'Legacy.+Boss', newCustomerNickname: 'SupersededAlias' }),
      fixture(historical, { dispatchStatus: 'draft' }),
      fixture(swapped, { customerUserId: dispatcher.id, dispatcherUserId: customer.id }),
      fixture(staged, { customerUserId: null, newCustomerNickname: 'Staged.+Boss', recipientGameAccount: 'Legacy.+Boss' }),
      fixture(elsewhere),
      fixture(crossClub, { clubId: 'test_club' }),
    ]);
    const prefix = { orderId: '65AB' };
    const matching = async query => ids((await supervision({ ...prefix, ...query })).items);
    const expected = (...orderIds) => orderIds.map(String).sort();
    assert.deepEqual(await matching({ customerUserId: ` ${customer.id.toLowerCase()} ` }), expected(confirmed, historical, staged));
    assert.deepEqual(await matching({ customerUserId: dispatcher.id }), expected(swapped));
    assert.deepEqual(await matching({ dispatcherUserId: customer.id.toLowerCase() }), expected(swapped));
    assert.deepEqual(await matching({ dispatcherUserId: dispatcher.id.toLowerCase() }), expected(confirmed, historical, staged));
    assert.deepEqual(await matching({ customerName: '老板昵称' }), expected(historical));
    assert.deepEqual(await matching({ dispatcherNickname: '老板昵称' }), expected(swapped));
    assert.deepEqual(await matching({ customerName: '派单昵称.+' }), expected(swapped));
    assert.deepEqual(await matching({ dispatcherNickname: '派单昵称.+' }), expected(confirmed, historical, staged));
    assert.deepEqual(await matching({ customerName: 'legacy.+BOSS' }), expected(confirmed));
    assert.deepEqual(await matching({ customerName: 'SupersededAlias' }), []);
    assert.deepEqual(await matching({ customerName: 'staged.+BOSS' }), expected(staged));
    assert.deepEqual(await matching({ recipientGameAccount: 'legacy.+BOSS' }), expected(staged));
    assert.deepEqual(await matching({ recipientGameAccount: 'scope.*' }), []);
    assert.deepEqual(await matching({ dispatcherNickname: '派单昵称.*' }), []);
    assert.deepEqual(await matching({ customerName: 'legacy.*' }), []);
    assert.deepEqual(await matching({ orderId: String(confirmed).toUpperCase(), source: 'direct_dispatch', status: 'pending_dispatch',
      customerUserId: customer.id, dispatcherUserId: dispatcher.id, customerName: 'legacy.+', dispatcherNickname: '派单昵称.+',
      recipientGameAccount: 'scope.+player' }), expected(confirmed));
    assert.deepEqual(await matching({ orderId: String(confirmed).slice(2) }), []);
    assert.deepEqual(await matching({ ...prefix, source: 'client_order' }), []);

    const filters = { ...prefix, customerUserId: customer.id, dispatcherNickname: '派单昵称.+', recipientGameAccount: 'scope.+' };
    const first = await supervision({ ...filters, page: 1, pageSize: 1 });
    assert.deepEqual([first.total, first.page, first.nextCursor, ids(first.items)], [2, 1, String(confirmed), expected(confirmed)]);
    const second = await supervision({ ...filters, page: 2, pageSize: 1 });
    assert.deepEqual([second.total, second.page, second.nextCursor, ids(second.items)], [2, 2, null, expected(historical)]);
    const cursor = await supervision({ ...filters, limit: 1, after: first.nextCursor });
    assert.deepEqual(cursor, { items: second.items, nextCursor: null });
    assert.deepEqual(await supervision({ ...filters, after: String(historical), limit: 1 }), { items: [], nextCursor: null });
    const statusPage = await supervision({ ...filters, status: 'draft', page: 1, pageSize: 1 });
    assert.deepEqual([statusPage.total, statusPage.nextCursor, ids(statusPage.items)], [1, null, expected(historical)]);
    for (const row of [...first.items, ...second.items]) {
      assert.deepEqual(row, { ...await detailRow(row.orderId), businessType: 'heart_delivery' });
    }
    assert.deepEqual(ids((await list({ metric: 'pending_dispatch', q: String(historical) }, operations)).items), expected(historical));

    const changingDispatcher = fixtureId('65ac', '1');
    const changingCustomer = fixtureId('65ac', '2');
    const changingAccount = fixtureId('65ac', '3');
    await legacyOrders.insertMany([
      fixture(changingDispatcher, { recipientGameAccount: '筛选后更新派单昵称' }),
      fixture(changingCustomer, { recipientGameAccount: '筛选后更新老板昵称' }),
      fixture(changingAccount, { recipientGameAccount: '筛选后更新游戏号' }),
    ]);
    for (const [order, field, previous, current, status] of [
      [changingDispatcher, 'dispatcherNickname', '派单昵称', '监管新昵称'],
      [changingCustomer, 'customerName', '老板昵称', '监管新昵称', 'pending_dispatch'],
      [changingAccount, 'recipientGameAccount', '筛选后更新游戏号', '监管新游戏号'],
    ]) {
      const query = { orderId: String(order), page: 1, pageSize: 1, ...(status ? { status } : {}) };
      assert.deepEqual(await supervision({ ...query, [field]: previous }), { items: [], nextCursor: null, total: 0, page: 1 });
      const currentPage = await supervision({ ...query, [field]: current });
      assert.equal(currentPage.total, 1);
      assert.equal(currentPage.items[0][field], current);
    }
  });

  await t.test('驾驶舱按北京自然日匹配创建与原始收款，按权限及俱乐部隔离', async () => {
    const start = '2020-04-05', end = '2020-04-07';
    const first = new Date('2020-04-04T16:00:00Z');
    const last = new Date('2020-04-07T15:59:59.999Z');
    const after = new Date('2020-04-07T16:00:00Z');
    const before = new Date(first.getTime() - 1);
    const row = (createdAt, extra = {}) => ({
      clubId: 'club', businessType: 'heart_delivery', source: 'direct_dispatch', dispatchStatus: 'draft',
      createdByUserId: dispatcher.id, requestId: randomUUID(), recipientGameAccount: '同一游戏号', createdAt,
      dispatcherUserId: dispatcher.id, heartDelivery: { requestedGiftTimes: 1 }, ...extra,
    });
    const beforeReceipts = (await snapshotV2(finance)).receiptStats;
    const previousReceiptCount = await legacyOrders.countDocuments({ clubId: 'club', 'receipt.receivedAmountCents': { $type: 'number' } });
    const { insertedIds } = await legacyOrders.insertMany([
      row(first, { dispatchStatus: 'published', publishedAt: first, shares: [{ _id: new mongoose.Types.ObjectId(), userId: worker.id, hearts: 1 }],
        receipt: { receivedAt: last, receivedAmountCents: 260, receivedCents: 180 } }),
      row(last, { dispatcherUserId: '', recipientGameAccount: '另一游戏号' }),
      row(before, { receipt: { receivedAt: first, receivedCents: 140 } }),
      row(after, { receipt: { receivedAt: after, receivedAmountCents: 100 } }),
      row(first, { clubId: 'another_club', receipt: { receivedAt: first, receivedAmountCents: 9000 } }),
      row(before, { heartDelivery: { requestedHearts: 2 }, receipt: { receivedCents: 320 } }),
    ]);
    const services = db.collection('club_service_orders');
    await services.insertMany(['daily_run', 'companionship'].map(businessType => ({
      clubId: 'club', businessType, createdAt: first, createdByUserId: dispatcher.id, requestId: randomUUID(), source: 'direct_dispatch',
    })));
    await services.insertOne({ clubId: 'another_club', businessType: 'daily_run', createdAt: first });
    const all = await period(administrator, start, end);
    const snapshotWithHistory = await snapshotV2();
    const total = beforeReceipts.totalRevenue + 260 + 140 + 100 + 320;
    assert.deepEqual(snapshotWithHistory.receiptStats, { totalRevenue: total, averageOrderValue: Math.round(total / (previousReceiptCount + 4)) });
    assert.deepEqual((await snapshotV2(operations)).orderStats, snapshotWithHistory.orderStats);
    for (const [index, amount] of [[0, 260], [2, 140], [5, 320]]) {
      const history = await detail(insertedIds[index]);
      assert.equal(history.receivedAmountCents, amount);
      assert.equal(history.finance.originalReceivedCents, amount);
      assert.equal(history.finance.netReceivedCents, null);
      assert.equal(history.finance.hasSettlement, false);
      assert.equal((await detail(insertedIds[index], operations)).finance, undefined);
    }
    assert.deepEqual(all.orders.days, [
      { date: start, newOrders: 1, publishedOrders: 1 }, { date: '2020-04-06', newOrders: 0, publishedOrders: 0 },
      { date: end, newOrders: 1, publishedOrders: 0 },
    ]);
    assert.deepEqual(all.orders.hours, [{ weekday: 2, hour: 23, count: 1 }, { weekday: 7, hour: 0, count: 1 }]);
    assert.deepEqual(all.orders.businesses, [{ businessType: 'heart_delivery', count: 2 },
      { businessType: 'daily_run', count: 1 }, { businessType: 'companionship', count: 1 }]);
    assert.deepEqual(all.orders.funnel, { created: 2, assigned: 1, published: 1, claimed: 1 });
    assert.deepEqual(all.orders.dispatchers.map(m => [m.userId, m.count]), [[dispatcher.id, 1]]);
    assert.deepEqual(new Set(all.orders.accounts.map(a => a.account)), new Set(['同一游戏号', '另一游戏号']));
    assert.deepEqual(all.finance.days, [
      { date: start, receivedCents: 140, receiptCount: 1 }, { date: '2020-04-06', receivedCents: 0, receiptCount: 0 },
      { date: end, receivedCents: 260, receiptCount: 1 },
    ]);
    const limitedOrders = await period(operations, start, end);
    const limitedFinance = await period(finance, start, end);
    assert.deepEqual(limitedOrders, { startDate: start, endDate: end, orders: all.orders });
    assert.deepEqual(limitedFinance, { startDate: start, endDate: end, finance: all.finance });
    await get('employee', worker, dashboardPath + '/analytics?startDate=' + start + '&endDate=' + end, 403);
  });
});

test('订单监管按业务、来源和状态跨集合筛选并在同一结果中分页', { timeout: 120_000 }, async t => {
  const { api, db, administrator, register, seedClub } = await startClubSystem(t, {
    database: 'club_supervision_mixed_e2e', adminUsername: 'mixed_admin',
  });
  const customer = await register('mixed_customer', 'client');
  const dispatcher = await register('mixed_dispatcher', 'employee');
  const worker = await register('mixed_worker', 'employee');
  const operations = await register('mixed_operations', 'admin');
  const finance = await register('mixed_finance', 'admin');
  for (const actor of [administrator, operations, finance, worker]) await seedClub('member', actor.id, 'active', 'member');
  for (const permission of ['CLUB_ORDERS_READ', 'CLUB_FINANCE_READ']) await seedClub('grant', administrator.id, permission);
  await seedClub('grant', operations.id, 'CLUB_ORDERS_READ');
  await seedClub('grant', finance.id, 'CLUB_FINANCE_READ');
  const customerName = 'Boss.+混合';
  const dispatcherNickname = 'Dispatcher.+混合';
  for (const [actor, nickname] of [[customer, customerName], [dispatcher, dispatcherNickname]]) {
    await db.collection('users').updateOne({ _id: actor.id }, { $set: { nickname } });
  }

  const post = (app, actor, path, body = {}) => api(app, path, {
    token: actor.token, method: 'POST', status: 201, body: { requestId: randomUUID(), ...body },
  });
  const service = (app, actor, order, action, body) => post(app, actor, `/${app}/club/service-orders/${order.id}/${action}`, body);
  const supervisionPath = '/admin/club/supervision/orders';
  const list = (query = {}, actor = operations, status = 200) => api('admin', `${supervisionPath}?${new URLSearchParams(query)}`, {
    token: actor.token, status,
  });
  const ids = ({ items }) => items.map(row => row.orderId);
  const now = Date.now();
  const startDate = new Date(now - 2 * 86_400_000).toISOString().slice(0, 10);
  const slotMs = 30 * 60_000;
  const slotStart = Math.floor((now - 86_400_000) / slotMs) * slotMs;
  const scheduledStartAt = new Date(slotStart).toISOString();
  const occurredAt = new Date(now - 100_000).toISOString();
  const serviceDescription = '混合监管回归的服务详情';
  const dailyInput = { businessType: 'daily_run', startDate, units: 2, serviceDescription };
  const waiting = await post('client', customer, '/client/club/service-orders', {
    ...dailyInput, recipientGameAccount: '等待分配',
  });
  assert.equal(waiting.status, 'pending_assignment');
  await seedClub('member', dispatcher.id, 'active', 'dispatcher');
  const clientHeart = await post('client', customer, '/client/orders', {
    recipientGameAccount: '送心客户端', requestedGiftTimes: 2, dispatcherUserId: dispatcher.id,
  });
  const daily = await post('client', customer, '/client/club/service-orders', {
    ...dailyInput, recipientGameAccount: 'Daily.+Player', dispatcherUserId: dispatcher.id,
  });
  const directHeart = await post('employee', dispatcher, '/employee/club/orders', {
    recipientGameAccount: '送心直接派单', requestedGiftTimes: 2, existingCustomerUserId: customer.id,
  });
  const companionship = await post('employee', dispatcher, '/employee/club/service-orders', {
    businessType: 'companionship', recipientGameAccount: 'Play.+Player', scheduledStartAt, units: 1, serviceDescription,
    customerUserId: customer.id,
  });

  const orderCollection = db.collection('club_service_orders');
  const serviceFixture = await orderCollection.findOne({ _id: new mongoose.Types.ObjectId(daily.id) });
  await orderCollection.insertOne({ ...serviceFixture, _id: new mongoose.Types.ObjectId(), clubId: 'another_club' });
  const ordered = [companionship.id, directHeart.id, daily.id, clientHeart.id, waiting.id];
  assert.deepEqual(ids(await list()), ordered);
  for (const [page, expected] of [[1, ordered.slice(0, 2)], [2, ordered.slice(2, 4)], [3, ordered.slice(4)], [4, []]]) {
    const result = await list({ page, pageSize: 2 });
    assert.deepEqual([result.total, result.page, ids(result)], [5, page, expected]);
  }
  const first = await list({ limit: 2 });
  assert.deepEqual([ids(first), first.nextCursor], [ordered.slice(0, 2), directHeart.id]);
  assert.deepEqual(ids(await list({ after: first.nextCursor, limit: 2 })), ordered.slice(2, 4));
  for (const [businessType, expected] of [
    ['heart_delivery', [directHeart.id, clientHeart.id]], ['daily_run', [daily.id, waiting.id]], ['companionship', [companionship.id]],
  ]) {
    const result = await list({ businessType, page: 1, pageSize: 20 });
    assert.deepEqual([result.total, ids(result)], [expected.length, expected]);
    assert.ok(result.items.every(row => row.businessType === businessType));
  }
  assert.deepEqual(ids(await list({ source: 'direct_dispatch' })), [companionship.id, directHeart.id]);
  assert.deepEqual(ids(await list({ source: 'client_order' })), [daily.id, clientHeart.id, waiting.id]);
  assert.deepEqual(ids(await list({ status: 'pending_assignment' })), [waiting.id]);
  assert.deepEqual(ids(await list({ status: 'pending_dispatch', businessType: 'companionship', source: 'direct_dispatch' })), [companionship.id]);
  assert.deepEqual(ids(await list({ businessType: 'companionship', status: 'awaiting_supplement' })), []);

  const identity = { customerUserId: customer.id.toLowerCase(), customerName: 'boss.+',
    dispatcherUserId: dispatcher.id.toLowerCase(), dispatcherNickname: 'dispatcher.+', recipientGameAccount: '.+player' };
  assert.deepEqual(ids(await list(identity)), [companionship.id, daily.id]);
  assert.deepEqual(ids(await list({ ...identity, source: 'client_order', orderId: daily.id.slice(0, 12).toUpperCase() })), [daily.id]);
  assert.deepEqual(ids(await list({ ...identity, customerName: 'Dispatcher.+' })), []);
  assert.deepEqual(ids(await list({ ...identity, dispatcherNickname: 'Dispatcher.*' })), []);

  const evidence = '监管列表不得返回的履约凭据';
  await service('employee', dispatcher, daily, 'publish', { amountCents: 4000, occurredAt });
  await service('employee', dispatcher, companionship, 'publish', { amountCents: 1500, occurredAt });
  assert.deepEqual(ids(await list({ status: 'published' })), [companionship.id, daily.id]);
  await service('employee', worker, daily, 'claim');
  await service('employee', worker, companionship, 'claim');
  await service('employee', worker, daily, 'deliveries', { unit: 1, evidence });
  await service('client', customer, daily, 'accept', { unit: 1 });
  const live = await list({ ...identity, status: 'in_progress', page: 2, pageSize: 1 });
  assert.deepEqual([live.total, live.page, ids(live)], [2, 2, [daily.id]]);
  assert.deepEqual(live.items[0], {
    businessType: 'daily_run', orderId: daily.id, source: 'client_order', status: 'in_progress', recipientGameAccount: 'Daily.+Player',
    customerUserId: customer.id, customerName, dispatcherUserId: dispatcher.id, dispatcherNickname, units: 2, acceptedUnits: 1, startDate,
  });
  assert.doesNotMatch(JSON.stringify(await list()), /Cents|evidence|deliveries|履约凭据/);
  const withFinance = await list({ status: 'in_progress' }, administrator);
  assert.deepEqual(withFinance.items.map(row => row.receivedAmountCents), [1500, 4000]);
  assert.equal(withFinance.items[0].scheduledStartAt, scheduledStartAt);

  await service('employee', worker, companionship, 'start', { occurredAt: scheduledStartAt });
  await service('employee', worker, companionship, 'deliveries', { unit: 1, evidence, finishedAt: new Date(slotStart + slotMs).toISOString() });
  await service('client', customer, companionship, 'accept', { unit: 1 });
  assert.deepEqual(ids(await list({ status: 'fulfilled' })), [companionship.id]);
  await service('client', customer, daily, 'stop', { reason: '临时调整' });
  assert.deepEqual(ids(await list({ status: 'refund_pending' })), [daily.id]);
  await service('employee', dispatcher, daily, 'refund', { amountCents: 2000, occurredAt: new Date(now - 50_000).toISOString() });
  assert.deepEqual(ids(await list({ status: 'refunded' })), [daily.id]);
  await service('employee', dispatcher, daily, 'close');
  assert.deepEqual(ids(await list({ status: 'closed' })), [daily.id]);
  assert.deepEqual(ids(await list({ status: 'refunded' })), []);

  await list({ businessType: 'daily_run' }, finance, 403);
  await list({ businessType: 'all' }, operations, 400);
  await api('employee', supervisionPath, { token: dispatcher.token, status: 403 });
  const dashboardPath = '/admin/club/dashboard';
  const dashboard = await api('admin', dashboardPath, { token: operations.token });
  assert.equal(dashboard.operations.sources.reduce((sum, source) => sum + source.orders, 0), 2);
  const dashboardOrders = await api('admin', `${dashboardPath}/orders`, { token: operations.token });
  assert.deepEqual(ids(dashboardOrders), [directHeart.id, clientHeart.id]);
  assert.ok(dashboardOrders.items.every(row => !Object.hasOwn(row, 'businessType')));
  await api('admin', `${dashboardPath}/orders?businessType=daily_run`, { token: operations.token, status: 400 });

  await orderCollection.insertOne({ ...serviceFixture, _id: new mongoose.Types.ObjectId(clientHeart.id), requestId: randomUUID() });
  const duplicateId = { orderId: clientHeart.id };
  const numberedTie = await list({ ...duplicateId, page: 1, pageSize: 1 });
  assert.deepEqual([numberedTie.total, numberedTie.nextCursor, numberedTie.items[0].businessType],
    [2, `${clientHeart.id}.daily_run`, 'daily_run']);
  const cursorTie = await list({ ...duplicateId, after: numberedTie.nextCursor, limit: 1 });
  assert.deepEqual([ids(cursorTie), cursorTie.nextCursor, cursorTie.items[0].businessType], [[clientHeart.id], null, 'heart_delivery']);
  assert.deepEqual(ids(await list({ ...duplicateId, after: clientHeart.id })), []);
  const statusTie = await list({ ...duplicateId, status: 'pending_dispatch', limit: 1 });
  assert.equal(statusTie.nextCursor, numberedTie.nextCursor);
  const numberedAfterTie = await list({ ...duplicateId, after: statusTie.nextCursor, status: 'pending_dispatch', pageSize: 1 });
  assert.deepEqual([numberedAfterTie.page, numberedAfterTie.total, numberedAfterTie.items[0].businessType], [2, 2, 'heart_delivery']);
});

test('团费读取期间若发生结单，仪表盘重读待结单和团费余额', async () => {
  let closed = false;
  let balanceReads = 0;
  const service = new ClubDashboardService(
    { countDocuments: () => ({ readConcern: async () => Number(closed) }) },
    undefined,
    undefined,
    { getAdminClub: async () => ({ permissions: ['CLUB_FINANCE_READ'] }) },
    { financeBalance: async () => {
      balanceReads++;
      closed = true;
      return { balanceCents: 500, entries: [] };
    } },
    undefined,
  );
  service.projectedOrders = async function* () {
    if (!closed) yield { row: { orderId: 'ready-order' }, readyNetCents: 5000 };
  };

  assert.deepEqual(await service.dashboard({ id: 'FIN1' }), {
    finance: { readyOrders: 0, readyNetCents: 0, clubBalanceCents: 500, ready: [] },
  });
  assert.equal(balanceReads, 2);
});
