import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addAccount, callRpc, connectDatabase, queryAs } from './support/database.mjs';

let db;
const owner = { role: 'authenticated', id: '48000000-0000-4000-8000-000000000001' };
const other = { role: 'authenticated', id: '48000000-0000-4000-8000-000000000002' };
const service = { role: 'service_role' };
const rpc = (who, name, args = {}) => callRpc(db, who, name, args);
before(async () => {
  db = await connectDatabase();
  for (const session of [owner, other]) {
    await addAccount(db, { id: session.id, email: `${session.id}@example.test` });
    await rpc(session, 'save_settings', { p_data: { display_name: 'Reminder tester', timezone: 'UTC', sound: false } });
  }
});
after(async () => { await db?.close(); });

async function settings(extra = {}) {
  await rpc(owner, 'save_settings', { p_data: { display_name: 'Reminder tester', timezone: 'UTC', sound: false, quiet_hours_enabled: false, quiet_hours_start: '22:00', quiet_hours_end: '07:00', ...extra } });
}
async function dueTask(title) {
  const { rows: [when] } = await db.query("select to_char((clock_timestamp() at time zone 'UTC') + interval '5 minutes', 'YYYY-MM-DD') as date, to_char((clock_timestamp() at time zone 'UTC') + interval '5 minutes', 'HH24:MI') as time");
  const occurrence = await rpc(owner, 'save_item', { p_id: null, p_scope: 'series', p_data: {
    kind: 'task', title, date: when.date, start_time: null, end_time: when.time, timezone: 'UTC', notes: null, location: null, category: null,
    reminder: 15, repeat: 'none', weekdays: [], repeat_until: null, goal_id: null, goal_amount: null,
  } });
  return (await db.query('select * from public.reminder_jobs where occurrence_id = $1', [occurrence])).rows[0];
}
async function cancelAll() { await db.query("update public.reminder_jobs set state = 'canceled'"); }

test('quiet hours persist in workspace, preserve omitted preferences, and reject empty intervals', async () => {
  await settings({ timezone: 'Asia/Damascus', quiet_hours_enabled: true });
  const read = () => rpc(owner, 'workspace', { p_from: '2099-01-01', p_to: '2099-01-01' });
  assert.deepEqual(Object.fromEntries(Object.entries((await read()).settings).filter(([key]) => key.startsWith('quiet_'))), {
    quiet_hours_enabled: true, quiet_hours_start: '22:00', quiet_hours_end: '07:00',
  });
  await rpc(owner, 'save_settings', { p_data: { display_name: 'Renamed', timezone: 'Asia/Damascus', sound: true } });
  assert.equal((await read()).settings.quiet_hours_enabled, true);
  await assert.rejects(settings({ quiet_hours_enabled: true, quiet_hours_start: '07:00', quiet_hours_end: '07:00' }), error => error.code === '22023');
  await assert.rejects(settings({ quiet_hours_start: '25:00' }), error => error.code === '22023');
  await settings();
});

test('quiet release uses local dates through midnight and both DST transitions', async () => {
  const cases = [
    ['2026-11-23T23:00:00Z', 'UTC', '22:00', '07:00', '2026-11-24T07:00:00.000Z'],
    ['2026-03-08T06:30:00Z', 'America/New_York', '22:00', '07:00', '2026-03-08T11:00:00.000Z'],
    ['2026-11-01T05:30:00Z', 'America/New_York', '22:00', '07:00', '2026-11-01T12:00:00.000Z'],
    ['2026-03-08T06:30:00Z', 'America/New_York', '22:00', '02:30', '2026-03-08T07:30:00.000Z'],
    ['2026-11-01T05:45:00Z', 'America/New_York', '22:00', '01:30', '2026-11-01T06:30:00.000Z'],
    ['2026-11-01T05:29:00Z', 'America/New_York', '01:30', '07:00', '2026-11-01T05:29:00.000Z'],
    ['2026-11-01T05:30:00Z', 'America/New_York', '01:30', '07:00', '2026-11-01T12:00:00.000Z'],
    ['2026-11-01T05:45:00Z', 'America/New_York', '01:30', '07:00', '2026-11-01T12:00:00.000Z'],
    ['2026-11-01T06:45:00Z', 'America/New_York', '01:30', '07:00', '2026-11-01T12:00:00.000Z'],
    ['2026-04-04T14:45:00Z', 'Australia/Lord_Howe', '01:30', '07:00', '2026-04-04T20:30:00.000Z'],
    ['2026-11-24T07:00:00Z', 'UTC', '22:00', '07:00', '2026-11-24T07:00:00.000Z'],
    ['2026-11-24T12:00:00Z', 'UTC', '09:00', '17:00', '2026-11-24T17:00:00.000Z'],
  ];
  for (const [at, zone, start, end, want] of cases) {
    const { rows: [row] } = await db.query('select routinee_internal.reminder_after_quiet($1::timestamptz, $2, true, $3::time, $4::time) as release', [at, zone, start, end]);
    assert.equal(new Date(row.release).toISOString(), want, `${at} ${zone}`);
  }
});

test('quiet hours suppress both channels and retain grace after a deferred deadline', async () => {
  await cancelAll();
  await settings();
  const job = await dueTask('Quiet deadline');
  const [claim] = await rpc(service, 'claim_reminders', { p_limit: 10 });
  assert.equal(claim.id, job.id);
  const { rows: [times] } = await db.query("select to_char((clock_timestamp() at time zone 'UTC') - interval '1 hour', 'HH24:MI') as start, to_char((clock_timestamp() at time zone 'UTC') + interval '1 hour', 'HH24:MI') as finish");
  await settings({ quiet_hours_enabled: true, quiet_hours_start: times.start, quiet_hours_end: times.finish });
  assert.deepEqual(await rpc(owner, 'due_alerts'), []);
  assert.equal(await rpc(service, 'prepare_reminder', { p_id: claim.id, p_lease: claim.lease_token }), null);
  const { rows: [deferred] } = await db.query('select available_at, expires_at, relevant_at from public.reminder_jobs where id = $1', [job.id]);
  assert.ok(new Date(deferred.available_at) > new Date(deferred.relevant_at));
  assert.ok(new Date(deferred.expires_at) - new Date(deferred.available_at) >= 15 * 60_000);
  await rpc(service, 'finish_reminder', { p_id: claim.id, p_lease: claim.lease_token });
  assert.deepEqual(await rpc(service, 'claim_reminders', { p_limit: 10 }), []);
  await settings();
  assert.equal((await rpc(owner, 'due_alerts'))[0].reminder_id, job.id);
});

test('snooze is owned and idempotent, hides in-app alerts, and sends a new delivery generation', async () => {
  await cancelAll();
  await settings();
  const job = await dueTask('Snooze deadline');
  await rpc(owner, 'save_push_subscription', { p_endpoint: 'https://fcm.googleapis.com/fcm/send/snooze', p_p256dh: Buffer.concat([Buffer.of(4), Buffer.alloc(64, 7)]).toString('base64url'), p_auth: Buffer.alloc(16, 9).toString('base64url') });
  const [claim] = await rpc(service, 'claim_reminders', { p_limit: 10 });
  const first = await rpc(service, 'prepare_reminder', { p_id: claim.id, p_lease: claim.lease_token });
  const [alert] = await rpc(owner, 'due_alerts');
  assert.equal(first.alert_id, alert.id);
  await assert.rejects(rpc(other, 'reminder_snooze', { p_id: alert.id, p_minutes: 5 }), error => error.code === '42501');
  await assert.rejects(rpc(owner, 'reminder_snooze', { p_id: alert.id, p_minutes: 10 }), error => error.code === '22023');
  const receipt = await rpc(owner, 'reminder_snooze', { p_id: alert.id, p_minutes: 5 });
  assert.notEqual(receipt.id, alert.id);
  assert.equal(receipt.reminder_id, job.id);
  assert.deepEqual(await rpc(owner, 'reminder_snooze', { p_id: alert.id, p_minutes: 5 }), receipt);
  assert.deepEqual(await rpc(owner, 'due_alerts'), []);
  assert.equal(Number((await db.query('select count(*) as count from public.reminder_jobs where occurrence_id = $1', [job.occurrence_id])).rows[0].count), 1);
  assert.equal(await rpc(service, 'prepare_reminder', { p_id: claim.id, p_lease: claim.lease_token }), null);
  await rpc(service, 'finish_reminder_delivery', { p_id: claim.id, p_lease: claim.lease_token, p_delivery: first.deliveries[0].id, p_result: 'accepted', p_error: null });
  await rpc(service, 'finish_reminder', { p_id: claim.id, p_lease: claim.lease_token });
  await db.query("update public.reminder_jobs set snoozed_until = clock_timestamp() - interval '1 second', available_at = clock_timestamp() - interval '1 second', next_attempt_at = clock_timestamp() - interval '1 second' where id = $1", [job.id]);
  const [again] = await rpc(service, 'claim_reminders', { p_limit: 10 });
  const next = await rpc(service, 'prepare_reminder', { p_id: again.id, p_lease: again.lease_token });
  assert.equal(next.alert_id, receipt.id);
  assert.notEqual(next.deliveries[0].id, first.deliveries[0].id);
  assert.equal((await rpc(owner, 'due_alerts'))[0].id, receipt.id);
  await rpc(service, 'finish_reminder_delivery', { p_id: again.id, p_lease: again.lease_token, p_delivery: next.deliveries[0].id, p_result: 'accepted', p_error: null });
  await rpc(service, 'finish_reminder', { p_id: again.id, p_lease: again.lease_token });
  assert.deepEqual(await rpc(service, 'claim_reminders', { p_limit: 10 }), []);
});

test('snoozed reminders are canceled by completion and reminder internals remain private', async () => {
  await cancelAll();
  const job = await dueTask('Complete snooze');
  const [alert] = await rpc(owner, 'due_alerts');
  await rpc(owner, 'reminder_snooze', { p_id: alert.id, p_minutes: 60 });
  await rpc(owner, 'complete_task', { p_id: job.occurrence_id, p_complete: true });
  assert.deepEqual(await rpc(owner, 'due_alerts'), []);
  await assert.rejects(rpc(owner, 'reminder_snooze', { p_id: (await db.query('select alert_id from public.reminder_jobs where id = $1', [job.id])).rows[0].alert_id, p_minutes: 15 }), error => error.code === '42501');
  await assert.rejects(rpc({ role: 'anon' }, 'reminder_snooze', { p_id: alert.id, p_minutes: 5 }));
  await assert.rejects(queryAs(db, owner, 'select * from routinee_internal.reminder_snoozes'));
});


test('a future reminder crossing midnight keeps its release grace, without extending expiry on every read', async () => {
  await cancelAll();
  await settings({ quiet_hours_enabled: true });
  const occurrence = await rpc(owner, 'save_item', { p_id: null, p_scope: 'series', p_data: {
    kind: 'task', title: 'Overnight deadline', date: '2099-01-02', start_time: null, end_time: '00:05', timezone: 'UTC',
    notes: null, location: null, category: null, reminder: 15, repeat: 'none', weekdays: [], repeat_until: null, goal_id: null, goal_amount: null,
  } });
  const read = async () => (await db.query('select available_at, expires_at from public.reminder_jobs where occurrence_id = $1', [occurrence])).rows[0];
  const initial = await read();
  assert.equal(new Date(initial.available_at).toISOString(), '2099-01-02T07:00:00.000Z');
  assert.equal(new Date(initial.expires_at).toISOString(), '2099-01-02T07:15:00.000Z');
  await rpc(owner, 'due_alerts'); await rpc(owner, 'due_alerts');
  assert.deepEqual(await read(), initial);
  await settings();
});

test('turning quiet hours off restores the requested snooze delay', async () => {
  await cancelAll();
  const { rows: [times] } = await db.query("select to_char((clock_timestamp() at time zone 'UTC') + interval '1 minute', 'HH24:MI') as start, to_char((clock_timestamp() at time zone 'UTC') + interval '1 hour', 'HH24:MI') as finish");
  await settings({ quiet_hours_enabled: true, quiet_hours_start: times.start, quiet_hours_end: times.finish });
  const job = await dueTask('Snooze near quiet hours');
  const [alert] = await rpc(owner, 'due_alerts');
  const receipt = await rpc(owner, 'reminder_snooze', { p_id: alert.id, p_minutes: 5 });
  assert.ok(new Date(receipt.snoozed_until).getTime() - Date.now() > 50 * 60_000);
  await settings();
  const { rows: [updated] } = await db.query('select available_at from public.reminder_jobs where id = $1', [job.id]);
  assert.ok(new Date(updated.available_at).getTime() - Date.now() <= 5 * 60_000 + 1000);
  assert.ok(new Date(updated.available_at).getTime() - Date.now() > 4 * 60_000);
});

test('expired reminders stay expired after quiet preference changes', async () => {
  await cancelAll(); await settings();
  const job = await dueTask('Expired grace');
  await db.query("update public.reminder_jobs set expires_at = clock_timestamp() - interval '1 second' where id = $1", [job.id]);
  const { rows: [times] } = await db.query("select to_char((clock_timestamp() at time zone 'UTC') - interval '1 hour', 'HH24:MI') as start, to_char((clock_timestamp() at time zone 'UTC') + interval '1 hour', 'HH24:MI') as finish");
  await settings({ quiet_hours_enabled: true, quiet_hours_start: times.start, quiet_hours_end: times.finish });
  assert.deepEqual(await rpc(owner, 'due_alerts'), []);
  assert.deepEqual(await rpc(service, 'claim_reminders', { p_limit: 10 }), []);
  assert.equal((await db.query('select state from public.reminder_jobs where id = $1', [job.id])).rows[0].state, 'expired');
  await settings();
});
