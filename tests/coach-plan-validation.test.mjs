import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanPlanTask, cleanPlanTasks, latestPlanDate, validPlanDate } from '../src/lib/coach-plan.js';

const task = { title: 'مراجعة فصل واحد', date: '2026-11-21', end_time: '09:05' };

test('task sanitization keeps plain fields only and rejects injected control or markup titles', () => {
  assert.deepEqual(cleanPlanTask({ ...task, title: '  مراجعة  فصل واحد  ', repeat: 'daily', timezone: 'Other/Zone', user_id: 'other' }), task);
  for (const title of ['', '  ', 'a\u202eb', 'a\u2066b', 'a\nb', '<img src=x>', 'x'.repeat(141)]) assert.equal(cleanPlanTask({ ...task, title }), null);
  for (const value of [null, true, [], { ...task, date: '2026-02-29' }, { ...task, end_time: '9:05' }, { ...task, end_time: '12:60' }]) assert.equal(cleanPlanTask(value), null);
  assert.equal(cleanPlanTask({ ...task, title: '📚'.repeat(140) }).title, '📚'.repeat(140), 'database title length counts characters, not UTF-16 units');
});

test('valid dates and one-calendar-year limits match leap years and remain bounded', () => {
  for (const value of ['2028-02-29', '2026-11-21']) assert.equal(validPlanDate(value), true);
  for (const value of ['0000-01-01', '2026-02-30', '2026-13-01', '2026-1-01', '2026-01-01T00:00:00Z', 20261121]) assert.equal(validPlanDate(value), false);
  assert.equal(latestPlanDate('2028-02-29'), '2029-02-28');
  assert.equal(cleanPlanTask({ ...task, date: '2029-03-01' }, '2028-02-29'), null);
  assert.equal(cleanPlanTask({ ...task, date: '1899-12-31' }), null);
  assert.ok(cleanPlanTask({ ...task, date: '1900-01-01' }));
  assert.equal(cleanPlanTasks(Array.from({ length: 1000 }, () => task)).length, 6);
});
