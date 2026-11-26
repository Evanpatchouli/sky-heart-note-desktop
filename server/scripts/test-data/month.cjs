// Local operator command. The private account plan is passed on stdin, outside the source tree.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {
  makePlan,
  checkPlan,
  rosterFor,
  provisionUsers,
  auditNewUsers,
  retireOldCustomer,
} = require('./month-users.cjs');

async function main() {
  const [command, path, through, namespace] = process.argv.slice(2);
  if (command === 'plan') {
    assert.ok(path && through && namespace, '用法：month.cjs plan <私有JSON路径> <北京截止日> <批次>');
    const plan = makePlan(through, namespace);
    fs.writeFileSync(path, JSON.stringify(plan, null, 2) + '\n', {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    console.log('已生成 596 个新增账号的私有计划。');
    return;
  }
  assert.ok(command === 'apply' || command === 'audit', '使用 plan、apply 或 audit');
  assert.equal(process.env.BOOTSTRAP_ADMIN_USERNAME, 'qa_admin', '仅供本项目本地测试部署使用');
  const plan = JSON.parse(fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  checkPlan(plan);
  require('module-alias/register');
  const { Module } = require('@nestjs/common');
  const { NestFactory } = require('@nestjs/core');
  const { MongooseModule, getConnectionToken } = require('@nestjs/mongoose');
  const { ClubModule } = require('../../dist/src/modules/club');
  const mongo = require('../../dist/src/app.config').default.DataBase.Mongo;
  class MonthFixtureModule {}
  Module({
    imports: [
      MongooseModule.forRoot(
        mongo.CONNECTION,
        mongo.USERNAME ? { user: mongo.USERNAME, pass: mongo.PASSWORD } : {},
      ),
      ClubModule,
    ],
  })(MonthFixtureModule);
  const ctx = await NestFactory.createApplicationContext(MonthFixtureModule, {
    logger: false,
    abortOnError: false,
  });
  try {
    const db = ctx.get(getConnectionToken()).db;
    assert.equal(
      (await db.collection('users').findOne({ _id: 'RY42', username: 'qa_admin' }))?.is_bootstrap_admin,
      true,
      '缺少已核对的本地测试身份',
    );
    const options = { through: plan.through, namespace: plan.namespace };
    const roster = command === 'apply' ? await provisionUsers(ctx, plan) : rosterFor(plan);
    const accounts = await auditNewUsers(ctx, plan);
    let seeded;
    if (command === 'apply') {
      const { seedGiftOrders } = require('./gift-orders.cjs');
      seeded = await seedGiftOrders(ctx, roster, {
        ...options,
        onProgress: (done, total) => {
          if (done % 120 === 0 || done === total) console.log('送心订单 ' + done + '/' + total);
        },
      });
    }
    const { auditMonth } = require('./audit-month.cjs');
    const audited = await auditMonth(ctx, roster, options);
    if (command === 'apply') await retireOldCustomer(ctx);
    assert.equal(await db.collection('users').countDocuments({ _id: '1ASX', username: 'qa_customer' }), 0);
    const users = await db.collection('users').countDocuments({ deleted_at: null });
    const result = { through: options.through, users, accounts, seeded, audited };
    await new Promise((resolve) =>
      process.stdout.write('MONTH_RESULT ' + JSON.stringify(result) + '\n', resolve),
    );
  } finally {
    await ctx.close();
  }
}
main()
  .then(() => process.exit(0))
  .catch((error) => {
    // Database errors can contain credentials in a failed operation. Do not dump a full document.
    const message = String(error.message).split('\n')[0].slice(0, 300);
    process.stderr.write('样本处理失败 ' + error.name + ' ' + message + '\n', () => process.exit(1));
  });
