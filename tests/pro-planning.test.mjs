import assert from 'node:assert/strict';
import { test } from 'node:test';
import { suggestRescheduleDay, summarizeWeeklyInsights } from '../src/lib/pro-planning.js';

test('smart rescheduling suggests the lightest future day and ignores completed work', () => {
  const suggestion = suggestRescheduleDay('2026-11-29', [
    { id: 'missed', date: '2026-11-28', kind: 'task', completed: false },
    { id: 'a', date: '2026-11-30', kind: 'task', completed: false },
    { id: 'b', date: '2026-12-01', kind: 'event', completed: false },
    { id: 'c', date: '2026-12-02', kind: 'task', completed: true },
    { id: 'd', date: '2026-12-03', kind: 'task', completed: false },
  ], 'missed');
  assert.deepEqual(suggestion, { day: '2026-12-02', tasks: 0, events: 0 });
});

test('smart rescheduling keeps the earliest day when loads tie and stays within seven days', () => {
  const entries = Array.from({ length: 7 }, (_, index) => ({
    id: `task-${index}`, date: `2026-12-0${index + 1}`, kind: 'task', completed: false,
  }));
  assert.deepEqual(suggestRescheduleDay('2026-11-30', entries),
    { day: '2026-12-01', tasks: 1, events: 0 });
});

test('weekly insights count only recorded focus and scheduled habit days through today', () => {
  const result = summarizeWeeklyInsights({
    completed: [{ id: 'a' }, { id: 'b' }], goals: [], postponed: [{ id: 'c', title: 'Read chapter', count: 2 }],
  }, [
    { task_title: 'Write essay', focused_seconds: 3000 },
    { task_title: null, focused_seconds: 600 },
  ], [{ history: [
    { day: '2026-11-23', scheduled: true, complete: true },
    { day: '2026-11-24', scheduled: false, complete: false },
    { day: '2026-11-25', scheduled: true, complete: false },
    { day: '2026-11-29', scheduled: true, complete: false },
  ] }], '2026-11-23', '2026-11-25');
  assert.deepEqual(result, {
    completed: 2, focusMinutes: 60, habitCompleted: 1, habitScheduled: 2,
    postponements: 2, topFocusTask: 'Write essay', action: 'postponed', actionTask: 'Read chapter',
  });
});

test('weekly insights give a useful starting step when the week has no data', () => {
  const result = summarizeWeeklyInsights({ completed: [], goals: [], postponed: [] }, [], [], '2026-11-23', '2026-11-29');
  assert.equal(result.action, 'start');
  assert.equal(result.focusMinutes, 0);
  assert.equal(result.habitScheduled, 0);
});
