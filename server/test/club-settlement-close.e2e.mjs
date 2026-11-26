import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { revisedCouponState, settlementCouponChange } from '../dist/src/modules/club/club-settlement-close.js';
import { startClubSystem } from './club-test-system.mjs';

test('普通退单与拒补停送的已结日报更正按最新实际赠送返券', () => {
  const couponId = 'original-coupon';
  const previousReturnedAt = '2026-11-20T00:00:00.000Z';
  const usedAt = '2026-11-21T00:00:00.000Z';
  const returnedAt = '2026-11-22T00:00:00.000Z';
  const payout = { receipt: { quote: { promotions: { platform: { couponId } } } } };
  const zero = { stopped: true, observedGiftTimes: 0 };
  const positive = { stopped: true, observedGiftTimes: 1 };
  for (const stop of [{ giftTermination: { id: 'ordinary-stop' } }, { giftPriceAdjustmentState: 'stopped' }]) {
    const returnedOrder = { ...payout, ...stop, promotionCouponReturnedAt: previousReturnedAt };
    const used = settlementCouponChange(returnedOrder, zero, positive, usedAt);
    assert.deepEqual(used, { couponId, status: 'used', changedAt: usedAt, previousReturnedAt });
    assert.deepEqual(revisedCouponState(used), { activePromotionCouponId: couponId, promotionCouponReturnedAt: undefined });
    const usedOrder = { ...returnedOrder, ...revisedCouponState(used) };
    const returned = settlementCouponChange(usedOrder, positive, zero, returnedAt);
    assert.deepEqual(returned, { couponId, status: 'returned', changedAt: returnedAt });
    assert.deepEqual(revisedCouponState(returned), { activePromotionCouponId: undefined, promotionCouponReturnedAt: returnedAt });
  }
  assert.equal(settlementCouponChange({ ...payout, activePromotionCouponId: couponId },
    { ...positive, stopped: false }, { ...zero, stopped: false }, returnedAt), undefined);
});

test('原派单人结单，两实例重试及已结单更正只记一次', { timeout: 150000 }, async (t) => {
  const { db, api, administrator, login, register, runCommand, seedClub, restartServer, startPeer } =
    await startClubSystem(t, { database: 'club_settlement_close_e2e', adminUsername: 'close_admin' });
  const leader = await login('employee', 'close_admin');
  const dispatcher = await register('close_dispatcher', 'employee');
  const sender = await register('close_sender', 'employee');
  const deputy = await register('close_deputy', 'employee');
  const customer = await register('close_customer', 'client');
  await runCommand('dist/src/commands/club.js', 'init-leader', leader.id);
  await seedClub('member', dispatcher.id, 'active', 'dispatcher');
  await seedClub('member', sender.id, 'active', 'member');
  await seedClub('member', deputy.id, 'active', 'member');
  await seedClub('position', deputy.id, 'deputy');
  await seedClub('grant', administrator.id, 'CLUB_FINANCE_READ');

  const call = (app, actor, path, body, method = body === undefined ? 'GET' : 'POST', status = method === 'POST' ? 201 : 200, server) =>
    api(app, `/${app}${path}`, { token: actor.token, method, body, status, server });
  const employee = (actor, path, ...args) => call('employee', actor, '/club' + path, ...args);
  const admin = (path, ...args) => call('admin', administrator, '/club' + path, ...args);
  const client = (path, ...args) => call('client', customer, path, ...args);
  const personal = actor => employee(actor, '/balance');
  const team = () => admin('/balance');
  const roles = await db.collection('roles').find({ role_code: { $in: ['admin', 'employee'] } }).toArray();
  await api('admin', `/admin/user-manage/${dispatcher.id}/roles`, { token: administrator.token, method: 'PUT',
    body: { roleIds: roles.map(role => String(role._id)) } });
  const dispatcherAdmin = await login('admin', 'close_dispatcher');
  const ownAdmin = (path, ...args) => call('admin', dispatcherAdmin, '/club' + path, ...args);
  const overview = () => admin('/finance/overview');
  const ledger = (params = {}) => admin('/finance/ledger?' + new URLSearchParams(params));
  await ownAdmin('/finance/overview', undefined, 'GET', 403);
  await ownAdmin('/finance/ledger', undefined, 'GET', 403);
  await admin('/commission-rule', { expectedVersion: 0, clubFeeCents: 5 }, 'PATCH');
  await call('employee', sender, '/songxinhao', { name: '结单测试送心号' });
  const [account] = await call('employee', sender, '/songxinhao/linkable');
  const { id } = await client('/orders', { requestId: randomUUID(), dispatcherUserId: dispatcher.id,
    recipientGameAccount: '结单走查老板', requestedGiftTimes: 2 });
  const order = '/orders/' + id;
  const settlement = order + '/settlement';
  await employee(dispatcher, order + '/pricing', {
    expectedRevision: 0, ruleVersion: 1, dispatchFeeCents: 5,
    giftSegments: [{ period: 'normal', paidGiftTimes: 2, dailyGiftTimes: 2, unitPriceCents: 60 }],
  }, 'PATCH');
  const receiptId = randomUUID();
  await employee(dispatcher, order + '/receipts', {
    requestId: receiptId, pricingRevision: 1, receivedAmountCents: 120, receivedAt: '2026-10-31T00:00:00+08:00',
  });
  await employee(dispatcher, order + '/publish', {
    requestId: randomUUID(), pricingRevision: 1, ruleVersion: 1, commissionReviewRevision: 0,
    giftDispatchSegments: [{ segmentIndex: 0, startDate: '2026-11-01', endDate: '2026-11-01', openToClaim: true, directed: [] }],
  });
  await employee(dispatcher, settlement + '/close', { requestId: randomUUID(), calculationId: 'a'.repeat(64) }, 'POST', 409);
  const { shareId } = await employee(sender, '/gift-claims/' + id, {
    requestId: randomUUID(), kind: 'public', segmentIndex: 0, dailyGiftTimes: 2,
  });
  const execution = `${order}/shares/${shareId}/execution-accounts`;
  const linked = await employee(sender, execution, { personalAccountId: account.id });
  const originalReportRequestId = randomUUID();
  const report = await employee(sender, `${execution}/${linked.id}/daily-reports`, {
    requestId: originalReportRequestId, businessDate: '2026-11-01', kind: 'daily',
    lines: [{ giftTimes: 2, receivedHearts: 2, period: 'normal' }],
  });
  const original = await admin(settlement);
  const { id: calculationId } = original.finalCalculation;
  assert.equal(original.status, 'ready_to_close');
  assert.equal(original.canClose, false);
  assert.deepEqual(await overview(), { receivedCents: 120, netReceivedCents: 120, readyOrders: 1, readyNetCents: 120, clubBalanceCents: 0 });
  const settlementRow = (await admin('/settlements')).items.find(row => row.orderId === id);
  assert.deepEqual(settlementRow.amounts, { receivedCents: 120, netReceivedCents: 120, clubNetCents: 10, actualReceivedHearts: 2, knownReceivedHearts: 2 });
  assert.deepEqual((await ledger()).items, []);
  assert.equal((await personal(sender)).balanceCents, 0);
  const close = { requestId: randomUUID(), calculationId };
  await employee(sender, settlement + '/close', close, 'POST', 404);
  await employee(leader, settlement + '/close', close, 'POST', 404);
  await admin(settlement + '/close', close, 'POST', 404);
  await ownAdmin(settlement + '/close', close, 'POST', 403);
  await seedClub('grant', dispatcher.id, 'CLUB_FINANCE_READ');
  assert.equal((await ownAdmin(settlement)).canClose, true);
  const beforePosting = await ownAdmin(settlement + '/calculations/' + calculationId);
  assert.equal(beforePosting.canClose, false);
  assert.deepEqual(beforePosting.postings, []);
  await ownAdmin(settlement + '/close', { ...close, calculationId: 'a'.repeat(64) }, 'POST', 409);
  await db.command({ collMod: 'club_orders', validator: { settlementClose: { $exists: false } } });
  await employee(dispatcher, settlement + '/close', close, 'POST', 500);
  assert.equal((await admin(settlement)).status, 'ready_to_close');
  assert.equal((await personal(sender)).balanceCents, 0);
  assert.equal((await team()).balanceCents, 0);
  await db.command({ collMod: 'club_orders', validator: {} });

  const fine = await employee(dispatcher, order + '/financial-adjustments', { requestId: randomUUID(),
    kind: 'member_penalty', memberUserId: sender.id, amountCents: 200, reason: '与结单同时核对的关联罚款' });
  const peer = await startPeer();
  const [possibleClose, repeatedClose, possibleFine] = await Promise.all([
    ownAdmin(settlement + '/close', close, 'POST', [201, 409], peer),
    employee(dispatcher, settlement + '/close', close, 'POST', [201, 409]),
    employee(deputy, `/financial-adjustments/${fine.id}/decision`, { expectedRevision: 1, decision: 'approved' }, 'PATCH', [200, 409]),
  ]);
  assert.ok(Boolean(possibleClose) !== Boolean(possibleFine), '闭单和改变依据的罚款批准不能都成功');
  assert.deepEqual(repeatedClose, possibleClose);
  const expectedPenalty = possibleFine ? 200 : 0;
  const ready = possibleClose ? original : await admin(settlement);
  const confirmed = possibleClose ?? await ownAdmin(settlement + '/close',
    { ...close, calculationId: ready.finalCalculation.id }, 'POST', 201);
  const closeInput = { requestId: confirmed.requestId, calculationId: confirmed.calculationId };
  const receipts = await Promise.all([
    employee(dispatcher, settlement + '/close', closeInput, 'POST', 201),
    ownAdmin(settlement + '/close', closeInput, 'POST', 201, peer),
  ]);
  assert.deepEqual(receipts, [confirmed, confirmed]);
  await employee(dispatcher, settlement + '/close', { ...closeInput, requestId: randomUUID() }, 'POST', 409);
  const closed = await admin(settlement);
  assert.equal(closed.status, 'closed');
  assert.deepEqual(closed.close, confirmed);
  assert.equal(closed.finalCalculation.id, closeInput.calculationId);
  assert.equal(closed.canClose, false);
  const closedDay = new Date(Date.parse(confirmed.closedAt) + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const listedClosed = await admin('/settlements/orders?' + new URLSearchParams({
    orderId: id, businessType: 'heart_delivery', status: 'closed', closedFrom: closedDay, closedThrough: closedDay,
  }));
  assert.equal(listedClosed.total, 1);
  assert.equal(listedClosed.items[0].closedAt, confirmed.closedAt);
  const frozen = await ownAdmin(settlement + '/calculations/' + closeInput.calculationId);
  assert.equal(frozen.canClose, false);
  assert.deepEqual(frozen.postings, closed.postings);
  const originalPostings = closed.postings.filter(row => !('adjustmentId' in row));
  assert.deepEqual(originalPostings.map(row => [row.kind, row.memberUserId, row.amountCents]), [
    ['dispatch_fee', dispatcher.id, 10], ['member_reward', sender.id, 100], ['club_fee', null, 10],
  ]);
  assert.ok(originalPostings.every(row => row.calculationId === closeInput.calculationId && row.occurredAt === confirmed.closedAt));
  assert.deepEqual(await overview(), { receivedCents: 120, netReceivedCents: 120, readyOrders: 0, readyNetCents: 0, clubBalanceCents: 10 + expectedPenalty });
  const firstPage = await ledger({ limit: 1 });
  const secondPage = await ledger({ after: firstPage.nextCursor, limit: 20 });
  assert.equal(firstPage.items.length, 1);
  assert.equal(secondPage.nextCursor, null);
  assert.equal(new Set([...firstPage.items, ...secondPage.items].map(row => `${row.eventId}:${row.memberUserId}`)).size, expectedPenalty ? 5 : 3);
  const numberedPage = await ledger({ page: 2, pageSize: 1 });
  assert.equal(numberedPage.total, expectedPenalty ? 5 : 3);
  assert.deepEqual(numberedPage.items, secondPage.items.slice(0, 1));
  const lastNumberedPage = await ledger({ page: 2, pageSize: 2, account: 'member', memberUserId: sender.id });
  assert.equal(lastNumberedPage.total, expectedPenalty ? 2 : 1);
  assert.deepEqual(lastNumberedPage.items, []);
  assert.equal(lastNumberedPage.balanceCents, 100 - expectedPenalty);
  assert.deepEqual((await ledger({ account: 'club' })).items.map(({ memberUserId: _account, ...row }) => row), (await team()).entries);
  assert.equal((await ledger({ account: 'member', memberUserId: sender.id })).balanceCents, 100 - expectedPenalty);
  await admin('/finance/ledger?after=invalid', undefined, 'GET', 400);
  await admin('/finance/ledger?account=club&memberUserId=' + sender.id, undefined, 'GET', 400);
  assert.equal((await personal(sender)).balanceCents, 100 - expectedPenalty);
  assert.equal((await personal(dispatcher)).balanceCents, 10);
  assert.equal((await team()).balanceCents, 10 + expectedPenalty);
  assert.equal((await client(order)).settlement.closedAt, confirmed.closedAt);
  await client(order + '/continuation-requests', { requestId: randomUUID(), period: 'normal',
    paidGiftTimes: 2, dailyGiftTimes: 2, startDate: '2026-11-05', endDate: '2026-11-05' }, 'POST', 409);

  const request = { requestId: randomUUID(), expectedVersion: 1, reason: '核对日报发现实际只送了一次',
    lines: [{ giftTimes: 1, receivedHearts: 1, period: 'normal' }] };
  const reportCorrection = `${order}/daily-reports/${report.originalId}`;
  await employee(sender, reportCorrection + '/corrections', request, 'POST', 409);
  await employee(sender, reportCorrection + '/correction-requests', { ...request, requestId: originalReportRequestId }, 'POST', 409);
  await employee(dispatcher, reportCorrection + '/correction-requests', request, 'POST', 404);
  const pending = await employee(sender, reportCorrection + '/correction-requests', request);
  assert.equal(pending.status, 'pending');
  assert.deepEqual(await employee(sender, reportCorrection + '/correction-requests', request), pending);
  assert.equal((await personal(sender)).balanceCents, 100 - expectedPenalty);
  assert.equal((await admin(settlement)).deliveredGiftTimes, 2);
  await employee(sender, '/settlement-corrections', undefined, 'GET', 403);
  assert.equal((await employee(leader, '/settlement-corrections')).records[0].requestId, pending.requestId);
  const decisionPath = row => `${settlement}/corrections/${row.requestId}/decision`;
  const approval = { expectedRevision: 1, decision: 'approved' };
  await employee(dispatcher, decisionPath(pending), approval, 'PATCH', 403);
  await seedClub('position', deputy.id, 'member');
  await employee(deputy, decisionPath(pending), approval, 'PATCH', 403, peer);
  await seedClub('position', deputy.id, 'deputy');

  // Fail between the atomic approval/ledger update and publication of the new report.
  await db.command({ collMod: 'club_daily_reports', validator: { version: { $lte: 1 } } });
  await employee(leader, decisionPath(pending), approval, 'PATCH', 500);
  assert.equal((await personal(sender)).balanceCents, 50 - expectedPenalty);
  assert.equal((await employee(sender, order + '/assignment')).giftProgress.deliveredGiftTimes, 1);
  await db.command({ collMod: 'club_daily_reports', validator: {} });
  await restartServer();
  const reviewed = await employee(leader, decisionPath(pending), approval, 'PATCH');
  assert.equal(reviewed.approvedVersion, 2);
  assert.equal(reviewed.postings.length, 3);
  await employee(deputy, decisionPath(pending), approval, 'PATCH', 409, peer);
  const amended = await admin(settlement);
  assert.equal(amended.deliveredGiftTimes, 1);
  assert.equal(amended.reports.filter(row => row.effective)[0].version, 2);
  assert.equal((await admin(settlement + '/calculations/' + confirmed.calculationId)).deliveredGiftTimes, 2);
  assert.equal((await admin(settlement + '/calculations/' + reviewed.revisedCalculationId)).deliveredGiftTimes, 1);
  assert.equal((await personal(sender)).entries.filter(row => row.correctionRequestId === pending.requestId).length, 1);
  const senderLedger = await ledger({ account: 'member', memberUserId: sender.id });
  assert.equal(senderLedger.balanceCents, 50 - expectedPenalty);
  assert.deepEqual(senderLedger.items.filter(row => row.correctionRequestId === pending.requestId)
    .map(row => [row.kind, row.amountCents, row.revisedCalculationId]), [['member_reward', -50, reviewed.revisedCalculationId]]);

  const cashPath = settlement + '/cash-correction-requests';
  await employee(sender, cashPath, undefined, 'GET', 404);
  const applyCash = async (amount, revision, before) => {
    const point = { requestId: randomUUID(), movementRequestId: receiptId, expectedRevision: revision, correctedAmountCents: amount,
      evidence: '银行原流水号 1234', reason: '原收款金额登记差异' };
    await employee(sender, cashPath, point, 'POST', 404);
    const row = await employee(dispatcher, cashPath, point);
    assert.equal((await client(order)).settlement.cash.originalReceivedCents, before);
    const [first, second] = await Promise.all([
      employee(leader, decisionPath(row), approval, 'PATCH', [200, 409]),
      employee(deputy, decisionPath(row), approval, 'PATCH', [200, 409], peer),
    ]);
    assert.ok(Boolean(first) !== Boolean(second));
    assert.equal((first ?? second).deltaCents, amount - before);
    assert.equal((await client(order)).settlement.cash.originalReceivedCents, amount);
  };
  await applyCash(90, 1, 120);
  await applyCash(110, 2, 90);
  assert.equal((await client('/club/account-summary')).netPaidCents, '110');
  assert.equal((await admin(settlement)).receipt.receivedAmountCents, 120);
  assert.equal((await admin(settlement)).cash.originalReceivedCents, 110);
  assert.equal((await personal(sender)).balanceCents, 50 - expectedPenalty);
  assert.equal((await personal(dispatcher)).balanceCents, 5);
  assert.equal((await team()).balanceCents, 5 + expectedPenalty);

  const compensation = await employee(dispatcher, order + '/financial-adjustments', {
    requestId: randomUUID(), kind: 'customer_compensation', amountCents: 50, reason: '真实额外补偿',
  });
  await employee(leader, `/financial-adjustments/${compensation.id}/decision`, approval, 'PATCH');
  const compensated = await employee(dispatcher, `${order}/financial-adjustments/${compensation.id}/refunds`, {
    requestId: randomUUID(), expectedRevision: 2, amountCents: 50, occurredAt: '2026-11-01T01:00:00+08:00',
  });
  assert.equal((await team()).balanceCents, -45 + expectedPenalty);
  const compensationCorrection = await employee(dispatcher, cashPath, {
    requestId: randomUUID(), movementRequestId: compensated.refunds[0].requestId,
    expectedRevision: 1, correctedAmountCents: 30, evidence: '银行实退流水 5678', reason: '实退登记多记 20 分',
  });
  const applied = await employee(leader, decisionPath(compensationCorrection), approval, 'PATCH');
  assert.equal(applied.deltaCents, -20);
  assert.equal((await team()).balanceCents, -25 + expectedPenalty);
  assert.equal((await admin(settlement)).totals.clubNetCents, -25 + expectedPenalty);
  assert.equal((await client(order)).settlement.cash.netReceivedCents, 80);
  assert.equal((await client('/club/account-summary')).netPaidCents, '80');
  assert.deepEqual((await team()).entries.filter(row => row.kind.startsWith('compensation') || row.kind === 'customer_compensation')
    .map(row => row.amountCents).sort((a, b) => a - b), [-50, 20]);
  assert.equal((await overview()).netReceivedCents, 80);
  assert.equal((await overview()).receivedCents, 110);

  await t.test('财务汇总及流水跨 500 笔服务订单，按账户分页范围稳定', async () => {
    const closedAt = new Date();
    const service = { clubId: 'club', source: 'direct_dispatch', createdByUserId: dispatcher.id, dispatcherUserId: dispatcher.id,
      executorUserId: sender.id, customerUserId: customer.id, status: 'completed', units: 1, deliveries: [],
      quote: { unitPriceCents: 100, dispatchFeeCents: 10, clubFeeCents: 10, totalCents: 100 },
      receipt: { amountCents: 100, occurredAt: closedAt }, close: { closedAt, acceptedUnits: 1, netReceivedCents: 100,
        postings: [{ kind: 'service_club_fee', memberUserId: null, amountCents: 10 }] } };
    const rows = Array.from({ length: 500 }, (_, index) => ({ ...service, requestId: randomUUID(),
      businessType: index % 2 ? 'daily_run' : 'companionship', close: { ...service.close, requestId: randomUUID() } }));
    await db.collection('club_service_orders').insertMany([...rows, { ...rows[0], clubId: 'side' }]);
    const summary = await overview();
    assert.equal(summary.receivedCents, 50_110);
    assert.equal(summary.netReceivedCents, 50_080);
    assert.equal(summary.clubBalanceCents, 5000 - 25 + expectedPenalty);
    const allPostings = [];
    let after;
    do {
      const page = await ledger({ account: 'club', limit: 100, ...(after ? { after } : {}) });
      assert.ok(page.items.length <= 100);
      assert.equal(page.balanceCents, summary.clubBalanceCents);
      allPostings.push(...page.items);
      after = page.nextCursor;
    } while (after);
    const found = allPostings.filter(row => row.kind === 'service_club_fee');
    assert.equal(found.length, 500);
    assert.equal(new Set(found.map(row => row.eventId)).size, 500);
    assert.equal(found.filter(row => row.businessType === 'companionship').length, 250);
    const farPage = await ledger({ account: 'club', page: 26, pageSize: 20 });
    assert.equal(farPage.total, allPostings.length);
    assert.equal(farPage.balanceCents, summary.clubBalanceCents);
    assert.deepEqual(farPage.items, allPostings.slice(500));

    const { close: _close, ...unposted } = service;
    const { insertedId } = await db.collection('club_service_orders').insertOne({ ...unposted, businessType: 'daily_run',
      requestId: randomUUID(), revision: 0, commands: [], serviceDescription: '管理端派单人核对结单', startDate: '2026-11-20',
      deliveries: [{ unit: 1, businessDate: '2026-11-20', evidence: '已验收', submittedAt: closedAt, acceptedAt: closedAt }] });
    const serviceRoute = `/service-orders/${insertedId}`;
    const action = { requestId: randomUUID() };
    assert.equal((await overview()).readyNetCents, 100);
    assert.ok((await ownAdmin(serviceRoute + '?scope=finance')).actions.includes('close'));
    assert.deepEqual((await admin(serviceRoute + '?scope=finance')).actions, []);
    await admin(serviceRoute + '/close', action, 'POST', 404);
    await seedClub('revoke', dispatcher.id, 'CLUB_FINANCE_READ');
    await ownAdmin(serviceRoute + '/close', action, 'POST', 403);
    await seedClub('grant', dispatcher.id, 'CLUB_FINANCE_READ');
    const closedService = await ownAdmin(serviceRoute + '/close', action);
    assert.equal(closedService.accounting.status, 'closed');
    assert.deepEqual(closedService.postings.map(row => [row.memberUserId, row.amountCents]), [[dispatcher.id, 10], [sender.id, 80], [null, 10]]);
    assert.deepEqual(await ownAdmin(serviceRoute + '/close', action), closedService);
    const personalService = (await ledger({ account: 'member', memberUserId: sender.id })).items.find(row => row.orderId === String(insertedId));
    assert.equal(personalService?.kind, 'service_reward');
    assert.equal(personalService?.amountCents, 80);
    assert.equal((await overview()).readyOrders, 0);
  });

  await t.test('个人账保留只有更正分录的订单', async () => {
    const collection = db.collection('club_orders');
    const order = await collection.findOne({ 'settlementClose.calculationId': closeInput.calculationId });
    const correction = order.settlementCorrections.find(row => row.requestId === pending.requestId);
    const { insertedId } = await collection.insertOne({
      clubId: 'club', source: 'direct_dispatch', createdByUserId: dispatcher.id, requestId: randomUUID(),
      closedAt: order.closedAt, settlementClose: { ...order.settlementClose, postings: [] },
      settlementCorrections: [{ ...correction, requestId: randomUUID(), postings: [
        { kind: 'member_reward', memberUserId: deputy.id, amountCents: 50 },
      ] }],
    });
    const correctionLedger = await ledger({ account: 'member', memberUserId: deputy.id });
    assert.equal(correctionLedger.balanceCents, 50);
    assert.deepEqual(correctionLedger.items.map(row => [row.orderId, row.amountCents, row.revisedCalculationId]),
      [[String(insertedId), 50, reviewed.revisedCalculationId]]);
  });
});
