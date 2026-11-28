import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { startClubSystem } from './club-test-system.mjs';
import { checkDirectCustomers } from './direct-customers.mjs';
const require = createRequire(import.meta.url);

test('共享订单生产入口按平台账号、俱乐部和当单职责读写', { timeout: 120000 }, async (t) => {
  const { db, base, api, seedClub, login, administrator, register } = await startClubSystem(t, {
    database: 'club_orders_e2e',
    adminUsername: 'club_admin',
  });
  const dispatcher = await register('club_first_member', 'employee');
  const executor = await register('club_second_member', 'employee');
  const outsider = await register('club_other_member', 'employee');
  const owner = await register('club_first_customer', 'client');
  const stranger = await register('club_second_customer', 'client');
  const adminEmployee = await login('employee', 'club_admin');
  const member = (user, status, mark) => seedClub('member', user.id, status, mark);

  await seedClub('name', '送心俱乐部');
  await member(dispatcher, 'active', 'dispatcher');
  await member(executor, 'active', 'member');
  const membership = db.collection('club_members');
  assert.equal(await membership.countDocuments({ clubId: 'club' }), 2);
  assert.equal((await membership.findOne({ clubId: 'club', userId: dispatcher.id })).dispatcher, true);

  const employeeOrders = '/employee/club/orders';
  const clientOrders = '/client/orders';
  const clientOptions = '/client/club/order-options';
  const orders = db.collection('club_orders');
  const mongoId = (id) => new mongoose.Types.ObjectId(id);
  const get = (app, route, actor, status) => api(app, route, { token: actor.token, status });
  const post = (app, route, actor, body, status = 201) => api(app, route, { method: 'POST', token: actor.token, body, status });
  const orderInput = (requestedGiftTimes = 100) => ({ requestId: randomUUID(), recipientGameAccount: '接收游戏号', requestedGiftTimes });
  let direct;
  let selected;
  let random;

  await t.test('旧调用只提交称呼或游戏号时，直接单保持归属待核', async () => {
    await api('employee', employeeOrders, { status: 401 });
    await post('employee', employeeOrders, owner, orderInput(), 403);
    await get('employee', employeeOrders, adminEmployee, 403);
    for (const field of ['clubId', 'source', 'businessType', 'customerUserId', 'createdByUserId', 'dispatcherUserId', 'dispatchStatus', 'publishedAt', 'shares', 'clubCommission']) {
      await post('employee', employeeOrders, dispatcher, { ...orderInput(), [field]: owner.id }, 400);
    }
    const input = { ...orderInput(50), customerLabel: owner.id };
    const direct = await post('employee', employeeOrders, dispatcher, input);
    assert.equal((await post('employee', employeeOrders, dispatcher, input)).id, direct.id);
    assert.equal(direct.source, 'direct_dispatch');
    assert.equal(direct.businessType, 'heart_delivery');
    assert.equal(direct.dispatcherAssignment, 'creator');
    assert.equal(direct.createdByUserId, dispatcher.id);
    assert.equal(direct.dispatcherUserId, dispatcher.id);
    assert.equal(direct.customerUserId, null);
    assert.equal(direct.customerLinkStatus, 'pending_verification');
    assert.equal(direct.customerLabel, owner.id);
    assert.equal(direct.dispatchStatus, 'draft');
    assert.equal(direct.publishedAt, null);
    assert.deepEqual(direct.shares, []);
    assert.equal((await orders.findOne({ _id: mongoId(direct.id) })).customerUserId, undefined);
    await get('employee', `${employeeOrders}/${direct.id}`, executor, 404);
    await get('client', `${clientOrders}/${direct.id}`, owner, 404);

    const nickname = '同名客户';
    await db.collection('users').updateMany({ _id: { $in: [owner.id, stranger.id] } }, { $set: { nickname } });
    const executorDraft = await post('employee', employeeOrders, executor, { ...orderInput(), customerLabel: nickname });
    assert.equal(executorDraft.dispatcherUserId, executor.id);
    await get('client', `${clientOrders}/${executorDraft.id}`, owner, 404);
    await get('client', `${clientOrders}/${executorDraft.id}`, stranger, 404);
  });

  await t.test('客户端归属取会话，候选只含本俱乐部有效标记团员；并发重试保留同一单', async () => {
    await api('client', clientOptions, { status: 401 });
    await get('client', clientOptions, dispatcher, 403);
    await get('client', '/client/clubs/missing/order-options', owner, 404);
    const nickname = '同名派单团员';
    await db.collection('users').updateMany({ _id: { $in: [dispatcher.id, executor.id, outsider.id] } }, { $set: { nickname } });
    assert.deepEqual(await get('client', clientOptions, owner), {
      clubName: '送心俱乐部', dispatchers: [{ userId: dispatcher.id, nickname }],
    });
    await member(dispatcher, 'active', 'member');
    assert.deepEqual((await get('client', clientOptions, owner)).dispatchers, []);
    await member(dispatcher, 'active', 'dispatcher');
    for (const invalid of [outsider, executor, owner]) {
      await post('client', clientOrders, owner, { ...orderInput(), dispatcherUserId: invalid.id }, 400);
    }
    for (const field of ['customerUserId', 'createdByUserId', 'dispatchStatus', 'customerLinkStatus', 'shares']) {
      await post('client', clientOrders, owner, { ...orderInput(), [field]: stranger.id }, 400);
    }
    await post('client', '/client/clubs/missing/orders', owner, orderInput(), 404);
    assert.equal(await orders.countDocuments({ source: 'client_order' }), 0);
    const input = orderInput();
    const results = await Promise.all(Array.from({ length: 6 }, () => post('client', clientOrders, owner, input)));
    [random] = results;
    assert.ok(results.every((result) => result.id === random.id && result.dispatcherUserId === dispatcher.id));
    assert.equal(random.dispatcherAssignment, 'random');
    assert.equal(await orders.countDocuments({ source: 'client_order' }), 1);
    assert.equal((await post('client', clientOrders, owner, { ...input, requestId: input.requestId.toUpperCase() })).id, random.id);
    await post('client', clientOrders, owner, { ...input, requestedGiftTimes: 99 }, 409);

    await member(executor, 'active', 'dispatcher');
    const options = await get('client', clientOptions, owner);
    assert.deepEqual(new Set(options.dispatchers.map(({ userId }) => userId)), new Set([dispatcher.id, executor.id]));
    assert.ok(options.dispatchers.every((person) => person.nickname === nickname));
    const explicit = { ...orderInput(), dispatcherUserId: executor.id, deliveryPeriodPreference: 'split' };
    selected = await post('client', clientOrders, owner, explicit);
    assert.equal(selected.dispatcherAssignment, 'customer_selected');
    assert.equal(selected.dispatcherUserId, executor.id);
    assert.equal(selected.dispatchStatus, 'pending');
    assert.equal(selected.dispatcherNickname, nickname);
    assert.equal(selected.deliveryPeriodPreference, 'split');
    await post('client', clientOrders, owner, { ...explicit, deliveryPeriodPreference: 'double' }, 409);
    await post('client', clientOrders, owner, { ...orderInput(), deliveryPeriodPreference: null }, 400);
    const saved = await orders.findOne({ _id: mongoId(selected.id) });
    assert.equal(saved.source, 'client_order');
    assert.equal(saved.customerUserId, owner.id);
    assert.equal(saved.createdByUserId, owner.id);
    assert.equal(saved.customerLinkStatus, 'verified');
    assert.equal(saved.heartDelivery.requestedGiftTimes, 100);
    assert.equal(saved.heartDelivery.deliveryPeriodPreference, 'split');
    assert.equal(saved.publishedAt, undefined);
    assert.equal((await get('employee', `${employeeOrders}/${selected.id}`, executor)).id, selected.id);
    assert.equal((await get('employee', `${employeeOrders}?responsibility=dispatcher`, executor)).items[0].deliveryPeriodPreference, 'split');
    await get('employee', `${employeeOrders}/${selected.id}`, dispatcher, 404);
    await get('employee', `${employeeOrders}/${selected.id}`, outsider, 403);
    await get('employee', `/employee/clubs/side/orders/${selected.id}`, outsider, 404);
    await get('client', `${clientOrders}/${selected.id}`, stranger, 404);
    assert.deepEqual((await get('client', clientOrders, stranger)).items, []);
    assert.deepEqual(new Set((await get('client', clientOrders, owner)).items.map((order) => order.id)), new Set([random.id, selected.id]));
    assert.deepEqual((await get('client', `${clientOrders}?source=direct_dispatch`, owner)).items, []);
    await get('client', `${clientOrders}?source=listed`, owner, 400);
    await get('client', `${clientOrders}?customerUserId=${stranger.id}`, owner, 400);
    const page = await get('client', `${clientOrders}?limit=1`, owner);
    assert.equal(page.items.length, 1);
    assert.equal((await get('client', `${clientOrders}?limit=1&after=${page.nextCursor}`, owner)).items[0].id, random.id);

    await member(dispatcher, 'active', 'member');
    assert.deepEqual((await get('client', clientOptions, owner)).dispatchers, [{ userId: executor.id, nickname }]);
    const replay = await post('client', clientOrders, owner, input);
    assert.equal(replay.id, random.id);
    assert.equal(replay.dispatcherUserId, dispatcher.id);
    await member(dispatcher, 'active', 'dispatcher');
    await member(executor, 'inactive', 'dispatcher');
    assert.deepEqual((await get('client', clientOptions, owner)).dispatchers, [{ userId: dispatcher.id, nickname }]);
    await post('client', clientOrders, owner, { ...orderInput(), dispatcherUserId: executor.id }, 400);
    assert.deepEqual(await post('client', clientOrders, owner, explicit), selected);
    await member(executor, 'active', 'dispatcher');
  });

  await t.test('团员在两单中互换职责，可在同单兼任；客户只读本人订单', async () => {
    const title = 'G18 100 心 日10';
    const creation = {
      ...orderInput(50),
      existingCustomerUserId: owner.id,
      title: `  ${title}  `,
    };
    for (const invalidTitle of ['   ', '字'.repeat(121), '🐦'.repeat(61), null, 100]) {
      await post('employee', employeeOrders, dispatcher, { ...creation, title: invalidTitle }, 400);
    }
    direct = await post('employee', employeeOrders, dispatcher, creation);
    assert.equal(direct.title, title);
    assert.equal((await orders.findOne({ _id: mongoId(direct.id) })).title, title);
    assert.equal((await post('employee', employeeOrders, dispatcher, { ...creation, title })).id, direct.id);
    await post('employee', employeeOrders, dispatcher, { ...creation, title: '另一个标题' }, 409);
    await post('client', clientOrders, owner, { ...orderInput(), title }, 400);
    assert.equal(direct.customerUserId, owner.id);
    assert.equal(direct.customerLinkStatus, 'verified');
    await get('employee', `${employeeOrders}/${direct.id}`, executor, 404);
    assert.equal((await get('employee', `${employeeOrders}/${direct.id}`, dispatcher)).title, title);
    await get('employee', `${employeeOrders}/${selected.id}`, dispatcher, 404);

    // 用持久化份额走查读取授权。建单和客户绑定通过正式 HTTP 入口。
    const { ClubOrderSchema } = require('../dist/src/modules/club/club-order.schema.js');
    const OrderFixture = mongoose.model('ClubOrderFixture', ClubOrderSchema);
    const publishFixture = async (order, shares) => {
      const key = { _id: mongoId(order.id) };
      const fixture = OrderFixture.hydrate(await orders.findOne(key));
      fixture.dispatchStatus = 'published';
      fixture.publishedAt = new Date();
      for (const [actor, ...accounts] of shares) {
        fixture.shares.push({
          userId: actor.id,
          hearts: 50,
          executionGameAccounts: accounts.map((name) => ({ name })),
        });
      }
      await fixture.validate();
      await orders.replaceOne(key, fixture.toObject());
    };
    await publishFixture(direct, [[executor, '同名送心号', '同名送心号']]);
    await publishFixture(selected, [[dispatcher, '团员甲游戏号'], [executor, '团员乙游戏号']]);

    const first = await get('employee', `${employeeOrders}/${direct.id}`, dispatcher);
    const second = await get('employee', `${employeeOrders}/${direct.id}`, executor);
    assert.equal(second.id, first.id);
    assert.equal(second.shares[0].id, first.shares[0].id);
    assert.equal(second.recipientGameAccount, first.recipientGameAccount);
    assert.equal(second.shares[0].hearts, 50);
    const accounts = second.shares[0].executionGameAccounts;
    assert.deepEqual(accounts.map((account) => account.name), ['同名送心号', '同名送心号']);
    assert.notEqual(accounts[0].id, accounts[1].id);
    assert.deepEqual((await get('employee', `${employeeOrders}/${direct.id}`, executor)).shares[0].executionGameAccounts, accounts);
    assert.equal(first.customerUserId, owner.id);
    assert.equal(first.shares[0].executionGameAccounts, undefined);
    assert.equal(second.customerUserId, undefined);
    assert.equal(second.customerLabel, undefined);
    const reversed = await get('employee', `${employeeOrders}/${selected.id}`, dispatcher);
    assert.deepEqual(reversed.shares.map(({ userId }) => userId), [dispatcher.id]);
    assert.deepEqual(reversed.shares[0].executionGameAccounts.map((account) => account.name), ['团员甲游戏号']);
    assert.equal(reversed.source, 'client_order');
    assert.equal(reversed.customerUserId, undefined);
    const both = await get('employee', `${employeeOrders}/${selected.id}`, executor);
    assert.equal(both.customerUserId, owner.id);
    assert.equal(both.dispatcherUserId, executor.id);
    assert.deepEqual(both.shares.map(({ userId }) => userId), [dispatcher.id, executor.id]);
    assert.equal(both.shares[0].executionGameAccounts, undefined);
    assert.deepEqual(both.shares[1].executionGameAccounts.map(({ name }) => name), ['团员乙游戏号']);
    const assigned = (await get('employee', employeeOrders, executor)).items;
    assert.deepEqual(assigned.find(({ id }) => id === direct.id).shares, second.shares);
    assert.deepEqual(assigned.find(({ id }) => id === selected.id).shares, both.shares);

    const otherCustomerOrder = await post('employee', employeeOrders, executor, {
      ...orderInput(), existingCustomerUserId: stranger.id,
    });
    assert.deepEqual((await get('client', `${clientOrders}?source=direct_dispatch`, owner)).items.map((order) => order.id), [direct.id]);
    assert.deepEqual(new Set((await get('client', `${clientOrders}?source=client_order`, owner)).items.map((order) => order.id)), new Set([random.id, selected.id]));
    assert.deepEqual(new Set((await get('client', clientOrders, owner)).items.map(({ id }) => id)),
      new Set([direct.id, random.id, selected.id]));
    for (const order of [direct, selected]) {
      const clientView = await get('client', `${clientOrders}/${order.id}`, owner);
      assert.equal(clientView.title, order.id === direct.id ? title : undefined);
      assert.equal(clientView.customerLabel, undefined);
      assert.equal(clientView.shares, undefined);
      await get('client', `${clientOrders}/${order.id}`, stranger, 404);
    }
    assert.equal((await get('client', `${clientOrders}/${otherCustomerOrder.id}`, stranger)).id, otherCustomerOrder.id);
    await get('client', `${clientOrders}/${otherCustomerOrder.id}`, owner, 404);
    assert.deepEqual((await get('client', clientOrders, stranger)).items.map(({ id }) => id), [otherCustomerOrder.id]);

    await member(executor, 'inactive', 'dispatcher');
    await get('employee', `${employeeOrders}/${direct.id}`, executor, 403);
    await get('employee', `${employeeOrders}/${selected.id}`, executor, 403);
    await get('employee', employeeOrders, executor, 403);
    await post('client', clientOrders, owner, { ...orderInput(), dispatcherUserId: executor.id }, 400);
    assert.equal((await post('client', clientOrders, owner, { ...orderInput(), dispatcherUserId: dispatcher.id })).dispatcherUserId, dispatcher.id);
  });

  await t.test('管理端按本团单项职责授权，已登录会话立即体现授权变更', async (t) => {
    const secondAdmin = await register('club_second_admin', 'admin');
    assert.deepEqual(secondAdmin.roles, administrator.roles);
    await member(administrator, 'active', 'dispatcher');
    await member(secondAdmin, 'active', 'member');
    await member(executor, 'active', 'member');
    const adminClub = '/admin/club';
    const adminOrders = adminClub + '/orders';
    const membersRoute = adminClub + '/members';
    const recordsRoute = (userId, business = 'heart_delivery', responsibility = 'executor') =>
      `${membersRoute}/${userId}/orders?business=${business}&responsibility=${responsibility}`;
    const markRoute = (userId) => `${membersRoute}/${userId}/dispatcher`;
    const adminGet = (route, actor = administrator, status) => get('admin', route, actor, status);
    const mark = (userId, body, actor = administrator, status) => api('admin', markRoute(userId), {
      method: 'PATCH', token: actor.token, body, status,
    });
    const grant = (actor, permission) => seedClub('grant', actor.id, permission);
    const revoke = (actor, permission) => seedClub('revoke', actor.id, permission);

    // 成员旧数据可能没有权限字段。
    await membership.updateOne({ clubId: 'club', userId: administrator.id }, { $unset: { permissions: '' } });
    await api('admin', adminClub, { status: 401 });
    await adminGet(adminClub, adminEmployee, 403);
    assert.deepEqual(await adminGet(adminClub), { name: '送心俱乐部', permissions: [], canDecideAdjustments: false });
    await adminGet(adminOrders, administrator, 403);
    await adminGet(`${adminOrders}/${direct.id}`, administrator, 403);
    await adminGet(membersRoute, administrator, 403);
    await adminGet(recordsRoute(executor.id), administrator, 403);
    await mark(executor.id, { dispatcher: true }, administrator, 403);

    await grant(administrator, 'CLUB_ORDERS_READ');
    assert.deepEqual(await adminGet(adminClub), {
      name: '送心俱乐部', permissions: ['CLUB_ORDERS_READ'], canDecideAdjustments: false,
    });
    const monitored = (await adminGet(adminOrders)).items;
    assert.ok(monitored.length > 0 && monitored.every((order) => order.clubId === 'club'));
    assert.ok([direct.id, selected.id, random.id].every((id) => monitored.some((order) => order.id === id)));
    const adminOrder = await adminGet(`${adminOrders}/${direct.id}`);
    assert.equal(adminOrder.title, direct.title);
    const supervision = await adminGet(`${adminClub}/supervision/orders?orderId=${direct.id}`);
    assert.deepEqual(supervision.items.map(({ title }) => title), [direct.title]);
    assert.equal((await adminGet(`${adminClub}/dashboard/orders/${direct.id}`)).title, direct.title);
    assert.equal(adminOrder.customerUserId, owner.id);
    assert.equal(adminOrder.shares.length, 1);
    assert.equal(adminOrder.shares[0].userId, executor.id);
    assert.equal(adminOrder.shares[0].executionGameAccounts, undefined);
    assert.equal(adminOrder.requestId, undefined);
    await adminGet(adminOrders, adminEmployee, 403);
    await adminGet(adminOrders, secondAdmin, 403);
    await adminGet(membersRoute, administrator, 403);
    await adminGet(recordsRoute(executor.id), administrator, 403);

    await grant(administrator, 'CLUB_MEMBERS_MANAGE');
    const nickname = '同名团员';
    await db.collection('users').updateMany(
      { _id: { $in: [dispatcher.id, executor.id] } },
      { $set: { nickname } },
    );
    const roster = await adminGet(membersRoute);
    assert.deepEqual(new Set(roster.filter((member) => member.nickname === nickname).map((member) => member.userId)),
      new Set([dispatcher.id, executor.id]));
    assert.ok(!roster.some((member) => member.userId === outsider.id && member.active));
    assert.ok(roster.every((member) => member.permissions === undefined && member.email === undefined));
    await t.test('三类业务按团员职责统计，分段承接只计一笔且记录可分页', async (t) => {
      const createdAt = new Date();
      const heartFixture = { clubId: 'club', businessType: 'heart_delivery', source: 'direct_dispatch',
        dispatcherUserId: dispatcher.id, dispatchStatus: 'published', createdAt, publishedAt: createdAt,
        giftDispatch: { segments: [
          { shares: [{ userId: executor.id }], offers: [{ userId: dispatcher.id }] },
          { shares: [{ userId: executor.id }] },
        ] },
      };
      const heartFixtures = await orders.insertMany([
        { ...heartFixture, requestId: randomUUID() },
        { ...heartFixture, requestId: randomUUID(), clubId: 'side' },
        { ...heartFixture, requestId: randomUUID(), dispatcherUserId: executor.id, dispatchStatus: 'draft',
          newCustomerNickname: '未完成开户', customerLinkStatus: 'pending_verification' },
      ]);
      t.after(() => orders.deleteMany({ _id: { $in: Object.values(heartFixtures.insertedIds) } }));
      const serviceOrders = db.collection('club_service_orders');
      const serviceFixture = { clubId: 'club', status: 'claimed', source: 'client_order', createdAt, publishedAt: createdAt,
        dispatcherUserId: executor.id, executorUserId: executor.id, customerUserId: owner.id, recipientGameAccount: '不应返回的游戏号' };
      const serviceFixtures = await serviceOrders.insertMany([
        { ...serviceFixture, businessType: 'daily_run', requestId: randomUUID() },
        { ...serviceFixture, businessType: 'companionship', requestId: randomUUID() },
        { ...serviceFixture, businessType: 'daily_run', requestId: randomUUID(), clubId: 'side' },
      ]);
      t.after(() => serviceOrders.deleteMany({ _id: { $in: Object.values(serviceFixtures.insertedIds) } }));

      const currentRoster = await adminGet(membersRoute);
      const before = roster.find(row => row.userId === executor.id).orderCounts;
      const executorCounts = currentRoster.find(row => row.userId === executor.id).orderCounts;
      assert.deepEqual(executorCounts, {
        heart_delivery: { dispatcher: before.heart_delivery.dispatcher, executor: 3 },
        daily_run: { dispatcher: 1, executor: 1 },
        companionship: { dispatcher: 1, executor: 1 },
      });
      assert.equal(currentRoster.find(row => row.userId === dispatcher.id).orderCounts.heart_delivery.executor, 1);

      const route = recordsRoute(executor.id);
      const first = await adminGet(route + '&limit=1');
      assert.equal(first.items[0].id, heartFixtures.insertedIds[0].toHexString());
      assert.equal(first.nextCursor, first.items[0].id);
      const rest = await adminGet(route + '&after=' + first.nextCursor);
      assert.deepEqual(new Set(rest.items.map(({ id }) => id)), new Set([direct.id, selected.id]));
      assert.equal(rest.nextCursor, null);
      const client = await adminGet(route + '&source=client_order');
      assert.deepEqual(client.items.map(({ id }) => id), [selected.id]);
      for (const [index, business] of ['daily_run', 'companionship'].entries()) {
        for (const responsibility of ['dispatcher', 'executor']) {
          const response = await adminGet(recordsRoute(executor.id, business, responsibility));
          assert.deepEqual(response.items, [{ id: serviceFixtures.insertedIds[index].toHexString(), source: 'client_order',
            status: 'claimed', createdAt: createdAt.toISOString(), publishedAt: createdAt.toISOString() }]);
        }
      }
      await adminGet(recordsRoute('invalid'), administrator, 400);
      await adminGet(recordsRoute(outsider.id), administrator, 404);
      await adminGet(recordsRoute(executor.id, 'invalid'), administrator, 400);
      await adminGet(recordsRoute(executor.id, 'heart_delivery', 'invalid'), administrator, 400);
      await adminGet(route, secondAdmin, 403);
      await get('admin', route, adminEmployee, 403);
    });
    await mark(executor.id, { dispatcher: true }, secondAdmin, 403);
    for (const forbidden of [{ active: true }, { clubId: 'side' }, { permissions: ['CLUB_FINANCE_READ'] }]) {
      await mark(executor.id, { dispatcher: true, ...forbidden }, administrator, 400);
    }
    await mark(executor.id, { dispatcher: 'true' }, administrator, 400);
    await mark(outsider.id, { dispatcher: true }, administrator, 404);
    const requested = () => ({ ...orderInput(), dispatcherUserId: executor.id });
    await post('client', clientOrders, owner, requested(), 400);
    assert.deepEqual(await mark(executor.id, { dispatcher: true }), {
      userId: executor.id, active: true, dispatcher: true, nickname,
    });
    assert.equal((await get('employee', '/employee/club/members', adminEmployee)).find(row => row.userId === executor.id).dispatcher, true);
    assert.ok((await get('client', clientOptions, owner)).dispatchers.some(row => row.userId === executor.id));
    assert.equal((await post('client', clientOrders, owner, requested())).dispatcherUserId, executor.id);
    assert.equal((await mark(executor.id, { dispatcher: false })).dispatcher, false);
    assert.ok(!(await get('client', clientOptions, owner)).dispatchers.some(row => row.userId === executor.id));
    await post('client', clientOrders, owner, requested(), 400);

    await grant(secondAdmin, 'CLUB_COMMISSION_MANAGE');
    assert.deepEqual((await adminGet(adminClub, secondAdmin)).permissions, ['CLUB_COMMISSION_MANAGE']);
    await adminGet(adminOrders, secondAdmin, 403);
    await adminGet(membersRoute, secondAdmin, 403);
    await grant(secondAdmin, 'CLUB_FINANCE_READ');
    assert.deepEqual((await adminGet(adminClub, secondAdmin)).permissions, [
      'CLUB_COMMISSION_MANAGE', 'CLUB_FINANCE_READ',
    ]);
    await revoke(secondAdmin, 'CLUB_COMMISSION_MANAGE');
    assert.deepEqual((await adminGet(adminClub, secondAdmin)).permissions, ['CLUB_FINANCE_READ']);
    await adminGet(adminOrders, secondAdmin, 403);
    await adminGet(membersRoute, secondAdmin, 403);

    await revoke(administrator, 'CLUB_ORDERS_READ');
    await adminGet(adminOrders, administrator, 403);
    await adminGet(membersRoute);
    assert.equal((await adminGet(recordsRoute(executor.id))).items.length, 2);
    await adminGet(`${adminOrders}/${direct.id}`, administrator, 403);
    await member(administrator, 'inactive', 'dispatcher');
    await adminGet(membersRoute, administrator, 403);
    assert.deepEqual((await adminGet(adminClub)).permissions, []);
    await member(administrator, 'active', 'dispatcher');
    assert.deepEqual((await membership.findOne({ clubId: 'club', userId: administrator.id })).permissions, []);
    await adminGet(adminOrders, administrator, 403);
    await adminGet(membersRoute, administrator, 403);
    await grant(administrator, 'CLUB_MEMBERS_MANAGE');
    await adminGet(membersRoute);
    await adminGet(adminOrders, administrator, 403);
  });

  await t.test('按次抽成和首段快照通过真实 Mongo 保存，续段继承原规则', async (t) => {
    const ruleRoute = '/admin/club/commission-rule';
    const historyRoute = '/admin/club/dispatch-pricing';
    const patch = (app, route, actor, body, status) => api(app, route, { method: 'PATCH', token: actor.token, body, status });
    const adminGet = (route, status) => get('admin', route, administrator, status);
    const grant = (permission) => seedClub('grant', administrator.id, permission);
    const revoke = (permission) => seedClub('revoke', administrator.id, permission);
    const makeDirect = () => post('employee', employeeOrders, dispatcher, { ...orderInput(), existingCustomerUserId: owner.id });
    const draft = await makeDirect();
    const client = await post('client', clientOrders, owner, { ...orderInput(), estimatedReceivedHearts: 200, dispatcherUserId: dispatcher.id });
    const unreviewed = await makeDirect();
    const route = (order) => `${employeeOrders}/${order.id}`;
    const pricingRoute = (order) => route(order) + '/pricing';
    const giftSegments = [{ period: 'normal', paidGiftTimes: 100, dailyGiftTimes: 10, unitPriceCents: 50 }];
    const doubleSegments = [{ ...giftSegments[0], period: 'double' }];
    const draftInput = { ruleVersion: 1, expectedRevision: 0, dispatchFeeCents: 5, giftSegments };
    const ruleInput = { expectedVersion: 0, clubFeeCents: 5 };
    const savePrice = (order, input = draftInput, status = 200) => patch('employee', pricingRoute(order), dispatcher, input, status);
    const saveRule = (input = ruleInput, status = 200) => patch('admin', ruleRoute, administrator, input, status);

    await adminGet(ruleRoute, 403);
    await saveRule(ruleInput, 403);
    await grant('CLUB_ORDERS_READ');
    await adminGet(historyRoute, 403);
    await revoke('CLUB_ORDERS_READ');
    await grant('CLUB_COMMISSION_MANAGE');
    assert.equal(await adminGet(ruleRoute), null);
    await adminGet('/admin/clubs/side/commission-rule', 404);
    await adminGet(historyRoute, 403);
    assert.equal((await get('employee', pricingRoute(draft), dispatcher)).pricing, null);
    await savePrice(draft, draftInput, 409);
    await patch('admin', ruleRoute, dispatcher, ruleInput, 403);
    await patch('admin', ruleRoute, adminEmployee, ruleInput, 403);
    for (const invalid of [{ basis: 'received_hearts' }, { dispatchFeeCents: 5 }, { clubId: 'side' }, { clubFeeCents: -1 }, { clubFeeCents: 0.5 }]) {
      await saveRule({ ...ruleInput, ...invalid }, 400);
    }
    const raced = await Promise.all([saveRule(ruleInput, [200, 409]), saveRule(ruleInput, [200, 409])]);
    const versionOne = { basis: 'gift_times', clubFeeCents: 5, version: 1 };
    assert.deepEqual(raced.filter(Boolean), [versionOne]);
    assert.deepEqual(await adminGet(ruleRoute), versionOne);

    await t.test('两种订单来源按次分段报价，原实收与报价可核对', async () => {
      const mixedSegments = [
        { period: 'double', paidGiftTimes: 60, dailyGiftTimes: 6, unitPriceCents: 50 },
        { period: 'normal', paidGiftTimes: 40, dailyGiftTimes: 4, unitPriceCents: 65 },
      ];
      for (const { app, deliveryPeriodPreference, doubleGiftTimes, expected, segments, heartsAmountCents } of [
        { app: 'employee', deliveryPeriodPreference: 'normal', expected: 100, segments: giftSegments, heartsAmountCents: 5000 },
        { app: 'client', deliveryPeriodPreference: 'double', expected: 200, segments: doubleSegments, heartsAmountCents: 5000 },
        { app: 'employee', deliveryPeriodPreference: 'split', doubleGiftTimes: 60, expected: 160, segments: mixedSegments, heartsAmountCents: 5600 },
      ]) {
        const isDirect = app === 'employee';
        const createRoute = isDirect ? employeeOrders : clientOrders;
        const customerRoute = (id) => `${clientOrders}/${id}`;
        const creator = isDirect ? dispatcher : owner;
        const input = {
          ...orderInput(), deliveryPeriodPreference, doubleGiftTimes,
          ...(isDirect ? { existingCustomerUserId: owner.id } : { dispatcherUserId: dispatcher.id }),
        };
        const order = await post(app, createRoute, creator, input);
        assert.deepEqual(await post(app, createRoute, creator, input), order);
        assert.equal(order.requestedGiftTimes, 100);
        assert.equal(order.estimatedReceivedHearts, expected);
        assert.equal((await orders.findOne({ _id: mongoId(order.id) })).heartDelivery.estimatedReceivedHearts, expected);
        await post(app, createRoute, creator, { ...input, estimatedReceivedHearts: expected }, 409);

        const pricingInput = { ...draftInput, giftSegments: segments };
        await savePrice(order, { ...pricingInput, unlock: { quantity: 10, unitPriceCents: 10 } }, 400);
        const prepared = await savePrice(order, pricingInput);
        const customerQuote = await get('client', customerRoute(order.id), owner);
        assert.equal(customerQuote.estimatedReceivedHearts, expected);
        assert.deepEqual(customerQuote.quote, prepared.quote);
        const totalAmountCents = heartsAmountCents;
        assert.deepEqual(prepared.quote, {
          revision: 1, priceUnit: 'gift_times', giftSegments: segments, segments: [],
          heartsAmountCents, totalAmountCents,
        });

        const receiptsRoute = route(order) + '/receipts';
        const receiptInput = {
          requestId: randomUUID(), pricingRevision: 1, receivedAmountCents: totalAmountCents,
          receivedAt: '2026-11-24T11:40:00Z',
        };
        await post('employee', receiptsRoute, executor, receiptInput, 404);
        const [edit, receipt] = await Promise.all([
          savePrice(order, { ...pricingInput, expectedRevision: 1 }, [200, 409]),
          post('employee', receiptsRoute, dispatcher, receiptInput, [201, 409]),
        ]);
        assert.notEqual(Boolean(edit), Boolean(receipt));
        if (edit) receiptInput.pricingRevision = 2;
        const paid = await post('employee', receiptsRoute, dispatcher, receiptInput);
        assert.deepEqual(await post('employee', receiptsRoute, dispatcher, receiptInput), paid);
        assert.equal(paid.paymentStatus, 'paid_in_full');
        assert.equal(paid.receipt.receivedByUserId, dispatcher.id);
        assert.equal(paid.receipt.recordedByUserId, dispatcher.id);
        assert.ok(Number.isFinite(Date.parse(paid.receipt.recordedAt)));
        assert.deepEqual(paid.receipt.quote, edit?.quote ?? prepared.quote);
        await savePrice(order, { ...pricingInput, expectedRevision: receiptInput.pricingRevision }, 409);
        const persisted = await orders.findOne({ _id: mongoId(order.id) });
        assert.deepEqual(persisted.receipt.quote, paid.receipt.quote);
        const customer = await get('client', customerRoute(order.id), owner);
        assert.equal(customer.estimatedReceivedHearts, expected);
        assert.deepEqual(customer.quote, paid.receipt.quote);
        assert.deepEqual(customer.receipt, { receivedAmountCents: totalAmountCents, receivedAt: '2026-11-24T11:40:00.000Z' });
        assert.equal(customer.pricing, undefined);
        assert.equal(customer.dispatchPricing, undefined);
        await get('client', customerRoute(order.id), stranger, 404);
        const published = await post('employee', route(order) + '/publish', dispatcher, {
          requestId: randomUUID(), pricingRevision: receiptInput.pricingRevision, ruleVersion: 1, commissionReviewRevision: 0,
        });
        assert.equal(published.dispatchStatus, 'published');
        assert.deepEqual((await get('client', customerRoute(order.id), owner)).quote, paid.receipt.quote);
      }
      const input = { ...orderInput(), dispatcherUserId: dispatcher.id, deliveryPeriodPreference: 'split' };
      const unknown = await post('client', clientOrders, owner, input);
      assert.equal(unknown.estimatedReceivedHearts, undefined);
      assert.equal((await post('client', clientOrders, owner, { ...input, requestId: randomUUID(), estimatedReceivedHearts: 163, doubleGiftTimes: 60 })).estimatedReceivedHearts, 163);
      await post('client', clientOrders, owner, { ...input, requestId: randomUUID(), doubleGiftTimes: 100 }, 400);
      await post('client', clientOrders, owner, { ...input, requestId: randomUUID(), requestedGiftTimes: Number.MAX_SAFE_INTEGER, deliveryPeriodPreference: 'double' }, 400);
      await savePrice(unknown);
      const shortage = await post('employee', route(unknown) + '/receipts', dispatcher, {
        requestId: randomUUID(), pricingRevision: 1, receivedAmountCents: 4999, receivedAt: '2026-11-24T11:40:00Z',
      });
      assert.equal(shortage.paymentStatus, 'underpaid');
      await post('employee', route(unknown) + '/publish', dispatcher, {
        requestId: randomUUID(), pricingRevision: 1, ruleVersion: 1, commissionReviewRevision: 0,
      }, 409);
    });

    await patch('employee', pricingRoute(draft), executor, draftInput, 404);
    await patch('employee', pricingRoute(draft), outsider, draftInput, 403);
    await patch('employee', pricingRoute(client), owner, draftInput, 403);
    for (const invalid of [
      { clubFeeCents: 99 }, { basis: 'received_hearts' }, { dispatchFeeCents: -1 }, { giftSegments: [null] },
      { segments: [{ period: 'normal', hearts: 100, unitPriceCents: 50 }] },
      { giftSegments: [{ ...giftSegments[0], dailyGiftTimes: 101 }] },
      { giftSegments: [{ ...giftSegments[0], paidGiftTimes: 99 }] },
      { giftSegments: [{ ...giftSegments[0], unitPriceCents: 35.1 }] },
      { giftSegments: [{ ...giftSegments[0], unitPriceCents: Number.MAX_SAFE_INTEGER }] },
    ]) await savePrice(draft, { ...draftInput, ...invalid }, 400);
    const prepared = await savePrice(draft);
    assert.equal(prepared.dispatchPricing, null);
    assert.equal(prepared.pricing.priceUnit, 'gift_times');
    assert.deepEqual(prepared.pricing.giftSegments, giftSegments);
    assert.deepEqual(await get('employee', pricingRoute(draft), dispatcher), prepared);
    assert.equal((await orders.findOne({ _id: mongoId(draft.id) })).dispatchPricing, undefined);
    await savePrice(draft, draftInput, 409);
    const clientPrepared = await savePrice(client, { ...draftInput, basis: 'gift_times', giftSegments: doubleSegments });
    assert.equal(clientPrepared.dispatchStatus, 'pending');
    await savePrice(unreviewed);
    const continuation = { requestId: randomUUID(), segment: { period: 'double', paidGiftTimes: 20, dailyGiftTimes: 5, unitPriceCents: 60 } };
    const extend = (order, input = continuation, status = 201, actor = dispatcher) =>
      post('employee', route(order) + '/continuation-quotes', actor, input, status);
    await extend(draft, continuation, 409);
    assert.equal(prepared.quote.heartsAmountCents, 5000);
    assert.equal(clientPrepared.quote.heartsAmountCents, 5000);
    assert.equal(clientPrepared.quote.priceUnit, 'gift_times');
    const receipt = (order, amount, requestId = randomUUID(), status = 201) => post('employee', route(order) + '/receipts', dispatcher, {
      requestId, pricingRevision: 1, receivedAmountCents: amount, receivedAt: '2026-11-24T11:40:00Z',
    }, status);
    const initialRequest = randomUUID();
    const attemptPublish = (order, requestId, pricingRevision, ruleVersion, status = 201, extra = {}) =>
      post('employee', route(order) + '/publish', dispatcher, { requestId, pricingRevision, ruleVersion, commissionReviewRevision: 0, ...extra }, status);
    await attemptPublish(draft, initialRequest, 1, 1, 409);
    const [payment, paymentReplay] = await Promise.all([receipt(draft, 5000, initialRequest), receipt(draft, 5000, initialRequest)]);
    assert.deepEqual(payment, paymentReplay);
    assert.equal(payment.paymentStatus, 'paid_in_full');
    assert.deepEqual(payment.receipt.quote, prepared.quote);
    await attemptPublish(draft, initialRequest, 1, 1, 400, { publicHearts: 100, directed: [] });
    assert.equal((await receipt(client, 4999)).paymentStatus, 'underpaid');
    await attemptPublish(client, randomUUID(), 1, 1, 409);
    const overpaid = await makeDirect();
    await savePrice(overpaid);
    assert.equal((await receipt(overpaid, 5001)).paymentStatus, 'overpaid');
    await attemptPublish(overpaid, randomUUID(), 1, 1, 409);
    await receipt(unreviewed, 5000);
    const publishIds = new Map([[draft.id, initialRequest]]);
    const publish = async (order, revision, version, count = 1) => {
      const status = order.id === unreviewed.id ? 409 : 201;
      const requestId = publishIds.get(order.id) ?? randomUUID();
      publishIds.set(order.id, requestId);
      const results = await Promise.all(Array.from({ length: count }, () => attemptPublish(order, requestId, revision, version, status)));
      return results.map(result => status === 409 ? { status: 409 } : result);
    };
    const [first, concurrent] = await publish(draft, 1, 1, 2);
    assert.deepEqual(first, concurrent);
    assert.equal(first.dispatchStatus, 'published');
    const { dispatchPricing: firstPricing } = first;
    assert.deepEqual({ version: firstPricing.version, clubFeeCents: firstPricing.clubFeeCents,
      dispatchFeeCents: firstPricing.dispatchFeeCents, basis: firstPricing.basis }, { ...versionOne, dispatchFeeCents: 5 });
    const saved = await orders.findOne({ _id: mongoId(draft.id) });
    assert.equal(saved.publishedAt.toISOString(), first.publishedAt);
    assert.equal(saved.publication.publishedAt.toISOString(), first.publishedAt);
    assert.equal(saved.publication.id.toHexString(), first.publicationId);
    assert.deepEqual(saved.dispatchPricing, firstPricing);
    assert.equal(saved.pricing, undefined);
    assert.equal(saved.allocation, undefined);
    await savePrice(draft, { ...draftInput, expectedRevision: 1 }, 409);

    const versionTwo = await saveRule({ expectedVersion: 1, clubFeeCents: 7 });
    assert.deepEqual(versionTwo, { ...versionOne, version: 2, clubFeeCents: 7 });
    await extend(draft, continuation, 404, executor);
    await extend(draft, { ...continuation, clubFeeCents: 70 }, 400);
    const [renewal, replay] = await Promise.all([extend(draft), extend(draft)]);
    assert.deepEqual(renewal, replay);
    assert.deepEqual(renewal.commission, { ...versionOne, dispatchFeeCents: 5 });
    assert.equal(renewal.amountCents, 1200);
    await extend(draft, { ...continuation, segment: { ...continuation.segment, unitPriceCents: 65 } }, 409);
    assert.deepEqual((await orders.findOne({ _id: mongoId(draft.id) })).dispatchPricing, firstPricing);
    assert.equal((await orders.findOne({ _id: mongoId(draft.id) })).continuationQuotes.length, 1);
    assert.equal((await orders.findOne({ _id: mongoId(draft.id) })).publication.id.toHexString(), first.publicationId);
    assert.deepEqual((await publish(draft, 1, 1))[0], first);
    assert.equal((await publish(unreviewed, 1, 1))[0].status, 409);
    assert.equal((await publish(unreviewed, 1, 2))[0].status, 409);
    const reviewRoute = route(unreviewed) + '/dispatch-commission';
    const review = { pricingRevision: 1, expectedReviewRevision: 0, ruleVersion: 2, dispatchFeeCents: 6 };
    await patch('employee', reviewRoute, executor, review, 404);
    await patch('employee', reviewRoute, dispatcher, { ...review, ruleVersion: 1 }, 409);
    const reviewed = await patch('employee', reviewRoute, dispatcher, review);
    assert.equal(reviewed.commissionReview.revision, 1);
    assert.equal(reviewed.receipt.quote.revision, 1);
    assert.equal(reviewed.receipt.receivedAmountCents, 5000);
    const reviewedPublication = await attemptPublish(unreviewed, randomUUID(), 1, 2, 201, { commissionReviewRevision: 1 });
    assert.equal(reviewedPublication.dispatchPricing.dispatchFeeCents, 6);
    assert.equal(reviewedPublication.dispatchPricing.clubFeeCents, 7);

    const next = await makeDirect();
    await savePrice(next, { ...draftInput, ruleVersion: 2, dispatchFeeCents: 3 });
    await receipt(next, 5000);
    const [second] = await publish(next, 1, 2);
    assert.equal(second.dispatchPricing.version, 2);
    assert.equal(second.dispatchPricing.clubFeeCents, 7);
    assert.equal(second.dispatchPricing.dispatchFeeCents, 3);

    const clientView = await get('client', `${clientOrders}/${draft.id}`, owner);
    assert.equal(clientView.dispatchStatus, 'published');
    assert.equal(clientView.dispatchPricing, undefined);
    assert.equal(clientView.pricing, undefined);
    assert.equal(clientView.continuationQuotes[0].commission, undefined);
    assert.equal(clientView.continuationQuotes[0].amountCents, 1200);
    await get('client', `${clientOrders}/${draft.id}`, stranger, 404);
    assert.equal((await get('client', `${clientOrders}/${client.id}`, owner)).estimatedReceivedHearts, 200);

    const legacyInput = { recipientGameAccount: '历史颗数', requestId: randomUUID(), requestedHearts: 175, dispatcherUserId: dispatcher.id };
    await post('client', clientOrders, owner, legacyInput, 400);
    const historical = [];
    for (const [index, basis] of ['received_hearts', 'gift_times'].entries()) {
      const historicalInput = { ...legacyInput, requestId: randomUUID() };
      const price = { basis, version: index + 2, revision: 1, dispatchFeeCents: 2, clubFeeCents: 4,
        segments: [{ period: 'double', hearts: 175, unitPriceCents: 21 }] };
      const now = new Date();
      const inserted = await orders.insertOne({
        requestId: historicalInput.requestId, source: 'client_order', clubId: 'club', businessType: 'heart_delivery',
        recipientGameAccount: historicalInput.recipientGameAccount, customerUserId: owner.id, customerLinkStatus: 'verified',
        createdByUserId: owner.id, dispatcherUserId: dispatcher.id, dispatcherAssignment: 'customer_selected',
        dispatchStatus: 'published', publishedAt: now, createdAt: now, shares: [],
        heartDelivery: { requestedHearts: 175 }, dispatchPricing: price,
      });
      const legacy = { id: String(inserted.insertedId) };
      historical.push({ ...legacy, price });
      const retained = await post('client', clientOrders, owner, historicalInput);
      assert.equal(retained.id, legacy.id);
      assert.equal(retained.requestedHearts, 175);
      assert.equal(retained.requestedGiftTimes, undefined);
      await post('client', clientOrders, owner, { ...historicalInput, requestedHearts: 170 }, 409);
      assert.deepEqual((await get('employee', pricingRoute(legacy), dispatcher)).dispatchPricing, price);
      const { quote } = await get('client', `${clientOrders}/${legacy.id}`, owner);
      assert.equal(quote.priceUnit, undefined);
      assert.deepEqual(quote.segments, price.segments);
      assert.equal(quote.heartsAmountCents, 3675);
      assert.equal(quote.totalAmountCents, 3675);
      await extend(legacy, continuation, 409);
    }

    await grant('CLUB_ORDERS_READ');
    const basic = (await adminGet(historyRoute)).items;
    assert.ok(basic.every(row => row.segments === undefined && row.giftSegments === undefined && row.dispatchFeeCents === undefined && row.revision === undefined));
    const historicalFilter = 'version=2&basis=received_hearts';
    const filtered = (await adminGet(`${historyRoute}?${historicalFilter}&source=client_order`)).items;
    assert.deepEqual(filtered.map(row => row.id), [historical[0].id]);
    assert.equal(filtered[0].recipientGameAccount, '历史颗数');
    assert.equal(filtered[0].dispatcherNickname, '同名团员');
    assert.equal(filtered[0].dispatcherUserId, dispatcher.id);
    assert.ok(filtered[0].publishedAt);
    assert.deepEqual((await adminGet(`${historyRoute}?${historicalFilter}&source=direct_dispatch`)).items, []);
    await adminGet(`${historyRoute}?basis=invalid`, 400);
    await adminGet(`${historyRoute}?version=0`, 400);
    const firstPage = await adminGet(`${historyRoute}?basis=gift_times&version=1&limit=1`);
    assert.equal(firstPage.items.length, 1);
    assert.ok(firstPage.nextCursor);
    const nextPage = await adminGet(`${historyRoute}?basis=gift_times&version=1&limit=1&after=${firstPage.nextCursor}`);
    assert.notEqual(nextPage.items[0].id, firstPage.items[0].id);
    assert.ok(nextPage.items.every(row => row.basis === 'gift_times' && row.version === 1));
    await grant('CLUB_FINANCE_READ');
    const history = (await adminGet(historyRoute)).items;
    assert.deepEqual(history.find(row => row.id === draft.id).giftSegments, giftSegments);
    assert.equal(history.find(row => row.id === draft.id).revision, 1);
    for (const { id, price } of historical) {
      const retained = history.find(row => row.id === id);
      assert.equal(retained.basis, price.basis);
      assert.equal(retained.priceUnit, undefined);
      assert.deepEqual(retained.segments, price.segments);
    }
    await revoke('CLUB_COMMISSION_MANAGE');
    await adminGet(ruleRoute, 403);
    await adminGet(historyRoute, 403);
  });
  await checkDirectCustomers(t, { db, base, api, seedClub, register, dispatcher, outsider });

  await t.test('待分配订单按俱乐部职务处理，与客户取消原子互斥', async () => {
    const customerRoute = '/client/orders';
    const staffRoute = '/employee/club/orders';
    const queue = staffRoute + '/pending-assignment';
    const candidates = '/employee/club/assignment-candidates';
    const assignRoute = (id) => `${staffRoute}/${id}/assign-dispatcher`;
    const cancelRoute = (id) => `${customerRoute}/${id}/cancel-before-assignment`;
    await member(dispatcher, 'active', 'member');
    await member(executor, 'active', 'member');
    await member(adminEmployee, 'active', 'member');
    await seedClub('grant', adminEmployee.id, 'CLUB_MEMBERS_MANAGE');
    await seedClub('position', dispatcher.id, 'leader');
    await seedClub('position', executor.id, 'deputy');
    assert.deepEqual((await get('client', '/client/club/order-options', owner)).dispatchers, []);

    const input = { ...orderInput(31), recipientGameAccount: '待分配 Sky.A', deliveryPeriodPreference: 'split', doubleGiftTimes: 6 };
    const cancelInput = { ...orderInput(17), recipientGameAccount: '待分配 SkyXA', deliveryPeriodPreference: 'double' };
    const pending = await post('client', customerRoute, owner, input);
    const cancellable = await post('client', customerRoute, owner, cancelInput);
    assert.equal(pending.dispatchStatus, 'pending_assignment');
    assert.equal(pending.dispatcherUserId, null);
    assert.equal(pending.dispatcherAssignment, null);
    assert.equal(pending.estimatedReceivedHearts, 37);
    assert.equal(pending.publishedAt, null);
    assert.deepEqual(await post('client', customerRoute, owner, input), pending);
    await get('employee', queue, adminEmployee, 403);
    await get('employee', candidates, outsider, 403);
    await get('employee', `${staffRoute}/${pending.id}/pricing`, executor, 404);
    await get('client', `${customerRoute}/${pending.id}`, stranger, 404);
    await post('client', cancelRoute(pending.id), stranger, { requestId: randomUUID() }, 404);
    const assignment = { requestId: randomUUID(), dispatcherUserId: executor.id };
    await post('employee', assignRoute(pending.id), adminEmployee, assignment, 403);
    await post('employee', assignRoute(pending.id), dispatcher, { ...assignment, dispatcherUserId: outsider.id }, 400);
    assert.deepEqual(new Set((await get('employee', queue, executor)).items.map(({ id }) => id)), new Set([pending.id, cancellable.id]));
    const matching = `${queue}?${new URLSearchParams({ page: '1', pageSize: '1', recipientGameAccount: ' sky.a ' })}`;
    const filtered = await get('employee', matching, executor);
    assert.equal(filtered.total, 1);
    assert.deepEqual(filtered.items.map(({ id }) => id), [pending.id]);
    await get('employee', matching, adminEmployee, 403);
    assert.equal((await get('employee', `${queue}?page=1&pageSize=1&recipientGameAccount=Sky%2BB`, executor)).total, 0);

    await member(dispatcher, 'active', 'dispatcher');
    assert.equal((await get('employee', candidates, dispatcher))[0].userId, dispatcher.id);
    assert.deepEqual(await post('client', customerRoute, owner, input), pending);
    const assigned = await post('employee', assignRoute(pending.id), dispatcher, assignment);
    assert.equal(assigned.dispatchStatus, 'pending');
    assert.equal(assigned.dispatcherAssignment, 'manual');
    assert.equal(assigned.dispatcherUserId, executor.id);
    assert.equal(assigned.decidedByUserId, dispatcher.id);
    assert.ok(Number.isFinite(Date.parse(assigned.decidedAt)));
    assert.deepEqual(await post('employee', assignRoute(pending.id), dispatcher, assignment), assigned);
    await api('employee', assignRoute(pending.id), {
      method: 'POST', token: executor.token, body: assignment, status: 409, message: /已有派单人/,
    });
    await post('employee', assignRoute(pending.id), dispatcher, { ...assignment, dispatcherUserId: dispatcher.id }, 409);
    await post('client', cancelRoute(pending.id), owner, { requestId: randomUUID() }, 409);
    await get('employee', `${staffRoute}/${pending.id}/pricing`, executor);
    await get('employee', `${staffRoute}/${pending.id}/pricing`, dispatcher, 404);
    const replayed = await post('client', customerRoute, owner, input);
    assert.equal(replayed.id, pending.id);
    assert.equal(replayed.dispatcherUserId, executor.id);
    assert.equal(replayed.source, 'client_order');
    assert.equal((await membership.findOne({ clubId: 'club', userId: executor.id })).dispatcher, false);

    const cancellation = { requestId: randomUUID() };
    const cancelled = await post('client', cancelRoute(cancellable.id), owner, cancellation);
    assert.equal(cancelled.dispatchStatus, 'cancelled');
    assert.deepEqual(await post('client', cancelRoute(cancellable.id), owner, cancellation), cancelled);
    await post('client', cancelRoute(cancellable.id), owner, { requestId: randomUUID() }, 409);
    await api('employee', assignRoute(cancellable.id), {
      method: 'POST', token: executor.token, body: assignment, status: 409, message: /已由老板取消/,
    });
    assert.equal((await post('client', customerRoute, owner, cancelInput)).dispatchStatus, 'cancelled');
    assert.deepEqual((await get('employee', queue, dispatcher)).items, []);

    await member(dispatcher, 'active', 'member');
    const competing = await post('client', customerRoute, owner, orderInput(11));
    const competingAssignment = { requestId: randomUUID(), dispatcherUserId: dispatcher.id };
    const [placed, withdrawn] = await Promise.all([
      post('employee', assignRoute(competing.id), executor, competingAssignment, [201, 409]),
      post('client', cancelRoute(competing.id), owner, cancellation, [201, 409]),
    ]);
    assert.equal(Number(!!placed) + Number(!!withdrawn), 1);
    const last = await orders.findOne({ _id: mongoId(competing.id) });
    assert.equal(last.pendingAssignmentDecision.kind, placed ? 'assigned' : 'cancelled');
    assert.equal(last.pendingAssignmentDecision.requestId, placed ? competingAssignment.requestId : cancellation.requestId);
    assert.equal(last.customerUserId, owner.id);
    assert.equal(last.createdByUserId, owner.id);
    assert.equal(last.publishedAt, undefined);
    assert.equal(last.receipt, undefined);
    assert.deepEqual(last.shares, []);
    if (placed) {
      assert.deepEqual(await post('employee', assignRoute(competing.id), executor, competingAssignment), placed);
    } else {
      assert.deepEqual(await post('client', cancelRoute(competing.id), owner, cancellation), withdrawn);
    }
    await seedClub('position', executor.id, 'member');
    await get('employee', queue, executor, 403);
  });
});
