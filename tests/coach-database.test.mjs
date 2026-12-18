import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addAccount, callRpc, connectDatabase, queryAs } from './support/database.mjs';

const account = number => ({ role: 'authenticated', id: `60000000-0000-4000-8000-${String(number).padStart(12, '0')}` });
const [owner, pro, rival, free, expired, quota, peer, third, recurring] = Array.from({ length: 9 }, (_, i) => account(i + 1));
const bounded = account(10);
const anon = { role: 'anon' };
const service = { role: 'service_role' };
let db;
const rpc = (session, name, args = {}) => callRpc(db, session, name, args);
const status = session => rpc(session, 'coach_status');
const context = session => rpc(session, 'coach_context');
const reserve = (session, units = 1) => rpc(service, 'coach_reserve', { p_user: session?.id ?? null, p_units: units });
const shift = (day, count) => new Date(Date.parse(`${day}T12:00:00Z`) + count * 86400000).toISOString().slice(0, 10);
const code = wanted => error => error.code === wanted;
async function resetQuota() {
  await db.exec('truncate routinee_internal.coach_member_usage, routinee_internal.coach_account_usage');
}
async function allowNext(session) {
  await db.query("update routinee_internal.coach_member_usage set last_attempt_at = clock_timestamp() - interval '6 seconds' where user_id = $1", [session.id]);
}
async function saveItem(session, title, day, overrides = {}) {
  return rpc(session, 'save_item', { p_id: null, p_scope: 'series', p_data: {
    kind: 'task', title, date: day, timezone: 'UTC', start_time: null, end_time: '18:00',
    notes: 'SECRET-NOTES', location: 'SECRET-LOCATION', category: 'Study', reminder: null,
    repeat: 'none', weekdays: [], repeat_until: null, goal_id: null, goal_amount: null, ...overrides,
  } });
}

before(async () => {
  db = await connectDatabase();
  for (const session of [owner, pro, rival, free, expired, quota, peer, third, recurring, bounded]) {
    await addAccount(db, { id: session.id, email: `coach-${session.id}@example.test` });
    await rpc(session, 'save_settings', { p_data: { display_name: 'Private member', timezone: 'UTC', sound: false } });
  }
  await db.query('insert into routinee_internal.study_owners (user_id) values ($1)', [owner.id]);
  for (const session of [pro, rival, quota, peer, third, recurring, bounded]) {
    await db.query("insert into routinee_internal.pro_memberships (user_id, pro_until) values ($1, clock_timestamp() + interval '1 day')", [session.id]);
  }
  await db.query("insert into routinee_internal.pro_memberships (user_id, pro_until) values ($1, clock_timestamp() - interval '1 second')", [expired.id]);
});
after(async () => { await db?.close(); });

test('coach RPCs require authentication and expose current entitlement without private membership details', async () => {
  for (const [name, args] of [['coach_status', {}], ['coach_context', {}]]) {
    await assert.rejects(rpc(anon, name, args), code('42501'));
    await assert.rejects(rpc({ role: 'authenticated' }, name, args), code('28000'));
  }
  for (const [session, isPro] of [[owner, true], [pro, true], [free, false], [expired, false]]) {
    const value = await status(session);
    assert.deepEqual(Object.keys(value).sort(), ['available', 'is_pro', 'limit', 'remaining', 'resets_at']);
    assert.equal(value.is_pro, isPro);
    assert.equal(value.available, true);
    assert.equal(value.remaining, isPro ? 10 : 1);
    assert.equal(value.limit, isPro ? 10 : 1);
    const reset = new Date(value.resets_at);
    assert.equal(reset.getUTCHours(), 0);
    assert.equal(reset.getUTCMinutes(), 0);
    assert.ok(reset.getTime() > Date.now() && reset.getTime() <= Date.now() + 86400000);
  }
});

test('anonymous and authenticated clients cannot directly reserve or exhaust the shared allowance', async () => {
  // The former public signature must be removed, rather than left as a bypass.
  await assert.rejects(queryAs(db, pro, 'select public.coach_reserve(p_units => 8000)'), error => ['42501', '42883'].includes(error.code));
  for (const session of [anon, free, pro, owner, { role: 'authenticated' }]) {
    for (const target of [pro.id, rival.id]) {
      await assert.rejects(rpc(session, 'coach_reserve', { p_user: target, p_units: 8000 }), code('42501'));
    }
  }
  assert.equal((await status(pro)).remaining, 10);
  assert.equal((await status(pro)).available, true);
  assert.equal((await db.query('select count(*)::int as n from routinee_internal.coach_account_usage')).rows[0].n, 0);
});

test('service-only reservations require an explicit known currently entitled member without trusting JWT identity', async () => {
  for (const target of [null, account(999)]) {
    await assert.rejects(reserve(target), code('42501'));
  }
  assert.equal((await db.query('select count(*)::int as n from routinee_internal.coach_account_usage')).rows[0].n, 0);
  // A service token needs no auth.uid; p_user is supplied by the verified server.
  assert.equal((await reserve(pro, 1)).ok, true);
  assert.equal((await status(pro)).remaining, 9);
  // Even a sub claim on a service token must not replace the explicit target.
  assert.equal((await rpc({ ...service, id: owner.id }, 'coach_reserve', { p_user: free.id, p_units: 1 })).ok, true);
  assert.equal((await status(free)).remaining, 0);
  assert.equal((await status(owner)).remaining, 10);
});

test('free and expired members can use their own context and one daily question', async () => {
  await resetQuota();
  for (const session of [free, expired]) {
    assert.deepEqual((await context(session)).items, []);
    assert.equal((await reserve(session)).ok, true);
    assert.equal((await status(session)).remaining, 0);
    assert.equal((await reserve(session)).code, 'daily_limit');
  }
  assert.deepEqual((await context(owner)).items, []);
  assert.equal((await reserve(owner)).remaining, 9);
});

test('context returns only caller titles, times, completion, categories and goals in the saved timezone window', async () => {
  await rpc(pro, 'save_settings', { p_data: { display_name: 'SECRET-DISPLAY', timezone: 'Pacific/Kiritimati', sound: false } });
  const { rows: [{ today }] } = await db.query("select (clock_timestamp() at time zone 'Pacific/Kiritimati')::date::text as today");
  const from = shift(today, -14);
  const to = shift(today, 30);
  const goal = await rpc(pro, 'save_goal', { p_id: null, p_data: { title: 'Read chapters', target: 10, current: 2, unit: 'chapters', target_date: to } });
  await saveItem(pro, 'First included task', shift(from, -1), { end_time: '23:00', goal_id: goal, goal_amount: 1 });
  await saveItem(pro, 'Outside past', shift(from, -2));
  await saveItem(pro, 'Last included event', to, { kind: 'event', start_time: '01:00', end_time: '02:00', category: 'Rest' });
  await saveItem(pro, 'Outside future', to, { end_time: '23:00' });
  await saveItem(rival, 'SECRET-RIVAL-TASK', today);
  await rpc(rival, 'save_goal', { p_id: null, p_data: { title: 'SECRET-RIVAL-GOAL', target: 5, current: 0, unit: 'hours', target_date: null } });
  await rpc(pro, 'board_create', { p_name: 'SECRET-BOARD', p_timezone: 'UTC' });
  const ownWorkspace = await rpc(pro, 'workspace', { p_from: shift(from, -2), p_to: shift(to, 2) });
  await rpc(pro, 'complete_task', { p_id: ownWorkspace.items.find(item => item.title === 'First included task').id, p_complete: true });
  const before = await rpc(pro, 'workspace', { p_from: shift(from, -2), p_to: shift(to, 2) });
  const value = await context(pro);
  assert.deepEqual(Object.keys(value).sort(), ['activity', 'from', 'goals', 'items', 'limited', 'summary', 'timezone', 'to', 'today']);
  assert.equal(value.today, today);
  assert.equal(value.timezone, 'Pacific/Kiritimati');
  assert.equal(value.from, from);
  assert.equal(value.to, to);
  assert.equal(value.limited, false);
  assert.deepEqual(value.items.map(item => [item.title, item.date, item.completed]), [
    ['Last included event', to, false], ['First included task', from, true],
  ]);
  assert.deepEqual(Object.keys(value.items[0]).sort(), ['category', 'completed', 'date', 'end_time', 'ends_at', 'kind', 'start_time', 'starts_at', 'timezone', 'title']);
  assert.deepEqual(value.goals, [{ title: 'Read chapters', target: 10, current: 3, unit: 'chapters', target_date: to }]);
  assert.deepEqual(value.summary, { tasks: 1, completed: 1, pending: 0, events: 1 });
  assert.doesNotMatch(JSON.stringify(value), /SECRET-|user_id|series_id|goal_id|notes|location|email|boards|storage_path|\.pdf/);
  assert.equal(JSON.stringify(value).includes(pro.id), false);
  assert.equal(JSON.stringify(value).includes(rival.id), false);
  assert.deepEqual(await rpc(pro, 'workspace', { p_from: shift(from, -2), p_to: shift(to, 2) }), before);
  const other = await context(rival);
  assert.deepEqual(other.items.map(item => item.title), ['SECRET-RIVAL-TASK']);
  assert.deepEqual(other.goals.map(item => item.title), ['SECRET-RIVAL-GOAL']);
});

test('context expands saved recurring tasks through the future window without consuming inference quota', async () => {
  const initial = await context(recurring);
  await saveItem(recurring, 'Daily practice', initial.from, { repeat: 'daily', repeat_until: initial.to });
  const value = await context(recurring);
  assert.equal(value.items.length, 45);
  assert.equal(value.items[0].date, initial.today);
  assert.equal(value.items[30].date, initial.to);
  assert.equal(value.items[31].date, shift(initial.today, -1));
  assert.equal(value.items.at(-1).date, initial.from);
  assert.deepEqual(value.summary, { tasks: 45, completed: 0, pending: 45, events: 0 });
  assert.equal((await status(recurring)).remaining, 10);
});

test('bounded context prioritizes upcoming tasks and recent past while summaries cover all omitted records', async () => {
  const initial = await context(bounded);
  await db.query("insert into public.item_series (user_id, kind, title, anchor_date, timezone, end_time, repeat) select $1, 'task', 'Past ' || n, $2::date, 'UTC', '18:00', 'none' from generate_series(1, 130) n", [bounded.id, shift(initial.today, -1)]);
  await saveItem(bounded, 'Imminent future task', initial.today, { end_time: '23:00' });
  await saveItem(bounded, 'Next task', shift(initial.today, 1));
  await saveItem(bounded, 'Older past task', shift(initial.today, -2));
  await rpc(bounded, 'workspace', { p_from: initial.from, p_to: initial.to });
  await db.query("update public.occurrences set completed_at = clock_timestamp() where user_id = $1 and title in ('Past 1', 'Past 2', 'Past 3', 'Past 4', 'Past 5')", [bounded.id]);
  await db.query("insert into public.goals (user_id, title, target, unit, manual_value) select $1, 'Goal ' || n, 10, 'chapters', n from generate_series(1, 31) n", [bounded.id]);
  const value = await context(bounded);
  assert.equal(value.items.length, 120);
  assert.deepEqual(value.items.slice(0, 2).map(item => item.title), ['Imminent future task', 'Next task']);
  assert.ok(value.items.slice(2).every(item => item.date === shift(initial.today, -1)));
  assert.equal(value.goals.length, 30);
  assert.equal(value.limited, true);
  assert.deepEqual(value.summary, { tasks: 133, completed: 5, pending: 128, events: 0 });
});

test('quota metadata is RLS protected and has no chat-content columns or direct application privileges', async () => {
  assert.equal((await status(pro)).limit, 10);
  const { rows: tables } = await db.query("select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'routinee_internal' and c.relname in ('coach_member_usage', 'coach_account_usage')");
  assert.equal(tables.length, 2);
  assert.ok(tables.every(table => table.relrowsecurity));
  for (const session of [anon, free, pro, owner, service]) {
    for (const table of ['coach_member_usage', 'coach_account_usage']) {
      await assert.rejects(queryAs(db, session, `select * from routinee_internal.${table}`), code('42501'));
      await assert.rejects(queryAs(db, session, `delete from routinee_internal.${table}`), code('42501'));
    }
  }
  const { rows: contentColumns } = await db.query("select column_name from information_schema.columns where table_schema = 'routinee_internal' and table_name in ('coach_member_usage', 'coach_account_usage') and data_type in ('text', 'json', 'jsonb', 'character varying', 'bytea')");
  assert.deepEqual(contentColumns, []);
});

test('invalid neuron reservations reject before any counter can be consumed', async () => {
  assert.equal((await status(quota)).limit, 10);
  await resetQuota();
  for (const units of [null, 0, -1, 8001]) await assert.rejects(reserve(quota, units), code('22023'));
  assert.equal((await status(quota)).remaining, 10);
  assert.equal((await db.query('select count(*)::int as n from routinee_internal.coach_account_usage')).rows[0].n, 0);
});

test('status requires enough shared units for the minimum 80-unit server reservation', async () => {
  await resetQuota();
  await db.exec("insert into routinee_internal.coach_account_usage (singleton, day, units) values (true, (clock_timestamp() at time zone 'UTC')::date, 7920)");
  assert.equal((await status(quota)).available, true);
  await db.exec('update routinee_internal.coach_account_usage set units = 7921');
  assert.equal((await status(quota)).available, false);
  assert.equal((await status(quota)).remaining, 10);
});

test('the single daily question rejects repeat attempts without charging either allowance', async () => {
  await status(free);
  await resetQuota();
  const first = await reserve(free, 100);
  assert.deepEqual(Object.keys(first).sort(), ['limit', 'ok', 'remaining', 'resets_at']);
  assert.equal(first.ok, true);
  assert.equal(first.remaining, 0);
  const blocked = await reserve(free, 100);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'daily_limit');
  assert.equal(blocked.remaining, 0);
  assert.equal((await db.query('select units from routinee_internal.coach_account_usage')).rows[0].units, 100);
  await allowNext(free);
  assert.equal((await reserve(free, 100)).code, 'daily_limit');
  assert.equal((await status(peer)).remaining, 10);
});

test('the first member reservation succeeds and further daily requests do not charge shared units', async () => {
  await status(quota);
  await resetQuota();
  for (let attempt = 1; attempt <= 10; attempt++) {
    await allowNext(quota);
    const value = await reserve(quota, 1);
    assert.equal(value.ok, true);
    assert.equal(value.remaining, 10 - attempt);
    assert.equal(value.limit, 10);
  }
  const denied = await reserve(quota, 1);
  assert.deepEqual({ ok: denied.ok, remaining: denied.remaining, limit: denied.limit, code: denied.code }, { ok: false, remaining: 0, limit: 10, code: 'daily_limit' });
  assert.equal((await status(quota)).available, false);
  assert.equal((await status(peer)).available, true);
  assert.equal((await db.query('select units from routinee_internal.coach_account_usage')).rows[0].units, 10);
});

test('the shared UTC account budget admits exactly 8000 units and isolates member counters', async () => {
  await status(quota);
  await resetQuota();
  assert.equal((await reserve(quota, 7999)).ok, true);
  assert.equal((await reserve(peer, 1)).ok, true);
  const blocked = await reserve(third, 1);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'shared_limit');
  assert.equal(blocked.remaining, 10);
  assert.equal((await status(third)).available, false);
  assert.equal((await status(quota)).remaining, 9);
  assert.equal((await status(peer)).remaining, 9);
  assert.equal((await db.query('select units from routinee_internal.coach_account_usage')).rows[0].units, 8000);
});

test('expiration reduces the limit immediately and preserves consumed questions', async () => {
  await resetQuota();
  assert.equal((await reserve(third)).remaining, 9);
  await db.query("update routinee_internal.pro_memberships set pro_until = clock_timestamp() - interval '1 second' where user_id = $1", [third.id]);
  assert.deepEqual((await context(third)).items, []);
  assert.equal((await reserve(third)).code, 'daily_limit');
  assert.equal((await status(third)).is_pro, false);
  assert.equal((await status(third)).limit, 1);
  assert.equal((await status(third)).remaining, 0);
});

test('old counters reset at UTC midnight independently of database timezone while spacing spans midnight', async () => {
  await status(quota);
  await resetQuota();
  await reserve(quota, 1);
  await db.exec("update routinee_internal.coach_member_usage set day = (clock_timestamp() at time zone 'UTC')::date - 1, attempts = 10; update routinee_internal.coach_account_usage set day = (clock_timestamp() at time zone 'UTC')::date - 1, units = 8000; set timezone = 'Pacific/Kiritimati'");
  try {
    const value = await status(quota);
    assert.equal(value.remaining, 10);
    assert.equal(value.available, true);
    assert.equal(new Date(value.resets_at).toISOString().slice(11), '00:00:00.000Z');
    assert.equal((await reserve(quota)).code, 'slow_down');
    await allowNext(quota);
    assert.equal((await reserve(quota, 100)).remaining, 9);
    const { rows: [stored] } = await db.query("select day::text, units from routinee_internal.coach_account_usage");
    assert.equal(stored.day, new Date().toISOString().slice(0, 10));
    assert.equal(stored.units, 100);
  } finally {
    await db.exec("set timezone = 'UTC'");
  }
});

test('simultaneously submitted reservations serialize request spacing and last shared capacity', async () => {
  await status(quota);
  await resetQuota();
  const attempts = await Promise.all(Array.from({ length: 6 }, () => reserve(quota, 100)));
  assert.equal(attempts.filter(value => value.ok).length, 1);
  assert.equal(attempts.filter(value => value.code === 'slow_down').length, 5);
  assert.equal((await status(quota)).remaining, 9);
  assert.equal((await db.query('select units from routinee_internal.coach_account_usage')).rows[0].units, 100);
  await resetQuota();
  await reserve(quota, 7900);
  const shared = await Promise.all([reserve(pro, 100), reserve(peer, 100), reserve(rival, 100)]);
  assert.equal(shared.filter(value => value.ok).length, 1);
  assert.equal(shared.filter(value => value.code === 'shared_limit').length, 2);
  assert.equal((await db.query('select units from routinee_internal.coach_account_usage')).rows[0].units, 8000);
});


test('upgrading from Free to Pro preserves the question already used today', async () => {
  await resetQuota();
  assert.equal((await reserve(free, 100)).remaining, 0);
  await db.query("insert into routinee_internal.pro_memberships (user_id, pro_until) values ($1, clock_timestamp() + interval '1 day')", [free.id]);
  const current = await status(free);
  assert.equal(current.limit, 10);
  assert.equal(current.remaining, 9);
  assert.equal(current.available, true);
  await allowNext(free);
  assert.equal((await reserve(free, 100)).remaining, 8);
  assert.equal((await db.query('select units from routinee_internal.coach_account_usage')).rows[0].units, 200);
});
