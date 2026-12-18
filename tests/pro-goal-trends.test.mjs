import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildGoalMilestones, summarizeFourWeekTrend } from '../src/lib/pro-progress.js';

test('goal milestones keep a saved starting point and warn before the deadline when progress falls behind', () => {
  const plan = buildGoalMilestones({
    current: 50, target: 100, target_date: '2026-12-28',
    milestone_started_on: '2026-11-02', milestone_start_value: 20,
  }, '2026-11-30');
  assert.equal(plan.status, 'behind');
  assert.equal(plan.neededPerWeek, 12.5);
  assert.equal(plan.expectedToday, 60);
  assert.equal(plan.checkpoints[0].day, '2026-12-06');
  assert.ok(plan.checkpoints[0].target > 68 && plan.checkpoints[0].target < 69);
  assert.deepEqual(plan.checkpoints.at(-1), { day: '2026-12-28', target: 100 });
});

test('resetting the saved starting point changes pace without marking new progress as late', () => {
  const plan = buildGoalMilestones({
    current: 60, target: 100, target_date: '2026-12-28',
    milestone_started_on: '2026-11-30', milestone_start_value: 60,
  }, '2026-11-30');
  assert.equal(plan.status, 'on_track');
  assert.equal(plan.expectedToday, 60);
  assert.equal(plan.neededPerWeek, 10);
  assert.equal(buildGoalMilestones({ current: 10, target: 100, target_date: null }, '2026-11-30'), null);
});

test('goal milestones distinguish completed and overdue goals', () => {
  const base = { target: 10, target_date: '2026-12-01', milestone_started_on: '2026-11-01', milestone_start_value: 0 };
  assert.equal(buildGoalMilestones({ ...base, current: 10 }, '2026-11-30').status, 'achieved');
  assert.equal(buildGoalMilestones({ ...base, current: 4 }, '2026-12-02').status, 'overdue');
});

test('four-week trend counts completed tasks, focus, and only elapsed planned habit days', () => {
  const weeks = ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30'].map((week, index) => ({
    week, completed: Array.from({ length: index + 1 }, (_, id) => ({ id })),
    focusTotals: [{ focused_seconds: (index + 1) * 600 }],
  }));
  const habits = [{ history: [
    { day: '2026-11-09', scheduled: true, complete: true },
    { day: '2026-11-16', scheduled: true, complete: false },
    { day: '2026-11-30', scheduled: true, complete: true },
    { day: '2026-12-01', scheduled: true, complete: false },
  ] }];
  const trend = summarizeFourWeekTrend(weeks, habits, '2026-11-30');
  assert.deepEqual(trend.weeks.map(week => week.completed), [1, 2, 3, 4]);
  assert.deepEqual(trend.weeks.map(week => week.focusMinutes), [10, 20, 30, 40]);
  assert.deepEqual(trend.weeks.map(week => week.habitCompleted), [1, 0, 0, 1]);
  assert.deepEqual(trend.weeks.map(week => week.habitScheduled), [1, 1, 0, 1]);
  assert.deepEqual(trend.totals, { completed: 10, focusMinutes: 100, habitCompleted: 2, habitScheduled: 3 });
});
