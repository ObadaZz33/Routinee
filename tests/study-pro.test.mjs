import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import { addAccount, callRpc, connectDatabase, queryAs } from './support/database.mjs';

const account = number => ({ role: 'authenticated', id: `50000000-0000-4000-8000-${String(number).padStart(12, '0')}` });
const owner = account(1);
const member = account(2);
const rival = account(3);
const stacker = account(4);
const expired = account(5);
const throttled = account(6);
const impersonator = account(7);
const anon = { role: 'anon' };
const week = 7 * 24 * 60 * 60 * 1000;
let db;

before(async () => {
  // Legacy regression coverage for the original Study/PDF contracts before
  // retirement. Current Pro and retirement behavior lives in study-retirement.
  db = await connectDatabase({ throughMigration: '20261121000009_focus_plans_stats.sql' });
  for (const user of [owner, member, rival, stacker, expired, throttled, impersonator]) {
    await addAccount(db, { id: user.id, email: user === owner ? 'study-owner@example.test' : `study-${user.id}@example.test` });
  }
});
after(async () => { await db?.close(); });

const rpc = (session, name, args = {}) => callRpc(db, session, name, args);
const catalog = session => rpc(session, 'study_catalog');
const generate = (count = 1, label = 'Study group') => rpc(owner, 'pro_generate_codes', { p_count: count, p_label: label });
const redeem = (session, code) => rpc(session, 'pro_redeem', { p_code: code });
function material(id, overrides = {}) {
  return { p_id: id, p_title: 'Calculus notes', p_subject: 'Mathematics', p_description: 'Limits and derivatives', p_filename: 'calculus.pdf', p_bytes: 180, ...overrides };
}

test('catalog requires authentication and owner identity is provisioned once by UUID', async () => {
  await assert.rejects(catalog(anon), /permission denied/i);
  await assert.rejects(catalog({ role: 'authenticated' }), /sign in/i);
  assert.deepEqual(await catalog(member), { is_owner: false, is_pro: false, pro_until: null, materials: [] });
  assert.equal((await catalog(owner)).is_owner, false, 'registering the owner email after migration does not grant ownership');
  // The local migration starts with empty auth.users. Only privileged fixture setup binds this UUID.
  await db.query('insert into routinee_internal.study_owners (user_id) values ($1)', [owner.id]);
  assert.equal((await catalog(owner)).is_owner, true);
  assert.equal((await catalog(owner)).is_pro, true);
  await db.query("update auth.users set email = 'owner-renamed@example.test', raw_user_meta_data = '{}' where id = $1", [owner.id]);
  await db.query("update auth.users set email = 'study-owner@example.test', raw_user_meta_data = '{\"is_owner\":true,\"role\":\"owner\"}' where id = $1", [impersonator.id]);
  assert.equal((await catalog(owner)).is_owner, true);
  assert.equal((await catalog(impersonator)).is_owner, false);
});

test('members and anonymous users cannot manage material or codes or read private state', async () => {
  for (const session of [member, impersonator, anon]) {
    for (const [name, args] of [
      ['study_publish', material('51000000-0000-4000-8000-000000000001')],
      ['study_set_published', { p_id: '51000000-0000-4000-8000-000000000001', p_published: false }],
      ['pro_generate_codes', { p_count: 1, p_label: 'Unauthorized' }],
      ['pro_codes', {}],
      ['pro_revoke_code', { p_id: '51000000-0000-4000-8000-000000000002' }],
    ]) await assert.rejects(rpc(session, name, args), /permission|owner/i);
    for (const table of ['study_owners', 'study_materials', 'pro_codes', 'pro_memberships', 'pro_redemption_attempts']) {
      await assert.rejects(queryAs(db, session, `select * from routinee_internal.${table}`), /permission denied/i);
    }
    await assert.rejects(queryAs(db, session, 'insert into routinee_internal.study_owners (user_id) values ($1)', [session.id || member.id]), /permission denied/i);
  }
  for (const name of ['study_file', 'pro_redeem']) {
    await assert.rejects(rpc(anon, name, name === 'study_file' ? { p_id: '51000000-0000-4000-8000-000000000001' } : { p_code: 'anything' }), /permission denied/i);
  }
});

test('code generation returns secrets once, stores only their digests, and validates batch limits', async () => {
  for (const count of [0, -1, 51, null]) await assert.rejects(generate(count), /between 1 and 50/i);
  const codes = await generate(3, 'November class');
  assert.equal(codes.length, 3);
  assert.equal(new Set(codes.map(value => value.code)).size, 3);
  const listed = await rpc(owner, 'pro_codes');
  for (const code of codes) {
    assert.match(code.code, /^RTN-[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}$/);
    assert.equal(code.label, 'November class');
    assert.ok(code.hint.endsWith(code.code.slice(-4)));
    const { rows: [stored] } = await db.query('select row_to_json(c) as value from routinee_internal.pro_codes c where id = $1', [code.id]);
    const text = JSON.stringify(stored.value);
    assert.equal(text.includes(code.code), false);
    assert.equal(text.includes(code.code.replaceAll('-', '')), false);
    assert.equal(stored.value.code_digest, createHash('sha256').update(code.code.replaceAll('-', '')).digest('hex'));
    const summary = listed.find(value => value.id === code.id);
    assert.deepEqual(Object.keys(summary).sort(), ['created_at', 'hint', 'id', 'label', 'redeemed_at', 'revoked_at']);
    assert.equal(summary.redeemed_at, null);
    assert.equal(summary.revoked_at, null);
  }
});

test('simultaneous redemption has one winner and its same-account retry never extends twice', async () => {
  const [code] = await generate();
  const before = Date.now();
  const attempts = await Promise.all([redeem(member, code.code), redeem(rival, code.code)]);
  assert.equal(attempts.filter(value => value.ok).length, 1);
  const winnerIndex = attempts.findIndex(value => value.ok);
  const winner = [member, rival][winnerIndex];
  const loser = [member, rival][1 - winnerIndex];
  const until = attempts[winnerIndex].pro_until;
  assert.ok(Date.parse(until) >= before + week - 1000);
  assert.ok(Date.parse(until) <= Date.now() + week + 1000);
  const retry = await redeem(winner, code.code.toLowerCase().replaceAll('-', ' '));
  assert.equal(retry.ok, true);
  assert.equal(retry.pro_until, until);
  assert.equal((await catalog(winner)).is_pro, true);
  assert.equal((await catalog(loser)).is_pro, false);
  assert.equal((await redeem(loser, code.code)).ok, false);
});

test('different codes stack exactly seven days and an expired entitlement starts a fresh week', async () => {
  const [first, second, third] = await generate(3);
  const initial = await redeem(stacker, first.code);
  const extended = await redeem(stacker, second.code);
  assert.equal(Date.parse(extended.pro_until) - Date.parse(initial.pro_until), week);
  await db.query("update routinee_internal.pro_memberships set pro_until = clock_timestamp() - interval '1 day' where user_id = $1", [stacker.id]);
  assert.equal((await catalog(stacker)).is_pro, false);
  const before = Date.now();
  const renewed = await redeem(stacker, third.code);
  assert.ok(Date.parse(renewed.pro_until) >= before + week - 1000);
  assert.ok(Date.parse(renewed.pro_until) <= Date.now() + week + 1000);
});

test('revocation only consumes unused codes and never removes earned time', async () => {
  const [unused, applied] = await generate(2);
  await rpc(owner, 'pro_revoke_code', { p_id: unused.id });
  assert.equal((await redeem(expired, unused.code)).ok, false);
  const earned = await redeem(expired, applied.code);
  assert.equal(earned.ok, true);
  await assert.rejects(rpc(owner, 'pro_revoke_code', { p_id: applied.id }), /unused/i);
  assert.equal((await catalog(expired)).pro_until, earned.pro_until);
});

test('ten invalid attempts commit and throttle even a valid eleventh code until the window expires', async () => {
  const [valid] = await generate();
  const invalid = [];
  for (let i = 0; i < 10; i++) invalid.push(await redeem(throttled, `invalid-${i}`));
  assert.ok(invalid.every(value => value.ok === false));
  assert.equal(new Set(invalid.map(value => value.message)).size, 1);
  const blocked = await redeem(throttled, valid.code);
  assert.equal(blocked.ok, false);
  assert.match(blocked.message, /many|later|minute/i);
  const { rows: [{ count }] } = await db.query('select count(*)::integer as count from routinee_internal.pro_redemption_attempts where user_id = $1', [throttled.id]);
  assert.equal(count, 10);
  await db.query("update routinee_internal.pro_redemption_attempts set attempted_at = clock_timestamp() - interval '16 minutes' where user_id = $1", [throttled.id]);
  assert.equal((await redeem(throttled, valid.code)).ok, true);
});

test('signed-in catalog shows published metadata while current Pro and owners alone can fetch files', async () => {
  const published = '52000000-0000-4000-8000-000000000001';
  const draft = '52000000-0000-4000-8000-000000000002';
  assert.equal(await rpc(owner, 'study_publish', material(published)), published);
  await rpc(owner, 'study_publish', material(draft, { p_title: 'Private draft', p_filename: 'draft.pdf' }));
  await rpc(owner, 'study_set_published', { p_id: draft, p_published: false });
  const freeCatalog = await catalog(impersonator);
  assert.equal(freeCatalog.materials.length, 1);
  const [visible] = freeCatalog.materials;
  assert.deepEqual(Object.keys(visible).sort(), ['bytes', 'created_at', 'description', 'filename', 'id', 'published', 'subject', 'title']);
  assert.equal(visible.title, 'Calculus notes');
  assert.equal(visible.bytes, 180);
  assert.equal(visible.published, true);
  assert.equal((await catalog(owner)).materials.length, 2);
  await assert.rejects(rpc(impersonator, 'study_file', { p_id: published }), /access|available|pro/i);
  assert.deepEqual(await rpc(owner, 'study_file', { p_id: draft }), { storage_path: `materials/${draft}.pdf`, filename: 'draft.pdf', bytes: 180 });
  assert.deepEqual(await rpc(stacker, 'study_file', { p_id: published }), { storage_path: `materials/${published}.pdf`, filename: 'calculus.pdf', bytes: 180 });
  await assert.rejects(rpc(stacker, 'study_file', { p_id: draft }), /access|available/i);
  await db.query("update routinee_internal.pro_memberships set pro_until = clock_timestamp() - interval '1 second' where user_id = $1", [stacker.id]);
  await assert.rejects(rpc(stacker, 'study_file', { p_id: published }), /access|available|pro/i);
  assert.equal((await catalog(stacker)).materials.length, 1);
  await rpc(owner, 'study_set_published', { p_id: published, p_published: false });
  assert.equal((await catalog(impersonator)).materials.length, 0);
  await rpc(owner, 'study_publish', material(draft, { p_title: 'Published revision', p_filename: 'revision.pdf' }));
  assert.equal((await catalog(impersonator)).materials[0].title, 'Published revision');
});

test('material metadata validation prevents invalid paths, empty titles and oversized PDFs', async () => {
  for (const overrides of [{ p_id: null }, { p_title: ' ' }, { p_bytes: 0 }, { p_bytes: 20971521 }, { p_filename: '../escape.pdf' }, { p_filename: 'notes.txt' }, { p_description: 'a'.repeat(2001) }]) {
    await assert.rejects(rpc(owner, 'study_publish', material('53000000-0000-4000-8000-000000000001', overrides)), /valid|pdf|size|title|filename/i);
  }
  const withoutSubject = '53000000-0000-4000-8000-000000000002';
  assert.equal(await rpc(owner, 'study_publish', material(withoutSubject, { p_subject: '', p_description: 'a'.repeat(2000) })), withoutSubject);
  assert.equal((await catalog(owner)).materials.find(value => value.id === withoutSubject).subject, '');
  await assert.rejects(rpc(owner, 'study_set_published', { p_id: '53000000-0000-4000-8000-000000000001', p_published: null }), /valid|publication/i);
});
