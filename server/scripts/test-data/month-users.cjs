'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomInt } = require('node:crypto');

const fixed = [
  { username: 'qa_admin', id: 'RY42', nickname: '葡萄' },
  { username: 'qa_finance', id: 'DUHN', nickname: '财财' },
  { username: 'qa_dispatch', id: 'XAO0', nickname: '青绡', prefix: 'Q' },
  { username: 'qa_member', id: 'LL2R', nickname: '朵朵' },
];
const oldCustomer = { _id: '1ASX', username: 'qa_customer' };
const namedDispatchers = {
  A: '安然',
  B: '贝贝',
  C: '初曦',
  D: '嘀嗒',
  F: '风云',
  G: '故辞',
  H: '花花',
  J: '卷云',
  K: '开开',
};
const groupKeys = ['Q', ...Object.keys(namedDispatchers)];
const newCount = 596;

function makePlan(through, namespace) {
  const accounts = [];
  const ids = new Set([...fixed.map((u) => u.id), oldCustomer._id]);
  const usedNames = new Set([...fixed.map((u) => u.nickname), ...Object.values(namedDispatchers)]);
  const pick = (text) => text[randomInt(text.length)];
  function nickname() {
    for (;;) {
      const value =
        (randomInt(2) ? pick('小阿一晚') : '') +
        pick('云竹溪林南青秋若白江雪晴松明晨春夏长烟海兰岚栀墨星霜紫山银荷') +
        pick('遥羽川月歌澜影音鹿禾雨眠舟河岚桥石晴汐灯笙宁池芷叶竹棠渔芽');
      if (!usedNames.has(value)) {
        usedNames.add(value);
        return value;
      }
    }
  }
  function add(username, name, role, prefix) {
    let id;
    do {
      id = randomInt(36 ** 4)
        .toString(36)
        .toUpperCase()
        .padStart(4, '0');
    } while (ids.has(id));
    ids.add(id);
    accounts.push({
      id,
      username,
      nickname: name,
      role,
      password: randomBytes(15).toString('base64url'),
      ...(prefix ? { prefix } : {}),
    });
  }
  add('qa_ops', nickname(), 'admin');
  for (const [prefix, name] of Object.entries(namedDispatchers))
    add('qa_dispatch_' + prefix.toLowerCase(), name, 'employee', prefix);
  for (let i = 1; i <= 86; i++) add('qa_team_' + String(i).padStart(3, '0'), nickname(), 'employee');
  const counts = Object.fromEntries(groupKeys.map((key) => [key, 1]));
  for (let i = groupKeys.length; i < 500; i++) counts[groupKeys[randomInt(groupKeys.length)]]++;
  for (const prefix of groupKeys) {
    for (let i = 1; i <= counts[prefix]; i++) add(prefix + i, prefix + i, 'common', prefix);
  }
  const plan = { version: 1, through, namespace, accounts };
  checkPlan(plan);
  return plan;
}

function checkPlan(plan) {
  assert.equal(plan.version, 1);
  assert.match(plan.through, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Number.isFinite(Date.parse(plan.through + 'T00:00:00+08:00')));
  assert.ok(typeof plan.namespace === 'string' && plan.namespace.length > 0);
  const { accounts } = plan;
  assert.equal(accounts.length, newCount);
  assert.equal(
    new Set([...accounts.map((a) => a.id), ...fixed.map((a) => a.id), oldCustomer._id]).size,
    newCount + 5,
  );
  for (const key of ['username', 'nickname', 'password'])
    assert.equal(new Set(accounts.map((a) => a[key])).size, newCount);
  for (const a of accounts) {
    assert.match(a.id, /^[A-Z0-9]{4}$/);
    assert.match(a.username, /^[A-Za-z0-9_]+$/);
    assert.ok(a.password.length >= 16);
    if (a.role !== 'common') assert.match(a.nickname, /^[\p{Script=Han}]{2,3}$/u);
  }
  assert.equal(accounts.filter((a) => a.role === 'admin').length, 1);
  const members = accounts.filter((a) => a.role === 'employee');
  assert.equal(members.length, 95);
  assert.deepEqual(
    Object.fromEntries(members.filter((a) => a.prefix).map((a) => [a.prefix, a.nickname])),
    namedDispatchers,
  );
  const bosses = accounts.filter((a) => a.role === 'common');
  assert.equal(bosses.length, 500);
  for (const prefix of groupKeys) {
    const group = bosses.filter((a) => a.prefix === prefix);
    assert.ok(group.length > 0);
    assert.deepEqual(
      group.map((a) => a.nickname).sort(),
      Array.from({ length: group.length }, (_, i) => prefix + (i + 1)).sort(),
    );
  }
}

function rosterFor(plan) {
  const identity = ({ id, nickname }) => ({ id, nickname });
  const dispatchers = [fixed[2], ...plan.accounts.filter((a) => a.role === 'employee' && a.prefix)].map(
    (a) => ({ ...identity(a), prefix: a.prefix }),
  );
  const owners = new Map(dispatchers.map((d) => [d.prefix, d.id]));
  return {
    leaderId: fixed[0].id,
    dispatchers,
    members: [fixed[2], fixed[3], ...plan.accounts.filter((a) => a.role === 'employee')].map(identity),
    customers: plan.accounts
      .filter((a) => a.role === 'common')
      .map((a) => ({
        ...identity(a),
        prefix: a.prefix,
        dispatcherId: owners.get(a.prefix),
      })),
  };
}

async function provisionUsers(ctx, plan) {
  const { getModelToken } = require('@nestjs/mongoose');
  const { ClubDirectoryService } = require('../../dist/src/modules/club/club-directory.service');
  const { hashPassword, matchesPassword } = require('../../dist/src/auth/password');
  const users = ctx.get(getModelToken('User')),
    db = users.db.db;
  const roles = new Map(
    (
      await db
        .collection('roles')
        .find({ role_code: { $in: ['admin', 'employee', 'common'] }, status: 1 })
        .toArray()
    ).map((r) => [r.role_code, r._id]),
  );
  assert.equal(roles.size, 3);
  const directory = ctx.get(ClubDirectoryService);
  const leaderMembership = await db
    .collection('club_members')
    .findOne({ clubId: 'club', userId: fixed[0].id, active: true, position: 'leader' });
  assert.ok(leaderMembership, '测试团长身份与部署不符');
  const known = new Map([...fixed, ...plan.accounts].map((a) => [a.id, a]));
  const plannedUsernames = new Set([...known.values()].map((a) => a.username));
  const existing = await users.find({}).select('+password').lean();
  for (const u of existing) {
    if (u._id === oldCustomer._id && u.username === oldCustomer.username) continue;
    const expected = known.get(u._id);
    if (!expected && !plannedUsernames.has(u.username)) continue;
    assert.ok(expected && expected.username === u.username, '库内存在计划外账号，请先核对目标库');
  }
  for (const a of fixed)
    assert.ok(
      existing.some((u) => u._id === a.id && u.username === a.username),
      '未找到指定的既有账号',
    );
  const initial = new Map(existing.map((u) => [u._id, u]));
  // Generated accounts predate the historical sample. Existing registration and login history stays intact.
  const registeredAt = Date.parse(plan.through + 'T00:00:00+08:00') - 31 * 86400000;
  for (let start = 0; start < plan.accounts.length; start += 4) {
    await Promise.all(
      plan.accounts.slice(start, start + 4).map(async (entry, i) => {
        const prior = initial.get(entry.id),
          roleId = roles.get(entry.role);
        if (prior) {
          assert.equal(prior.nickname, entry.nickname, '既存样本昵称已被修改');
          assert.deepEqual(prior.role_ids.map(String), [String(roleId)]);
          assert.ok(await matchesPassword(entry.password, prior.password), '同名账号凭据与计划不符');
          return;
        }
        const time = registeredAt + (start + i) * 1000;
        await new users({
          _id: entry.id,
          username: entry.username,
          nickname: entry.nickname,
          role_ids: [roleId],
          password: await hashPassword(entry.password),
          register_at: time,
          created_at: time,
          updated_at: time,
        }).save({ timestamps: false, w: 'majority', j: true });
      }),
    );
  }
  for (const a of fixed)
    await users.updateOne(
      { _id: a.id, username: a.username },
      { $set: { nickname: a.nickname } },
      { runValidators: true },
    );
  const clubMembers = ctx.get(getModelToken('ClubMember'));
  for (const [index, account] of plan.accounts.entries()) {
    if (account.role === 'common') continue;
    const key = { clubId: 'club', userId: account.id };
    const joinedAt = new Date(registeredAt + index * 1000 + 1000);
    const dispatcher = account.role === 'employee' && !!account.prefix;
    const permissions =
      account.role === 'admin' ? ['CLUB_MEMBERS_MANAGE', 'CLUB_COMMISSION_MANAGE', 'CLUB_ORDERS_READ'] : [];
    // Save the historical enrollment, including its original dispatch mark, in one insert.
    await clubMembers.updateOne(
      key,
      {
        $setOnInsert: {
          ...key,
          active: true,
          position: 'member',
          dispatcher,
          permissions,
          createdAt: joinedAt,
          updatedAt: joinedAt,
        },
      },
      { upsert: true, timestamps: false, runValidators: true, writeConcern: { w: 'majority', j: true } },
    );
    await directory.requireAssignmentCandidate('club', account.id);
  }
  const roster = rosterFor(plan);
  assert.deepEqual(
    (await directory.eligibleDispatchers('club')).sort(),
    roster.dispatchers.map((r) => r.id).sort(),
  );
  return roster;
}

async function auditNewUsers(context, plan) {
  const { getConnectionToken } = require('@nestjs/mongoose');
  const db = context.get(getConnectionToken()).db;
  const firstDay = Date.parse(plan.through + 'T00:00:00+08:00') - 29 * 86400000;
  const [users, memberships, roles] = await Promise.all([
    db
      .collection('users')
      .find(
        { _id: { $in: [...fixed, ...plan.accounts].map((a) => a.id) } },
        {
          projection: {
            username: 1,
            nickname: 1,
            created_at: 1,
            register_at: 1,
            status: 1,
            role_ids: 1,
            deleted_at: 1,
          },
        },
      )
      .toArray(),
    db
      .collection('club_members')
      .find({ clubId: 'club', userId: { $in: plan.accounts.map((a) => a.id) } })
      .toArray(),
    db.collection('roles').find({ status: 1 }).toArray(),
  ]);
  const byId = new Map(users.map((u) => [u._id, u]));
  const memberById = new Map(memberships.map((m) => [m.userId, m]));
  const codes = new Map(roles.map((r) => [String(r._id), r.role_code]));
  for (const expected of [...fixed, ...plan.accounts]) {
    const user = byId.get(expected.id);
    assert.ok(
      user &&
        user.username === expected.username &&
        user.nickname === expected.nickname &&
        user.status === 1 &&
        user.deleted_at == null,
      '用户身份或昵称与清单不一致 ' + expected.id,
    );
    if (!expected.role) continue;
    assert.deepEqual(
      user.role_ids.map((id) => codes.get(String(id))),
      [expected.role],
    );
    assert.ok(
      user.register_at < firstDay && user.created_at <= user.register_at,
      '新用户注册晚于样本 ' + expected.id,
    );
    const m = memberById.get(expected.id);
    if (expected.role === 'common') {
      assert.ok(!m);
      continue;
    }
    assert.ok(
      m?.active && +m.createdAt >= user.register_at && +m.createdAt < firstDay,
      '新团员未在样本首日前入团 ' + expected.id,
    );
    assert.equal(m.dispatcher, expected.role === 'employee' && !!expected.prefix);
    if (expected.role === 'admin') assert.ok(m.permissions.includes('CLUB_MEMBERS_MANAGE'));
  }
  return {
    renamed: fixed.length,
    addedAdmins: 1,
    addedEmployees: 95,
    addedCustomers: 500,
    randomChineseNicknames: 87,
  };
}

async function retireOldCustomer(ctx) {
  const { getConnectionToken } = require('@nestjs/mongoose');
  const db = ctx.get(getConnectionToken()).db;
  const users = db.collection('users');
  const filter = { ...oldCustomer };
  const old = await users.findOne(filter);
  if (!old) return;
  const common = await db.collection('roles').findOne({ role_code: 'common' });
  assert.deepEqual(old.role_ids.map(String), [String(common._id)]);
  assert.ok(!old.is_bootstrap_admin);
  async function checkRefs() {
    const refs = await Promise.all([
      db
        .collection('club_orders')
        .countDocuments({ $or: [{ customerUserId: old._id }, { createdByUserId: old._id }] }),
      db.collection('club_service_orders').countDocuments({ customerUserId: old._id }),
      db.collection('club_members').countDocuments({ userId: old._id }),
      db.collection('club_promotion_coupons').countDocuments({ customerUserId: old._id }),
    ]);
    assert.ok(
      refs.every((n) => n === 0),
      '旧测试客户已有业务依赖，请人工核对',
    );
  }
  await checkRefs();
  await users.updateOne(filter, { $set: { status: 0 } });
  try {
    await checkRefs();
  } catch (error) {
    await users.updateOne(filter, { $set: { status: old.status } });
    throw error;
  }
  await db.collection('app_sessions').deleteMany({ userId: old._id });
  await db.collection('club_dispatch_push_subscriptions').deleteMany({ userId: old._id });
  assert.equal((await users.deleteOne({ ...filter, status: 0, role_ids: [common._id] })).deletedCount, 1);
}

module.exports = { makePlan, checkPlan, rosterFor, provisionUsers, auditNewUsers, retireOldCustomer };
