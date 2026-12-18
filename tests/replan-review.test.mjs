import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addAccount, callRpc, connectDatabase } from './support/database.mjs';

const planner = { role: 'authenticated', id: '20000000-0000-4000-8000-000000000001' };
const reviewer = { role: 'authenticated', id: '20000000-0000-4000-8000-000000000002' };
const other = { role: 'authenticated', id: '20000000-0000-4000-8000-000000000003' };
const rollover = { role: 'authenticated', id: '20000000-0000-4000-8000-000000000004' };
let db;

before(async () => {
  db = await connectDatabase();
  for (const [session, name] of [[planner, 'planner'], [reviewer, 'reviewer'], [other, 'other'], [rollover, 'rollover']]) {
    await addAccount(db, { id: session.id, email: `${name}@example.test` });
  }
});

after(async () => { await db?.close(); });

function rpc(session, name, args = {}) {
  return callRpc(db, session, name, args);
}

function futureDate(days) {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

async function makeItem(session, date, title, overrides = {}) {
  return rpc(session, 'save_item', {
    p_id: null, p_scope: 'series', p_data: {
      kind: 'task', title, date, start_time: '16:30', end_time: '17:15', timezone: 'UTC',
      notes: '', location: '', category: '', reminder: 15, repeat: 'none',
      weekdays: [], repeat_until: null, goal_id: null, goal_amount: null, ...overrides,
    },
  });
}

function workspace(session, from, to = from) {
  return rpc(session, 'workspace', { p_from: from, p_to: to });
}

function priorities(session, day, zone = 'UTC') {
  return rpc(session, 'daily_priorities', { p_day: day, p_timezone: zone });
}

function select(session, day, id, selected = true, zone = 'UTC') {
  return rpc(session, 'set_daily_priority', { p_day: day, p_timezone: zone, p_id: id, p_selected: selected });
}

function move(session, id, from, to, zone = 'UTC') {
  return rpc(session, 'move_task', { p_id: id, p_expected_date: from, p_day: to, p_timezone: zone });
}

function complete(session, id, completed = true) {
  return rpc(session, 'complete_task', { p_id: id, p_complete: completed });
}

function review(session, week, zone = 'UTC') {
  return rpc(session, 'weekly_review', { p_week: week, p_timezone: zone });
}

test('priorities remain private, enforce three valid tasks per date and permit replacing a pin', async () => {
  const day = futureDate(40);
  const tomorrow = futureDate(41);
  for (const title of ['Write notes', 'Finish lab', 'Send update', 'Read plans']) await makeItem(planner, day, title);
  await makeItem(planner, tomorrow, 'Tomorrow only');
  await makeItem(planner, day, 'Course cannot be pinned', { kind: 'event' });
  await makeItem(other, day, 'Private task');
  const { items } = await workspace(planner, day, tomorrow);
  const [first, second, third, fourth] = ['Write notes', 'Finish lab', 'Send update', 'Read plans']
    .map(title => items.find(item => item.title === title).id);
  const event = items.find(item => item.kind === 'event');
  const onTomorrow = items.find(item => item.title === 'Tomorrow only');
  const { items: [privateTask] } = await workspace(other, day);

  assert.deepEqual(await priorities(planner, day), []);
  assert.deepEqual(await select(planner, day, first), [first]);
  assert.deepEqual(await select(planner, day, first), [first]);
  await select(planner, day, second);
  const contenders = await Promise.allSettled([select(planner, day, third), select(planner, day, fourth)]);
  assert.equal(contenders.filter(result => result.status === 'fulfilled').length, 1);
  const pinned = await priorities(planner, day);
  assert.equal(pinned.length, 3);
  const rejected = [third, fourth].find(id => !pinned.includes(id));
  await select(planner, day, second, false);
  assert.deepEqual(new Set(await select(planner, day, rejected)), new Set([first, third, fourth]));
  await assert.rejects(select(planner, day, event.id));
  await assert.rejects(select(planner, day, onTomorrow.id));
  await assert.rejects(select(planner, day, privateTask.id));
  await assert.rejects(select(other, day, first));
  await assert.rejects(priorities({ role: 'anon' }, day));
  assert.deepEqual(await priorities(other, day), []);
  assert.deepEqual(await priorities(planner, tomorrow), []);

  await complete(planner, first);
  assert.ok((await priorities(planner, day)).includes(first));
  await rpc(planner, 'delete_item', { p_id: first, p_scope: 'one' });
  assert.deepEqual(new Set(await priorities(planner, day)), new Set([third, fourth]));
  assert.deepEqual(new Set(await select(planner, day, second)), new Set([second, third, fourth]));
});

test('a move follows the requested planner date, replaces its reminder, and leaves recurring siblings untouched', async () => {
  const seriesFirst = futureDate(62);
  const seriesNext = futureDate(63);
  const plannerOriginal = seriesNext;
  const target = futureDate(68);
  const targetInSeriesZone = futureDate(67);
  const zone = 'Asia/Tokyo';
  await makeItem(planner, seriesFirst, 'Evening study', { timezone: 'America/Los_Angeles', repeat: 'daily', repeat_until: seriesNext });
  const original = (await workspace(planner, seriesFirst, seriesNext)).items.filter(item => item.title === 'Evening study');
  const selected = original.find(item => item.date === seriesFirst);
  const sibling = original.find(item => item.date === seriesNext);
  await select(planner, plannerOriginal, selected.id, true, zone);
  assert.deepEqual(await priorities(planner, plannerOriginal, zone), [selected.id]);

  await assert.rejects(move(other, selected.id, seriesFirst, target, zone));
  await move(planner, selected.id, seriesFirst, target, zone);
  const updated = (await workspace(planner, seriesFirst, target)).items.filter(item => item.title === 'Evening study');
  assert.equal(updated.length, 2);
  const moved = updated.find(item => item.id === selected.id);
  assert.equal(moved.date, targetInSeriesZone);
  assert.equal(moved.timezone, 'America/Los_Angeles');
  assert.equal(moved.start_time.slice(0, 5), '16:30');
  assert.equal(moved.end_time.slice(0, 5), '17:15');
  assert.deepEqual(updated.find(item => item.id === sibling.id), sibling);
  assert.deepEqual(await priorities(planner, plannerOriginal, zone), []);
  assert.deepEqual(await priorities(planner, target, zone), []);

  const jobs = (await db.query('select due_at, relevant_at, state from public.reminder_jobs where occurrence_id = $1 order by due_at', [selected.id])).rows;
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].state, 'canceled');
  assert.equal(jobs[1].state, 'pending');
  assert.equal(new Date(jobs[1].relevant_at).toISOString(), new Date(moved.ends_at).toISOString());
  assert.equal(Date.parse(jobs[1].relevant_at) - Date.parse(jobs[1].due_at), 15 * 60_000);
  await assert.rejects(move(planner, selected.id, seriesFirst, futureDate(70), zone));
  await complete(planner, selected.id);
  await assert.rejects(move(planner, selected.id, targetInSeriesZone, futureDate(71), zone));
});

test('review includes this week’s net goal progress and postponements plus the current completed tasks', async () => {
  const { rows: [{ week }] } = await db.query("select to_char(date_trunc('week', now() at time zone 'UTC'), 'YYYY-MM-DD') as week");
  const first = futureDate(8);
  const next = futureDate(9);
  const last = futureDate(10);
  const goalId = await rpc(reviewer, 'save_goal', {
    p_id: null, p_data: { title: 'Research quota', target: 10, unit: 'papers', current: 1, target_date: null },
  });
  await makeItem(reviewer, first, 'Read a paper', { goal_id: goalId, goal_amount: 0.5 });
  await makeItem(reviewer, first, 'Still planning');
  await makeItem(other, first, 'Private research');
  const { items } = await workspace(reviewer, first);
  const reading = items.find(item => item.title === 'Read a paper');
  const postponed = items.find(item => item.title === 'Still planning');
  const { items: [privateTask] } = await workspace(other, first);

  await complete(reviewer, reading.id);
  await complete(reviewer, reading.id);
  await complete(reviewer, reading.id, false);
  assert.deepEqual((await review(reviewer, week)).completed, []);
  await complete(reviewer, reading.id);
  await complete(other, privateTask.id);
  await rpc(reviewer, 'save_goal', {
    p_id: goalId, p_data: { title: 'Research quota', target: 10, unit: 'papers', current: 3.5, target_date: null },
  });
  await move(reviewer, postponed.id, first, next);
  await move(reviewer, postponed.id, next, last);
  await move(reviewer, postponed.id, next, last);
  await assert.rejects(move(reviewer, postponed.id, last, first));
  const summary = await review(reviewer, week);
  assert.deepEqual(summary.completed.map(({ id, title }) => ({ id, title })), [{ id: reading.id, title: reading.title }]);
  assert.ok(Number.isFinite(Date.parse(summary.completed[0].completed_at)));
  assert.deepEqual(summary.goals, [{ id: goalId, title: 'Research quota', unit: 'papers', current: 3.5, target: 10, change: 2.5 }]);
  assert.deepEqual(summary.postponed, [{ id: postponed.id, title: postponed.title, count: 2 }]);
  assert.deepEqual((await review(other, week)).goals, []);
  assert.deepEqual((await review(other, week)).postponed, []);
  await assert.rejects(review({ role: 'anon' }, week));
});

test('Monday review boundaries use local midnight rather than midnight UTC', async () => {
  const day = '2026-01-04';
  const goalId = await rpc(rollover, 'save_goal', {
    p_id: null, p_data: { title: 'Boundary goal', target: 100, unit: 'hours', current: 10, target_date: null },
  });
  async function progress(value) {
    await rpc(rollover, 'save_goal', {
      p_id: goalId, p_data: { title: 'Boundary goal', target: 100, unit: 'hours', current: value, target_date: null },
    });
  }
  await makeItem(rollover, day, 'Sunday late');
  await makeItem(rollover, day, 'Monday early');
  await makeItem(rollover, day, 'Postponed across weeks');
  const { items } = await workspace(rollover, day);
  const sunday = items.find(item => item.title === 'Sunday late');
  const monday = items.find(item => item.title === 'Monday early');
  const deferred = items.find(item => item.title === 'Postponed across weeks');
  await progress(12);
  await progress(15);
  await move(rollover, deferred.id, day, '2026-01-05');
  await move(rollover, deferred.id, '2026-01-05', '2026-01-06');
  // Simulate two existing completions immediately around midnight in Los Angeles.
  const sundayStamp = '2026-01-05T07:59:59Z';
  const mondayStamp = '2026-01-05T08:00:00Z';
  await db.query('update public.occurrences set completed_at = $1, earned_at = $1 where id = $2', [sundayStamp, sunday.id]);
  await db.query('update public.occurrences set completed_at = $1, earned_at = $1 where id = $2', [mondayStamp, monday.id]);
  await db.query('update routinee_internal.goal_progress_changes set changed_at = $1 where goal_id = $2 and amount = 2', [sundayStamp, goalId]);
  await db.query('update routinee_internal.goal_progress_changes set changed_at = $1 where goal_id = $2 and amount = 3', [mondayStamp, goalId]);
  await db.query(`
    update routinee_internal.task_postponements set changed_at = (
      case when id = (select min(id) from routinee_internal.task_postponements where occurrence_id = $1)
      then $2::timestamptz else $3::timestamptz end
    ) where occurrence_id = $1
  `, [deferred.id, sundayStamp, mondayStamp]);
  const current = await review(rollover, '2026-01-05', 'America/Los_Angeles');
  const prior = await review(rollover, '2025-12-29', 'America/Los_Angeles');
  assert.deepEqual(current.completed.map(entry => entry.id), [monday.id]);
  assert.deepEqual(prior.completed.map(entry => entry.id), [sunday.id]);
  assert.equal(current.goals.find(entry => entry.id === goalId).change, 3);
  assert.equal(prior.goals.find(entry => entry.id === goalId).change, 2);
  assert.equal(current.postponed.find(entry => entry.id === deferred.id).count, 1);
  assert.equal(prior.postponed.find(entry => entry.id === deferred.id).count, 1);
  const utc = await review(rollover, '2026-01-05');
  assert.deepEqual(new Set(utc.completed.map(entry => entry.id)), new Set([sunday.id, monday.id]));
  assert.equal(utc.goals.find(entry => entry.id === goalId).change, 5);
  assert.equal(utc.postponed.find(entry => entry.id === deferred.id).count, 2);
});
