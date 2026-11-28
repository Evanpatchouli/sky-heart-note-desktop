import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { giftDailyBatchIsPersistent, processGiftDailyBatch, readGiftDailyBatch, writeGiftDailyBatch } from '../src/views/gift-daily-batch.ts';

const entry = (suffix) => ({
  requestId: randomUUID(), shareId: '000000000000000000000001', accountId: `00000000000000000000000${suffix}`,
  businessDate: '2026-11-28', period: 'unconfirmed',
});

test('批量日报部分成功后，网络结果不明的账号用原请求重试，其余账号不重复提交', async () => {
  const entries = [entry('1'), entry('2'), entry('3')];
  const sent = [];
  const progress = [];
  const first = await processGiftDailyBatch(entries, async (item) => {
    sent.push(item.requestId);
    if (item === entries[1]) throw new Error('结果不明');
  }, remaining => progress.push(remaining.map(item => item.requestId)), () => false);
  assert.equal(first.completed, 1);
  assert.deepEqual(first.remaining, entries.slice(1));
  assert.equal(first.failure.rejected, false);
  const second = await processGiftDailyBatch(first.remaining, async item => sent.push(item.requestId), () => {}, () => false);
  assert.equal(second.completed, 2);
  assert.deepEqual(second.remaining, []);
  assert.deepEqual(sent, [entries[0].requestId, entries[1].requestId, entries[1].requestId, entries[2].requestId]);
  assert.deepEqual(progress, [[entries[1].requestId, entries[2].requestId]]);
});

test('明确拒绝的账号不会阻止用户继续处理其余账号', async () => {
  const entries = [entry('1'), entry('2')];
  const progress = [];
  const result = await processGiftDailyBatch(entries, async () => { throw new Error('已有日报'); },
    remaining => progress.push(remaining), () => true);
  assert.equal(result.completed, 0);
  assert.equal(result.failure.rejected, true);
  assert.deepEqual(result.remaining, [entries[1]]);
  assert.deepEqual(progress, [[entries[1]]]);
});

test('明确已有日报的账号可跳过，其余账号继续保存', async () => {
  const entries = [entry('1'), entry('2'), entry('3')];
  const sent = [];
  const result = await processGiftDailyBatch(entries, async item => {
    sent.push(item.requestId);
    if (item === entries[0]) throw new Error('已有日报');
  }, () => {}, () => true, error => error.message === '已有日报');
  assert.equal(result.completed, 2);
  assert.deepEqual(result.skipped.map(item => item.entry), [entries[0]]);
  assert.deepEqual(result.remaining, []);
  assert.deepEqual(sent, entries.map(item => item.requestId));
});

test('批量待确认记录可在同一标签页恢复并校验内容', t => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const store = new Map();
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key),
  } });
  t.after(() => before ? Object.defineProperty(globalThis, 'sessionStorage', before) : delete globalThis.sessionStorage);
  const entries = [entry('1'), { ...entry('2'), suborderId: '000000000000000000000010' }];
  writeGiftDailyBatch('order-a', entries);
  assert.deepEqual(readGiftDailyBatch('order-a'), entries);
  assert.deepEqual(readGiftDailyBatch('order-b'), []);
  writeGiftDailyBatch('order-a', []);
  store.set('order-a', JSON.stringify(entries));
  assert.deepEqual(readGiftDailyBatch('order-a'), entries);
  store.set('order-a', JSON.stringify([entries[0], { ...entries[1], suborderId: 'invalid' }]));
  assert.deepEqual(readGiftDailyBatch('order-a'), []);
  store.set('order-a', JSON.stringify([entries[0], { ...entries[1], businessDate: '2026-02-30' }]));
  assert.deepEqual(readGiftDailyBatch('order-a'), []);
});

test('浏览器存储不可用时，页面重开可从内存恢复并显示持久化风险', t => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: () => null, setItem: () => { throw new Error('unavailable'); }, removeItem: () => {},
  } });
  t.after(() => before ? Object.defineProperty(globalThis, 'sessionStorage', before) : delete globalThis.sessionStorage);
  const entries = [entry('1')];
  assert.equal(writeGiftDailyBatch('volatile-order', entries), false);
  assert.equal(giftDailyBatchIsPersistent('volatile-order'), false);
  assert.deepEqual(readGiftDailyBatch('volatile-order'), entries);
  writeGiftDailyBatch('volatile-order', []);
  assert.equal(giftDailyBatchIsPersistent('volatile-order'), true);
});

test('清除持久记录失败时保留空标记，恢复存储后不重新显示已完成请求', t => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const store = new Map();
  let failing = false;
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value),
    removeItem: key => { if (failing) throw new Error('unavailable'); store.delete(key); },
  } });
  t.after(() => before ? Object.defineProperty(globalThis, 'sessionStorage', before) : delete globalThis.sessionStorage);
  writeGiftDailyBatch('cleared-order', [entry('1')]);
  failing = true;
  assert.equal(writeGiftDailyBatch('cleared-order', []), false);
  assert.deepEqual(readGiftDailyBatch('cleared-order'), []);
  assert.equal(giftDailyBatchIsPersistent('cleared-order'), false);
  failing = false;
  assert.deepEqual(readGiftDailyBatch('cleared-order'), []);
  assert.equal(giftDailyBatchIsPersistent('cleared-order'), true);
  assert.equal(store.has('cleared-order'), false);
});
