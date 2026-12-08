import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { startSystem, captchaCode } from './start-system.mjs';

const gift = (paidGiftTimes, unitPriceCents = 50, period = 'normal', promotionalGiftTimes = 0) =>
  ({ period, paidGiftTimes, dailyGiftTimes: paidGiftTimes, unitPriceCents, ...(promotionalGiftTimes ? { promotionalGiftTimes } : {}) });
const receivedAt = '2026-11-19T10:00:00.000Z';
const days = ['2026-11-20', '2026-11-21', '2026-11-22'];
const stopInput = () => ({ requestId: randomUUID(), confirmed: true });

test('按次停送、锁价退款和优惠券返还', { timeout: 160_000 }, async t => {
  const origins = Object.fromEntries(['admin', 'employee', 'client', 'site'].map(app => [app, `https://${app}.termination.test`]));
  const { base, password, seedClub, startPeer, restartServer, db } = await startSystem(t, {
    database: 'gift_termination_e2e', adminUsername: 'gift_termination_admin', origins,
  });
  const challenges = new Map();
  async function call(app, path, actor, body, method = body === undefined ? 'GET' : 'POST', status = method === 'POST' ? 201 : 200, server = base) {
    const headers = { origin: origins[app] };
    if (actor) headers.authorization = `Bearer ${actor.token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (path.startsWith('/user/') && challenges.has(app)) headers.cookie = challenges.get(app);
    const response = await fetch(server + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const result = await response.json();
    assert.ok([status].flat().includes(response.status), `${method} ${path} ${response.status} ${JSON.stringify(result)}`);
    if (path.startsWith('/captcha/')) challenges.set(app, response.headers.getSetCookie()
      .find(item => item.startsWith('sky_captcha_')).split(';')[0]);
    return result.data;
  }
  async function login(app, username) {
    await call(app, `/captcha/login?app=${app}`);
    return call(app, '/user/login?type=account', null, { app, username, password, captcha: captchaCode });
  }
  async function register(username) {
    await call('client', '/captcha/register?app=client');
    await call('client', '/user/register?type=account', null, { app: 'client', username, password, captcha: captchaCode });
    return login('client', username);
  }
  const manager = await login('admin', 'gift_termination_admin');
  const dispatcher = await login('employee', 'gift_termination_admin');
  const owner = await register('gift_termination_customer');
  const stranger = await register('gift_termination_stranger');
  await seedClub('name', '按次退款测试');
  await seedClub('member', dispatcher.id, 'active', 'dispatcher');
  await seedClub('grant', dispatcher.id, 'CLUB_COMMISSION_MANAGE');
  await seedClub('grant', manager.id, 'CLUB_FINANCE_READ');
  await call('admin', '/admin/club/commission-rule', manager, { expectedVersion: 0, clubFeeCents: 5 }, 'PATCH');
  const e = (path, body, method, status, server) => call('employee', path, dispatcher, body, method, status, server);
  const c = (path, body, status, actor = owner) => call('client', path, actor, body, undefined, status);
  const actorPath = '/employee/club';
  const { invitationUrl } = await e(actorPath + '/member-invitations', {});
  const invitationToken = new URLSearchParams(new URL(invitationUrl).hash.slice(1)).get('token');
  await call('client', '/client/club-invitations/register', null, { token: invitationToken, username: 'gift_other_employee', password });
  const otherEmployee = await login('employee', 'gift_other_employee');
  await e('/employee/songxinhao', { name: '按次退款执行号' });
  const [account] = await e('/employee/songxinhao/linkable');
  const peer = await startPeer();

  const coupon = async () => (await call('admin', '/admin/club/promotions/coupons', manager, {
    requestId: randomUUID(), customerUserId: owner.id, name: '满五十减五',
    kind: 'threshold_coupon', thresholdCents: 5000, discountCents: 500,
  })).couponId;
  const available = async id => ((await c('/client/club/order-options')).coupons ?? []).some(item => item.couponId === id);
  const publishRequest = () => ({ requestId: randomUUID(), ruleVersion: 1, pricingRevision: 1, commissionReviewRevision: 0 });
  async function booked({ label = '测试订单', segments = [gift(100)], personalDiscountCents, platformCouponId, publish = true,
    offline = false, received, windows, collectedAt = receivedAt, legacyAgreedCents } = {}) {
    const order = await e('/employee/club/orders', {
      requestId: randomUUID(), recipientGameAccount: label, requestedGiftTimes: segments.reduce((n, part) => n + part.paidGiftTimes, 0),
      ...(offline ? {} : { existingCustomerUserId: owner.id }),
    });
    const path = '/employee/club/orders/' + order.id;
    const client = '/client/orders/' + order.id;
    const { quote } = await e(path + '/pricing', {
      expectedRevision: 0, ruleVersion: 1, dispatchFeeCents: 5, giftSegments: segments,
      ...(personalDiscountCents === undefined ? {} : { personalDiscountCents }),
      ...(platformCouponId ? { platformCouponId } : {}),
    }, 'PATCH');
    if (legacyAgreedCents !== undefined) {
      await db.collection('club_orders').updateOne({ _id: new mongoose.Types.ObjectId(order.id) },
        { $set: { 'pricing.discountedHeartsAmountCents': legacyAgreedCents } });
    }
    await e(path + '/receipts', { requestId: randomUUID(), pricingRevision: 1,
      receivedAmountCents: received ?? legacyAgreedCents ?? quote.totalAmountCents, receivedAt: collectedAt });
    if (publish) {
      const all = [...segments, ...segments.filter(part => part.promotionalGiftTimes)];
      await e(path + '/publish', { ...publishRequest(),
        giftDispatchSegments: all.map((_, segmentIndex) => ({
          segmentIndex, startDate: days[segmentIndex], endDate: days[segmentIndex], ...windows?.[segmentIndex], openToClaim: true, directed: [],
        })),
      });
    }
    return { ...order, path, client, quote };
  }
  const claim = (order, segmentIndex, dailyGiftTimes, status, requestId = randomUUID()) =>
    e('/employee/club/gift-claims/' + order.id, { requestId, segmentIndex, kind: 'public', dailyGiftTimes }, 'POST', status);
  async function report(order, times, { segmentIndex = 0, capacity = 100, receivedHearts = times, businessDate = days[segmentIndex] } = {}) {
    const claimId = randomUUID();
    const receipt = await claim(order, segmentIndex, capacity, undefined, claimId);
    const { shareId } = receipt;
    const accountPath = `${order.path}/shares/${shareId}/execution-accounts`;
    const linked = await e(accountPath, { personalAccountId: account.id });
    const path = `${accountPath}/${linked.id}/daily-reports`;
    const body = { requestId: randomUUID(), kind: 'daily', businessDate, lines: [{ giftTimes: times, receivedHearts }] };
    return { path, body, claimId, receipt, report: await e(path, body) };
  }
  const correct = (order, original, giftTimes, receivedHearts = giftTimes) =>
    e(`${order.path}/daily-reports/${original.report.originalId}/corrections`, {
      requestId: randomUUID(), expectedVersion: 1, reason: '按历史凭据更正赠送时点', lines: [{ giftTimes, receivedHearts }],
    });
  const stop = (order, body = stopInput(), status, actor) => c(order.client + '/termination', body, status, actor);
  const dispatcherView = async order => (await e(order.path + '/fulfillment')).termination;
  const ownerView = async order => (await c(order.client)).deliveryProgress.termination;
  const change = (order, revision, fields = {}, status) => e(order.path + '/termination/changes', {
    requestId: randomUUID(), expectedRevision: revision, reason: '已与老板核对实际送心记录', ...fields,
  }, 'POST', status);
  const refundInput = (view, amountCents, occurredAt = '2026-11-22T09:00:00.000Z') =>
    ({ ...stopInput(), terminationId: view.id, expectedRevision: view.revision, amountCents, occurredAt });
  const refund = (order, input, status, server) => e(order.path + '/termination/refunds', input, 'POST', status, server);

  await t.test('历史普通议价按折后实收退费，零元成交也保留已履约让利', async () => {
    const order = await booked({ segments: [gift(10)], legacyAgreedCents: 400 });
    const customer = await c(order.client);
    assert.equal(customer.quote.originalHeartsAmountCents, 500);
    assert.equal(customer.quote.promotions, undefined);
    const compensation = await e(order.path + '/financial-adjustments', { requestId: randomUUID(),
      kind: 'customer_compensation', amountCents: 50, reason: '团费承担额外补偿' });
    await seedClub('position', otherEmployee.id, 'deputy');
    await call('employee', '/employee/club/financial-adjustments/' + compensation.id + '/decision', otherEmployee,
      { expectedRevision: 1, decision: 'approved' }, 'PATCH');
    await e(order.path + '/financial-adjustments/' + compensation.id + '/refunds', {
      requestId: randomUUID(), expectedRevision: 2, amountCents: 50, occurredAt: days[1] + 'T10:00:00Z' });
    const sub = '/suborders/' + customer.deliveryProgress.segments[0].suborderId + '/termination';
    const agreed = await e(order.path + sub, { requestId: randomUUID(), expectedRevision: 0,
      reason: '按原价单核账', customerRequestReference: '原始议价单' });
    assert.deepEqual([agreed.originalReceivedCents, agreed.refundDueCents], [400, 400]);
    await e(order.path + sub + '/refunds', refundInput(agreed, 401), 'POST', 409);
    await e(order.path + sub + '/refunds', refundInput(agreed, 400));
    const { cash } = (await c(order.client)).settlement;
    assert.deepEqual([cash.compensationRefundedCents, cash.refundedCents, cash.netReceivedCents], [50, 450, -50]);

    const zero = await booked({ segments: [gift(10)], legacyAgreedCents: 0 });
    await report(zero, 2, { capacity: 10 });
    const halted = await stop(zero);
    assert.deepEqual([halted.originalReceivedCents, halted.fulfilledServiceCents, halted.fulfilledPersonalDiscountCents,
      halted.refundDueCents], [0, 0, 100, 0]);
    const frozen = await call('admin', '/admin/club/orders/' + zero.id + '/settlement', manager);
    assert.deepEqual([frozen.status, frozen.totals.personalDiscountCents, frozen.totals.dispatchNetCents, frozen.totals.rewardCents,
      frozen.cash.netReceivedCents, frozen.totals.differenceCents], ['ready_to_close', 100, -90, 80, 0, 0]);
  });

  await t.test('历史议价尾差随改价子单转移，续单独立按新收款退款', async () => {
    const order = await booked({ segments: [gift(10)], legacyAgreedCents: 397 });
    await report(order, 2, { capacity: 10 });
    const continuation = randomUUID();
    const quotePath = '/continuation-quotes/' + continuation;
    await e(order.path + '/continuation-quotes', { requestId: continuation, segment: gift(2, 90),
      window: { startDate: days[1], endDate: days[1] } });
    await c(order.client + quotePath + '/acceptance', { requestId: randomUUID() });
    await e(order.path + quotePath + '/receipt', { requestId: randomUUID(), receivedAmountCents: 180, receivedAt });
    const shift = { quoteSegment: 1, giftTimes: 3, targetPeriod: 'double', targetUnitPriceCents: 60 };
    const preview = await e(order.path + '/fulfillment/price-preview', shift);
    assert.equal(preview.refundIfDeclinedCents, 497);
    const offer = await e(order.path + '/price-adjustment', { ...shift, requestId: randomUUID(),
      expectedVersion: preview.adjustmentReview.version, reason: '三次补价换期' });
    const accepted = await c(order.client + '/price-adjustment/decision', { requestId: randomUUID(),
      adjustmentId: offer.id, expectedRevision: offer.revision, decision: 'accept' });
    await e(order.path + '/price-adjustment/payments', { requestId: randomUUID(), adjustmentId: offer.id,
      expectedRevision: accepted.revision, kind: 'supplement', amountCents: 30, occurredAt: days[1] + 'T10:00:00Z' });
    const parts = (await c(order.client)).deliveryProgress.segments;
    const path = order.path + '/suborders/' + parts[2].suborderId + '/termination';
    const moved = await e(path, { requestId: randomUUID(), expectedRevision: 0,
      reason: '暂停改价的三次', customerRequestReference: '客户已确认' });
    assert.deepEqual([moved.originalReceivedCents, moved.supplementReceivedCents, moved.refundDueCents], [117, 30, 147]);
    await e(path + '/refunds', refundInput(moved, 147));
    const remaining = await stop(order);
    assert.deepEqual([remaining.fulfilledServiceCents, remaining.continuationReceivedCents, remaining.refundDueCents], [80, 180, 380]);
    const confirmed = await change(order, remaining.revision);
    await refund(order, refundInput(confirmed, 380));
    const settled = await call('admin', '/admin/club/orders/' + order.id + '/settlement', manager);
    assert.deepEqual([settled.status, settled.cash.originalReceivedCents, settled.cash.continuationReceivedCents,
      settled.cash.supplementReceivedCents, settled.cash.refundedCents, settled.cash.netReceivedCents,
      settled.totals.personalDiscountCents, settled.totals.differenceCents], ['ready_to_close', 397, 180, 30, 527, 80, 20, 0]);
  });

  await t.test('两子单按锁价分摊，停送其一保留另一项实绩，整单只结算入账一次', async () => {
    const order = await booked({
      segments: [{ ...gift(7), dailyGiftTimes: 1 }, { ...gift(7, 50, 'double', 1), dailyGiftTimes: 1 }],
      personalDiscountCents: 14, collectedAt: '2026-10-31T00:00:00Z', windows: [
        { startDate: '2026-11-01', endDate: '2026-11-07' }, { startDate: '2026-11-08', endDate: '2026-11-14' },
        { startDate: '2026-11-15', endDate: '2026-11-15' },
      ],
    });
    const getSettlement = () => call('admin', '/admin/club/orders/' + order.id + '/settlement', manager);
    const week = await report(order, 1, { capacity: 1, businessDate: '2026-11-01' });
    for (let day = 2; day <= 7; day++) {
      await e(week.path, { ...week.body, requestId: randomUUID(), businessDate: '2026-11-0' + day });
    }
    const next = await report(order, 1, { segmentIndex: 1, capacity: 1, businessDate: '2026-11-08' });
    await e(next.path, { ...next.body, requestId: randomUUID(), businessDate: '2026-11-09' });
    const [first, second, promotion] = (await c(order.client)).deliveryProgress.segments;
    const tail = '/suborders/' + second.suborderId + '/termination';
    const input = stopInput();
    await c(order.client + tail, input, 404, stranger);
    const stopped = await c(order.client + tail, input);
    assert.deepEqual(await c(order.client + tail, input), stopped);
    await c(order.client + '/suborders/' + first.suborderId + '/termination', input, 409);
    assert.deepEqual([stopped.deliveredGiftTimes, stopped.stoppedPaidGiftTimes, stopped.originalReceivedCents, stopped.refundDueCents],
      [2, 5, 343, 245]);
    const verified = await e(order.path + tail, { requestId: randomUUID(), expectedRevision: stopped.revision, reason: '核对第二子单两次实绩' });
    await e(order.path + tail + '/refunds', refundInput(verified, 246), 'POST', 409);
    const refundBody = refundInput(verified, 245);
    const recorded = await e(order.path + tail + '/refunds', refundBody);
    assert.deepEqual(await e(order.path + tail + '/refunds', refundBody), recorded);
    const ready = await getSettlement();
    assert.deepEqual(ready.segments.map(row => [row.suborderId, row.deliveredGiftTimes, row.termination?.stoppedGiftTimes]),
      [[first.suborderId, 7, undefined], [second.suborderId, 2, 5], [promotion.suborderId, 0, 1]]);
    assert.deepEqual([ready.status, ready.deliveredGiftTimes, ready.cash.refundedCents, ready.cash.netReceivedCents,
      ready.totals.allocatedCents, ready.totals.differenceCents], ['ready_to_close', 9, 245, 441, 441, 0]);
    const close = { requestId: randomUUID(), calculationId: ready.finalCalculation.id };
    const confirmation = await e(order.path + '/settlement/close', close);
    assert.deepEqual(await e(order.path + '/settlement/close', close), confirmation);
    const closed = await getSettlement();
    assert.equal(closed.status, 'closed');
    assert.equal(new Set(closed.postings.map(row => row.eventId)).size, closed.postings.length);
    assert.ok(closed.postings.every(row => row.orderId === order.id));
    assert.equal(closed.postings.reduce((sum, row) => sum + row.amountCents, 0), 441);
    const { movements } = await e(order.path + '/settlement/cash-correction-requests');
    assert.deepEqual(movements.filter(row => row.kind === 'refund').map(row => [row.requestId, row.effectiveAmountCents]),
      [[refundBody.requestId, 245]]);
    const correction = await e(order.path + '/settlement/cash-correction-requests', {
      requestId: randomUUID(), movementRequestId: refundBody.requestId, movementKind: 'refund', expectedRevision: 1,
      correctedAmountCents: 240, evidence: '核对第二子单实际银行退款流水', reason: '第二子单原实退多记五分',
    });
    await seedClub('position', otherEmployee.id, 'deputy');
    await call('employee', order.path + '/settlement/corrections/' + correction.requestId + '/decision', otherEmployee,
      { expectedRevision: 1, decision: 'approved' }, 'PATCH');
    const corrected = await c(order.client);
    assert.deepEqual([corrected.deliveryProgress.segments[1].termination.refundedCents,
      corrected.settlement.cash.refundRemainingCents, corrected.settlement.cash.netReceivedCents], [240, 5, 446]);
  });

  await t.test('先停子单再停整单，各自退款范围互斥并允许分别补录退款', async () => {
    const order = await booked({ segments: [gift(2), gift(3, 60, 'double')] });
    const [, second] = (await c(order.client)).deliveryProgress.segments;
    const tail = '/suborders/' + second.suborderId + '/termination';
    const child = await c(order.client + tail, stopInput());
    assert.equal(child.refundDueCents, 180);
    const rest = await stop(order);
    assert.deepEqual([rest.stoppedPaidGiftTimes, rest.refundDueCents], [2, 100]);
    await c(order.client + tail, stopInput(), 409);
    const restChanged = await change(order, rest.revision);
    await refund(order, refundInput(restChanged, 101), 409);
    await refund(order, refundInput(restChanged, 100));
    const childView = (await c(order.client)).deliveryProgress.segments[1].termination;
    const checked = await e(order.path + tail, { requestId: randomUUID(), expectedRevision: childView.revision, reason: '核对子单款项' });
    await e(order.path + tail + '/refunds', refundInput(checked, 180));
    const settled = await call('admin', '/admin/club/orders/' + order.id + '/settlement', manager);
    assert.deepEqual([settled.status, settled.cash.refundDueCents, settled.cash.refundedCents, settled.cash.netReceivedCents],
      ['ready_to_close', 280, 280, 0]);
  });

  await t.test('未派发已核款订单逐项停送，只有最后一个子单停送且零实绩才退券', async () => {
    const couponId = await coupon();
    const order = await booked({ segments: [gift(50), gift(50, 50, 'double')], platformCouponId: couponId, publish: false });
    const { segments } = (await c(order.client)).deliveryProgress;
    const subpath = segment => '/suborders/' + segment.suborderId + '/termination';
    const first = await c(order.client + subpath(segments[0]), stopInput());
    assert.equal(first.refundDueCents, 2250);
    assert.equal(await available(couponId), false);
    const last = await c(order.client + subpath(segments[1]), stopInput());
    assert.equal(last.couponStatus, 'returned');
    assert.equal(await available(couponId), true);
    const finance = await call('admin', '/admin/club/orders/' + order.id + '/settlement', manager);
    assert.deepEqual([finance.cash.originalReceivedCents, finance.cash.refundDueCents, finance.cash.refundedCents], [4500, 4500, 0]);
  });

  await t.test('老板与派单人独立办理，保留原日报、核对现金、并发及重试只记一次', async () => {
    const order = await booked();
    const wrongOrder = await booked({ publish: false });
    const recorded = await report(order, 80);
    const input = stopInput();
    await stop(order, input, 404, stranger);
    await stop(order, { ...input, confirmed: false }, 400);
    const stopped = await stop(order, input);
    assert.deepEqual(await stop(order, input), stopped);
    await stop(order, { ...input, reason: '重复标识' }, 409);
    await stop(order, stopInput(), 409);
    assert.deepEqual([stopped.deliveredGiftTimes, stopped.stoppedPaidGiftTimes, stopped.fulfilledServiceCents,
      stopped.refundDueCents, stopped.refundedCents, stopped.netReceivedCents], [80, 20, 4000, 1000, 0, 5000]);
    await claim(order, 0, 1, 404);
    assert.deepEqual(await claim(order, 0, 100, 201, recorded.claimId), recorded.receipt);
    await claim(order, 0, 99, 409, recorded.claimId);
    const exception = await e(`/employee/club/orders/dispatch-workspace?view=list&stage=exception&through=2026-11-23&search=${order.id}`);
    assert.deepEqual(exception.list.items.map(item => item.exception), ['已停送']);
    assert.deepEqual(await e(recorded.path, recorded.body), recorded.report);
    await e(recorded.path, { ...recorded.body, requestId: randomUUID() }, 'POST', 409);
    await refund(order, refundInput(stopped, 100), 409);
    await change(order, stopped.revision, { reason: ' ' }, 400);
    const changed = await change(order, stopped.revision);
    await call('employee', order.path + '/termination/refunds', otherEmployee, refundInput(changed, 100), 'POST', 404);
    await call('employee', order.path + '/termination/changes', otherEmployee, {
      requestId: randomUUID(), expectedRevision: changed.revision, reason: '其他团员不能登记',
    }, 'POST', 404);
    await refund(wrongOrder, refundInput(changed, 100), 404);
    const payment = refundInput(changed, 600);
    const results = await Promise.all([
      refund(order, payment, [201, 409]), refund(order, refundInput(changed, 600), [201, 409], peer),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
    const first = results.find(Boolean);
    const winner = first.refunds[0];
    const retry = { ...payment, requestId: winner.requestId };
    assert.deepEqual(await refund(order, retry), first);
    const updated = await dispatcherView(order);
    await refund(order, { ...retry, amountCents: 500 }, 409);
    await refund(order, { ...refundInput(updated, 600), requestId: randomUUID() }, 409);
    await refund(order, refundInput(updated, 401), 409);
    const final = await refund(order, refundInput(updated, 400, '2026-11-22T09:01:00.000Z'));
    assert.deepEqual([final.refundedCents, final.refundRemainingCents, final.netReceivedCents], [1000, 0, 4000]);
    assert.ok(final.refunds.every(row => row.recordedByUserId === dispatcher.id && row.refundDueAtRecordingCents === 1000));
    await restartServer();
    assert.deepEqual(await dispatcherView(order), final);
    const read = await ownerView(order);
    assert.deepEqual(read.refunds.map(item => Object.keys(item).sort()), [['amountCents', 'occurredAt'], ['amountCents', 'occurredAt']]);
    assert.deepEqual(Object.keys(read.change), ['reason']);
    await correct(order, recorded, 85);
    const corrected = await dispatcherView(order);
    assert.deepEqual([corrected.fulfilledServiceCents, corrected.refundDueCents, corrected.refundedCents, corrected.excessRefundCents],
      [4250, 750, 1000, 250]);
    assert.deepEqual(corrected.refunds, final.refunds);
    const supplement = { ...recorded.body, requestId: randomUUID(), businessDate: days[1],
      kind: 'supplement', reason: '补报停送前实际赠送', lines: [{ giftTimes: 2, receivedHearts: null }] };
    await e(recorded.path, supplement);
    const latest = await dispatcherView(order);
    assert.deepEqual([latest.deliveredGiftTimes, latest.refundDueCents, latest.excessRefundCents], [87, 650, 350]);
  });

  await t.test('买赠、个人让利、尾差和折后现金沿用确认报价', async () => {
    for (const [times, personalDiscountCents, promotionalGiftTimes, expected, fulfilled] of [
      [80, 500, 0, 900, 3600], [90, 500, 0, 450, 4050], [95, 500, 0, 225, 4275],
      [80, 500, 5, 900, 3600], [90, 500, 5, 450, 4050], [95, 500, 5, 225, 4275],
      [80, undefined, 5, 1000, 4000],
    ]) {
      const order = await booked({ segments: [gift(100, 50, 'normal', promotionalGiftTimes)], personalDiscountCents });
      await report(order, times);
      let view = await stop(order);
      assert.deepEqual([view.refundDueCents, view.fulfilledServiceCents, view.stoppedPromotionalGiftTimes],
        [expected, fulfilled, promotionalGiftTimes]);
      if (times === 90) {
        assert.equal(view.fulfilledPersonalDiscountCents, 450);
        view = await change(order, view.revision);
        assert.equal((await refund(order, refundInput(view, 450))).netReceivedCents, 4050);
      }
    }
    const giftsOnly = await booked({ segments: [gift(100, 50, 'normal', 5)] });
    await report(giftsOnly, 100);
    await report(giftsOnly, 2, { segmentIndex: 1, capacity: 5 });
    const gifted = await stop(giftsOnly);
    assert.deepEqual([gifted.stoppedPaidGiftTimes, gifted.stoppedPromotionalGiftTimes, gifted.refundDueCents], [0, 3, 0]);
    const differentPrices = await booked({ segments: [gift(2, 51), gift(1, 80, 'double')], personalDiscountCents: 3 });
    await report(differentPrices, 1, { capacity: 2 });
    const priced = await stop(differentPrices);
    assert.equal(priced.fulfilledServiceCents + priced.refundDueCents, differentPrices.quote.totalAmountCents);
    assert.equal(priced.fulfilledServiceCents, 50);
  });

  await t.test('优惠券按最新赠送次数处理，停送后禁止发布', async () => {
    const unusedId = await coupon();
    const beforePublish = await booked({ platformCouponId: unusedId, publish: false });
    assert.equal(await available(unusedId), false);
    assert.equal((await c(beforePublish.client)).deliveryProgress.canRequestTermination, true);
    const stopped = await stop(beforePublish);
    assert.deepEqual([stopped.stoppedPaidGiftTimes, stopped.refundDueCents, stopped.couponStatus], [100, 4500, 'returned']);
    assert.equal(await available(unusedId), true);
    await e(beforePublish.path + '/publish', publishRequest(), 'POST', 409);
    const newOrder = await booked({ platformCouponId: unusedId, publish: false });
    assert.equal(await available(unusedId), false);
    assert.equal((await ownerView(beforePublish)).couponStatus, 'returned');
    assert.equal(newOrder.quote.totalAmountCents, 4500);

    const appliedId = await coupon();
    const applied = await booked({ platformCouponId: appliedId });
    await report(applied, 90);
    const kept = await stop(applied);
    assert.deepEqual([kept.refundDueCents, kept.fulfilledPlatformDiscountCents, kept.couponStatus], [450, 450, 'used']);
    assert.equal(await available(appliedId), false);

    const unknownId = await coupon();
    const unknown = await booked({ platformCouponId: unknownId });
    const two = await report(unknown, 2, { receivedHearts: null });
    assert.equal((await stop(unknown)).couponStatus, 'used');
    assert.equal(await available(unknownId), false);
    await correct(unknown, two, 0, null);
    const corrected = await ownerView(unknown);
    assert.equal(corrected.couponStatus, 'returned');
    assert.equal(corrected.refundDueCents, 4500);
    assert.equal(await available(unknownId), true);

    const underpaid = await booked({ received: 100, publish: false });
    assert.equal((await c(underpaid.client)).deliveryProgress.canRequestTermination, false);
    await stop(underpaid, stopInput(), 409);
  });

  await t.test('停送返券后补录正数实绩须原子收回券，已他单用券时不写入补报或更正', async () => {
    const orders = db.collection('club_orders');
    const reports = db.collection('club_daily_reports');
    const objectId = order => new mongoose.Types.ObjectId(order.id);
    const couponState = order => orders.findOne({ _id: objectId(order) }, { projection: {
      activePromotionCouponId: 1, promotionCouponReturnedAt: 1, fulfillmentRevision: 1, pendingDailyReport: 1,
      giftPriceAdjustmentState: 1,
    } });
    const facts = order => reports.find({ orderId: objectId(order) }).sort({ _id: 1 }).toArray();
    const correction = (order, original) => ({
      path: `${order.path}/daily-reports/${original.report.originalId}/corrections`,
      body: { requestId: randomUUID(), expectedVersion: 1, reason: '复核停送前的实际记录', lines: [{ giftTimes: 1 }] },
    });
    const supplement = (original, businessDate) => ({
      path: original.path,
      body: { ...original.body, requestId: randomUUID(), businessDate, kind: 'supplement', reason: '补录停送前赠送', lines: [{ giftTimes: 1 }] },
    });
    async function assertRejected(order, request) {
      const state = await couponState(order);
      assert.ok(state.promotionCouponReturnedAt);
      assert.equal(state.activePromotionCouponId, undefined);
      const before = await facts(order);
      await e(request.path, request.body, 'POST', 409);
      assert.deepEqual(await couponState(order), state);
      assert.deepEqual(await facts(order), before);
    }

    const combinedCoupon = await coupon();
    const combined = await booked({ segments: [gift(50), gift(50, 50, 'double')], platformCouponId: combinedCoupon });
    const original = await report(combined, 0, { capacity: 50 });
    const children = (await c(combined.client)).deliveryProgress.segments;
    for (const child of children) await c(`${combined.client}/suborders/${child.suborderId}/termination`, stopInput());
    assert.equal(await available(combinedCoupon), true);

    const extra = supplement(original, days[2]);
    const [recorded, replayed] = await Promise.all([
      e(extra.path, extra.body), e(extra.path, extra.body, 'POST', 201, peer),
    ]);
    assert.deepEqual(replayed, recorded);
    assert.equal((await facts(combined)).filter(row => row.requestId === extra.body.requestId).length, 1);
    let state = await couponState(combined);
    assert.equal(state.activePromotionCouponId, combinedCoupon);
    assert.equal(state.promotionCouponReturnedAt, undefined);
    assert.equal(state.pendingDailyReport, undefined);
    assert.equal(await available(combinedCoupon), false);
    await correct(combined, { report: recorded }, 0);
    assert.equal(await available(combinedCoupon), true);
    await assertRejected(combined, supplement(original, original.body.businessDate));
    assert.equal(await available(combinedCoupon), true);

    const competing = await booked({ platformCouponId: combinedCoupon, publish: false });
    const amend = correction(combined, original);
    await assertRejected(combined, amend);
    assert.equal((await couponState(competing)).activePromotionCouponId, combinedCoupon);
    await stop(competing);
    const recovered = await e(amend.path, amend.body);
    assert.equal(recovered.version, 2);
    assert.deepEqual(await e(amend.path, amend.body), recovered);
    state = await couponState(combined);
    assert.equal(state.activePromotionCouponId, combinedCoupon);
    assert.equal(state.promotionCouponReturnedAt, undefined);
    assert.equal(state.pendingDailyReport, undefined);

    for (const kind of ['whole_order', 'declined_adjustment']) {
      const couponId = await coupon();
      const order = await booked({ platformCouponId: couponId });
      const zero = await report(order, 0);
      if (kind === 'whole_order') {
        await stop(order);
      } else {
        const shift = { quoteSegment: 1, giftTimes: 10, targetPeriod: 'double', targetUnitPriceCents: 60 };
        const preview = await e(order.path + '/fulfillment/price-preview', shift);
        const proposal = await e(order.path + '/price-adjustment', {
          ...shift, requestId: randomUUID(), expectedVersion: preview.adjustmentReview.version, reason: '核对新的送心报价',
        });
        await c(order.client + '/price-adjustment/decision', {
          requestId: randomUUID(), adjustmentId: proposal.id, expectedRevision: proposal.revision, decision: 'decline',
        });
      }
      assert.equal(await available(couponId), true);
      const other = await booked({ platformCouponId: couponId, publish: false });
      const request = kind === 'whole_order' ? correction(order, zero) : supplement(zero, days[1]);
      await assertRejected(order, request);
      await stop(other);
      const restored = await e(request.path, request.body);
      assert.equal(restored.giftTimes, 1);
      assert.deepEqual(await e(request.path, request.body), restored);
      const restoredState = await couponState(order);
      assert.equal(restoredState.activePromotionCouponId, couponId);
      assert.equal(restoredState.promotionCouponReturnedAt, undefined);
      assert.equal(await available(couponId), false);
    }
  });

  await t.test('缺老板绑定时可线下登记，已结单不能改原现金记录', async () => {
    const order = await booked({ offline: true });
    await stop(order, stopInput(), 404);
    await change(order, 0, {}, 409);
    const changed = await change(order, 0, { customerRequestReference: '老板在线下提供的退款登记编号' });
    assert.equal(changed.origin, 'reported_customer_request');
    assert.equal(changed.refundDueCents, 5000);
    await db.collection('club_orders').updateOne({ 'giftTermination.id': changed.id }, { $set: { closedAt: new Date() } });
    await refund(order, refundInput(changed, 5000), 409);
  });

  await t.test('跨期拒补按原成交退款，两个入口共用一笔实退', async () => {
    const order = await booked();
    await report(order, 95);
    const shift = { quoteSegment: 1, giftTimes: 5, targetPeriod: 'double', targetUnitPriceCents: 60 };
    const preview = await e(order.path + '/fulfillment/price-preview', shift);
    const proposal = await e(order.path + '/price-adjustment', {
      ...shift, expectedVersion: preview.adjustmentReview.version, reason: '跨期约定剩余次数每次加价', requestId: randomUUID(),
    });
    const refusal = await c(order.client + '/price-adjustment/decision', {
      requestId: randomUUID(), adjustmentId: proposal.id, expectedRevision: proposal.revision, decision: 'decline',
    });
    assert.equal('requestId' in refusal, false);
    assert.deepEqual(Object.keys(refusal.decision).sort(), ['decidedAt', 'source', 'value']);
    const view = await dispatcherView(order);
    assert.deepEqual([view.id, view.origin, view.refundDueCents, view.supplementReceivedCents], [refusal.id, 'declined_adjustment', 250, 0]);
    const financeSettlement = () => call('admin', `/admin/club/orders/${order.id}/settlement`, manager);
    const pending = await financeSettlement();
    assert.equal(pending.status, 'review_required');
    assert.deepEqual([pending.cash.originalReceivedCents, pending.cash.supplementReceivedCents,
      pending.cash.refundDueCents, pending.cash.refundedCents, pending.cash.refundRemainingCents, pending.cash.netReceivedCents],
    [5000, 0, 250, 0, 250, 5000]);
    const payment = refundInput(view, 250);
    const legacy = { adjustmentId: payment.terminationId, expectedRevision: payment.expectedRevision,
      kind: 'refund', requestId: payment.requestId, amountCents: payment.amountCents, occurredAt: payment.occurredAt };
    await Promise.all([refund(order, payment), e(order.path + '/price-adjustment/payments', legacy)]);
    const settled = await ownerView(order);
    assert.deepEqual([settled.refundedCents, settled.netReceivedCents, settled.supplementReceivedCents, settled.refunds.length], [250, 4750, 0, 1]);
    const refunded = await financeSettlement();
    assert.equal(refunded.status, 'ready_to_close');
    assert.deepEqual([refunded.deliveredGiftTimes, refunded.cash.originalReceivedCents, refunded.cash.supplementReceivedCents,
      refunded.cash.refundDueCents, refunded.cash.refundedCents, refunded.cash.refundRemainingCents,
      refunded.cash.netReceivedCents, refunded.totals.allocatedCents], [95, 5000, 0, 250, 250, 0, 4750, 4750]);
    assert.deepEqual(refunded.termination.refunds.map(row => [row.requestId, row.recordedByUserId, row.amountCents]),
      [[payment.requestId, dispatcher.id, 250]]);
    const amended = (await c(order.client)).deliveryProgress.priceAdjustment;
    assert.deepEqual(Object.keys(amended.payments[0]).sort(), ['amountCents', 'kind', 'occurredAt']);
  });
});
