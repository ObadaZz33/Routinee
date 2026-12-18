import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { addAccount, callRpc, connectDatabase } from './support/database.mjs';

const member = { role: 'authenticated', id: randomUUID() };
const friend = { role: 'authenticated', id: randomUUID() };
const service = { role: 'service_role' };
const code = value => error => error.code === value;
let db, day, tomorrow, week, distantDay;
const rpc = (user, name, args = {}) => callRpc(db, user, name, args);
const reset = (user, section, request = randomUUID(), expected = user.id) =>
  rpc(user, 'reset_section', { p_section: section, p_request: request, p_expected_user: expected ?? null });
const item = (user, title, extra = {}) => rpc(user, 'save_item', { p_id: null, p_scope: 'series',
  p_data: { kind: 'task', title, date: day, timezone: 'UTC', end_time: '23:50', repeat: 'none', ...extra } });
const view = (user, from = day, to = tomorrow) => rpc(user, 'workspace', { p_from: from, p_to: to });
const report = user => rpc(user, 'weekly_review', { p_week: week, p_timezone: 'UTC' });
const goal = (user, title) => rpc(user, 'save_goal', { p_id: null, p_data: { title, target: 10, unit: 'pages', current: 0 } });

before(async () => {
  db = await connectDatabase();
  ({ day, tomorrow, week, distantDay } = (await db.query(`
    select (now() at time zone 'UTC')::date::text as "day",
      ((now() at time zone 'UTC')::date + 1)::text as tomorrow,
      date_trunc('week', now() at time zone 'UTC')::date::text as "week",
      ((now() at time zone 'UTC')::date + 100)::text as "distantDay"`
  )).rows[0]);
  for (const user of [member, friend]) await addAccount(db, { id: user.id, email: `${user.id}@example.test` });
});
after(() => db?.close());

test('resets require authentication, a matching account and an allowed personal section', async () => {
  for (const user of [{ role: 'anon' }, service]) await assert.rejects(reset(user, 'tasks'), code('42501'));
  await assert.rejects(reset(member, 'tasks', undefined, friend.id), code('42501'));
  for (const section of [null, 'boards', 'settings', 'pro']) await assert.rejects(reset(member, section), code('22023'));
  await assert.rejects(reset(member, 'tasks', null), code('22023'));
});

test('task reset clears recurring and distant tasks with reminders, preserves events and earned credit, and is safe to retry', async () => {
  const reading = await goal(member, 'Read a book');
  const done = await item(member, 'Finished reading', { goal_id: reading, goal_amount: 2, reminder: 10 });
  await rpc(member, 'complete_task', { p_id: done, p_complete: true });
  await item(member, 'Review every day', { repeat: 'daily', reminder: 10 });
  await item(member, 'Distant task', { date: distantDay, reminder: 10 });
  await item(member, 'My event', { kind: 'event', start_time: '21:00' });
  await item(friend, 'Friend task');
  const request = randomUUID();
  await reset(member, 'tasks', request);
  const result = await view(member);
  assert.deepEqual(result.items.map(row => row.title), ['My event']);
  assert.equal(result.points, 10);
  assert.equal(result.goals.find(row => row.id === reading)?.current, 2);
  assert.deepEqual((await view(member, distantDay, distantDay)).items, []);
  assert.equal((await view(friend)).items[0].title, 'Friend task');
  const activeReminders = await db.query(`
    select count(*)::int n from public.reminder_jobs job
    join public.occurrences item on item.id = job.occurrence_id
    where job.user_id = $1 and item.kind = 'task' and job.state not in ('sent', 'canceled')`, [member.id]);
  assert.equal(activeReminders.rows[0].n, 0);

  await item(member, 'New task after reset');
  await reset(member, 'tasks', request);
  assert.ok((await view(member)).items.some(row => row.title === 'New task after reset'));
  await assert.rejects(reset(member, 'calendar', request), code('22023'));
  await reset(member, 'calendar');
  assert.deepEqual((await view(member)).items, []);
  assert.equal((await view(friend)).items.length, 1);
});

test('review starts fresh while goals, credited progress and task completion stay in the planner', async () => {
  const reading = (await view(member)).goals[0].id;
  const previous = await item(member, 'Finished before review reset', { goal_id: reading, goal_amount: 3 });
  await rpc(member, 'complete_task', { p_id: previous, p_complete: true });
  assert.ok((await report(member)).completed.some(task => task.id === previous));
  await reset(member, 'review');
  assert.deepEqual(await report(member), { completed: [], goals: [], postponed: [] });
  assert.equal((await view(member)).items.find(row => row.id === previous)?.completed_at != null, true);
  assert.equal((await view(member)).goals.find(row => row.id === reading)?.current, 5);
  const next = await item(member, 'Finished after review reset', { goal_id: reading, goal_amount: 1 });
  await rpc(member, 'complete_task', { p_id: next, p_complete: true });
  assert.deepEqual((await report(member)).completed.map(row => row.id), [next]);
  assert.equal((await report(member)).goals[0].change, 1);

  await goal(friend, 'Friend goal');
  await reset(member, 'goals');
  const result = await view(member);
  assert.deepEqual(result.goals, []);
  assert.ok(result.items.some(row => row.id === previous && row.goal_id == null && row.goal_amount == null));
  assert.equal((await view(friend)).goals.length, 1);
});

test('reset clears active and archived routines and habits without touching tasks or another account', async () => {
  const routineTasks = [{ title: 'Copied task', end_time: '23:00' }];
  const template = async (user, archived) => {
    const id = randomUUID();
    await rpc(user, 'routine_template_save', { p_id: id, p_name: 'A routine', p_tasks: JSON.stringify(routineTasks), p_expected_user: user.id });
    if (archived) await rpc(user, 'routine_template_archive', { p_id: id, p_archived: true, p_expected_user: user.id });
    return id;
  };
  const habit = async (user, archived) => {
    const id = randomUUID();
    await rpc(user, 'habit_save', { p_id: id, p_data: { title: 'Reading habit', target: 12, unit: 'pages', weekdays: [], timezone: 'UTC' }, p_expected_user: user.id });
    await rpc(user, 'habit_log', { p_id: id, p_day: day, p_value: 4, p_expected_user: user.id });
    if (archived) await rpc(user, 'habit_archive', { p_id: id, p_archived: true, p_expected_user: user.id });
    return id;
  };
  const id = await template(member, false);
  await template(member, true);
  await template(friend, false);
  const applyArgs = { p_request: randomUUID(), p_template: id, p_day: day, p_timezone: 'UTC', p_tasks: JSON.stringify(routineTasks), p_expected_user: member.id };
  const applied = await rpc(member, 'routine_template_apply', applyArgs);
  const habitId = await habit(member, false);
  await habit(member, true);
  await habit(friend, false);
  await reset(member, 'routines');
  await reset(member, 'habits');
  for (const p_archived of [false, true]) {
    assert.deepEqual(await rpc(member, 'routine_templates', { p_archived }), []);
    assert.deepEqual((await rpc(member, 'habits_overview', { p_archived })).habits, []);
  }
  assert.equal((await rpc(friend, 'routine_templates')).length, 1);
  assert.equal((await rpc(friend, 'habits_overview')).habits[0].today.value, 4);
  assert.ok((await view(member)).items.some(row => row.id === applied.created_ids[0]));
  assert.deepEqual(await rpc(member, 'routine_template_apply', applyArgs), { ...applied, already_applied: true });
  await assert.rejects(rpc(member, 'routine_template_apply', { ...applyArgs, p_request: randomUUID() }), code('42501'));
  await assert.rejects(rpc(member, 'routine_template_save', {
    p_id: id, p_name: 'Old routine edit', p_tasks: JSON.stringify(routineTasks), p_expected_user: member.id,
  }), code('42501'));
  await assert.rejects(rpc(member, 'habit_save', {
    p_id: habitId, p_data: { title: 'Old habit edit', target: 12, unit: 'pages', weekdays: [], timezone: 'UTC' }, p_expected_user: member.id,
  }), code('42501'));
  await template(member, false);
  await habit(member, false);
  assert.equal((await rpc(member, 'routine_templates')).length, 1);
  assert.equal((await rpc(member, 'habits_overview')).habits.length, 1);
});

test('focus and chat resets remove own history including in-flight state', async () => {
  const start = who => rpc(who, 'focus_start', { p_minutes: 15, p_expected_user: who.id });
  const first = (await start(member)).current.id;
  await rpc(member, 'focus_stop', { p_session: first });
  await start(member);
  const other = (await start(friend)).current.id;
  await reset(member, 'focus');
  const status = await rpc(member, 'focus_status');
  assert.equal(status.current, null);
  assert.deepEqual(status.recent, []);
  assert.equal((await rpc(friend, 'focus_status')).current.id, other);

  const begin = (who, title) => {
    const args = { p_user: who.id, p_chat: randomUUID(), p_turn: randomUUID() };
    return rpc(service, 'coach_chat_begin', { ...args, p_question: title }).then(() => args);
  };
  const pending = await begin(member, 'Pending question');
  await begin(member, 'Another question');
  await begin(friend, 'Friend question');
  await reset(member, 'chats');
  assert.deepEqual(await rpc(member, 'coach_chats'), []);
  assert.equal((await rpc(friend, 'coach_chats')).length, 1);
  const finish = await rpc(service, 'coach_chat_finish', { ...pending,
    p_result: JSON.stringify({ reply: 'Late answer', remaining: 0, resets_at: new Date().toISOString(),
      context: { from: day, to: day, timezone: 'UTC', limited: false } }) });
  assert.equal(finish, false);
  assert.deepEqual(await rpc(member, 'coach_chats'), []);
});
