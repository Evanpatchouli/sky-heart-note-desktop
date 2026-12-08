import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { once } from 'node:events';
import { io } from 'socket.io-client';
import mongoose from 'mongoose';
import { captchaCode, startSystem } from './start-system.mjs';

const origin = app => `https://${app}.gift.test`;
const actorPath = '/employee/club';
const firstDay = '2026-12-01';
const lastDay = '2026-12-10';

test('已核款订单按计价段公开或定向承接，改派保留已送事实并用一次性邀请注册', { timeout: 120000 }, async t => {
  const { db, base, password, seedClub, startPeer, restartServer } = await startSystem(t, {
    database: 'club_gift_dispatch_e2e', adminUsername: 'gift_admin',
    origins: Object.fromEntries(['admin', 'employee', 'client', 'site'].map(app => [app, origin(app)])),
  });

  async function request(app, path, { method = 'GET', auth, body, status = 200, cookie, server = base } = {}) {
    const headers = { origin: origin(app) };
    if (auth) headers.authorization = `Bearer ${auth.token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
    const response = await fetch(server + path, { method, headers, body: JSON.stringify(body) });
    const payload = await response.json();
    assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(payload)}`);
    return { data: payload.data, cookie: response.headers.getSetCookie()[0]?.split(';')[0] };
  }

  const get = async (auth, path, status = 200, app = 'employee') => (await request(app, path, { auth, status })).data;
  const post = async (auth, path, body, status = 201) =>
    (await request('employee', path, { method: 'POST', auth, body, status })).data;
  const write = async (app, path, method, auth, body, status = 200) =>
    (await request(app, path, { method, auth, body, status })).data;
  async function login(app, username) {
    const { cookie } = await request(app, `/captcha/login?app=${app}`);
    return (await request(app, '/user/login?type=account', {
      method: 'POST', status: 201, cookie, body: { app, username, password, captcha: captchaCode },
    })).data;
  }

  const manager = await login('admin', 'gift_admin');
  const dispatcher = await login('employee', 'gift_admin');
  await seedClub('name', '按次俱乐部');
  await seedClub('member', dispatcher.id, 'active', 'dispatcher');
  await seedClub('grant', manager.id, 'CLUB_COMMISSION_MANAGE');
  await write('admin', '/admin/club/commission-rule', 'PATCH', manager, { basis: 'gift_times', expectedVersion: 0, clubFeeCents: 3 });

  async function invite(username) {
    const { invitationUrl, expiresAt } = await post(dispatcher, actorPath + '/member-invitations');
    const url = new URL(invitationUrl);
    assert.equal(url.origin, origin('client'));
    assert.equal(url.pathname, '/join-club');
    assert.ok(expiresAt > Date.now());
    const token = new URLSearchParams(url.hash.slice(1)).get('token');
    const body = { token, username, password };
    const registration = await write('client', '/client/club-invitations/register', 'POST', undefined, body, 201);
    assert.equal(registration.employeeUrl, origin('employee'));
    assert.match(registration.id, /^[A-Z0-9]{4}$/);
    assert.equal(registration.clubId, 'club');
    await write('client', '/client/club-invitations/register', 'POST', undefined, { ...body, username: username + '_again' }, 409);
    const membership = await db.collection('club_members').findOne({ clubId: 'club', userId: registration.id });
    assert.equal(membership.active, true);
    assert.equal(membership.position, 'member');
    assert.equal(membership.dispatcher, false);
    assert.deepEqual(membership.permissions, []);
    const account = await db.collection('users').findOne({ _id: registration.id });
    const roles = await db.collection('roles').find({ _id: { $in: account.role_ids } }).toArray();
    assert.deepEqual(roles.map(role => role.role_code), ['employee']);
    return login('employee', username);
  }
  const executor = await invite('gift_executor');
  const third = await invite('gift_third');
  const fourth = await invite('gift_fourth');
  assert.deepEqual((await get(dispatcher, actorPath + '/gift-candidates')).map(({ userId }) => userId),
    [dispatcher.id, executor.id, third.id, fourth.id].sort());

  const { cookie } = await request('client', '/captcha/register?app=client');
  const { data: registered } = await request('client', '/user/register?type=account', {
    method: 'POST', status: 201, cookie, body: { app: 'client', username: 'gift_customer', password, captcha: captchaCode },
  });
  const customer = await login('client', 'gift_customer');
  const clientInput = (requestedGiftTimes, recipientGameAccount) => ({
    requestId: randomUUID(), requestedGiftTimes, recipientGameAccount, estimatedReceivedHearts: requestedGiftTimes * 2,
  });
  const quote = (paidGiftTimes, dailyGiftTimes) => ({ period: 'double', paidGiftTimes, dailyGiftTimes, unitPriceCents: 50 });
  const schedule = (segmentIndex, endDate, openToClaim = true, directed = []) =>
    ({ segmentIndex, startDate: firstDay, endDate, openToClaim, directed });
  const orderPath = id => actorPath + '/orders/' + id;
  const claimPath = id => actorPath + '/gift-claims/' + id;
  const receiptPath = (id, requestId) => claimPath(id) + '/receipts/' + requestId;
  const publishInput = (giftDispatchSegments) => ({
    requestId: randomUUID(), pricingRevision: 1, ruleVersion: 1, commissionReviewRevision: 0,
    ...(giftDispatchSegments ? { giftDispatchSegments } : {}),
  });
  async function pay(id, giftSegments) {
    const pricing = await write('employee', orderPath(id) + '/pricing', 'PATCH', dispatcher, {
      ruleVersion: 1, expectedRevision: 0, dispatchFeeCents: 5, giftSegments,
    });
    assert.equal(pricing.quote.priceUnit, 'gift_times');
    return post(dispatcher, orderPath(id) + '/receipts', {
      requestId: randomUUID(), pricingRevision: 1,
      receivedAmountCents: pricing.quote.totalAmountCents, receivedAt: '2026-11-25T08:00:00Z',
    });
  }
  const claim = (actor, id, dailyGiftTimes, status = 201, input = {}) =>
    post(actor, claimPath(id), { requestId: randomUUID(), segmentIndex: 0, kind: 'public', dailyGiftTimes, ...input }, status);
  async function connectGiftSocket(actor, cleanup) {
    const socket = io(base.replace(/\/api$/, ''), {
      path: '/api/gift-live', auth: { token: actor.token }, transports: ['websocket'],
      extraHeaders: { Origin: origin('employee') }, reconnection: false,
    });
    cleanup.after(() => socket.disconnect());
    await Promise.race([once(socket, 'connect'), once(socket, 'connect_error').then(([error]) => { throw error; })]);
    return socket;
  }

  await t.test('实时接单只报数，派单人确认后生成份额，聊天按订单隔离', async sub => {
    async function publishManual(name, directed = []) {
      const order = await post(dispatcher, actorPath + '/orders', {
        ...clientInput(100, name), existingCustomerUserId: registered.id,
      });
      await pay(order.id, [quote(100, 10)]);
      await post(dispatcher, orderPath(order.id) + '/publish', {
        ...publishInput([schedule(0, lastDay, directed.length === 0, directed)]), manualSelection: true,
      });
      return order.id;
    }
    const id = await publishManual('live order');
    const privateId = await publishManual('private live order', [{ userId: third.id, dailyGiftTimes: 10, startDate: firstDay, endDate: lastDay }]);
    const [leader, first, second, last] = await Promise.all([dispatcher, executor, third, fourth].map(actor => connectGiftSocket(actor, sub)));
    const call = (socket, event, data) => socket.timeout(6000).emitWithAck(event, data);
    const view = () => call(leader, 'gift:view', { id }).then(result => result.data);
    const { suborderId } = (await view()).segments[0];
    assert.match(suborderId, /^[a-f0-9]{24}$/);
    const select = (socket, data) => call(socket, 'gift:select', { id, suborderId, ...data });
    const apply = (socket, dailyGiftTimes, requestId = randomUUID()) => select(socket, { action: 'apply', dailyGiftTimes, requestId });
    assert.deepEqual((await call(first, 'gift:watch', { ids: [id, privateId] })).data, [id]);
    await get(executor, claimPath(privateId) + '/candidates', 404);
    assert.deepEqual((await call(second, 'gift:watch', { ids: [privateId] })).data, [privateId]);
    const requestId = randomUUID();
    const signal = once(last, 'gift:changed');
    assert.equal((await get(executor, claimPath(id))).segments[0].unreportedDailyGiftTimes, 10);
    assert.ok((await apply(first, 5, requestId)).data);
    await signal;
    assert.ok((await apply(first, 5, requestId)).data);
    const queue = await get(executor, actorPath + '/gift-claims?filter=public');
    assert.equal(queue.items.find(row => row.id === id).segments[0].unreportedDailyGiftTimes, 5);
    assert.ok((await apply(first, 4, requestId)).error);
    assert.ok((await apply(second, 1)).data);
    assert.ok((await apply(last, 5)).data);
    assert.ok((await apply(leader, 2)).data);
    await claim(executor, id, 5, 409);
    const before = await view();
    assert.deepEqual(before.segments[0].applicants.map(item => [item.userId, item.selected]), [[executor.id, false], [third.id, false], [fourth.id, false], [dispatcher.id, false]]);
    assert.equal((await get(executor, claimPath(id))).segments[0].shares.length, 0);
    assert.ok((await select(first, { action: 'auto', revision: before.revision })).error);
    const toggle = (userId, revision) => select(leader, { action: 'select', revision, userId, selected: true });
    const pickedLast = (await toggle(dispatcher.id, before.revision)).data;
    const pickedFourth = (await toggle(fourth.id, pickedLast.revision)).data;
    assert.ok((await toggle(executor.id, pickedFourth.revision)).error);
    const auto = (await select(leader, { action: 'auto', revision: pickedFourth.revision })).data;
    assert.deepEqual(auto.segments[0].applicants.map(item => item.awardedDaily), [5, 1, 4, undefined]);
    assert.ok((await select(leader, { action: 'select', revision: auto.revision, userId: dispatcher.id, selected: true })).error);
    const confirm = { action: 'confirm', revision: auto.revision, requestId: randomUUID() };
    assert.ok((await select(leader, confirm)).data);
    assert.ok((await select(leader, confirm)).data);
    assert.ok((await select(leader, { action: 'select', revision: auto.revision, userId: executor.id, selected: false })).error);
    const after = await get(executor, claimPath(id));
    const snapshot = await get(executor, claimPath(id) + '/candidates');
    assert.equal(snapshot.segments[0].suborderId, suborderId);
    assert.equal(after.segments[0].shares[0].suborderId, suborderId);
    assert.equal(snapshot.segments[0].confirmed, true);
    assert.equal(snapshot.segments[0].locked, true);
    assert.deepEqual(snapshot.segments[0].applicants.map(item => [item.userId, item.selected, item.awardedDaily]), [
      [executor.id, true, 5], [third.id, true, 1], [fourth.id, true, 4], [dispatcher.id, false, undefined],
    ]);
    assert.equal(after.segments[0].shares[0].giftTimes, 50);
    assert.deepEqual(after.segments[0].shares[0].schedule, [{ startDate: firstDay, endDate: lastDay, dailyGiftTimes: 5 }]);
    assert.equal(after.segments[0].unreportedDailyGiftTimes, 0);
    assert.ok((await apply(first, 5, requestId)).data);
    assert.ok((await apply(first, 6)).error);
    assert.equal(after.segments[0].publicRemainingGiftTimes, 0);
    assert.deepEqual((await call(leader, 'gift:watch', { ids: [id] })).data, [id]);
    let leaked = false;
    second.on('gift:message', () => { leaked = true; });
    const message = once(first, 'gift:message');
    assert.equal((await call(leader, 'gift:chat', { id, messageId: randomUUID(), kind: 'text', content: '已确认，可以继续聊' })).data, true);
    assert.equal((await message)[0].content, '已确认，可以继续聊');
    const image = once(leader, 'gift:message');
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
    assert.equal((await call(first, 'gift:chat', { id, messageId: randomUUID(), kind: 'image', content: png })).data, true);
    assert.equal((await image)[0].content, png);
    assert.ok((await call(second, 'gift:chat', { id, messageId: randomUUID(), kind: 'text', content: '未订阅' })).error);
    assert.equal(leaked, false);
    const stored = await db.collection('club_orders').findOne({ _id: new mongoose.Types.ObjectId(id) });
    assert.equal(stored.giftDispatch.segments[0].applicants.length, 4);
    assert.equal(stored.giftDispatch.segments[0].shares.length, 3);
    assert.ok(stored.giftDispatch.segments[0].shares.every(share => share.suborderId === suborderId));
    assert(!JSON.stringify(stored).includes('已确认，可以继续聊'));
  });

  const direct = await post(dispatcher, actorPath + '/orders', {
    ...clientInput(100, 'direct recipient'), existingCustomerUserId: registered.id, title: '公开送心标题',
  });
  const directPublish = publishInput([schedule(0, lastDay)]);
  await claim(executor, direct.id, 5, 404);
  await post(dispatcher, orderPath(direct.id) + '/publish', directPublish, 409);
  const directPayment = await pay(direct.id, [quote(100, 10)]);
  assert.equal(directPayment.receipt.receivedAmountCents, 5000);
  await claim(executor, direct.id, 5, 404);
  await post(executor, orderPath(direct.id) + '/publish', directPublish, 404);
  const firstPublication = await post(dispatcher, orderPath(direct.id) + '/publish', directPublish);
  assert.equal(firstPublication.source, 'direct_dispatch');
  assert.equal(firstPublication.dispatchStatus, 'published');
  const publicRow = (await get(executor, actorPath + '/gift-claims?filter=public')).items.find(order => order.id === direct.id);
  const publicDetail = await get(executor, claimPath(direct.id));
  for (const view of [publicRow, publicDetail]) {
    assert.equal(view.title, '公开送心标题');
    assert.equal(view.recipientGameAccount, undefined);
  }
  assert.equal((await post(dispatcher, orderPath(direct.id) + '/publish', directPublish)).publishedAt, firstPublication.publishedAt);
  await post(dispatcher, orderPath(direct.id) + '/publish', {
    ...directPublish, giftDispatchSegments: [schedule(0, '2026-12-11')],
  }, 409);

  const five = { requestId: randomUUID(), actualReceivedHearts: 0 };
  const exhausted = { requestId: randomUUID() };
  const claimed = [
    await claim(dispatcher, direct.id, 5, 201, five), await claim(executor, direct.id, 3, 201, { requestId: five.requestId }),
    await claim(third, direct.id, 5), await claim(fourth, direct.id, 5, 201, exhausted),
  ];
  assert.deepEqual(claimed.map(({ dailyGiftTimes, giftTimes }) => [dailyGiftTimes, giftTimes]), [[5, 50], [3, 30], [2, 20], [0, 0]]);
  assert.deepEqual(claimed.map(({ requestedDailyGiftTimes }) => requestedDailyGiftTimes), [5, 3, 5, 5]);
  assert.deepEqual(claimed[2].schedule, [{ startDate: firstDay, endDate: lastDay, dailyGiftTimes: 2 }]);
  assert.equal(claimed[3].shareId, undefined);
  assert.deepEqual(claimed[3].schedule, []);
  assert.equal(claimed[0].actualReceivedHearts, 0);
  assert.equal(claimed[1].actualReceivedHearts, undefined);
  assert.deepEqual(await claim(dispatcher, direct.id, 5, 201, five), claimed[0]);
  assert.deepEqual(await get(fourth, receiptPath(direct.id, exhausted.requestId)), claimed[3]);
  await claim(dispatcher, direct.id, 4, 409, five);
  await claim(executor, direct.id, 5, 409, five);
  assert.deepEqual(await get(dispatcher, receiptPath(direct.id, five.requestId.toUpperCase())), claimed[0]);
  assert.deepEqual(await get(executor, receiptPath(direct.id, five.requestId)), claimed[1]);
  await get(third, receiptPath(direct.id, five.requestId), 404);
  const own = await get(executor, claimPath(direct.id));
  assert.equal(own.estimatedReceivedHearts, 200);
  assert.deepEqual(own.segments[0].shares.map(({ userId }) => userId), [executor.id]);
  const privateOrder = await get(executor, orderPath(direct.id));
  assert.deepEqual(privateOrder.giftShares.map(({ userId }) => userId), [executor.id]);
  assert.equal(privateOrder.customerUserId, undefined);
  await get(fourth, orderPath(direct.id), 404);

  const customerOrder = await write('client', '/client/orders', 'POST', customer, {
    ...clientInput(16, 'customer recipient'), dispatcherUserId: dispatcher.id,
  }, 201);
  assert.equal(customerOrder.source, 'client_order');
  assert.equal((await db.collection('club_orders').findOne({ _id: new mongoose.Types.ObjectId(customerOrder.id) })).customerUserId, registered.id);
  await pay(customerOrder.id, [quote(5, 5), quote(11, 10)]);
  const compatibilityPublish = publishInput();
  const secondPublication = await post(dispatcher, orderPath(customerOrder.id) + '/publish', compatibilityPublish);
  assert.equal(secondPublication.dispatchStatus, 'published');
  await get(executor, claimPath(customerOrder.id), 404);
  const configuration = {
    requestId: randomUUID(), segments: [
      schedule(0, firstDay, false, [{ userId: dispatcher.id, dailyGiftTimes: 5, startDate: firstDay, endDate: firstDay }]),
      schedule(1, '2026-12-02'),
    ],
  };
  const configRoute = orderPath(customerOrder.id) + '/gift-dispatch';
  const beforeConfiguration = await get(dispatcher, configRoute);
  assert.equal(beforeConfiguration.totals.unconfiguredGiftTimes, 16);
  assert.deepEqual(beforeConfiguration.segmentTotals.map(segment => [segment.configured, segment.unconfiguredGiftTimes]), [[false, 5], [false, 11]]);
  await post(executor, configRoute, configuration, 404);
  await post(dispatcher, configRoute, { ...configuration, segments: [schedule(2, firstDay)] }, 400);
  await post(dispatcher, configRoute, {
    ...configuration, segments: [schedule(0, firstDay, false, [{ userId: dispatcher.id, dailyGiftTimes: 4, startDate: firstDay, endDate: firstDay }])],
  }, 400);
  const plan = await post(dispatcher, configRoute, configuration);
  assert.equal(plan.segments.length, 2);
  assert.deepEqual(plan.segments[1].publicSchedule.map(day => day.dailyGiftTimes), [10, 1]);
  assert.deepEqual(plan.totals, {
    paidGiftTimes: 16, claimedGiftTimes: 0, directedPendingGiftTimes: 5, publicRemainingGiftTimes: 11,
    unconfiguredGiftTimes: 0, unallocatedGiftTimes: 0,
  });
  assert.deepEqual((await post(dispatcher, configRoute, configuration)).segments, plan.segments);
  assert.equal((await post(dispatcher, orderPath(customerOrder.id) + '/publish', compatibilityPublish)).publishedAt, secondPublication.publishedAt);
  assert.deepEqual((await get(executor, claimPath(customerOrder.id))).segments.map(segment => segment.segmentIndex), [1]);
  const cursorQueue = `${actorPath}/gift-claims?filter=all&limit=1`;
  const firstBatch = await get(executor, cursorQueue);
  assert.deepEqual(firstBatch.items.map(order => order.id), [customerOrder.id]);
  assert.equal(firstBatch.nextCursor, customerOrder.id);
  const nextBatch = await get(executor, `${cursorQueue}&after=${firstBatch.nextCursor}`);
  assert.deepEqual(nextBatch.items.map(order => order.id), [direct.id]);
  const offerId = plan.segments[0].offers[0].id;
  const acceptance = { requestId: randomUUID(), segmentIndex: 0, kind: 'directed', offerId };
  await post(executor, claimPath(customerOrder.id), acceptance, 403);
  const first = await post(dispatcher, claimPath(customerOrder.id), acceptance);
  assert.equal(first.giftTimes, 5);
  assert.equal(first.requestedDailyGiftTimes, 5);

  const initialPublic = await claim(executor, customerOrder.id, 5, 201, { segmentIndex: 1, actualReceivedHearts: 12 });
  assert.deepEqual(initialPublic.schedule.map(day => day.dailyGiftTimes), [5, 1]);
  await claim(executor, customerOrder.id, 5, 409, { segmentIndex: 1 });
  const increase = await claim(executor, customerOrder.id, 7, 201, { segmentIndex: 1 });
  assert.equal(increase.requestedDailyGiftTimes, 7);
  assert.equal(increase.additionalRequestedDailyGiftTimes, 2);
  assert.equal(increase.giftTimes, 2);
  const byExecutor = (await get(dispatcher, configRoute)).segments[1].memberAllocations.find(item => item.userId === executor.id);
  assert.equal(byExecutor.giftTimes, 8);
  assert.deepEqual(byExecutor.schedule.map(item => item.dailyGiftTimes), [7, 1]);
  const memberView = await get(executor, claimPath(customerOrder.id));
  assert.equal(memberView.segments[0].memberAllocations, undefined);
  assert.equal(memberView.segments[0].myPublicRequestedDailyGiftTimes, 7);
  assert.equal(memberView.segments[0].publicRemainingGiftTimes, 3);
  assert.equal((await claim(third, customerOrder.id, 2, 201, { segmentIndex: 1 })).giftTimes, 2);

  const peer = await startPeer();
  const racers = [[executor, 8], [third, 3], [fourth, 4], [dispatcher, 6]].map(([auth, dailyGiftTimes]) => ({
    auth, body: { requestId: randomUUID(), segmentIndex: 1, kind: 'public', dailyGiftTimes },
  }));
  const rounds = await Promise.all(racers.map(({ auth, body }) => Promise.all([base, peer].map(async server => {
    const { data } = await request('employee', claimPath(customerOrder.id), { method: 'POST', auth, body, status: 201, server });
    return data;
  }))));
  for (const [first, replay] of rounds) assert.deepEqual(replay, first);
  assert.deepEqual(rounds.map(([result]) => result.giftTimes).sort(), [0, 0, 0, 1]);
  const winner = rounds.findIndex(([result]) => result.giftTimes === 1);
  const winningReceipt = rounds[winner][0];
  assert.equal(winningReceipt.dailyGiftTimes, 1);
  assert.match(winningReceipt.shareId, /^[a-f0-9]{24}$/);

  const orderId = new mongoose.Types.ObjectId(customerOrder.id);
  const orders = db.collection('club_orders');
  const claimedOrder = await orders.findOne({ _id: orderId });
  const storedRace = claimedOrder.giftDispatch.claims.filter(item => racers.some(racer => racer.body.requestId === item.requestId));
  assert.equal(storedRace.length, 4);
  const byDate = Object.fromEntries([firstDay, '2026-12-02'].map(date => [date,
    claimedOrder.giftDispatch.segments[1].shares.reduce((total, share) => total + share.days.reduce((sum, day) =>
      sum + (day.startDate <= date && date <= day.endDate ? day.dailyGiftTimes : 0), 0), 0),
  ]));
  assert.deepEqual(byDate, { [firstDay]: 10, '2026-12-02': 1 });
  assert.deepEqual(storedRace.find(item => item.requestId === racers[winner].body.requestId).result, winningReceipt);
  assert.equal((await get(dispatcher, configRoute)).totals.claimedGiftTimes, 16);
  const other = racers[(winner + 1) % racers.length].auth;
  await get(other, receiptPath(customerOrder.id, racers[winner].body.requestId), 404);

  const expectedOriginal = first.schedule;
  await orders.updateOne({ _id: orderId }, { $unset: {
    'giftDispatch.claims.$[claim].result.requestedDailyGiftTimes': '',
    'giftDispatch.claims.$[claim].result.schedule': '',
    'giftDispatch.claims.$[claim].result.suborderId': '',
  } }, { arrayFilters: [{ 'claim.requestId': acceptance.requestId }] });

  await post(dispatcher, '/employee/songxinhao', { name: '改派日报用号' });
  const [personal] = await get(dispatcher, '/employee/songxinhao/linkable');
  const accountPath = `${orderPath(customerOrder.id)}/shares/${first.shareId}/execution-accounts`;
  const account = await post(dispatcher, accountPath, { personalAccountId: personal.id });
  const original = await post(dispatcher, `${accountPath}/${account.id}/daily-reports`, {
    requestId: randomUUID(), kind: 'daily', businessDate: firstDay,
    lines: [{ quoteSegment: 1, giftTimes: 2, receivedHearts: 4 }],
  });
  const reports = db.collection('club_daily_reports');
  await reports.updateOne({ _id: new mongoose.Types.ObjectId(original.id) }, {
    $unset: { suborderId: '', 'lines.0.suborderId': '' },
  });
  const corrected = await post(dispatcher, `${orderPath(customerOrder.id)}/daily-reports/${original.originalId}/corrections`, {
    requestId: randomUUID(), expectedVersion: 1, reason: '核对已送游戏记录',
    lines: [{ quoteSegment: 1, giftTimes: 3, receivedHearts: 6 }],
  });
  assert.equal(corrected.previous.lines[0].suborderId, original.suborderId);
  const where = { orderId, originalId: new mongoose.Types.ObjectId(original.originalId) };
  const transfer = { requestId: randomUUID(), shareId: first.shareId, userId: third.id };
  await post(executor, configRoute + '/reassign', transfer, 404);
  await post(dispatcher, configRoute + '/reassign', { ...transfer, userId: registered.id }, 400);
  await post(dispatcher, configRoute + '/reassign', { ...transfer, giftTimes: 3 }, 409);
  const moved = await post(dispatcher, configRoute + '/reassign', transfer);
  assert.equal(moved.giftTimes, 2);
  assert.equal(moved.accepted, false);
  assert.equal(moved.transferredFromShareId, first.shareId);
  assert.deepEqual(await post(dispatcher, configRoute + '/reassign', transfer), moved);
  await post(dispatcher, configRoute + '/reassign', { ...transfer, requestId: randomUUID() }, 409);
  const afterTransfer = await get(dispatcher, configRoute);
  assert.deepEqual(afterTransfer.segmentTotals.map(segment => [segment.claimedGiftTimes, segment.directedPendingGiftTimes, segment.publicRemainingGiftTimes]),
    [[3, 2, 0], [11, 0, 0]]);
  assert.equal(afterTransfer.totals.claimedGiftTimes, 14);
  assert.equal(afterTransfer.totals.directedPendingGiftTimes, 2);
  assert.deepEqual(await get(dispatcher, receiptPath(customerOrder.id, acceptance.requestId)), first);
  const redirected = await get(third, claimPath(customerOrder.id));
  assert.equal(redirected.segments[0].shares.length, 0);
  await post(executor, claimPath(customerOrder.id), { ...acceptance, requestId: randomUUID(), offerId: moved.id }, 403);
  assert.equal((await post(third, claimPath(customerOrder.id), { ...acceptance, requestId: randomUUID(), offerId: moved.id })).giftTimes, 2);
  const afterAcceptance = await get(dispatcher, configRoute);
  const prior = afterAcceptance.segments[0].shares.find(share => share.id === first.shareId);
  assert.equal(prior.giftTimes, 5);
  assert.equal(prior.netGiftTimes, 3);
  assert.equal(prior.transferredGiftTimes, 2);
  assert.equal(prior.deliveredGiftTimes, 3);
  assert.deepEqual(prior.originalSchedule, expectedOriginal);
  assert.equal(afterAcceptance.segmentTotals[0].claimedGiftTimes, 5);
  assert.equal(afterAcceptance.totals.claimedGiftTimes, 16);
  assert.equal(afterAcceptance.totals.directedPendingGiftTimes, 0);
  assert.equal(await reports.countDocuments(where), 2);

  await t.test('子订单编号贯穿派发、承接和日报，停送仅拦本子订单', async sub => {
    const order = await post(dispatcher, actorPath + '/orders', {
      ...clientInput(6, 'independent gift suborders'), existingCustomerUserId: registered.id,
    });
    const path = orderPath(order.id);
    const route = path + '/gift-dispatch';
    const mongoId = new mongoose.Types.ObjectId(order.id);
    await pay(order.id, [quote(3, 3), quote(3, 3)]);
    const paid = await orders.findOne({ _id: mongoId });
    const [firstId, secondId] = paid.giftSuborders.map(item => item.id);
    assert.notEqual(firstId, secondId);
    const directed = [{ userId: executor.id, dailyGiftTimes: 1, startDate: firstDay, endDate: firstDay }];
    await post(dispatcher, path + '/publish', { ...publishInput([
      { ...schedule(undefined, firstDay, true, directed), suborderId: firstId },
    ]), manualSelection: true });
    const initial = await get(dispatcher, route);
    assert.deepEqual(initial.segmentTotals.map(row => [row.suborderId, row.configured]), [[firstId, true], [secondId, false]]);
    const requestId = randomUUID();
    const claimBody = { requestId, kind: 'directed', offerId: initial.segments[0].offers[0].id };
    await post(executor, claimPath(order.id), { ...claimBody, segmentIndex: 0, suborderId: secondId }, 400);
    const claimedFirst = await post(executor, claimPath(order.id), { ...claimBody, suborderId: firstId });
    assert.equal(claimedFirst.suborderId, firstId);
    assert.deepEqual(await post(executor, claimPath(order.id), { ...claimBody, segmentIndex: 0 }), claimedFirst);

    await post(executor, '/employee/songxinhao', { name: '子订单回溯送心号' });
    const [personalAccount] = await get(executor, '/employee/songxinhao/linkable');
    const accounts = shareId => `${path}/shares/${shareId}/execution-accounts`;
    const firstAccount = await post(executor, accounts(claimedFirst.shareId), {
      personalAccountId: personalAccount.id, suborderId: firstId,
    });
    assert.deepEqual(firstAccount.suborderIds, [firstId]);
    const reportRoute = shareId => `${accounts(shareId)}/${firstAccount.id}/daily-reports`;
    const previousDailyBody = {
      kind: 'daily', businessDate: '2025-02-21', suborderId: firstId, requestId: randomUUID(),
      lines: [{ suborderId: firstId, giftTimes: 0 }],
    };
    const previousDaily = await post(executor, reportRoute(claimedFirst.shareId), previousDailyBody);
    const ended = await post(dispatcher, `${path}/suborders/${firstId}/termination`, {
      requestId: randomUUID(), expectedRevision: 0, reason: '确认停送', customerRequestReference: '老板聊天记录',
    });
    assert.ok(ended.stoppedAt);
    assert.deepEqual(await post(executor, reportRoute(claimedFirst.shareId), previousDailyBody), previousDaily);
    await post(third, claimPath(order.id), {
      kind: 'public', dailyGiftTimes: 1, requestId: randomUUID(), suborderId: firstId,
    }, 409);
    const candidateSocket = await connectGiftSocket(third, sub);
    const apply = suborderId => candidateSocket.timeout(6000).emitWithAck('gift:select', {
      id: order.id, suborderId, action: 'apply', requestId: randomUUID(), dailyGiftTimes: 1,
    });
    assert.match((await apply(firstId)).error, /没有可操作/);
    await post(dispatcher, route + '/reassign', {
      shareId: claimedFirst.shareId, userId: third.id, requestId: randomUUID(), suborderId: firstId,
    }, 409);

    const reportBody = {
      kind: 'daily', businessDate: '2025-02-22', suborderId: firstId, requestId: randomUUID(),
      lines: [{ suborderId: firstId, giftTimes: 1 }],
    };
    await post(executor, reportRoute(claimedFirst.shareId), reportBody, 409);
    const supplement = await post(executor, reportRoute(claimedFirst.shareId), {
      ...reportBody, kind: 'supplement', requestId: randomUUID(), reason: '补录停送前的实际赠送',
    });
    assert.equal(supplement.suborderId, firstId);
    assert.equal(supplement.lines[0].suborderId, firstId);
    const correction = await post(executor, `${path}/daily-reports/${supplement.originalId}/corrections`, {
      suborderId: firstId, requestId: randomUUID(), expectedVersion: 1, reason: '核对停送前的实际赠送',
      lines: [{ suborderId: firstId, giftTimes: 1, receivedHearts: 2 }],
    });
    assert.equal(correction.previous.lines[0].suborderId, firstId);

    const configured = await post(dispatcher, route, { requestId: randomUUID(), segments: [
      { ...schedule(undefined, firstDay, true, directed), suborderId: secondId },
    ] });
    const applied = await apply(secondId);
    assert.equal(applied.data.segments.find(segment => segment.suborderId === secondId).applicants[0].userId, third.id);
    const offerId = configured.segments.find(segment => segment.suborderId === secondId).offers[0].id;
    const claimedSecond = await post(executor, claimPath(order.id), { ...claimBody, offerId, requestId: randomUUID(), suborderId: secondId });
    const secondAccount = await post(executor, accounts(claimedSecond.shareId), {
      personalAccountId: personalAccount.id, suborderId: secondId,
    });
    assert.equal(secondAccount.id, firstAccount.id);
    assert.deepEqual(secondAccount.suborderIds, [firstId, secondId]);
    const secondReport = await post(executor, reportRoute(claimedSecond.shareId), {
      ...reportBody, suborderId: secondId, requestId: randomUUID(), businessDate: '2025-02-23',
      lines: [{ suborderId: secondId, giftTimes: 1 }],
    });
    assert.equal(secondReport.suborderId, secondId);
    const history = await get(executor, `${path}/daily-reports?suborderId=${firstId}`);
    assert.equal(history.items.length, 3);
    assert.ok(history.items.every(report => report.suborderId === firstId));
    assert.deepEqual(history.giftProgress.shares.map(share => [share.suborderId, share.canSubmitDaily]),
      [[firstId, false], [secondId, true]]);
    const supervision = await get(dispatcher, path + '/fulfillment');
    assert.deepEqual(supervision.segments.map(row => [row.suborderId, row.fulfillmentStatus, row.deliveredGiftTimes]),
      [[firstId, 'stopped', 1], [secondId, 'in_progress', 1]]);
    const selected = await get(dispatcher, `${path}/fulfillment?suborderId=${secondId}`);
    assert.deepEqual(selected.segments.map(row => row.suborderId), [secondId]);
    assert.equal(selected.deliveredGiftTimes, 2);
  });

  await t.test('公开子单停送后旁观者失去详情和旧聊天房间，定向及历史本人仍可访问', async sub => {
    const order = await post(dispatcher, actorPath + '/orders', {
      ...clientInput(6, 'restricted live order'), existingCustomerUserId: registered.id,
    });
    const customerNickname = '实时访问回归老板';
    const specialRequirements = '留存给可见团员的送心要求';
    await db.collection('users').updateOne({ _id: registered.id }, { $set: { nickname: customerNickname } });
    await pay(order.id, [quote(3, 3), quote(3, 3)]);
    const assigned = (actor, dailyGiftTimes) => ({
      userId: actor.id, dailyGiftTimes, startDate: firstDay, endDate: firstDay,
    });
    const path = orderPath(order.id);
    await post(dispatcher, path + '/publish', {
      ...publishInput([
        schedule(0, firstDay, true, [assigned(executor, 1)]),
        schedule(1, firstDay, false, [assigned(third, 3)]),
      ]), manualSelection: true, specialRequirements,
    });
    const detail = claimPath(order.id);
    const before = await get(fourth, detail);
    assert.equal(before.customerNickname, customerNickname);
    assert.equal(before.specialRequirements, specialRequirements);
    assert.ok((await get(fourth, actorPath + '/gift-claims')).items.some(item => item.id === order.id));
    const [firstId, secondId] = (await get(dispatcher, path + '/gift-dispatch')).segments.map(segment => segment.suborderId);
    const firstOffer = (await get(executor, detail)).segments.find(segment => segment.suborderId === firstId).offers[0];
    await post(executor, detail, { requestId: randomUUID(), kind: 'directed', suborderId: firstId, offerId: firstOffer.id });

    const [observer, staleSender, directed, historical] = await Promise.all(
      [fourth, fourth, third, executor].map(actor => connectGiftSocket(actor, sub)),
    );
    const socketCall = (socket, event, data) => socket.timeout(6000).emitWithAck(event, data);
    const watch = (socket, ids = [order.id]) => socketCall(socket, 'gift:watch', { ids });
    const chat = (socket, content, messageId = randomUUID()) =>
      socketCall(socket, 'gift:chat', { id: order.id, kind: 'text', content, messageId });
    for (const socket of [observer, staleSender, directed, historical])
      assert.deepEqual((await watch(socket)).data, [order.id]);
    const oldMessageId = randomUUID();
    assert.equal((await chat(observer, '停送前可讨论', oldMessageId)).data, true);

    await post(dispatcher, `${path}/suborders/${firstId}/termination`, {
      requestId: randomUUID(), expectedRevision: 0, reason: '确认公开子单停送', customerRequestReference: '老板聊天记录',
    });
    assert.ok(!(await get(fourth, actorPath + '/gift-claims')).items.some(item => item.id === order.id));
    await get(fourth, detail, 404);
    await get(fourth, detail + '/candidates', 404);
    assert.match((await socketCall(observer, 'gift:view', { id: order.id })).error, /没有可操作/);
    assert.match((await chat(staleSender, '停送后的越权尝试')).error, /没有可操作/);
    assert.match((await chat(observer, '停送前可讨论', oldMessageId)).error, /没有可操作/);

    const leaked = [];
    observer.on('gift:message', message => leaked.push(message));
    staleSender.on('gift:message', message => leaked.push(message));
    const left = [observer, staleSender].map(socket => once(socket, 'gift:room-left', { signal: AbortSignal.timeout(6000) }));
    const message = once(historical, 'gift:message', { signal: AbortSignal.timeout(6000) });
    assert.equal((await chat(directed, '定向子单继续送心')).data, true);
    assert.equal((await message)[0].content, '定向子单继续送心');
    assert.deepEqual(await Promise.all(left), [[order.id], [order.id]]);
    assert.deepEqual(leaked, []);
    assert.deepEqual((await watch(observer, [order.id, direct.id])).data, [direct.id]);
    assert.deepEqual((await watch(directed)).data, [order.id]);
    assert.deepEqual((await watch(historical)).data, [order.id]);
    assert.deepEqual((await get(third, detail)).segments.map(segment => segment.suborderId), [secondId]);
    assert.deepEqual((await get(executor, detail)).segments.map(segment => segment.suborderId), [firstId]);
    assert.deepEqual((await get(dispatcher, detail)).segments.map(segment => segment.suborderId), [firstId, secondId]);
  });

  await orders.updateOne({ _id: orderId }, { $set: { dispatchWithdrawnAt: new Date() } });
  await get(racers[winner].auth, claimPath(customerOrder.id), 404);
  assert.deepEqual(await post(racers[winner].auth, claimPath(customerOrder.id), racers[winner].body), winningReceipt);
  assert.deepEqual(await get(racers[winner].auth, receiptPath(customerOrder.id, racers[winner].body.requestId)), winningReceipt);
  assert.deepEqual(await post(dispatcher, claimPath(customerOrder.id), acceptance), first);
  await post(other, claimPath(customerOrder.id), racers[winner].body, 404);
  await post(racers[winner].auth, claimPath(customerOrder.id), { ...racers[winner].body, requestId: randomUUID() }, 404);
  const stopped = await get(dispatcher, configRoute);
  assert.equal(stopped.acceptingClaims, false);
  assert.equal(stopped.totals.claimedGiftTimes, 16);
  await db.collection('club_members').updateOne({ clubId: 'club', userId: racers[winner].auth.id }, { $set: { active: false } });
  await get(racers[winner].auth, receiptPath(customerOrder.id, racers[winner].body.requestId), 403);

  await t.test('旧按次单升级后只分配剩余份额，保留原领取和派发回执', async sub => {
    await db.collection('club_members').updateOne({ clubId: 'club', userId: racers[winner].auth.id }, { $set: { active: true } });
    const old = await post(dispatcher, actorPath + '/orders', {
      ...clientInput(100, 'partly allocated before upgrade'), existingCustomerUserId: registered.id,
    });
    await pay(old.id, [quote(100, 10)]);
    const originalPublish = publishInput([schedule(0, lastDay)]);
    await post(dispatcher, orderPath(old.id) + '/publish', originalPublish);
    const oldRequest = { requestId: randomUUID() };
    const prior = await claim(executor, old.id, 3, 201, oldRequest);
    const saved = await orders.findOne({ _id: new mongoose.Types.ObjectId(old.id) });
    await db.collection('migrations').deleteOne({ version: 'v5' });
    await restartServer();
    const upgraded = await orders.findOne({ _id: saved._id });
    assert.equal(upgraded.giftCandidateSelection, true);
    assert.deepEqual(upgraded.giftDispatch, saved.giftDispatch);
    await post(dispatcher, orderPath(old.id) + '/publish', originalPublish);
    assert.deepEqual(await claim(executor, old.id, 3, 201, oldRequest), prior);
    await claim(executor, old.id, 7, 409);
    assert.equal((await get(executor, claimPath(old.id))).manualSelection, true);

    async function connect(auth) {
      const socket = io(base.replace(/\/api$/, ''), {
        path: '/api/gift-live', auth: { token: auth.token }, transports: ['websocket'],
        extraHeaders: { Origin: origin('employee') }, reconnection: false,
      });
      sub.after(() => socket.disconnect());
      await Promise.race([once(socket, 'connect'), once(socket, 'connect_error').then(([error]) => { throw error; })]);
      return socket;
    }
    const [leader, member] = await Promise.all([connect(dispatcher), connect(executor)]);
    const select = (socket, command) => socket.timeout(6000).emitWithAck('gift:select', { id: old.id, index: 0, ...command });
    const full = await leader.timeout(6000).emitWithAck('gift:view', { id: direct.id });
    assert.equal(full.data.segments[0].locked, true);
    assert.equal(full.data.segments[0].capacity, 0);
    const applied = await select(member, { action: 'apply', dailyGiftTimes: 7, requestId: randomUUID() });
    assert.equal(applied.data.segments[0].capacity, 70);
    assert.equal((await get(executor, claimPath(old.id))).segments[0].unreportedDailyGiftTimes, 3);
    const auto = await select(leader, { action: 'auto', revision: applied.data.revision });
    const confirmed = await select(leader, { action: 'confirm', revision: auto.data.revision, requestId: randomUUID() });
    assert.equal(confirmed.data.segments[0].applicants[0].awardedDaily, 7);
    const final = await get(executor, claimPath(old.id));
    assert.deepEqual(final.segments[0].shares.map(share => share.giftTimes), [30, 70]);
    assert.equal(final.segments[0].shares[0].id, prior.shareId);
  });
});
