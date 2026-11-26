import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Types } from 'mongoose';
import { startClubSystem } from './club-test-system.mjs';

test('账户摘要、本人派单筛选、承接身份与跨端入口均按真实归属读取', { timeout: 120_000 }, async t => {
  const { db, api, administrator, register, seedClub } = await startClubSystem(t, {
    database: 'club_account_queues_e2e', adminUsername: 'queue_admin',
  });
  const dispatcher = await register('queue_dispatcher', 'employee');
  const executor = await register('queue_executor', 'employee');
  const customer = await register('queue_customer', 'client');
  const stranger = await register('queue_stranger', 'client');
  await seedClub('member', dispatcher.id, 'active', 'dispatcher');
  await seedClub('member', executor.id, 'active', 'member');
  await seedClub('member', administrator.id, 'active', 'member');
  await seedClub('grant', administrator.id, 'CLUB_COMMISSION_MANAGE');
  const call = (app, actor, path, method = 'GET', body, status = 200) => api(app, path, {
    token: actor?.token, method, body, status,
  });
  const ep = (actor, path, method = 'GET', body, status = 200) => call('employee', actor, path, method, body, status);
  const cp = (actor, path, method = 'GET', body, status = 200) => call('client', actor, path, method, body, status);
  const post = (actor, path, body) => ep(actor, path, 'POST', body, 201);
  await call('admin', administrator, '/admin/club/commission-rule', 'PATCH', { expectedVersion: 0, clubFeeCents: 5 });

  assert.deepEqual((await call('admin', administrator, '/user/applications')).map(row => row.app), ['employee', 'client']);
  assert.deepEqual((await ep(dispatcher, '/user/applications')).map(row => row.app), ['client']);
  assert.deepEqual(await cp(customer, '/user/applications'), []);
  await call('client', null, '/user/applications', 'GET', undefined, 401);
  await cp(dispatcher, '/client/club/account-summary', 'GET', undefined, 403);

  const createGift = (buyer, name) => cp(buyer, '/client/orders', 'POST', {
    requestId: randomUUID(), recipientGameAccount: name, requestedGiftTimes: 20, dispatcherUserId: dispatcher.id,
  }, 201);
  const order = await createGift(customer, '已派发待改价');
  const route = `/employee/club/orders/${order.id}`;
  const { quote } = await ep(dispatcher, `${route}/pricing`, 'PATCH', {
    expectedRevision: 0, ruleVersion: 1, dispatchFeeCents: 5,
    giftSegments: [{ period: 'normal', paidGiftTimes: 20, dailyGiftTimes: 2, unitPriceCents: 50 }],
  });
  await post(dispatcher, `${route}/receipts`, {
    requestId: randomUUID(), pricingRevision: quote.revision, receivedAmountCents: 1000, receivedAt: '2026-11-20T08:00:00Z',
  });
  await post(dispatcher, `${route}/publish`, {
    requestId: randomUUID(), pricingRevision: 1, ruleVersion: 1, commissionReviewRevision: 0,
    giftDispatchSegments: [{ segmentIndex: 0, startDate: '2026-11-20', endDate: '2026-11-29', openToClaim: true, directed: [] }],
  });
  const claims = [];
  for (const actor of [executor, dispatcher]) claims.push(await post(actor, `/employee/club/gift-claims/${order.id}`, {
    requestId: randomUUID(), segmentIndex: 0, kind: 'public', dailyGiftTimes: 1,
  }));
  await post(executor, '/employee/songxinhao', { name: '动态测试送心号' });
  const [personal] = await ep(executor, '/employee/songxinhao/linkable');
  const accounts = `${route}/shares/${claims[0].shareId}/execution-accounts`;
  const account = await post(executor, accounts, { personalAccountId: personal.id });
  await post(executor, `${accounts}/${account.id}/daily-reports`, {
    requestId: randomUUID(), kind: 'daily', businessDate: '2026-11-20',
    lines: [{ period: 'normal', giftTimes: 1, receivedHearts: 2 }],
  });
  assert.deepEqual(await cp(customer, `/client/club/order-activity/${order.id}`), [{
    businessDate: '2026-11-20', reportedGiftTimes: '1', actualReceivedHearts: 2, knownReceivedHearts: 2,
    knownReceivedLines: 1, unknownReceivedLines: 0,
  }]);
  await cp(stranger, `/client/club/order-activity/${order.id}`, 'GET', undefined, 404);
  const external = await ep(executor, `${route}/assignment`);
  assert.equal(external.dispatcher.userId, dispatcher.id);
  assert.equal(external.customer, null, '普通接单人不能读取老板平台身份');
  const own = await ep(dispatcher, `${route}/assignment`);
  assert.equal(own.customer.userId, customer.id, '派单人本人承接时可查看本单老板');
  assert.equal((await ep(executor, '/employee/club/orders?responsibility=executor')).items[0].customer, null);

  // The matching published order is older than a full page of unrelated pending orders.
  for (let i = 0; i < 26; i++) await createGift(customer, `待派单 ${i}`);
  await createGift(stranger, '其他客户的订单');
  const shift = { quoteSegment: 1, giftTimes: 5, targetPeriod: 'normal', targetUnitPriceCents: 60 };
  const preview = await post(dispatcher, `${route}/fulfillment/price-preview`, shift);
  const proposed = await post(dispatcher, `${route}/price-adjustment`, {
    ...shift, requestId: randomUUID(), expectedVersion: preview.adjustmentReview.version, reason: '核对剩余次数价格',
  });
  const changed = await ep(dispatcher, '/employee/club/orders?responsibility=dispatcher&dispatchFilter=change&limit=1');
  assert.deepEqual(changed.items.map(item => item.id), [order.id]);
  assert.equal(changed.items[0].giftPriceAdjustmentState, 'awaiting_decision');
  const pending = await ep(dispatcher, '/employee/club/orders?responsibility=dispatcher&dispatchFilter=pending&limit=1');
  assert.equal(pending.items.length, 1);
  assert.equal(pending.items[0].dispatchStatus, 'pending');
  assert.ok(pending.nextCursor);
  const next = await ep(dispatcher, `/employee/club/orders?responsibility=dispatcher&dispatchFilter=pending&limit=1&after=${pending.nextCursor}`);
  assert.equal(next.items[0].dispatchStatus, 'pending');
  assert.notEqual(next.items[0].id, pending.items[0].id);
  assert.deepEqual((await ep(executor, '/employee/club/orders?responsibility=dispatcher&dispatchFilter=change')).items, []);

  const service = await cp(customer, '/client/club/service-orders', 'POST', {
    requestId: randomUUID(), businessType: 'daily_run', recipientGameAccount: '代跑客户',
    serviceDescription: '每日路线', startDate: '2026-11-20', units: 3, dispatcherUserId: dispatcher.id,
  }, 201);
  const serviceRoute = `/employee/club/service-orders/${service.id}`;
  await post(dispatcher, `${serviceRoute}/publish`, { requestId: randomUUID(), amountCents: 6000, occurredAt: '2026-11-19T09:30:00+08:00' });
  await post(executor, `${serviceRoute}/claim`, { requestId: randomUUID() });
  await post(executor, `${serviceRoute}/deliveries`, { requestId: randomUUID(), unit: 1, evidence: '路线凭据' });
  let summary = await cp(customer, '/client/club/account-summary');
  assert.equal(summary.orderCount, 28);
  assert.equal(summary.netPaidCents, '7000');
  assert.deepEqual(new Set(summary.pending.map(row => row.orderId)), new Set([order.id, service.id]));
  assert.ok(summary.pending.find(row => row.orderId === order.id).actions.includes('待确认补差'));
  assert.ok(summary.pending.find(row => row.orderId === service.id).actions.includes('待确认交付'));
  assert.equal((await cp(stranger, '/client/club/account-summary')).orderCount, 1);
  const accepted = await cp(customer, `/client/orders/${order.id}/price-adjustment/decision`, 'POST', {
    requestId: randomUUID(), adjustmentId: proposed.id, expectedRevision: proposed.revision, decision: 'accept',
  }, 201);
  await post(dispatcher, `${route}/price-adjustment/payments`, {
    requestId: randomUUID(), adjustmentId: proposed.id, expectedRevision: accepted.revision,
    kind: 'supplement', amountCents: 50, occurredAt: '2026-11-25T08:00:00Z',
  });
  await cp(customer, `/client/club/service-orders/${service.id}/accept`, 'POST', { requestId: randomUUID(), unit: 1 }, 201);
  summary = await cp(customer, '/client/club/account-summary');
  assert.equal(summary.netPaidCents, '7050');
  assert.deepEqual(summary.pending, []);

  // A historical manual review must remain discoverable even without an amendment.
  const reviewId = new Types.ObjectId();
  await db.collection('club_orders').insertOne({
    _id: reviewId, clubId: 'club', source: 'client_order', businessType: 'heart_delivery',
    createdByUserId: customer.id, customerUserId: customer.id, customerLinkStatus: 'verified',
    dispatcherUserId: dispatcher.id, recipientGameAccount: '历史人工核价', dispatchStatus: 'published',
    createdAt: new Date(), publishedAt: new Date(), heartDelivery: { requestedHearts: 10 }, shares: [],
    priceAdjustmentReviews: [{ id: new Types.ObjectId().toHexString(), reason: '人工核对', submittedAt: new Date().toISOString() }],
  });
  const reviews = await ep(dispatcher, '/employee/club/orders?responsibility=dispatcher&dispatchFilter=change&limit=1');
  assert.equal(reviews.items[0].id, reviewId.toHexString());
  assert.equal(reviews.items[0].hasPriceReview, true);
  assert.ok(reviews.nextCursor);
  assert.equal((await ep(dispatcher, `/employee/club/orders?responsibility=dispatcher&dispatchFilter=change&limit=1&after=${reviews.nextCursor}`)).items[0].id, order.id);
});
