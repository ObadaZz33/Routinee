import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addAccount, callRpc, connectDatabase, queryAs } from './support/database.mjs';

const id = n => `a4000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const account = n => ({ role: 'authenticated', id: id(n) });
const [member, other, capped] = [1, 2, 3].map(account);
const plannerZone = 'Pacific/Kiritimati';
const habitZone = 'Pacific/Honolulu';
const shift = (day, offset) => new Date(Date.parse(`${day}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const isoWeekday = day => new Date(`${day}T12:00:00Z`).getUTCDay() || 7;
const code = state => error => error.code === state;

let db, plannerToday, habitToday;
const rpc = (who, name, args = {}) => callRpc(db, who, name, args);
const context = who => rpc(who, 'coach_context');
const saveHabit = (who, habitId, title, weekdays = []) => rpc(who, 'habit_save', {
  p_id: habitId, p_expected_user: who.id, p_data: { title, target: 10, unit: 'pages', weekdays, timezone: habitZone },
});
const logHabit = (who, habitId, day, value) => rpc(who, 'habit_log', {
  p_id: habitId, p_expected_user: who.id, p_day: day, p_value: value,
});

function saveTask(who, title) {
  return rpc(who, 'save_item', {
    p_id: null, p_scope: 'series', p_data: {
      kind: 'task', title, date: shift(plannerToday, -7), timezone: plannerZone, end_time: '18:00',
      notes: 'PRIVATE-PLANNER-NOTE', repeat: 'none',
    },
  });
}

function addStoppedFocus(who, { title = null, task = null, start, end }) {
  return db.query(`
    with interval as (
      select ($4::date::timestamp at time zone $3) + $5::int * interval '1 second' as started,
        ($4::date::timestamp at time zone $3) + $6::int * interval '1 second' as ended
    ), saved as (
      insert into routinee_internal.focus_sessions (user_id, task_id, task_title, target_seconds, focused_seconds, state, started_at, ended_at)
      select $1, $2, $7, 900, $6::int - $5::int, 'stopped', started, ended from interval
      returning id, started_at, ended_at
    )
    insert into routinee_internal.focus_segments (session_id, started_at, ended_at)
    select id, started_at, ended_at from saved
  `, [who.id, task, plannerZone, shift(plannerToday, -6), start, end, title]);
}

before(async () => {
  db = await connectDatabase();
  for (const who of [member, other, capped]) {
    await addAccount(db, { id: who.id, email: `${who.id}@example.test` });
    await rpc(who, 'save_settings', { p_data: { display_name: 'Member', timezone: plannerZone, sound: false } });
  }
  ({ planner_today: plannerToday, habit_today: habitToday } = (await db.query(`
    select (now() at time zone $1)::date::text as planner_today, (now() at time zone $2)::date::text as habit_today
  `, [plannerZone, habitZone])).rows[0]);
});
after(async () => db?.close());

test('Coach habits use seven local days and the schedule and target in effect each day', async () => {
  const reading = id(10);
  const rest = id(11);
  const archived = id(12);
  const foreign = id(13);
  await saveHabit(member, reading, 'Read pages');
  await db.query(`
    insert into routinee_internal.habit_versions (habit_id, effective_day, title, target, unit, weekdays, archived)
    values ($1, $2::date - 8, 'Old title', 5, 'pages', '{}', false),
      ($1, $2::date - 4, 'Archived title', 5, 'pages', '{}', true),
      ($1, $2::date - 2, 'Restored title', 6, 'pages', array[$3::int], false),
      ($1, $2::date + 1, 'Future title', 20, 'pages', '{}', false)
  `, [reading, habitToday, isoWeekday(shift(habitToday, -2))]);

  for (const [daysAgo, value] of [[7, 5], [6, 5], [5, 4], [2, 6], [0, 9]]) {
    await logHabit(member, reading, shift(habitToday, -daysAgo), value);
  }
  await saveHabit(member, rest, 'Weekend reading', [isoWeekday(shift(habitToday, 1))]);
  await saveHabit(member, archived, 'PRIVATE-ARCHIVED-HABIT');
  await logHabit(member, archived, habitToday, 10);
  await rpc(member, 'habit_archive', { p_id: archived, p_archived: true, p_expected_user: member.id });
  await saveHabit(other, foreign, 'PRIVATE-OTHER-HABIT');
  await logHabit(other, foreign, habitToday, 10);

  const value = await context(member);
  assert.equal(value.today, plannerToday);
  assert.equal(value.timezone, plannerZone);
  assert.deepEqual(value.activity, {
    window_days: 7,
    habits: [
      { title: 'Read pages', unit: 'pages', target: 10, scheduled_days: 4, completed_days: 2, today_value: 9, today_scheduled: true, today_complete: false },
      { title: 'Weekend reading', unit: 'pages', target: 10, scheduled_days: 0, completed_days: 0, today_value: 0, today_scheduled: false, today_complete: false },
    ],
    focus: { from: shift(plannerToday, -6), to: plannerToday, seconds: 0, by_task: [] },
    limited: false,
  });
  assert.deepEqual((await context(other)).activity.habits, [{
    title: 'PRIVATE-OTHER-HABIT', unit: 'pages', target: 10, scheduled_days: 1,
    completed_days: 1, today_value: 10, today_scheduled: true, today_complete: true,
  }]);
});

test('Coach focus clips real segments, excludes paused time and reads an overdue timer without changing it', async () => {
  const task = await saveTask(member, 'Current task title');
  const foreignTask = await saveTask(other, 'PRIVATE-OTHER-TASK');
  await addStoppedFocus(member, { title: 'Old task title', task, start: -40, end: 60 });
  await addStoppedFocus(member, { title: 'Deleted task snapshot', start: 180, end: 195 });
  await addStoppedFocus(member, { start: 200, end: 220 });
  await addStoppedFocus(member, { title: 'Outside the window', start: -900, end: -600 });
  await addStoppedFocus(member, { title: 'Future interval', start: 7 * 86_400, end: 7 * 86_400 + 50 });
  await addStoppedFocus(other, { title: 'PRIVATE-OTHER-SESSION', task: foreignTask, start: 800, end: 890 });

  // Start through the real timer, then make elapsed time deterministic for pause.
  const active = (await rpc(member, 'focus_start', { p_minutes: 15, p_task: task, p_expected_user: member.id })).current.id;
  await db.query(`
    update routinee_internal.focus_sessions set started_at = now() - interval '31 seconds',
      resumed_at = now() - interval '31 seconds' where id = $1
  `, [active]);
  await rpc(member, 'focus_pause', { p_session: active });
  const paused = (await db.query('select floor(focused_seconds)::int as seconds from routinee_internal.focus_sessions where id = $1', [active])).rows[0].seconds;
  assert.ok(paused >= 31 && paused < 900);
  assert.deepEqual((await context(member)).activity.focus, {
    from: shift(plannerToday, -6), to: plannerToday, seconds: 95 + paused,
    by_task: [{ title: 'Current task title', seconds: 60 + paused }, { title: 'Deleted task snapshot', seconds: 15 }],
  });

  await rpc(member, 'focus_resume', { p_session: active });
  await db.query(`update routinee_internal.focus_sessions set resumed_at = now() - interval '20 minutes' where id = $1`, [active]);
  const value = await context(member);
  assert.deepEqual(value.activity.focus, {
    from: shift(plannerToday, -6), to: plannerToday, seconds: 995,
    by_task: [{ title: 'Current task title', seconds: 960 }, { title: 'Deleted task snapshot', seconds: 15 }],
  });
  assert.doesNotMatch(JSON.stringify(value), /PRIVATE-|Old task title|Outside the window|Future interval|session_id|task_id|habit_id|started_at|resumed_at/);
  const { rows } = await db.query(`
    select s.state, count(segment.id)::int as segments from routinee_internal.focus_sessions s
    left join routinee_internal.focus_segments segment on segment.session_id = s.id where s.id = $1 group by s.state
  `, [active]);
  assert.deepEqual(rows, [{ state: 'running', segments: 1 }]);
  assert.deepEqual((await context(other)).activity.focus.by_task, [{ title: 'PRIVATE-OTHER-TASK', seconds: 90 }]);
});

test('Coach caps listed habits and focus titles while keeping the whole focus total', async () => {
  for (let n = 1; n <= 9; n++) await saveHabit(capped, id(100 + n), `Habit ${n}`);
  for (let n = 1; n <= 6; n++) {
    const task = await saveTask(capped, `Focus task ${n}`);
    await addStoppedFocus(capped, { task, start: n * 100, end: n * 110 });
  }
  await addStoppedFocus(capped, { start: 700, end: 775 });
  const { activity } = await context(capped);
  assert.equal(activity.limited, true);
  assert.deepEqual(activity.habits.map(habit => habit.title), ['Habit 1', 'Habit 2', 'Habit 3', 'Habit 4', 'Habit 5', 'Habit 6', 'Habit 7', 'Habit 8']);
  assert.deepEqual(activity.focus, {
    from: shift(plannerToday, -6), to: plannerToday, seconds: 285,
    by_task: [
      { title: 'Focus task 6', seconds: 60 }, { title: 'Focus task 5', seconds: 50 },
      { title: 'Focus task 4', seconds: 40 }, { title: 'Focus task 3', seconds: 30 },
      { title: 'Focus task 2', seconds: 20 },
    ],
  });
});

test('only authenticated callers can request their own Coach context', async () => {
  for (const role of ['anon', 'service_role']) {
    await assert.rejects(context({ role, id: member.id }), code('42501'));
  }
  await assert.rejects(context({ role: 'authenticated' }), code('28000'));
  for (const role of ['anon', 'authenticated', 'service_role']) {
    const { rows: [grants] } = await db.query(`
      select has_function_privilege($1, 'routinee_internal.coach_planner_context()', 'EXECUTE') as execute
    `, [role]);
    assert.equal(grants.execute, false);
    await assert.rejects(queryAs(db, { role, id: member.id }, 'select routinee_internal.coach_planner_context()'), code('42501'));
  }
});
