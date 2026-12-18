import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { addAccount, callRpc, connectDatabase, queryAs } from './support/database.mjs';

const account = n => ({ role: 'authenticated', id: `73000000-0000-4000-8000-${String(n).padStart(12, '0')}` });
const [owner, member, free, expired, unverified, spoof, peer] = Array.from({ length: 7 }, (_, i) => account(i + 1));
const anon = { role: 'anon' };
const service = { role: 'service_role' };
const material = '74000000-0000-4000-8000-000000000001';
const request = '75000000-0000-4000-8000-000000000001';
const retirement = new URL('../supabase/migrations/20261122000010_retire_study.sql', import.meta.url);
const code = expected => error => error.code === expected;
let db;
let day;
let privateTask;
let initialCodes;
const rpc = (session, name, args = {}) => callRpc(db, session, name, args);
const status = session => rpc(session, 'pro_status');

before(async () => {
  // Retirement behavior always runs against all current migrations.
  db = await connectDatabase();
  day = (await db.query("select (clock_timestamp() at time zone 'UTC')::date::text as day")).rows[0].day;
  for (const [i, session] of [owner, member, free, expired, unverified, spoof, peer].entries()) {
    await addAccount(db, { id: session.id, email: `retirement-${i}@example.test`, metadata: {
      display_name: `Fallback ${i}`, is_owner: session === spoof, role: session === spoof ? 'owner' : 'member',
    } });
    await rpc(session, 'save_settings', { p_data: { display_name: `Member ${i}`, timezone: 'UTC', sound: false } });
  }
  await db.query('insert into routinee_internal.study_owners (user_id) values ($1)', [owner.id]);
  await db.query('update auth.users set email_confirmed_at = null where id = $1', [unverified.id]);
  await db.query("update auth.users set email = 'study-owner@example.test' where id = $1", [spoof.id]);
  for (const [session, days] of [[owner, -1], [member, 3], [expired, -1], [unverified, 2], [peer, 10]]) {
    await db.query("insert into routinee_internal.pro_memberships (user_id, pro_until) values ($1, clock_timestamp() + $2 * interval '1 day')", [session.id, days]);
  }
  initialCodes = await rpc(owner, 'pro_generate_codes', { p_count: 4, p_label: 'PRESERVED-CODE-LABEL' });
  await rpc(owner, 'pro_revoke_code', { p_id: initialCodes[0].id });
  await db.query("update routinee_internal.pro_codes set redeemed_at = clock_timestamp() - interval '4 days', redeemed_by = $1 where id = $2", [member.id, initialCodes[1].id]);
  // Existing metadata/aggregates remain in private persistence after retirement.
  await db.query(`insert into routinee_internal.study_materials (id, title, subject, description, filename, bytes)
    values ($1, 'PRESERVED-PDF-TITLE', 'Legacy subject', 'Private legacy description', 'retained.pdf', 123)`, [material]);
  await db.query('insert into routinee_internal.study_access_daily (material_id, day, opens) values ($1, $2, 3)', [material, day]);
  privateTask = await rpc(member, 'save_item', { p_id: null, p_scope: 'series', p_data: {
    kind: 'task', title: 'PRIVATE-PLANNER-TITLE', date: day, timezone: 'UTC', end_time: '18:00',
    notes: 'PRIVATE-PLANNER-NOTES', location: 'PRIVATE-PLANNER-LOCATION', repeat: 'none',
  } });
});

after(async () => { await db?.close(); });

test('Pro status is authenticated own-account data with trusted owner and current membership entitlement', async () => {
  for (const session of [anon, service, { ...service, id: owner.id }]) await assert.rejects(status(session), code('42501'));
  await assert.rejects(status({ role: 'authenticated' }), code('28000'));
  assert.deepEqual(await status(free), { is_owner: false, is_pro: false, pro_until: null });
  assert.deepEqual(await status(spoof), { is_owner: false, is_pro: false, pro_until: null }, 'metadata and the old owner email grant no role');
  for (const [session, isOwner, isPro] of [[owner, true, true], [member, false, true], [peer, false, true], [expired, false, false]]) {
    const value = await status(session);
    assert.deepEqual(Object.keys(value).sort(), ['is_owner', 'is_pro', 'pro_until']);
    assert.equal(value.is_owner, isOwner);
    assert.equal(value.is_pro, isPro);
    assert.ok(Date.parse(value.pro_until));
  }
  const memberExpiry = (await db.query('select pro_until::text as value from routinee_internal.pro_memberships where user_id = $1', [member.id])).rows[0].value;
  assert.equal(Date.parse((await status(member)).pro_until), Date.parse(memberExpiry));
  assert.notEqual((await status(member)).pro_until, (await status(peer)).pro_until);
  await assert.rejects(queryAs(db, free, 'select public.pro_status(p_user => $1::uuid)', [member.id]), code('42883'));
  await assert.rejects(queryAs(db, member, 'select * from routinee_internal.pro_memberships'), code('42501'));
  await db.query("update routinee_internal.pro_memberships set pro_until = clock_timestamp() - interval '1 second' where user_id = $1", [member.id]);
  assert.equal((await status(member)).is_pro, false, 'expiry takes effect immediately');
  await db.query("update routinee_internal.pro_memberships set pro_until = clock_timestamp() + interval '3 days' where user_id = $1", [member.id]);
});

test('retired Study and PDF RPCs reject every application role, including the owner and service role', async () => {
  const calls = [
    ['study_catalog', {}],
    ['study_publish', { p_id: material, p_title: 'Replacement', p_subject: '', p_description: '', p_filename: 'new.pdf', p_bytes: 100 }],
    ['study_set_published', { p_id: material, p_published: false }],
    ['study_file', { p_id: material }],
    ['study_record_access', { p_user: member.id, p_material: material }],
  ];
  for (const session of [anon, { role: 'authenticated' }, owner, member, free, service, { ...service, id: owner.id }]) {
    for (const [name, args] of calls) await assert.rejects(rpc(session, name, args), code('42501'));
  }
  const retained = (await db.query('select title, published from routinee_internal.study_materials where id = $1', [material])).rows;
  assert.deepEqual(retained, [{ title: 'PRESERVED-PDF-TITLE', published: true }]);
  assert.equal((await db.query('select opens::int as n from routinee_internal.study_access_daily where material_id = $1', [material])).rows[0].n, 3);
});

test('owner statistics contain only verified membership, subscription expiry and code aggregates', async () => {
  for (const session of [anon, service, free, member, spoof]) await assert.rejects(rpc(session, 'owner_dashboard'), code('42501'));
  await assert.rejects(rpc({ role: 'authenticated' }, 'owner_dashboard'), code('28000'));
  const value = await rpc(owner, 'owner_dashboard');
  assert.deepEqual(Object.keys(value).sort(), ['active_pro', 'codes', 'expiring', 'expiring_7_days', 'verified_members']);
  assert.equal(value.verified_members, 5);
  assert.equal(value.active_pro, 2);
  assert.equal(value.expiring_7_days, 1);
  assert.deepEqual(value.codes, { created: 4, used: 1, unused: 2, revoked: 1 });
  assert.equal(value.expiring.length, 1);
  assert.deepEqual(Object.keys(value.expiring[0]).sort(), ['display_name', 'pro_until']);
  assert.equal(value.expiring[0].display_name, 'Member 1');
  assert.ok(Date.parse(value.expiring[0].pro_until) > Date.now());
  assert.doesNotMatch(JSON.stringify(value), /PDF|pdf|material|tracking|retirement-|@|PRIVATE-|PRESERVED-|notes|location|user_id|email/);
});

test('separate Pro code management still generates, lists, revokes and redeems without Study access', async () => {
  for (const session of [anon, member, free, spoof]) {
    await assert.rejects(rpc(session, 'pro_generate_codes', { p_count: 1, p_label: '' }), code('42501'));
    await assert.rejects(rpc(session, 'pro_codes'), code('42501'));
    await assert.rejects(rpc(session, 'pro_revoke_code', { p_id: initialCodes[2].id }), code('42501'));
  }
  const codes = await rpc(owner, 'pro_generate_codes', { p_count: 2, p_label: 'Separate Pro management' });
  assert.equal(codes.length, 2);
  assert.match(codes[0].code, /^RTN-[0-9A-F-]+$/);
  const applied = await rpc(free, 'pro_redeem', { p_code: codes[0].code });
  assert.equal(applied.ok, true);
  const retry = await rpc(free, 'pro_redeem', { p_code: codes[0].code });
  assert.equal(retry.pro_until, applied.pro_until);
  assert.deepEqual(await status(free), { is_owner: false, is_pro: true, pro_until: applied.pro_until });
  await rpc(owner, 'pro_revoke_code', { p_id: codes[1].id });
  assert.equal((await rpc(spoof, 'pro_redeem', { p_code: codes[1].code })).ok, false);
  assert.equal((await status(spoof)).is_pro, false);
  const listed = await rpc(owner, 'pro_codes');
  assert.equal(listed.length, 6);
  assert.ok(listed.some(entry => entry.id === codes[0].id && entry.redeemed_at));
  assert.ok(listed.some(entry => entry.id === codes[1].id && entry.revoked_at));
  assert.ok(listed.every(entry => !Object.hasOwn(entry, 'code')));
});

test('coach entitlements, shared budget and approved task application continue on the current schema', async () => {
  for (const [session, limit] of [[spoof, 1], [member, 10], [owner, 10]]) {
    const value = await rpc(session, 'coach_status');
    assert.equal(value.limit, limit);
    assert.equal(value.remaining, limit);
  }
  assert.equal((await rpc(service, 'coach_reserve', { p_user: spoof.id, p_units: 80 })).ok, true);
  assert.equal((await rpc(service, 'coach_reserve', { p_user: spoof.id, p_units: 80 })).code, 'daily_limit');
  assert.equal((await rpc(service, 'coach_reserve', { p_user: member.id, p_units: 7920 })).ok, true);
  assert.equal((await rpc(service, 'coach_reserve', { p_user: peer.id, p_units: 1 })).code, 'shared_limit');
  assert.equal((await rpc(member, 'coach_status')).remaining, 9);
  assert.equal((await rpc(peer, 'coach_status')).remaining, 10);
  const args = { p_request: request, p_tasks: JSON.stringify([{ title: 'Approved after retirement', date: day, end_time: '19:00' }]), p_expected_user: free.id };
  const applied = await rpc(free, 'coach_apply_plan', args);
  assert.equal(applied.count, 1);
  assert.equal(applied.already_applied, false);
  assert.deepEqual(await rpc(free, 'coach_apply_plan', args), { ...applied, already_applied: true });
  const own = await rpc(free, 'coach_context');
  assert.ok(own.items.some(item => item.title === 'Approved after retirement'));
  assert.equal(JSON.stringify(own).includes('PRIVATE-PLANNER-'), false);
});

test('focus still tracks own elapsed time and prevents cross-account session changes', async () => {
  const started = await rpc(member, 'focus_start', { p_minutes: 15, p_task: privateTask, p_expected_user: member.id });
  assert.equal(started.current.task_id, privateTask);
  assert.equal(started.current.target_seconds, 900);
  await assert.rejects(rpc(free, 'focus_stop', { p_session: started.current.id }), code('42501'));
  await db.query("update routinee_internal.focus_sessions set resumed_at = clock_timestamp() - interval '3 seconds' where id = $1", [started.current.id]);
  const paused = await rpc(member, 'focus_pause', { p_session: started.current.id });
  assert.equal(paused.current.elapsed_seconds, 3);
  assert.equal(paused.current.state, 'paused');
  const stopped = await rpc(member, 'focus_stop', { p_session: started.current.id });
  assert.equal(stopped.current, null);
  assert.equal(stopped.recent[0].focused_seconds, 3);
  assert.equal(stopped.recent[0].state, 'stopped');
});

test('retirement preserves pre-existing material metadata, analytics, owner identities, codes and quota records', async () => {
  const snapshot = async () => {
    const result = {};
    for (const [table, order] of [
      ['study_materials', 'id'], ['study_access_daily', 'material_id, day'], ['study_access_tracking', 'singleton'],
      ['study_owners', 'user_id'], ['pro_memberships', 'user_id'], ['pro_codes', 'id'],
      ['coach_member_usage', 'user_id'], ['coach_account_usage', 'singleton'],
      ['focus_sessions', 'id'], ['focus_segments', 'id'], ['coach_plan_applications', 'request_id'],
    ]) result[table] = (await db.query(`select row_to_json(preserved) as value from routinee_internal.${table} preserved order by ${order}`)).rows;
    return result;
  };
  const before = await snapshot();
  assert.equal(before.study_materials.length, 1);
  assert.equal(before.study_access_daily.length, 1);
  assert.equal(before.study_owners.length, 1);
  assert.equal(before.pro_codes.length, 6);
  // Reapply the real, idempotent retirement migration over populated persistence.
  // This checks preservation without putting the current-schema suite on a legacy cutoff.
  await db.exec(await readFile(retirement, 'utf8'));
  assert.deepEqual(await snapshot(), before);
  assert.equal((await status(owner)).is_owner, true);
  await assert.rejects(rpc(owner, 'study_file', { p_id: material }), code('42501'));
});
