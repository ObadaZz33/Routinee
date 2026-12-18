import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addAccount, callRpc, connectDatabase, queryAs } from './support/database.mjs';

const account = n => ({ role: 'authenticated', id: `70000000-0000-4000-8000-${String(n).padStart(12, '0')}` });
const [owner, member, rival, free, expired, unverified, zoned, history] = Array.from({ length: 8 }, (_, i) => account(i + 1));
const anon = { role: 'anon' };
const service = { role: 'service_role' };
const request = n => `71000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const material = n => `72000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const code = wanted => error => error.code === wanted;
let db;
let today;
const rpc = (session, name, args = {}) => callRpc(db, session, name, args);
const focus = session => rpc(session, 'focus_status');
const start = (session, minutes = 15, task = null, expected = session.id) => rpc(session, 'focus_start', { p_minutes: minutes, p_task: task, p_expected_user: expected });
const apply = (session, key, tasks, expected = session.id) => rpc(session, 'coach_apply_plan', { p_request: key, p_tasks: JSON.stringify(tasks), p_expected_user: expected });
const task = (title, date = today, end_time = '18:30') => ({ title, date, end_time });
const count = async table => (await db.query(`select count(*)::int as n from ${table}`)).rows[0].n;

before(async () => {
  // Historical migration-9 contracts include the now-retired PDF dashboard and
  // recording grants. study-retirement covers the complete current schema.
  db = await connectDatabase({ throughMigration: '20261121000009_focus_plans_stats.sql' });
  today = (await db.query("select (clock_timestamp() at time zone 'UTC')::date::text as day")).rows[0].day;
  for (const [i, session] of [owner, member, rival, free, expired, unverified, zoned, history].entries()) {
    await addAccount(db, { id: session.id, email: `features-${i}@example.test`, metadata: { display_name: `Fallback ${i}` } });
    await rpc(session, 'save_settings', { p_data: { display_name: `Member ${i}`, timezone: 'UTC', sound: false } });
  }
  await db.query('update auth.users set email_confirmed_at = null where id = $1', [unverified.id]);
  await db.query('insert into routinee_internal.study_owners (user_id) values ($1)', [owner.id]);
  for (const [session, days] of [[owner, 2], [member, 3], [rival, 10], [expired, -1], [unverified, 2]]) {
    await db.query("insert into routinee_internal.pro_memberships (user_id, pro_until) values ($1, clock_timestamp() + $2 * interval '1 day')", [session.id, days]);
  }
});

after(async () => { await db?.close(); });

test('private feature RPCs reject anonymous, absent identity and nonowner dashboard callers', async () => {
  for (const [name, args] of [
    ['focus_status', {}], ['focus_start', { p_minutes: 15 }],
    ...['focus_pause', 'focus_resume', 'focus_stop'].map(name => [name, { p_session: request(999) }]),
    ['coach_apply_plan', { p_request: request(1), p_tasks: JSON.stringify([task('Private')]), p_expected_user: member.id }],
    ['owner_dashboard', {}],
  ]) {
    await assert.rejects(rpc(anon, name, args), code('42501'));
    await assert.rejects(rpc(service, name, args), code('42501'));
    await assert.rejects(rpc({ role: 'authenticated' }, name, args), code('28000'));
  }
  for (const session of [member, rival, free, expired, unverified]) await assert.rejects(rpc(session, 'owner_dashboard'), code('42501'));
});

test('focus validates account, duration and task ownership, and repeated starts reuse one active session', async () => {
  const saved = await rpc(member, 'save_item', { p_id: null, p_scope: 'series', p_data: { kind: 'task', title: 'Private focus task', date: today, timezone: 'UTC', end_time: '18:30', repeat: 'none' } });
  const event = await rpc(member, 'save_item', { p_id: null, p_scope: 'series', p_data: { kind: 'event', title: 'Meeting', date: today, timezone: 'UTC', start_time: '18:00', end_time: '18:30', repeat: 'none' } });
  for (const minutes of [null, 0, 1, 20, 51]) await assert.rejects(start(member, minutes), code('22023'));
  await assert.rejects(start(member, 15, null, rival.id), code('42501'));
  await assert.rejects(start(rival, 15, saved), code('42501'));
  await assert.rejects(start(member, 15, event), code('42501'));
  const first = await start(member, 15, saved);
  assert.equal(first.current.target_seconds, 900);
  assert.equal(first.current.task_id, saved);
  assert.equal(first.current.task_title, 'Private focus task');
  assert.equal(first.current.state, 'running');
  assert.ok(first.current.remaining_seconds <= 900 && first.current.remaining_seconds >= 899);
  assert.ok(Math.abs(Date.parse(first.current.deadline) - Date.parse(first.server_now) - 900000) < 1000);
  const repeated = await start(member, 50);
  assert.equal(repeated.current.id, first.current.id);
  assert.equal(repeated.current.target_seconds, 900);
  const other = await start(rival, 25);
  assert.notEqual(other.current.id, first.current.id);
  assert.equal(other.current.target_seconds, 1500);
  assert.equal(other.current.task_title, null);
  for (const name of ['focus_pause', 'focus_resume', 'focus_stop']) {
    await assert.rejects(rpc(rival, name, { p_session: first.current.id }), code('42501'));
    await assert.rejects(rpc(member, name, { p_session: request(999) }), code('42501'));
  }
  assert.equal((await focus(member)).current.id, first.current.id);
  await rpc(rival, 'focus_stop', { p_session: other.current.id });
});

test('pause and resume account only actual server elapsed focus and idempotent operations cannot double count', async () => {
  const initial = (await focus(member)).current;
  await db.query("update routinee_internal.focus_sessions set resumed_at = clock_timestamp() - interval '12.25 seconds' where id = $1", [initial.id]);
  const paused = await rpc(member, 'focus_pause', { p_session: initial.id });
  assert.equal(paused.current.state, 'paused');
  assert.equal(paused.current.elapsed_seconds, 12);
  assert.equal(paused.current.remaining_seconds, 888);
  assert.equal(paused.current.deadline, null);
  const again = await rpc(member, 'focus_pause', { p_session: initial.id });
  assert.equal(again.current.elapsed_seconds, 12);
  assert.equal(again.today_seconds, paused.today_seconds);
  await db.query("update routinee_internal.focus_sessions set started_at = started_at - interval '1 day' where id = $1", [initial.id]);
  assert.equal((await focus(member)).current.elapsed_seconds, 12, 'paused wall time is excluded');
  const resumed = await rpc(member, 'focus_resume', { p_session: initial.id });
  assert.equal(resumed.current.state, 'running');
  const repeatResume = await rpc(member, 'focus_resume', { p_session: initial.id });
  assert.equal(repeatResume.current.deadline, resumed.current.deadline);
  await db.query("update routinee_internal.focus_sessions set resumed_at = clock_timestamp() - interval '8 seconds' where id = $1", [initial.id]);
  const stopped = await rpc(member, 'focus_stop', { p_session: initial.id });
  assert.equal(stopped.current, null);
  assert.equal(stopped.recent[0].state, 'stopped');
  assert.equal(stopped.recent[0].focused_seconds, 20);
  assert.equal(stopped.completed_today, 0);
  assert.equal(stopped.break_until, null);
  const settled = await rpc(member, 'focus_stop', { p_session: initial.id });
  assert.equal(settled.today_seconds, stopped.today_seconds);
  assert.deepEqual(settled.recent, stopped.recent);
  assert.equal((await rpc(member, 'focus_resume', { p_session: initial.id })).current, null);
  assert.equal((await rpc(member, 'focus_pause', { p_session: initial.id })).current, null);
});

test('status completes an expired timer at its actual deadline, caps focus, and enables only the remaining break', async () => {
  const session = (await start(free, 15)).current;
  const { rows: [{ deadline }] } = await db.query("update routinee_internal.focus_sessions set resumed_at = clock_timestamp() - interval '910 seconds' where id = $1 returning (resumed_at + interval '900 seconds')::text as deadline", [session.id]);
  const value = await focus(free);
  assert.equal(value.current, null);
  assert.equal(value.recent[0].focused_seconds, 900);
  assert.equal(value.recent[0].state, 'completed');
  assert.equal(Date.parse(value.recent[0].ended_at), Date.parse(deadline));
  assert.equal(value.completed_today, 1);
  assert.equal(Date.parse(value.break_until), Date.parse(deadline) + 300000);
  assert.ok(Date.parse(value.break_until) - Date.parse(value.server_now) <= 290000);
  const repeated = await rpc(free, 'focus_stop', { p_session: session.id });
  assert.equal(repeated.completed_today, 1);
  assert.equal(repeated.today_seconds, value.today_seconds);
  assert.equal(await count('routinee_internal.focus_segments') > 0, true);
  const next = await start(free, 50);
  assert.equal(next.current.target_seconds, 3000);
  await rpc(free, 'focus_stop', { p_session: next.current.id });
});

test('stopping a paused timer excludes all paused time and stale controls cannot stop a newer session', async () => {
  const initial = (await start(expired, 25)).current;
  await db.query("update routinee_internal.focus_sessions set resumed_at = clock_timestamp() - interval '7 seconds' where id = $1", [initial.id]);
  const paused = await rpc(expired, 'focus_pause', { p_session: initial.id });
  assert.equal(paused.current.elapsed_seconds, 7);
  assert.equal((await start(expired, 50)).current.id, initial.id);
  await db.query("update routinee_internal.focus_sessions set started_at = clock_timestamp() - interval '1 day' where id = $1", [initial.id]);
  const stopped = await rpc(expired, 'focus_stop', { p_session: initial.id });
  assert.equal(stopped.recent[0].focused_seconds, 7);
  assert.equal(stopped.recent[0].state, 'stopped');
  const next = (await start(expired, 15)).current;
  for (const name of ['focus_pause', 'focus_resume', 'focus_stop']) {
    const value = await rpc(expired, name, { p_session: initial.id });
    assert.equal(value.current.id, next.id);
    assert.equal(value.current.state, 'running');
  }
  await db.query("update routinee_internal.focus_sessions set resumed_at = clock_timestamp() - interval '1501 seconds' where id = $1", [next.id]);
  const late = await focus(expired);
  assert.equal(late.current, null);
  assert.equal(late.break_until, null, 'opening a long-expired timer does not start a new break');
  assert.ok(late.recent.some(entry => entry.id === next.id && entry.state === 'completed' && entry.focused_seconds === 900));
});

test('focus day and Monday week totals split real intervals at the saved timezone cutoffs and bound history', async () => {
  await rpc(zoned, 'save_settings', { p_data: { display_name: 'Across midnight', timezone: 'Pacific/Kiritimati', sound: false } });
  await db.query(`with boundaries as (
    select date_trunc('day', clock_timestamp() at time zone 'Pacific/Kiritimati') at time zone 'Pacific/Kiritimati' as day_start,
      date_trunc('week', clock_timestamp() at time zone 'Pacific/Kiritimati') at time zone 'Pacific/Kiritimati' as week_start
  ), inserted as (
    insert into routinee_internal.focus_sessions (user_id, target_seconds, focused_seconds, state, started_at, ended_at)
    select $1::uuid, 900, 120, 'stopped', day_start - interval '1 minute', day_start + interval '1 minute' from boundaries
    union all select $1::uuid, 900, 240, 'stopped', week_start - interval '3 minutes', week_start + interval '1 minute' from boundaries
    returning id, started_at, ended_at
  ) insert into routinee_internal.focus_segments (session_id, started_at, ended_at) select id, started_at, ended_at from inserted`, [zoned.id]);
  const value = await focus(zoned);
  const monday = (await db.query("select extract(isodow from clock_timestamp() at time zone 'Pacific/Kiritimati')::int = 1 as yes")).rows[0].yes;
  assert.equal(value.today_seconds, monday ? 120 : 60);
  assert.equal(value.week_seconds, monday ? 120 : 180);
  assert.equal(value.completed_today, 0);
  assert.equal((await focus(rival)).today_seconds, 0);
  await db.query(`with inserted as (
    insert into routinee_internal.focus_sessions (user_id, target_seconds, focused_seconds, state, started_at, ended_at)
    select $1, 900, n, 'stopped', clock_timestamp() - interval '2 days' - n * interval '1 minute', clock_timestamp() - interval '2 days' from generate_series(1, 12) n
    returning id, started_at, ended_at
  ) insert into routinee_internal.focus_segments (session_id, started_at, ended_at) select id, started_at, started_at + interval '1 second' from inserted`, [history.id]);
  assert.equal((await focus(history)).recent.length, 10);
});

test('plan application creates only normal own nonrepeating tasks, and identical retries return the original IDs', async () => {
  await rpc(member, 'save_settings', { p_data: { display_name: 'Member 1', timezone: 'Pacific/Kiritimati', sound: false } });
  const tasks = [task('  Read chapter  '), task('Practice Arabic', today, '09:15')];
  const value = await apply(member, request(1), tasks);
  assert.equal(value.count, 2);
  assert.equal(value.already_applied, false);
  assert.equal(new Set(value.created_ids).size, 2);
  const saved = (await queryAs(db, member, `select o.id, o.title, o.timezone, o.kind, o.notes, o.location, o.goal_id, o.reminder,
    s.repeat, o.user_id, o.end_time::text as end_time from public.occurrences o join public.item_series s on s.id = o.series_id where o.id = any($1::uuid[]) order by o.title`, [value.created_ids])).rows;
  assert.deepEqual(saved.map(row => [row.title, row.timezone, row.kind, row.notes, row.location, row.goal_id, row.reminder, row.repeat, row.user_id, row.end_time]), [
    ['Practice Arabic', 'Pacific/Kiritimati', 'task', '', '', null, null, 'none', member.id, '09:15:00'],
    ['Read chapter', 'Pacific/Kiritimati', 'task', '', '', null, null, 'none', member.id, '18:30:00'],
  ]);
  const beforeCount = await count('public.item_series');
  const retries = await Promise.all([apply(member, request(1), tasks), apply(member, request(1), tasks)]);
  for (const retry of retries) assert.deepEqual(retry, { ...value, already_applied: true });
  assert.equal(await count('public.item_series'), beforeCount);
  assert.deepEqual((await queryAs(db, rival, 'select id from public.occurrences where id = any($1::uuid[])', [value.created_ids])).rows, []);
  assert.equal((await rpc(member, 'coach_status')).remaining, 10, 'applying an approved plan consumes no inference quota');
  await assert.rejects(apply(member, request(1), [task('Changed title')]), code('22023'));
  await assert.rejects(apply(rival, request(1), tasks), code('42501'));
  await assert.rejects(apply(member, request(2), [task('Wrong account')], rival.id), code('42501'));
  await assert.rejects(apply(member, request(2), [task('No identity guard')], null), code('42501'));
  assert.equal(await count('public.item_series'), beforeCount);
});

test('plan validation rejects malformed, excessive or privileged tasks without creating any batch records', async () => {
  const future = (await db.query("select (((clock_timestamp() at time zone 'Pacific/Kiritimati')::date + interval '1 year')::date + 1)::text as day")).rows[0].day;
  const invalid = [null, {}, [], Array.from({ length: 7 }, () => task('Too many')),
    [task('')], [task(' '.repeat(4))], [task('x'.repeat(141))], [task('Line\nbreak')],
    [task('Invalid date', '2026-02-30')], [task('Not padded', '2026-2-1')], [task('Too far', future)],
    [task('Early', '1899-12-31')], [task('Invalid time', today, '24:00')], [task('Seconds', today, '18:00:00')],
    [task('Not padded', today, '8:00')], [{ ...task('Escalation'), user_id: rival.id }],
    [{ ...task('Recurring'), repeat: 'daily' }], [{ ...task('Bad type'), title: 42 }],
    [task('Good first'), task('Invalid last', today, 'noon')],
  ];
  const beforeItems = await count('public.item_series');
  const beforeBatches = await count('routinee_internal.coach_plan_applications');
  for (const [i, tasks] of invalid.entries()) await assert.rejects(apply(member, request(100 + i), tasks), code('22023'));
  await assert.rejects(apply(member, null, [task('Missing key')]), code('22023'));
  assert.equal(await count('public.item_series'), beforeItems);
  assert.equal(await count('routinee_internal.coach_plan_applications'), beforeBatches);
});

test('a downstream task failure rolls the whole plan back and a later retry can apply once', async () => {
  const beforeItems = await count('public.item_series');
  const beforeBatches = await count('routinee_internal.coach_plan_applications');
  await db.exec(`create function public.test_reject_plan_task() returns trigger language plpgsql as $$ begin
    if new.title = '__reject_batch__' then raise exception 'Fixture rejects second task' using errcode = '22023'; end if;
    return new; end $$;
    create trigger test_reject_plan before insert on public.item_series for each row execute function public.test_reject_plan_task();`);
  const tasks = [task('Atomic first task'), task('__reject_batch__')];
  try { await assert.rejects(apply(free, request(500), tasks), code('22023')); }
  finally { await db.exec('drop trigger test_reject_plan on public.item_series; drop function public.test_reject_plan_task()'); }
  assert.equal(await count('public.item_series'), beforeItems);
  assert.equal(await count('routinee_internal.coach_plan_applications'), beforeBatches);
  const value = await apply(free, request(500), tasks);
  assert.equal(value.count, 2);
  assert.equal(value.already_applied, false);
  assert.deepEqual(await apply(free, request(500), tasks), { ...value, already_applied: true });
  assert.equal((await rpc(free, 'coach_status')).remaining, 1);
});

test('successful PDF recording is service-only, checks current entitlement and excludes owner visits', async () => {
  for (const [n, title] of [[1, 'Calculus'], [2, 'Biology'], [3, 'Unpublished']]) {
    await rpc(owner, 'study_publish', { p_id: material(n), p_title: title, p_subject: n === 1 ? 'Math' : 'Science', p_description: '', p_filename: `${n}.pdf`, p_bytes: 100 });
  }
  await rpc(owner, 'study_set_published', { p_id: material(3), p_published: false });
  for (const session of [anon, owner, member, free]) await assert.rejects(rpc(session, 'study_record_access', { p_user: member.id, p_material: material(1) }), code('42501'));
  for (const [user, id] of [[null, material(1)], [request(999), material(1)], [free.id, material(1)], [expired.id, material(1)], [member.id, material(3)], [member.id, material(99)], [member.id, null]]) {
    await assert.rejects(rpc(service, 'study_record_access', { p_user: user, p_material: id }), code('42501'));
  }
  assert.equal((await rpc(owner, 'owner_dashboard')).pdf_opens, 0);
  for (const user of [member.id, member.id, rival.id]) await rpc(service, 'study_record_access', { p_user: user, p_material: material(1) });
  await rpc({ ...service, id: free.id }, 'study_record_access', { p_user: member.id, p_material: material(2) });
  await rpc(service, 'study_record_access', { p_user: owner.id, p_material: material(1) });
  await rpc(service, 'study_record_access', { p_user: owner.id, p_material: material(3) });
  assert.equal(await count('routinee_internal.study_access_daily'), 2);
  assert.equal((await rpc(owner, 'owner_dashboard')).pdf_opens, 4);
});

test('owner dashboard counts verified nonowner members, code lifecycle and published aggregate PDF use without private data', async () => {
  const codes = await rpc(owner, 'pro_generate_codes', { p_count: 4, p_label: 'Private redemption label' });
  await rpc(owner, 'pro_revoke_code', { p_id: codes[0].id });
  await rpc(member, 'pro_redeem', { p_code: codes[1].code });
  const value = await rpc(owner, 'owner_dashboard');
  assert.deepEqual(Object.keys(value).sort(), ['active_pro', 'codes', 'expiring', 'expiring_7_days', 'pdf_opens', 'popular_materials', 'tracking_since', 'verified_members']);
  assert.equal(value.verified_members, 6);
  assert.equal(value.active_pro, 2);
  assert.equal(value.expiring_7_days, 0, 'redeeming extends the former three-day expiry beyond a week');
  assert.deepEqual(value.expiring, []);
  assert.deepEqual(value.codes, { created: 4, used: 1, unused: 2, revoked: 1 });
  assert.equal(value.pdf_opens, 4);
  assert.deepEqual(value.popular_materials, [
    { id: material(1), title: 'Calculus', subject: 'Math', opens: 3 },
    { id: material(2), title: 'Biology', subject: 'Science', opens: 1 },
  ]);
  assert.ok(Date.parse(value.tracking_since) <= Date.now());
  assert.doesNotMatch(JSON.stringify(value), /features-|@|Private focus|Read chapter|Atomic first|Private redemption|user_id|created_ids|notes|timezone/);
  await rpc(owner, 'study_set_published', { p_id: material(1), p_published: false });
  const hidden = await rpc(owner, 'owner_dashboard');
  assert.equal(hidden.pdf_opens, 1);
  assert.deepEqual(hidden.popular_materials, [{ id: material(2), title: 'Biology', subject: 'Science', opens: 1 }]);
});

test('owner expiry and material lists stay bounded while totals cover all eligible records', async () => {
  for (let i = 30; i < 60; i++) {
    const session = account(i);
    await addAccount(db, { id: session.id, email: `expiry-${i}@example.test`, metadata: { display_name: `Expiry ${i}` } });
    await db.query("insert into routinee_internal.pro_memberships (user_id, pro_until) values ($1, clock_timestamp() + interval '1 day')", [session.id]);
  }
  for (let i = 10; i < 21; i++) {
    await rpc(owner, 'study_publish', { p_id: material(i), p_title: `Extra ${i}`, p_subject: '', p_description: '', p_filename: `${i}.pdf`, p_bytes: 100 });
    await rpc(service, 'study_record_access', { p_user: member.id, p_material: material(i) });
  }
  const value = await rpc(owner, 'owner_dashboard');
  assert.equal(value.verified_members, 36);
  assert.equal(value.active_pro, 32);
  assert.equal(value.expiring_7_days, 30);
  assert.equal(value.expiring.length, 25);
  assert.ok(value.expiring.every(entry => /^Expiry \d+$/.test(entry.display_name) && Date.parse(entry.pro_until)));
  assert.deepEqual(Object.keys(value.expiring[0]).sort(), ['display_name', 'pro_until']);
  assert.equal(value.popular_materials.length, 10);
  assert.equal(value.pdf_opens, 12);
});

test('new persistence is RLS protected, application roles have no direct access, and analytics retain no viewer identity', async () => {
  const tables = ['focus_sessions', 'focus_segments', 'coach_plan_applications', 'study_access_daily', 'study_access_tracking'];
  const flags = (await db.query("select relname, relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'routinee_internal' and c.relname = any($1::text[])", [tables])).rows;
  assert.equal(flags.length, 5);
  assert.ok(flags.every(row => row.relrowsecurity));
  for (const session of [anon, member, owner, service]) for (const table of tables) {
    await assert.rejects(queryAs(db, session, `select * from routinee_internal.${table}`), code('42501'));
    await assert.rejects(queryAs(db, session, `delete from routinee_internal.${table}`), code('42501'));
  }
  const columns = async table => (await db.query('select column_name from information_schema.columns where table_schema = $1 and table_name = $2 order by column_name', ['routinee_internal', table])).rows.map(row => row.column_name);
  assert.deepEqual(await columns('study_access_daily'), ['day', 'material_id', 'opens']);
  assert.deepEqual(await columns('coach_plan_applications'), ['applied_at', 'created_ids', 'payload_hash', 'request_id', 'user_id']);
  const metadata = (await db.query('select payload_hash from routinee_internal.coach_plan_applications')).rows;
  assert.ok(metadata.every(row => /^[0-9a-f]{64}$/.test(row.payload_hash)));
});
