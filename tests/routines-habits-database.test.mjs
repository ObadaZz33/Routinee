import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addAccount, callRpc, connectDatabase, queryAs } from './support/database.mjs';

const owner = { role: 'authenticated', id: 'a3000000-0000-4000-8000-000000000001' };
const other = { role: 'authenticated', id: 'a3000000-0000-4000-8000-000000000002' };
const key = n => `a3100000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let db, today, yesterday, tomorrow;
const rpc = (who, name, args = {}) => callRpc(db, who, name, args);
const guarded = (who, args) => ({ ...args, p_expected_user: who.id });
const tasks = [{ title: 'Read', end_time: '18:00', notes: 'Own notes', reminder: 15 }];
const template = (id, value = tasks) => rpc(owner, 'routine_template_save', guarded(owner, { p_id: id, p_name: 'Evening', p_tasks: JSON.stringify(value) }));
const habit = (id, data = {}) => rpc(owner, 'habit_save', guarded(owner, { p_id: id, p_data: { title: 'Read daily', target: 10, unit: 'pages', weekdays: [], timezone: 'UTC', ...data } }));
const overview = (who = owner, archived = false) => rpc(who, 'habits_overview', { p_archived: archived });
const log = (id, day, value, who = owner) => rpc(who, 'habit_log', guarded(who, { p_id: id, p_day: day, p_value: value }));

before(async () => {
  db = await connectDatabase();
  for (const who of [owner, other]) await addAccount(db, { id: who.id, email: `${who.id}@example.test` });
  ({ today, yesterday, tomorrow } = (await db.query("select (now() at time zone 'UTC')::date::text as today, ((now() at time zone 'UTC')::date-1)::text as yesterday, ((now() at time zone 'UTC')::date+1)::text as tomorrow")).rows[0]);
});
after(async () => db?.close());

test('routine task picker finds owned tasks across dates, keeps overrides, and pages without duplicates', async () => {
  const save = (who, title, changes = {}, id = null) => rpc(who, 'save_item', {
    p_id: id, p_scope: id ? 'one' : 'series',
    p_data: { kind: 'task', title, date: tomorrow, timezone: 'Asia/Damascus', end_time: '11:45', repeat: 'none', ...changes },
  });
  const search = (who, query, cursor = null, expected = who.id, zone = 'UTC') => rpc(who, 'routine_task_choices', {
    p_search: query, p_timezone: zone, p_before_end: cursor?.ends_at ?? null, p_before_id: cursor?.id ?? null,
    p_expected_user: expected ?? null,
  });
  const repeat = await save(owner, 'Picker reading habit', { repeat: 'daily', notes: 'Bring the book', reminder: 0 });
  await save(owner, 'Picker special edition', { repeat: 'daily', notes: 'Read pages 6–12', reminder: 20 }, repeat);
  const deleted = await save(owner, 'Picker deleted');
  await rpc(owner, 'delete_item', { p_id: deleted, p_scope: 'series' });
  await save(owner, 'Picker event', { kind: 'event', start_time: '09:00' });
  await save(other, 'Picker private');
  const distant = new Date(Date.parse(tomorrow) + 130 * 86400000).toISOString().slice(0, 10);
  await save(owner, 'Picker distant 100%_ready', { date: distant, reminder: null });
  const all = await search(owner, 'picker');
  assert.deepEqual(all.tasks.map(task => task.title).sort(),
    ['Picker distant 100%_ready', 'Picker reading habit', 'Picker special edition'].sort());
  const source = all.tasks.find(task => task.title === 'Picker reading habit');
  assert.equal(source.end_time, '08:45');
  assert.equal(source.notes, 'Bring the book');
  assert.equal(source.reminder, 0);
  assert.equal(all.tasks.find(task => task.title === 'Picker special edition').notes, 'Read pages 6–12');
  assert.equal((await search(owner, '%_')).tasks[0].date, distant);
  assert.deepEqual((await search(other, 'Picker')).tasks.map(task => task.title), ['Picker private']);
  await assert.rejects(search(owner, '', null, other.id), e => e.code === '42501');
  await assert.rejects(search({ role: 'anon' }, ''), e => e.code === '42501');

  for (let index = 0; index < 28; index++) await save(owner, `Picker sample ${index}`);
  const first = await search(owner, 'Picker sample');
  assert.equal(first.tasks.length, 25);
  assert.equal(first.has_more, true);
  const second = await search(owner, 'Picker sample', first.tasks.at(-1));
  assert.equal(second.tasks.length, 3);
  assert.equal(second.has_more, false);
  assert.equal(new Set([...first.tasks, ...second.tasks].map(task => task.id)).size, 28);

  await save(owner, 'Time zone reading', {
    date: '2026-03-06', timezone: 'UTC', repeat: 'daily', repeat_until: '2026-03-10',
  });
  const dst = await search(owner, 'Time zone reading', null, owner.id, 'America/New_York');
  assert.deepEqual(dst.tasks.map(task => task.end_time).sort(), ['06:45', '07:45']);
});

test('owned routines create ordinary reviewed tasks atomically and retry without duplicates', async () => {
  const saved = await template(key(1));
  assert.equal(saved.id, key(1));
  assert.equal(saved.archived, false);
  assert.deepEqual(await rpc(other, 'routine_templates'), []);
  const reviewed = [{ ...tasks[0], title: 'Reviewed reading' }, { title: 'Stretch', end_time: '19:00', reminder: null }];
  const args = guarded(owner, { p_request: key(2), p_template: saved.id, p_day: tomorrow, p_timezone: 'Pacific/Kiritimati', p_tasks: JSON.stringify(reviewed) });
  const applied = await rpc(owner, 'routine_template_apply', args);
  assert.equal(applied.count, 2);
  assert.equal(applied.already_applied, false);
  assert.deepEqual(await rpc(owner, 'routine_template_apply', args), { ...applied, already_applied: true });
  const rows = (await queryAs(db, owner, 'select title, timezone, reminder, notes from public.occurrences where id = any($1::uuid[]) order by title', [applied.created_ids])).rows;
  assert.deepEqual(rows, [{ title: 'Reviewed reading', timezone: 'Pacific/Kiritimati', reminder: 15, notes: 'Own notes' }, { title: 'Stretch', timezone: 'Pacific/Kiritimati', reminder: null, notes: '' }]);
  assert.equal((await db.query('select count(*)::int n from public.reminder_jobs where occurrence_id = any($1::uuid[])', [applied.created_ids])).rows[0].n, 1);
  await assert.rejects(rpc(owner, 'routine_template_apply', { ...args, p_tasks: JSON.stringify(tasks) }), e => e.code === '22023');
  await assert.rejects(rpc(other, 'routine_template_apply', guarded(other, args)), e => e.code === '42501');
  const countBefore = (await db.query('select count(*)::int n from public.item_series')).rows[0].n;
  await assert.rejects(rpc(owner, 'routine_template_apply', { ...args, p_request: key(3), p_tasks: JSON.stringify([...tasks, { title: 'Bad', end_time: '25:00' }]) }), e => e.code === '22023');
  assert.equal((await db.query('select count(*)::int n from public.item_series')).rows[0].n, countBefore);
});

test('routine validation, account guards, archive and restore preserve private drafts', async () => {
  for (const invalid of [[], Array.from({ length: 15 }, () => ({ ...tasks[0], notes: 'x'.repeat(5000) })), [{ title: '', end_time: '10:00' }], [{ ...tasks[0], user_id: other.id }], [{ ...tasks[0], reminder: -1 }], [{ ...tasks[0], notes: 'x'.repeat(5001) }]]) {
    await assert.rejects(template(key(4), invalid), e => e.code === '22023');
  }
  await assert.rejects(rpc(owner, 'routine_template_save', { p_id: key(5), p_name: 'Bad guard', p_tasks: JSON.stringify(tasks), p_expected_user: null }), e => e.code === '42501');
  await assert.rejects(rpc(other, 'routine_template_save', guarded(other, { p_id: key(1), p_name: 'Steal', p_tasks: JSON.stringify(tasks) })), e => e.code === '42501');
  await rpc(owner, 'routine_template_archive', guarded(owner, { p_id: key(1), p_archived: true }));
  assert.deepEqual(await rpc(owner, 'routine_templates'), []);
  assert.equal((await rpc(owner, 'routine_templates', { p_archived: true }))[0].id, key(1));
  // A successful ambiguous retry is still recoverable after its source was archived.
  const retry = await rpc(owner, 'routine_template_apply', guarded(owner, { p_request: key(2), p_template: key(1), p_day: tomorrow, p_timezone: 'Pacific/Kiritimati', p_tasks: JSON.stringify([{ ...tasks[0], title: 'Reviewed reading' }, { title: 'Stretch', end_time: '19:00', reminder: null }]) }));
  assert.equal(retry.already_applied, true);
  await rpc(owner, 'routine_template_archive', guarded(owner, { p_id: key(1), p_archived: false }));
  assert.equal((await rpc(owner, 'routine_templates')).length, 1);
});

test('habit absolute values are idempotent, undoable, private and bounded to owned local days', async () => {
  assert.equal(await habit(key(10)), key(10));
  await log(key(10), today, 7); await log(key(10), today, 7);
  let value = (await overview()).habits.find(h => h.id === key(10));
  assert.equal(value.today.value, 7); assert.equal(value.today.complete, false);
  assert.equal(value.history.length, 28); assert.equal(value.today.day, today);
  await log(key(10), today, 10);
  value = (await overview()).habits.find(h => h.id === key(10));
  assert.equal(value.today.complete, true); assert.equal(value.streak, 1);
  await log(key(10), today, 0);
  assert.equal((await overview()).habits.find(h => h.id === key(10)).today.value, 0);
  await assert.rejects(log(key(10), today, 1, other), e => e.code === '42501');
  for (const day of [yesterday, '2099-01-01', '1900-01-01']) await assert.rejects(log(key(10), day, 10), e => e.code === '22023');
  for (const value of [-1, null, 1000000001]) await assert.rejects(log(key(10), today, value), e => e.code === '22023');
  assert.deepEqual((await overview(other)).habits, []);
  await assert.rejects(rpc(owner, 'habit_log', { p_id: key(10), p_day: today, p_value: 10, p_expected_user: other.id }), e => e.code === '42501');
});

test('habit versions preserve prior targets and selected days, and streak waits for today to end', async () => {
  await habit(key(11));
  // Simulate an already-established habit without depending on the wall clock.
  await db.query('update routinee_internal.habit_versions set effective_day = $2::date-4 where habit_id=$1', [key(11), today]);
  await log(key(11), yesterday, 10);
  await habit(key(11), { target: 20 });
  let value = (await overview()).habits.find(h => h.id === key(11));
  assert.equal(value.history.find(d => d.day === yesterday).target, 10);
  assert.equal(value.history.find(d => d.day === yesterday).complete, true);
  assert.equal(value.today.target, 20); assert.equal(value.streak, 1);
  await habit(key(11), { target: 30 });
  assert.equal((await db.query('select count(*)::int n from routinee_internal.habit_versions where habit_id=$1', [key(11)])).rows[0].n, 2);
  await log(key(11), today, 30);
  assert.equal((await overview()).habits.find(h => h.id === key(11)).streak, 2);
  await rpc(owner, 'habit_archive', guarded(owner, { p_id: key(11), p_archived: true }));
  assert.equal((await overview()).habits.some(h => h.id === key(11)), false);
  assert.equal((await overview(owner, true)).habits.find(h => h.id === key(11)).archived, true);
  await rpc(owner, 'habit_archive', guarded(owner, { p_id: key(11), p_archived: false }));
  assert.equal((await overview()).habits.find(h => h.id === key(11)).history.find(d => d.day === yesterday).target, 10);
  const dow = (await db.query('select extract(isodow from $1::date)::int n', [today])).rows[0].n;
  await habit(key(12), { unit: 'checkoff', target: 1, weekdays: [dow] });
  await log(key(12), today, 1);
  assert.equal((await overview()).habits.find(h => h.id === key(12)).streak, 1);
  await assert.rejects(log(key(12), today, 2), e => e.code === '22023');
});

test('habit validation rejects malformed schedules, units, identity collisions and unsafe timezones', async () => {
  for (const data of [{ title: '' }, { unit: 'points' }, { target: 0 }, { target: 1.5, unit: 'checkoff' }, { weekdays: [0] }, { weekdays: [8] }, { weekdays: [1, 1] }, { weekdays: ['1'] }, { timezone: 'Bad/Zone' }, { extra: true }]) await assert.rejects(habit(key(15), data), e => e.code === '22023');
  await assert.rejects(rpc(other, 'habit_save', guarded(other, { p_id: key(10), p_data: { title: 'Stolen', target: 1, unit: 'checkoff', weekdays: [], timezone: 'UTC' } })), e => e.code === '42501');
});

test('editing a habit cannot reinterpret existing absolute progress as a different unit', async () => {
  await habit(key(18));
  await log(key(18), today, 10);
  for (const data of [{unit:'min',target:10},{unit:'checkoff',target:1}]) {
    await assert.rejects(habit(key(18),data), e => e.code === '22023' && e.message === 'Keep the saved habit unit. Create a new habit for a different unit.');
    const value = (await overview()).habits.find(h => h.id === key(18));
    assert.equal(value.unit,'pages'); assert.equal(value.target,10);
    assert.equal(value.today.unit,'pages'); assert.equal(value.today.value,10); assert.equal(value.today.complete,true);
  }
});

test('selected-day streaks skip rest days and saved timezone owns each log date', async () => {
  const dow = (await db.query('select extract(isodow from $1::date)::int n', [today])).rows[0].n;
  await habit(key(16), { target: 1, unit: 'checkoff', weekdays: [dow] });
  await db.query('update routinee_internal.habit_versions set effective_day=$2::date-14 where habit_id=$1', [key(16), today]);
  const prior = (await db.query('select ($1::date-7)::text as day', [today])).rows[0].day;
  await log(key(16), prior, 1);
  assert.equal((await overview()).habits.find(h => h.id === key(16)).streak, 1, 'rest days do not interrupt the prior planned day');
  await log(key(16), today, 1);
  assert.equal((await overview()).habits.find(h => h.id === key(16)).streak, 2);
  await assert.rejects(log(key(16), yesterday, 1), e => e.code === '22023');
  await habit(key(17), { timezone: 'Pacific/Kiritimati' });
  const localDay = (await db.query("select (clock_timestamp() at time zone 'Pacific/Kiritimati')::date::text as day")).rows[0].day;
  await log(key(17), localDay, 10);
  const value = (await overview()).habits.find(h => h.id === key(17));
  assert.equal(value.today.day, localDay); assert.equal(value.today.complete, true);
  await assert.rejects(habit(key(17), { timezone: 'UTC' }), e => e.code === '22023');
});

test('archiving preserves the completed archive day and later restoration preserves historical completion', async () => {
  const id = key(40);
  await habit(id);
  await log(id, today, 10);
  await rpc(owner, 'habit_archive', guarded(owner, { p_id: id, p_archived: true }));
  let value = (await overview(owner, true)).habits.find(h => h.id === id);
  assert.equal(value.today.complete, true, 'archiving must not erase a completed day');
  assert.equal(value.streak, 1);
  await assert.rejects(habit(id, { title: 'Archived edit' }), e => e.code === '22023');
  // Move the original archive transition two days back, then restore today.
  await db.query('update routinee_internal.habit_versions set effective_day=effective_day-2 where habit_id=$1', [id]);
  await db.query('update routinee_internal.habit_logs set day=day-2 where habit_id=$1', [id]);
  await rpc(owner, 'habit_archive', guarded(owner, { p_id: id, p_archived: false }));
  value = (await overview()).habits.find(h => h.id === id);
  const past = (await db.query('select ($1::date-2)::text as day', [today])).rows[0].day;
  assert.equal(value.history.find(day => day.day === past).complete, true);
  assert.equal(value.history.find(day => day.day === yesterday).scheduled, false);
  assert.equal(value.today.scheduled, true);
  assert.equal(value.streak, 1);
});

test('active limits serialize new entries and restores while archives retain history', async () => {
  const limited = { role: 'authenticated', id: key(100) };
  await addAccount(db, { id: limited.id, email: 'limited@example.test' });
  await db.query(`insert into routinee_internal.routine_templates(id,user_id,name,tasks)
    select gen_random_uuid(),$1,'Template','[]'::jsonb from generate_series(1,50)`, [limited.id]);
  await db.query(`insert into routinee_internal.habits(id,user_id,timezone)
    select gen_random_uuid(),$1,'UTC' from generate_series(1,50)`, [limited.id]);
  await assert.rejects(rpc(limited,'routine_template_save',guarded(limited,{p_id:key(101),p_name:'Extra',p_tasks:JSON.stringify(tasks)})), e => e.code === '22023');
  await assert.rejects(rpc(limited,'habit_save',guarded(limited,{p_id:key(102),p_data:{title:'Extra',target:1,unit:'checkoff',weekdays:[],timezone:'UTC'}})), e => e.code === '22023');
  const first = (await db.query('select id from routinee_internal.routine_templates where user_id=$1 limit 1', [limited.id])).rows[0].id;
  await rpc(limited,'routine_template_archive',guarded(limited,{p_id:first,p_archived:true}));
  await rpc(limited,'routine_template_save',guarded(limited,{p_id:key(101),p_name:'New',p_tasks:JSON.stringify(tasks)}));
  await assert.rejects(rpc(limited,'routine_template_archive',guarded(limited,{p_id:first,p_archived:false})), e => e.code === '22023');
});

test('task focus totals clip actual segments to timezone dates and retain deleted-task snapshots', async () => {
  const task = await rpc(owner, 'save_item', { p_id: null, p_scope: 'series', p_data: { kind: 'task', title: 'Focus reading', date: today, timezone: 'UTC', end_time: '18:00', repeat: 'none' } });
  await db.query(`with added as (insert into routinee_internal.focus_sessions (user_id, task_id, task_title, target_seconds, focused_seconds, state, started_at, ended_at)
    values ($1,$2,'Original snapshot',900,120,'stopped',($3::date::timestamp at time zone 'UTC')-interval '1 minute',($3::date::timestamp at time zone 'UTC')+interval '1 minute') returning id,started_at,ended_at)
    insert into routinee_internal.focus_segments(session_id,started_at,ended_at) select id,started_at,ended_at from added`, [owner.id, task, today]);
  let result = await rpc(owner, 'focus_task_totals', { p_from: today, p_to: today, p_timezone: 'UTC' });
  assert.deepEqual(result, [{ task_id: task, task_title: 'Focus reading', focused_seconds: 60 }]);
  await rpc(owner, 'delete_item', { p_id: task, p_scope: 'one' });
  result = await rpc(owner, 'focus_task_totals', { p_from: today, p_to: today, p_timezone: 'UTC' });
  assert.equal(result[0].task_title, 'Original snapshot');
  assert.deepEqual(await rpc(other, 'focus_task_totals', { p_from: today, p_to: today, p_timezone: 'UTC' }), []);
  await assert.rejects(rpc(owner, 'focus_task_totals', { p_from: today, p_to: yesterday, p_timezone: 'UTC' }), e => e.code === '22023');
});

test('focus task totals include current running seconds, exclude pauses and clip DST days', async () => {
  const session = await rpc(other, 'focus_start', guarded(other, { p_minutes: 15 }));
  await db.query("update routinee_internal.focus_sessions set resumed_at=clock_timestamp()-interval '10.1 seconds' where id=$1", [session.current.id]);
  let totals = await rpc(other,'focus_task_totals',{p_from:today,p_to:today,p_timezone:'UTC'});
  assert.equal(totals[0].task_id,null); assert.equal(totals[0].focused_seconds,10);
  await rpc(other,'focus_pause',{p_session:session.current.id});
  totals = await rpc(other,'focus_task_totals',{p_from:today,p_to:today,p_timezone:'UTC'});
  assert.equal(totals[0].focused_seconds,10);
  await db.query(`with added as (insert into routinee_internal.focus_sessions (user_id, task_title, target_seconds, focused_seconds, state, started_at, ended_at)
    values ($1,'DST',900,120,'stopped','2026-03-08T04:59:00Z','2026-03-08T05:01:00Z') returning id,started_at,ended_at)
    insert into routinee_internal.focus_segments(session_id,started_at,ended_at) select id,started_at,ended_at from added`, [other.id]);
  assert.deepEqual(await rpc(other,'focus_task_totals',{p_from:'2026-03-08',p_to:'2026-03-08',p_timezone:'America/New_York'}), [{task_id:null,task_title:'DST',focused_seconds:60}]);
  await assert.rejects(rpc(other,'focus_task_totals',{p_from:today,p_to:today,p_timezone:'Bad/Zone'}), e => e.code === '22023');
});

test('private tables and all new entry points deny anonymous and service callers', async () => {
  for (const [name,args] of [['routine_templates',{}],['routine_template_save',guarded(owner,{p_id:key(30),p_name:'Private',p_tasks:JSON.stringify(tasks)})],['routine_template_archive',guarded(owner,{p_id:key(1),p_archived:true})],['routine_template_apply',guarded(owner,{p_request:key(31),p_template:key(1),p_day:today,p_timezone:'UTC',p_tasks:JSON.stringify(tasks)})],['habits_overview',{}],['habit_save',guarded(owner,{p_id:key(32),p_data:{}})],['habit_log',guarded(owner,{p_id:key(10),p_day:today,p_value:1})],['habit_archive',guarded(owner,{p_id:key(10),p_archived:true})],['focus_task_totals',{p_from:today,p_to:today,p_timezone:'UTC'}]]) {
    for (const who of [{role:'anon'},{role:'service_role'}]) await assert.rejects(rpc(who,name,args), e => e.code === '42501');
  }
  for (const table of ['routine_templates','routine_applications','habits','habit_versions','habit_logs']) await assert.rejects(queryAs(db,owner,`select * from routinee_internal.${table}`), e => e.code === '42501');
});

test('routines with more than twelve tasks save, apply atomically and retry with the original receipt', async () => {
  const bulk = { role: 'authenticated', id: key(900) };
  await addAccount(db, { id: bulk.id, email: 'bulk-routine@example.test' });
  const manyTasks = Array.from({ length: 30 }, (_, index) => ({ title: `Selected task ${index + 1}`, end_time: '18:00', reminder: 0 }));
  const saved = await rpc(bulk, 'routine_template_save', guarded(bulk, { p_id: key(901), p_name: 'Many selected tasks', p_tasks: JSON.stringify(manyTasks) }));
  assert.equal(saved.tasks.length, 30);
  const applyArgs = guarded(bulk, { p_request: key(902), p_template: saved.id, p_day: tomorrow, p_timezone: 'UTC', p_tasks: JSON.stringify(manyTasks) });
  const applied = await rpc(bulk, 'routine_template_apply', applyArgs);
  assert.equal(applied.count, 30);
  assert.equal(applied.created_ids.length, 30);
  assert.deepEqual(await rpc(bulk, 'routine_template_apply', applyArgs), { ...applied, already_applied: true });
  assert.equal((await db.query('select count(*)::int n from public.occurrences where user_id = $1', [bulk.id])).rows[0].n, 30);
});
