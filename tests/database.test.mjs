import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addAccount, callRpc, connectDatabase, queryAs } from './support/database.mjs';

let db;

const first = '2026-03-01';
const last = '2026-03-31';
const solo = '10000000-0000-4000-8000-000000000001';
const owner = '10000000-0000-4000-8000-000000000002';
const friend = '10000000-0000-4000-8000-000000000003';
const stranger = '10000000-0000-4000-8000-000000000004';
const reminderOwner = '10000000-0000-4000-8000-000000000005';
const profileOnly = '10000000-0000-4000-8000-000000000006';
const service = { role: 'service_role' };

before(async () => {
  db = await connectDatabase();
  for (const [id, name] of [[solo, 'Solo'], [owner, 'Owner'], [friend, 'Friend'], [stranger, 'Stranger'], [reminderOwner, 'Reminders']]) {
    await addAccount(db, { id, email: `${name.toLowerCase()}@example.test` });
    await rpc(id, 'save_settings', { p_data: { display_name: name, timezone: 'UTC', sound: true } });
  }
  await addAccount(db, { id: profileOnly, email: 'profile-only@example.test', metadata: { display_name: 'Profile name' } });
});

after(async () => { await db?.close(); });

function rpc(person, name, args = {}) {
  return callRpc(db, typeof person === 'string' ? { role: 'authenticated', id: person } : person, name, args);
}

function item(overrides = {}) {
  return {
    kind: 'task', title: 'Study session', date: '2026-03-04',
    start_time: null, end_time: '17:00', timezone: 'UTC', notes: 'This stays private',
    location: null, category: null, reminder: null, repeat: 'none', weekdays: [],
    repeat_until: null, goal_id: null, goal_amount: null, ...overrides,
  };
}

function workspace(id, from = first, to = last) {
  return rpc(id, 'workspace', { p_from: from, p_to: to });
}

function saveItem(id, data, occurrence = null, scope = 'series') {
  return rpc(id, 'save_item', { p_id: occurrence, p_scope: scope, p_data: data });
}

function complete(id, occurrence, done) {
  return rpc(id, 'complete_task', { p_id: occurrence, p_complete: done });
}

function score(id, board, weekly = false) {
  return rpc(id, 'board_scores', { p_board: board, p_weekly: weekly });
}

async function nowIn(minutes) {
  const [{ date, time }] = await db.query(`
    select to_char(instant, 'YYYY-MM-DD') as date, to_char(instant, 'HH24:MI') as time
    from (select timezone('UTC', now() + make_interval(mins => $1::integer)) as instant) t`, [minutes]).then(result => result.rows);
  return { date, time };
}

test('empty workspace, task edits, and one reversible contribution per occurrence', async () => {
  const empty = await workspace(solo);
  assert.deepEqual(empty.items, []);
  assert.deepEqual(empty.goals, []);
  assert.equal(Number(empty.points), 0);

  await rpc(solo, 'save_goal', { p_id: null, p_data: { title: 'Study hours', target: 1.5, unit: 'hours', current: 1, target_date: null } });
  const [goal] = (await workspace(solo)).goals;
  const linked = item({ goal_id: goal.id, goal_amount: 0.5 });
  await saveItem(solo, linked);
  const [task] = (await workspace(solo)).items;
  await saveItem(solo, { ...linked, title: 'Focused study', end_time: '17:30' }, task.id, 'one');
  const [edited] = (await workspace(solo)).items;
  assert.equal(edited.title, 'Focused study');
  assert.equal(new Date(edited.ends_at).toISOString(), '2026-03-04T17:30:00.000Z');

  await Promise.all([complete(solo, edited.id, true), complete(solo, edited.id, true)]);
  let state = await workspace(solo);
  assert.equal(Number(state.goals[0].current), 1.5);
  assert.equal(Number(state.points), 10);
  assert.ok(state.items[0].completed_at);

  await complete(solo, edited.id, false);
  await complete(solo, edited.id, false);
  state = await workspace(solo);
  assert.equal(Number(state.goals[0].current), 1);
  assert.equal(Number(state.points), 0);
  assert.equal(state.items[0].completed_at, null);

  await complete(solo, edited.id, true);
  assert.equal(Number((await workspace(solo)).points), 10);
  await rpc(solo, 'delete_item', { p_id: edited.id, p_scope: 'one' });
  assert.deepEqual((await workspace(solo)).items, []);
});

test('daily and weekday recurrences keep independent completion; course time survives DST', async () => {
  await saveItem(solo, item({ title: 'Stretch', date: '2026-03-02', repeat: 'daily', repeat_until: '2026-03-04' }));
  await saveItem(solo, item({ title: 'Practice', date: '2026-03-02', repeat: 'weekly', weekdays: [1, 3], repeat_until: '2026-03-11' }));
  const course = item({
    kind: 'event', title: 'Weekly lecture', date: '2026-03-01', start_time: '09:00', end_time: '10:00',
    timezone: 'America/New_York', location: 'Library', category: 'Course', repeat: 'weekly', weekdays: [7], repeat_until: '2026-03-15',
  });
  await saveItem(solo, course);
  const all = (await workspace(solo)).items;
  const stretches = all.filter(entry => entry.title === 'Stretch');
  assert.deepEqual(stretches.map(entry => entry.date).sort(), ['2026-03-02', '2026-03-03', '2026-03-04']);
  const practices = all.filter(entry => entry.title === 'Practice');
  assert.deepEqual(practices.map(entry => entry.date).sort(), ['2026-03-02', '2026-03-04', '2026-03-09', '2026-03-11']);
  await complete(solo, stretches[0].id, true);
  const updated = (await workspace(solo)).items.filter(entry => entry.title === 'Stretch');
  assert.equal(updated.filter(entry => entry.completed_at).length, 1);

  const lectures = all.filter(entry => entry.title === course.title).sort((a, b) => a.date.localeCompare(b.date));
  assert.deepEqual(lectures.map(entry => new Date(entry.starts_at).toISOString()), [
    '2026-03-01T14:00:00.000Z', '2026-03-08T13:00:00.000Z', '2026-03-15T13:00:00.000Z',
  ]);
  await saveItem(solo, { ...course, title: 'Lecture in Room 2', date: '2026-03-08', location: 'Room 2' }, lectures[1].id, 'one');
  await rpc(solo, 'delete_item', { p_id: lectures[2].id, p_scope: 'one' });
  const live = (await workspace(solo)).items.filter(entry => entry.title.includes('lecture') || entry.title.includes('Lecture'));
  assert.deepEqual(live.map(entry => [entry.date, entry.title, entry.location]).sort(), [
    ['2026-03-01', 'Weekly lecture', 'Library'], ['2026-03-08', 'Lecture in Room 2', 'Room 2'],
  ]);
  await rpc(solo, 'delete_item', { p_id: lectures[0].id, p_scope: 'series' });
  assert.equal((await workspace(solo)).items.some(entry => entry.title.toLowerCase().includes('lecture')), false);
});

test('an event spanning a spring-forward gap keeps a positive intended duration', async () => {
  const event = item({
    kind: 'event', title: 'Early lecture', date: '2026-03-08', start_time: '02:30', end_time: '03:00',
    timezone: 'America/New_York', repeat: 'weekly', weekdays: [7], repeat_until: '2026-03-15',
  });
  const occurrence = await saveItem(solo, event);
  const from = '2026-03-08';
  const through = '2026-03-15';
  const entries = (await workspace(solo, from, through)).items.filter(entry => entry.title === event.title);
  assert.equal(entries.length, 2);
  const springGap = entries.find(entry => entry.id === occurrence);
  assert.equal(new Date(springGap.starts_at).toISOString(), '2026-03-08T07:30:00.000Z');
  assert.equal(new Date(springGap.ends_at).toISOString(), '2026-03-08T08:00:00.000Z');
  await saveItem(solo, { ...event, end_time: '03:15' }, occurrence, 'one');
  const edited = (await workspace(solo, from, through)).items.find(entry => entry.id === occurrence);
  assert.equal(new Date(edited.ends_at).toISOString(), '2026-03-08T08:15:00.000Z');
});

test('collapsing a series on a canceled date preserves the selected occurrence or rejects conflict with earned points', async () => {
  const daily = item({ title: 'Collapse this daily habit', date: '2026-03-20', repeat: 'daily', repeat_until: '2026-03-22' });
  await saveItem(solo, daily);
  const getItems = async () => (await workspace(solo)).items.filter(entry => entry.title === daily.title);
  const [canceled, selected, earned] = await getItems();
  await rpc(solo, 'delete_item', { p_id: canceled.id, p_scope: 'one' });
  await complete(solo, earned.id, true);
  const collapse = { ...daily, repeat: 'none', repeat_until: null };
  await assert.rejects(saveItem(solo, { ...collapse, date: earned.date }, selected.id), /earned points/);
  assert.equal(await saveItem(solo, { ...collapse, date: canceled.date }, selected.id), selected.id);
  const entries = await getItems();
  assert.deepEqual(entries.map(entry => [entry.id, entry.date, entry.repeat]), [
    [selected.id, canceled.date, 'none'], [earned.id, earned.date, 'none'],
  ]);
});

test('two accounts join privately, score only after joining, and keep membership on invite rotation', async () => {
  await saveItem(friend, item({ title: 'Before joining' }));
  const earlierTask = (await workspace(friend)).items[0];
  await complete(friend, earlierTask.id, true);
  await rpc(owner, 'save_goal', { p_id: null, p_data: { title: 'Private reading', target: 300, unit: 'pages', current: 0, target_date: null } });
  await saveItem(owner, item({ title: 'Private task', notes: 'Do not share' }));
  const task = (await workspace(owner)).items[0];
  const board = await rpc(owner, 'board_create', { p_name: 'Quiet achievers', p_timezone: 'America/New_York' });
  const token = await rpc(owner, 'board_invite', { p_board: board, p_action: 'get' });
  assert.ok(token);
  assert.equal((await rpc({ role: 'anon' }, 'invite_preview', { p_token: token }))?.name, 'Quiet achievers');
  assert.deepEqual((await workspace(friend)).boards, []);
  await assert.rejects(score(friend, board));
  assert.equal(await rpc(friend, 'invite_join', { p_token: token }), board);
  assert.equal(await rpc(friend, 'invite_join', { p_token: token }), board);
  assert.equal((await workspace(friend)).boards[0].id, board);
  await complete(friend, earlierTask.id, false);
  await complete(friend, earlierTask.id, true);

  await complete(owner, task.id, true);
  await complete(owner, task.id, true);
  for (const weekly of [false, true]) {
    const ranks = await score(friend, board, weekly);
    assert.deepEqual(ranks.map(({ display_name, score, is_me, rank }) => [display_name, Number(score), is_me, Number(rank)]), [
      ['Owner', 10, false, 1], ['Friend', 0, true, 2],
    ]);
    assert.deepEqual(Object.keys(ranks[0]).sort(), ['display_name', 'is_me', 'rank', 'score']);
  }
  assert.ok(!(await workspace(friend)).items.some(entry => entry.id === task.id));
  const friendRole = { role: 'authenticated', id: friend };
  assert.deepEqual((await queryAs(db, friendRole, 'select id from public.occurrences where id = $1', [task.id])).rows, []);
  assert.deepEqual((await queryAs(db, { role: 'authenticated', id: stranger }, 'select id from public.boards where id = $1', [board])).rows, []);
  assert.deepEqual((await queryAs(db, friendRole, 'select id from public.goals')).rows, []);
  await assert.rejects(queryAs(db, friendRole, 'select email from auth.users'));
  await assert.rejects(complete(friend, task.id, false));
  await assert.rejects(score(stranger, board));
  await assert.rejects(rpc(friend, 'board_invite', { p_board: board, p_action: 'revoke' }));
  await rpc(owner, 'board_invite', { p_board: board, p_action: 'revoke' });
  assert.equal(await rpc({ role: 'anon' }, 'invite_preview', { p_token: token }), null);
  await assert.rejects(rpc(stranger, 'invite_join', { p_token: token }));
  assert.equal((await score(friend, board))[0].display_name, 'Owner');
  const rotated = await rpc(owner, 'board_invite', { p_board: board, p_action: 'regenerate' });
  assert.notEqual(rotated, token);
  assert.equal((await rpc({ role: 'anon' }, 'invite_preview', { p_token: rotated })).name, 'Quiet achievers');
  await rpc(profileOnly, 'invite_join', { p_token: rotated });
  assert.ok((await score(owner, board)).some(entry => entry.display_name === 'Profile name'));
  await complete(owner, task.id, false);
  assert.ok((await score(friend, board)).every(entry => Number(entry.score) === 0));
});

test('weekly scores use Monday in the board time zone and all-time includes the prior week', async () => {
  const zone = 'Pacific/Kiritimati';
  const board = await rpc(stranger, 'board_create', { p_name: 'Across the date line', p_timezone: zone });
  await saveItem(stranger, item({ title: 'Prior week' }));
  await saveItem(stranger, item({ title: 'Current week' }));
  const tasks = (await workspace(stranger)).items;
  const prior = tasks.find(entry => entry.title === 'Prior week');
  const current = tasks.find(entry => entry.title === 'Current week');
  await complete(stranger, prior.id, true);
  await complete(stranger, current.id, true);
  const { rows: [{ cutoff }] } = await db.query("select date_trunc('week', now() at time zone $1) at time zone $1 as cutoff", [zone]);
  assert.equal(new Date(cutoff).getUTCDay(), 0, 'Monday on this board begins on Sunday in UTC');
  // Place the fixture's already-earned points immediately around that local cutoff.
  await db.query("update public.board_members set joined_at = $1::timestamptz - interval '2 days' where board_id = $2", [cutoff, board]);
  await db.query("update public.occurrences set earned_at = $1::timestamptz - interval '1 millisecond' where id = $2", [cutoff, prior.id]);
  await db.query('update public.occurrences set earned_at = $1 where id = $2', [cutoff, current.id]);
  assert.equal(Number((await score(stranger, board, true))[0].score), 10);
  assert.equal(Number((await score(stranger, board, false))[0].score), 20);
});

test('reminders claim once, recheck after completion/reschedule, and record acceptance', async () => {
  const deadline = await nowIn(5);
  const dueTask = item({ title: 'Eat lunch', date: deadline.date, end_time: deadline.time, reminder: 15 });
  await saveItem(reminderOwner, dueTask);
  await saveItem(reminderOwner, { ...dueTask, title: 'Send report' });
  await saveItem(reminderOwner, { ...dueTask, title: 'Move meeting' });
  await saveItem(reminderOwner, { ...dueTask, title: 'Already done at dispatch' });
  const all = (await workspace(reminderOwner, deadline.date, deadline.date)).items;
  const lunch = all.find(entry => entry.title === 'Eat lunch');
  const report = all.find(entry => entry.title === 'Send report');
  const meeting = all.find(entry => entry.title === 'Move meeting');
  const lateCompletion = all.find(entry => entry.title === 'Already done at dispatch');
  const endpoint = 'https://fcm.googleapis.com/fcm/send/routinee-test';
  await rpc(reminderOwner, 'save_push_subscription', { p_endpoint: endpoint, p_p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url'), p_auth: Buffer.alloc(16, 9).toString('base64url') });
  assert.equal(await rpc(reminderOwner, 'push_subscription_status', { p_endpoint: endpoint }), true);
  assert.equal(await rpc(stranger, 'push_subscription_status', { p_endpoint: endpoint }), false);
  await complete(reminderOwner, report.id, true);
  assert.deepEqual((await rpc(reminderOwner, 'due_alerts')).map(alert => alert.title).sort(), ['Already done at dispatch', 'Eat lunch', 'Move meeting']);
  await assert.rejects(rpc(reminderOwner, 'claim_reminders', { p_limit: 20 }));
  const claims = await rpc(service, 'claim_reminders', { p_limit: 20 });
  assert.equal(claims.length, 3);
  assert.deepEqual(await rpc(service, 'claim_reminders', { p_limit: 20 }), []);

  const moved = await nowIn(180);
  await saveItem(reminderOwner, { ...dueTask, title: 'Move meeting', date: moved.date, end_time: moved.time }, meeting.id, 'one');
  await complete(reminderOwner, lateCompletion.id, true);
  const prepared = await Promise.all(claims.map(claim => rpc(service, 'prepare_reminder', { p_id: claim.id, p_lease: claim.lease_token })));
  assert.equal(prepared.filter(value => value === null).length, 2);
  const payload = prepared.find(Boolean);
  assert.equal(payload.title, lunch.title);
  assert.equal(payload.deliveries.length, 1);
  assert.equal(payload.deliveries[0].endpoint, endpoint);
  const lease = claims.find(claim => claim.id === payload.id);
  // Simulate an edit between the worker's last recheck and the provider response.
  await complete(reminderOwner, lunch.id, true);
  await complete(reminderOwner, lunch.id, false);
  assert.equal(await rpc(service, 'prepare_reminder', { p_id: lease.id, p_lease: lease.lease_token }), null);
  await rpc(service, 'finish_reminder_delivery', { p_id: lease.id, p_lease: lease.lease_token, p_delivery: payload.deliveries[0].id, p_result: 'accepted', p_error: null });
  await rpc(service, 'finish_reminder', { p_id: lease.id, p_lease: lease.lease_token });
  const { rows: [delivery] } = await db.query('select accepted_at from public.reminder_deliveries where id = $1', [payload.deliveries[0].id]);
  assert.ok(delivery.accepted_at, 'database retains provider acknowledgement');
  assert.deepEqual(await rpc(service, 'claim_reminders', { p_limit: 20 }), []);
  assert.equal(await rpc(service, 'prepare_reminder', { p_id: lease.id, p_lease: lease.lease_token }), null);
});

test('application roles cannot read reminder tables or invoke the worker directly', async () => {
  await assert.rejects(queryAs(db, { role: 'anon' }, 'select public.due_alerts()'));
  await assert.rejects(queryAs(db, { role: 'authenticated', id: friend }, 'select * from public.reminder_jobs'));
});
