import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { captchaCode, startSystem } from './start-system.mjs';

const employeeOrders = '/employee/club/orders';
const clientOrders = '/client/orders';
const objectId = value => new mongoose.Types.ObjectId(value);
const idPattern = /^[a-f0-9]{24}$/;

function segmentIds(order) {
  return order.suborders.map(child => child.id);
}

function withoutDispatchIds(state) {
  return {
    ...state,
    segments: state.segments.map(({ suborderId: _suborder, shares, offers, ...segment }) => ({
      ...segment,
      shares: shares.map(({ suborderId: _share, ...share }) => share),
      offers: offers.map(({ suborderId: _offer, ...offer }) => offer),
    })),
    claims: state.claims.map(({ result: { suborderId: _suborder, ...result }, ...claim }) => ({ ...claim, result })),
  };
}

function withoutReportIds({ suborderId: _suborder, lines, ...report }) {
  return { ...report, lines: lines.map(({ suborderId: _line, ...line }) => line) };
}

function withoutNotificationProgress({ intakeNoticePendingAt: _intake, publication, ...order }) {
  const { pending: _pending, nextAttemptAt: _next, deliveredAt: _delivered, ...published } = publication;
  return { ...order, publication: published };
}

test('送心子单的真实接口与历史兼容', { timeout: 120000 }, async t => {
  const origins = Object.fromEntries(['admin', 'employee', 'client', 'site'].map(app => [app, `https://${app}.suborders.test`]));
  const { db, base, password, seedClub, restartServer } = await startSystem(t, {
    database: 'gift_suborders_e2e', adminUsername: 'suborders_admin', origins,
  });
  const challenges = new Map();
  async function call(app, path, actor, body, method = body === undefined ? 'GET' : 'POST', status = method === 'POST' ? 201 : 200) {
    const headers = { origin: origins[app] };
    if (actor?.token) headers.authorization = `Bearer ${actor.token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (path.startsWith('/user/') && challenges.has(app)) headers.cookie = challenges.get(app);
    const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, status, `${method} ${path} ${JSON.stringify(result)}`);
    if (path.startsWith('/captcha/')) {
      const cookie = response.headers.getSetCookie().find(item => item.startsWith('sky_captcha_'));
      challenges.set(app, cookie.split(';')[0]);
    }
    return result.data;
  }
  async function login(app, username) {
    await call(app, `/captcha/login?app=${app}`);
    return call(app, '/user/login?type=account', undefined, { app, username, password, captcha: captchaCode });
  }
  const administrator = await login('admin', 'suborders_admin');
  const dispatcher = await login('employee', 'suborders_admin');
  const customerName = 'suborders_customer';
  await call('client', '/captcha/register?app=client');
  await call('client', '/user/register?type=account', undefined, { app: 'client', username: customerName, password, captcha: captchaCode });
  const customer = await login('client', customerName);
  await seedClub('name', '送心子单');
  await seedClub('member', dispatcher.id, 'active', 'dispatcher');
  await seedClub('grant', administrator.id, 'CLUB_COMMISSION_MANAGE');
  await call('admin', '/admin/club/commission-rule', administrator, { expectedVersion: 0, clubFeeCents: 5 }, 'PATCH');

  const employee = (path, ...args) => call('employee', path, dispatcher, ...args);
  const client = (path, ...args) => call('client', path, customer, ...args);
  const orders = db.collection('club_orders');
  const reports = db.collection('club_daily_reports');
  const pricing = (path, giftSegments, expectedRevision = 0, status = 200) => employee(path + '/pricing', {
    ruleVersion: 1, dispatchFeeCents: 5, expectedRevision, giftSegments,
  }, 'PATCH', status);
  const pay = (path, amountCents, pricingRevision = 1) => employee(path + '/receipts', {
    requestId: randomUUID(), pricingRevision, receivedAmountCents: amountCents, receivedAt: '2026-11-21T01:00:00.000Z',
  });
  const publishInput = (giftDispatchSegments, pricingRevision = 1) => ({
    requestId: randomUUID(), pricingRevision, ruleVersion: 1, commissionReviewRevision: 0, giftDispatchSegments,
  });
  const window = (startDate, endDate = startDate) => ({ startDate, endDate, openToClaim: true, directed: [] });

  await t.test('组合建单和核款保留两个约定子单，允许先派一个及原单续期', async () => {
    const suborders = [
      { period: 'double', paidGiftTimes: 70, dailyGiftTimes: 10, startDate: '2026-12-01', endDate: '2026-12-07' },
      { period: 'normal', paidGiftTimes: 140, dailyGiftTimes: 20, startDate: '2026-12-08', endDate: '2026-12-14' },
    ];
    const input = { requestId: randomUUID(), recipientGameAccount: '组合下单老板', dispatcherUserId: dispatcher.id, suborders };
    await client(clientOrders, { ...input, requestedGiftTimes: 211 }, 'POST', 400);
    const [created, replayed] = await Promise.all([client(clientOrders, input), client(clientOrders, input)]);
    assert.equal(created.id, replayed.id);
    assert.equal(created.requestedGiftTimes, 210);
    assert.equal(created.estimatedReceivedHearts, 280);
    assert.equal(created.deliveryPeriodPreference, 'split');
    assert.equal(created.doubleGiftTimes, 70);
    assert.equal(created.suborderPlanConfirmed, true);
    const ids = segmentIds(created);
    assert.equal(ids.length, 2);
    assert.ok(ids.every(id => idPattern.test(id)));
    assert.equal(new Set(ids).size, 2);
    assert.deepEqual(replayed.suborders, created.suborders);
    assert.deepEqual(created.suborders.map(({ id: _id, kind, segmentIndex, ...terms }) => terms), suborders);
    await client(clientOrders, { ...input, suborders: suborders.toReversed() }, 'POST', 409);
    assert.equal(await orders.countDocuments({ requestId: input.requestId }), 1);

    const employeePath = `${employeeOrders}/${created.id}`;
    const clientPath = `${clientOrders}/${created.id}`;
    const quotes = suborders.map((terms, index) => ({ ...terms, suborderId: ids[index], unitPriceCents: index ? 65 : 50 }));
    await pricing(employeePath, [quotes[0]], 0, 400);
    await pricing(employeePath, [quotes[0], { ...quotes[1], suborderId: ids[0] }], 0, 400);
    await pricing(employeePath, [quotes[0], { ...quotes[1], startDate: '2026-12-07' }], 0, 400);
    await pricing(employeePath, [{ ...quotes[0], paidGiftTimes: 60 }, { ...quotes[1], paidGiftTimes: 150 }], 0, 400);
    const firstQuote = await pricing(employeePath, quotes);
    assert.equal(firstQuote.quote.totalAmountCents, 12600);
    assert.deepEqual(segmentIds(firstQuote), ids);
    const editedQuote = await pricing(employeePath, [{ ...quotes[0], unitPriceCents: 60 }, quotes[1]], 1);
    assert.equal(editedQuote.quote.totalAmountCents, 13300);
    assert.deepEqual(segmentIds(editedQuote), ids);
    await pay(employeePath, 13300, 2);
    await pricing(employeePath, quotes, 2, 409);

    const initialPlan = publishInput([{ suborderId: ids[0], ...window('2026-12-01', '2026-12-07') }], 2);
    await employee(employeePath + '/publish', {
      ...initialPlan, giftDispatchSegments: [{ suborderId: ids[0], ...window('2026-11-30', '2026-12-07') }],
    }, 'POST', 400);
    const publication = await employee(employeePath + '/publish', initialPlan);
    assert.equal(publication.id, created.id);
    assert.equal((await employee(employeePath + '/publish', initialPlan)).publishedAt, publication.publishedAt);
    const allocations = await employee(employeePath + '/gift-dispatch');
    assert.deepEqual(segmentIds(allocations), ids);
    assert.deepEqual(allocations.segmentTotals.map(({ suborderId, configured }) => [suborderId, configured]), [[ids[0], true], [ids[1], false]]);
    const progress = (await client(clientPath)).deliveryProgress;
    assert.deepEqual(progress.segments.map(({ suborderId, fulfillmentStatus }) => [suborderId, fulfillmentStatus]),
      [[ids[0], 'in_progress'], [ids[1], 'not_started']]);
    assert.equal(progress.agreedGiftTimes, 210);
    assert.equal(progress.closedAt, null);

    const nextWindow = { startDate: '2026-12-15', endDate: '2026-12-16' };
    const nextTerms = { period: 'normal', paidGiftTimes: 4, dailyGiftTimes: 2 };
    const nextRequest = await client(clientPath + '/continuation-requests', { requestId: randomUUID(), ...nextWindow, ...nextTerms });
    const nextQuote = await employee(employeePath + '/continuation-quotes', {
      requestId: randomUUID(), customerRequestId: nextRequest.requestId, segment: { ...nextTerms, unitPriceCents: 50 },
    });
    const quotePath = `/continuation-quotes/${nextQuote.requestId}`;
    await client(clientPath + quotePath + '/acceptance', { requestId: randomUUID() });
    assert.deepEqual(segmentIds(await client(clientPath)), ids);
    const nextReceipt = await employee(employeePath + quotePath + '/receipt', {
      requestId: randomUUID(), receivedAmountCents: 200, receivedAt: '2026-11-22T01:00:00.000Z',
    });
    assert.match(nextReceipt.suborderId, idPattern);
    assert.ok(!ids.includes(nextReceipt.suborderId));
    assert.equal(nextReceipt.segmentIndex, 2);
    const continued = await client(clientPath);
    assert.deepEqual(segmentIds(continued), [...ids, nextReceipt.suborderId]);
    assert.equal(continued.deliveryProgress.agreedGiftTimes, 214);
    assert.deepEqual(continued.suborders[2], {
      id: nextReceipt.suborderId, kind: 'continuation', segmentIndex: 2, ...nextTerms, ...nextWindow, unitPriceCents: 50,
    });
    assert.equal(await orders.countDocuments({ requestId: input.requestId }), 1);

    const solo = await employee(employeeOrders, { requestId: randomUUID(), recipientGameAccount: '单个子单',
      existingCustomerUserId: customer.id, suborders: [suborders[1]] });
    assert.equal(solo.requestedGiftTimes, 140);
    assert.equal(solo.estimatedReceivedHearts, 140);
    assert.equal(solo.suborders.length, 1);
    assert.match(solo.suborders[0].id, idPattern);
  });

  await t.test('修改灵活报价保留子单编号，改价续送沿用原子单日期', async () => {
    const order = await client(clientOrders, { requestId: randomUUID(), recipientGameAccount: '调整子单约定',
      requestedGiftTimes: 2, dispatcherUserId: dispatcher.id });
    const path = employeeOrders + '/' + order.id;
    const original = order.suborders[0].id;
    const first = { suborderId: original, period: 'normal', paidGiftTimes: 1, dailyGiftTimes: 1, unitPriceCents: 50 };
    const dates = { startDate: '2026-12-05', endDate: '2026-12-05' };
    const quote = await pricing(path, [{ ...first, ...dates }, { ...first, ...dates, suborderId: null }]);
    const second = quote.suborders[1].id;
    assert.notEqual(second, original);
    const rearranged = await pricing(path, [{ ...first, ...dates, suborderId: second }, first], 1);
    assert.deepEqual(segmentIds(rearranged), [second, original]);
    assert.equal(rearranged.suborders[1].startDate, undefined);
    const replaced = await pricing(path, [{ ...first, ...dates, suborderId: second }, { ...first, suborderId: null }], 2);
    const replacement = replaced.suborders[1].id;
    assert.ok(![original, second].includes(replacement));
    await pricing(path, [first, { ...first, suborderId: second }], 3, 400);
    await pay(path, 100, 3);
    await employee(path + '/publish', publishInput([{ suborderId: replacement, ...window('2026-12-09') }], 3));
    const pending = await employee(employeeOrders + '?responsibility=dispatcher&dispatchFilter=pending');
    assert.ok(pending.items.some(item => item.id === order.id));
    const shift = { suborderId: second, giftTimes: 1, targetPeriod: 'double', targetUnitPriceCents: 60 };
    await employee(path + '/fulfillment/price-preview', { ...shift, quoteSegment: 2 }, 'POST', 400);
    const preview = await employee(path + '/fulfillment/price-preview', shift);
    const adjustment = await employee(path + '/price-adjustment', { ...shift, expectedVersion: preview.adjustmentReview.version,
      requestId: randomUUID(), reason: '未开始子单确认新价' });
    const accepted = await client(clientOrders + '/' + order.id + '/price-adjustment/decision', {
      requestId: randomUUID(), adjustmentId: adjustment.id, expectedRevision: adjustment.revision, decision: 'accept',
    });
    const paid = await employee(path + '/price-adjustment/payments', { requestId: randomUUID(), adjustmentId: accepted.id,
      expectedRevision: accepted.revision, kind: 'supplement', amountCents: 10, occurredAt: '2026-11-23T00:00:00Z' });
    const revised = (await client(clientOrders + '/' + order.id)).suborders;
    const child = revised.find(row => row.id === paid.newSuborderId);
    assert.deepEqual([child.kind, child.sourceSuborderId, child.startDate, child.endDate],
      ['adjustment', second, dates.startDate, dates.endDate]);
    const configure = date => ({ requestId: randomUUID(), segments: [{ suborderId: child.id, ...window(date) }] });
    await employee(path + '/gift-dispatch', configure('2026-12-09'), 'POST', 400);
    await employee(path + '/gift-dispatch', configure(dates.startDate));
    assert.ok(!(await employee(employeeOrders + '?responsibility=dispatcher&dispatchFilter=pending')).items.some(item => item.id === order.id));
  });

  await t.test('全部子单已停送后，不能创建续单或核款激活先前的续单报价', async () => {
    const order = await client(clientOrders, { requestId: randomUUID(), recipientGameAccount: '停送后的续单',
      requestedGiftTimes: 2, dispatcherUserId: dispatcher.id });
    const path = employeeOrders + '/' + order.id;
    const ownerPath = clientOrders + '/' + order.id;
    const term = { period: 'normal', paidGiftTimes: 1, dailyGiftTimes: 1 };
    const line = { ...term, unitPriceCents: 50 };
    const { suborders: [a, b] } = await pricing(path, [line, line]);
    await pay(path, 100);
    await employee(path + '/publish', publishInput([{ suborderId: a.id, ...window('2026-12-01') }]));
    const stop = child => client(ownerPath + '/suborders/' + child.id + '/termination', { requestId: randomUUID(), confirmed: true });
    await stop(a);
    const extra = { ...term, startDate: '2026-12-08', endDate: '2026-12-08' };
    const request = await client(ownerPath + '/continuation-requests', { ...extra, requestId: randomUUID() });
    const quote = await employee(path + '/continuation-quotes', { requestId: randomUUID(), customerRequestId: request.requestId, segment: line });
    const action = '/continuation-quotes/' + quote.requestId;
    await client(ownerPath + action + '/acceptance', { requestId: randomUUID() });
    await stop(b);
    assert.equal((await client(ownerPath)).deliveryProgress.canRequestContinuation, false);
    await client(ownerPath + '/continuation-requests', { ...extra, requestId: randomUUID() }, 'POST', 409);
    await employee(path + action + '/receipt', { requestId: randomUUID(), receivedAmountCents: 50,
      receivedAt: '2026-11-22T01:00:00Z' }, 'POST', 409);
    assert.deepEqual(segmentIds(await client(ownerPath)), [a.id, b.id]);
  });

  await t.test('旧按次记录迁移保留原单、日报版本与结单快照，并可安全重跑', async () => {
    const day = '2026-11-25';
    const input = { requestId: randomUUID(), recipientGameAccount: '旧按次混合单', dispatcherUserId: dispatcher.id,
      requestedGiftTimes: 2, deliveryPeriodPreference: 'split', doubleGiftTimes: 1 };
    const created = await client(clientOrders, input);
    const ids = segmentIds(created);
    const id = objectId(created.id);
    const path = `${employeeOrders}/${created.id}`;
    const clientPath = `${clientOrders}/${created.id}`;
    const claimsPath = `/employee/club/gift-claims/${created.id}`;
    await pricing(path, ['double', 'normal'].map(period => ({ period, paidGiftTimes: 1, dailyGiftTimes: 1, unitPriceCents: 60 })));
    await pay(path, 120);
    const publish = publishInput([
      { segmentIndex: 0, ...window(day), openToClaim: false,
        directed: [{ userId: dispatcher.id, dailyGiftTimes: 1, startDate: day, endDate: day }] },
      { segmentIndex: 1, ...window(day) },
    ]);
    const originalPublication = await employee(path + '/publish', publish);
    const allocation = await employee(path + '/gift-dispatch');
    const directedInput = { requestId: randomUUID(), segmentIndex: 0, kind: 'directed', offerId: allocation.segments[0].offers[0].id };
    const publicInput = { requestId: randomUUID(), segmentIndex: 1, kind: 'public', dailyGiftTimes: 1 };
    const claimedFirst = await employee(claimsPath, directedInput);
    const claimedSecond = await employee(claimsPath, publicInput);
    await employee('/employee/songxinhao', { name: '历史日报送心号' });
    const [personalAccount] = await employee('/employee/songxinhao/linkable');
    const link = shareId => employee(`${path}/shares/${shareId}/execution-accounts`, { personalAccountId: personalAccount.id });
    const account = await link(claimedFirst.shareId);
    assert.equal((await link(claimedSecond.shareId)).id, account.id);
    const reportPath = `${path}/shares/${claimedFirst.shareId}/execution-accounts/${account.id}/daily-reports`;
    const reportInput = { requestId: randomUUID(), kind: 'daily', businessDate: day, lines: [
      { giftTimes: 1, receivedHearts: 2 }, { shareId: claimedSecond.shareId, giftTimes: 1, receivedHearts: 1 },
    ] };
    const recorded = await employee(reportPath, reportInput);
    const correctionInput = { requestId: randomUUID(), expectedVersion: 1, reason: '复核到账颗数', lines: [
      { giftTimes: 1, receivedHearts: 3 }, { shareId: claimedSecond.shareId, giftTimes: 1, receivedHearts: 1 },
    ] };
    const correctionsPath = `${path}/daily-reports/${recorded.originalId}/corrections`;
    const corrected = await employee(correctionsPath, correctionInput);
    const ready = await employee(path + '/settlement');
    assert.equal(ready.status, 'ready_to_close');
    const closeInput = { requestId: randomUUID(), calculationId: ready.finalCalculation.id };
    const closed = await employee(path + '/settlement/close', closeInput);
    const calculations = db.collection('club_settlement_calculations');
    const evidence = db.collection('club_settlement_evidence');
    const calculationKey = { _id: closeInput.calculationId, orderId: id };
    const evidenceKey = { calculationId: closeInput.calculationId };
    const calculationBefore = await calculations.findOne(calculationKey);
    const evidenceBefore = await evidence.find(evidenceKey).sort({ sequence: 1 }).toArray();
    assert.ok(calculationBefore);
    assert.ok(evidenceBefore.length);

    const historicalId = objectId();
    const historicalShare = objectId();
    await orders.insertOne({ _id: historicalId, clubId: 'club', source: 'direct_dispatch', businessType: 'heart_delivery',
      requestId: randomUUID(), createdByUserId: dispatcher.id, dispatcherUserId: dispatcher.id, customerUserId: customer.id,
      customerLinkStatus: 'verified', dispatchStatus: 'published', recipientGameAccount: '历史按颗老板',
      heartDelivery: { requestedHearts: 20, agreedDeadline: day },
      shares: [{ _id: historicalShare, userId: dispatcher.id, hearts: 12, executionGameAccounts: [] }],
    });
    const oldReportId = objectId();
    await reports.insertOne({ _id: oldReportId, orderId: historicalId, shareId: historicalShare, userId: dispatcher.id,
      requestId: randomUUID(), accountId: objectId(), originalId: oldReportId, version: 1, businessDate: day, kind: 'daily',
      receivedHearts: 11, lines: [{ giftTimes: 2, receivedHearts: 11, period: 'double' }],
    });

    const original = await orders.findOne({ _id: id });
    await orders.updateOne({ _id: id }, { $unset: { giftSuborders: '' }, $set: { giftDispatch: withoutDispatchIds(original.giftDispatch) } });
    for (const report of await reports.find({ orderId: id }).toArray()) {
      const migratedFieldsRemoved = withoutReportIds(report);
      if (report.version === 1) {
        delete migratedFieldsRemoved.lines[0].shareId;
        delete migratedFieldsRemoved.lines[0].quoteSegment;
      }
      await reports.replaceOne({ _id: report._id }, migratedFieldsRemoved);
    }
    const historical = await orders.findOne({ _id: historicalId });
    const historicalReport = await reports.findOne({ _id: oldReportId });
    const orderCount = await orders.countDocuments();
    const reportCount = await reports.countDocuments();
    const legacyOrder = await orders.findOne({ _id: id });
    const legacyReports = await reports.find({ orderId: id }).sort({ version: 1 }).toArray();
    assert.equal(legacyOrder.giftSuborders, undefined);
    assert.equal(legacyReports[0].lines[0].shareId, undefined);
    assert.ok(legacyReports.every(report => report.suborderId === undefined && report.lines.every(line => line.suborderId === undefined)));

    async function rerunMigration() {
      const migrations = db.collection('migrations');
      assert.equal((await migrations.deleteOne({ version: 'v6' })).deletedCount, 1);
      await restartServer();
      assert.ok(await migrations.findOne({ version: 'v6' }));
      assert.equal(await orders.countDocuments(), orderCount);
      assert.equal(await reports.countDocuments(), reportCount);
      assert.deepEqual(await orders.findOne({ _id: historicalId }), historical);
      assert.deepEqual(await reports.findOne({ _id: oldReportId }), historicalReport);
      assert.deepEqual(await calculations.findOne(calculationKey), calculationBefore);
      assert.deepEqual(await evidence.find(evidenceKey).sort({ sequence: 1 }).toArray(), evidenceBefore);
      return {
        order: await orders.findOne({ _id: id }),
        reports: await reports.find({ orderId: id }).sort({ version: 1 }).toArray(),
      };
    }

    const migrated = await rerunMigration();
    const { giftSuborders, giftDispatch, ...facts } = migrated.order;
    const { giftDispatch: oldDispatch, ...oldFacts } = legacyOrder;
    assert.deepEqual(withoutNotificationProgress(facts), withoutNotificationProgress(oldFacts));
    assert.deepEqual(withoutDispatchIds(giftDispatch), oldDispatch);
    assert.deepEqual(giftSuborders, ids.map((suborderId, segmentIndex) => ({
      id: suborderId, kind: 'paid', segmentIndex, period: segmentIndex ? 'normal' : 'double',
      paidGiftTimes: 1, dailyGiftTimes: 1, unitPriceCents: 60, startDate: day, endDate: day,
    })));
    assert.deepEqual(giftDispatch.segments.map(segment => segment.suborderId), ids);
    assert.deepEqual(giftDispatch.segments.map(segment => segment.shares[0].suborderId), ids);
    assert.equal(giftDispatch.segments[0].offers[0].suborderId, ids[0]);
    assert.deepEqual(giftDispatch.claims.map(claim => claim.result.suborderId), ids);
    assert.deepEqual(migrated.reports.map(withoutReportIds), legacyReports);
    assert.ok(migrated.reports.every(report => report.suborderId === ids[0]));
    assert.deepEqual(migrated.reports.map(report => report.lines.map(line => line.suborderId)), [ids, ids]);
    const rerun = await rerunMigration();
    assert.deepEqual(withoutNotificationProgress(rerun.order), withoutNotificationProgress(migrated.order));
    assert.deepEqual(rerun.reports, migrated.reports);

    assert.equal((await client(clientOrders, input)).id, created.id);
    assert.deepEqual(segmentIds(await client(clientPath)), ids);
    assert.equal((await employee(path + '/publish', publish)).publishedAt, originalPublication.publishedAt);
    assert.deepEqual(await employee(claimsPath, directedInput), claimedFirst);
    assert.deepEqual(await employee(claimsPath, publicInput), claimedSecond);
    assert.deepEqual(await employee(path + '/settlement/close', closeInput), closed);
    const replayedReport = await employee(reportPath, reportInput);
    assert.equal(replayedReport.id, recorded.id);
    assert.equal(replayedReport.receivedHearts, recorded.receivedHearts);
    assert.deepEqual(replayedReport.lines.map(line => line.suborderId), ids);
    const replayedCorrection = await employee(correctionsPath, correctionInput);
    assert.equal(replayedCorrection.id, corrected.id);
    assert.equal(replayedCorrection.receivedHearts, corrected.receivedHearts);
    assert.deepEqual(replayedCorrection.previous.lines.map(line => line.suborderId), ids);
    const history = await employee(`${path}/daily-reports?suborderId=${ids[1]}`);
    assert.deepEqual(history.items.map(report => report.id), [corrected.id, recorded.id]);
    const historicalView = await client(`${clientOrders}/${historicalId}`);
    assert.equal(historicalView.suborders, undefined);
    assert.equal(historicalView.requestedHearts, 20);
    assert.equal(historicalView.deliveryProgress.creditedHearts, 11);
  });
});
