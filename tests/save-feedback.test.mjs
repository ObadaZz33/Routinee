import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSaveFeedback, rpcSaveKey } from '../src/lib/save-feedback.ts';

function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }

test('saving waits for every overlapping mutation and failed operations survive unrelated saves', async () => {
  const feedback = createSaveFeedback();
  const a = deferred(), b = deferred();
  const first = feedback.track('task', () => a.promise);
  const second = feedback.track('settings', () => b.promise);
  assert.equal(feedback.snapshot().state, 'saving');
  a.resolve('ok'); await first;
  assert.equal(feedback.snapshot().state, 'saving');
  b.reject(new Error('offline')); await assert.rejects(second);
  assert.equal(feedback.snapshot().state, 'error');
  await feedback.track('task', async () => 'saved');
  assert.equal(feedback.snapshot().state, 'error');
  await feedback.track('settings', async () => 'saved');
  assert.equal(feedback.snapshot().state, 'saved');
});

test('account reset ignores completion of saves from the previous account', async () => {
  const feedback = createSaveFeedback();
  const old = deferred();
  const work = feedback.track('task', () => old.promise);
  feedback.reset();
  old.reject(new Error('old account')); await assert.rejects(work);
  assert.equal(feedback.snapshot().state, 'idle');
  await feedback.track('task', async () => 1);
  assert.equal(feedback.snapshot().state, 'saved');
});

test('listeners receive changes without payloads and tracking never repeats a write', async () => {
  const feedback = createSaveFeedback();
  const states = [];
  const unsubscribe = feedback.subscribe(() => states.push(feedback.snapshot().state));
  let calls = 0;
  await assert.rejects(feedback.track('task', async () => { calls++; throw new Error('unknown result'); }));
  assert.equal(calls, 1);
  assert.deepEqual(states, ['saving', 'error']);
  unsubscribe(); feedback.reset();
  assert.equal(states.length, 2);
});

test('distinct new drafts cannot clear an unconfirmed creation and keys retain no draft text', async () => {
  const feedback = createSaveFeedback();
  const failed = await rpcSaveKey('save_item', { p_id: null, p_data: { title: 'Private failed draft', end_time: '12:00' } });
  const other = await rpcSaveKey('save_item', { p_data: { end_time: '12:00', title: 'Another private draft' }, p_id: null });
  const retry = await rpcSaveKey('save_item', { p_data: { end_time: '12:00', title: 'Private failed draft' }, p_id: null });
  assert.notEqual(failed, other);
  assert.equal(failed, retry);
  assert.doesNotMatch(failed, /Private|title|12:00/);
  await assert.rejects(feedback.track(failed, async () => { throw new Error('unknown result'); }));
  await feedback.track(other, async () => 'saved');
  assert.equal(feedback.snapshot().state, 'error');
  feedback.dismiss();
  assert.equal(feedback.snapshot().state, 'idle');
});
