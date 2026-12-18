import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addAccount, callRpc, connectDatabase } from './support/database.mjs';

const owner = { role: 'authenticated', id: '50000000-0000-4000-8000-000000000001' };
const member = { role: 'authenticated', id: '50000000-0000-4000-8000-000000000002' };
const other = { role: 'authenticated', id: '50000000-0000-4000-8000-000000000003' };
let db;

function rpc(user, name, args = {}) { return callRpc(db, user, name, args); }
function workspace(user) { return rpc(user, 'workspace', { p_from: '2026-11-19', p_to: '2026-11-20' }); }
function personal({ boards, ...data }) { return data; }
async function makeBoard(name) {
  const id = await rpc(owner, 'board_create', { p_name: name, p_timezone: 'UTC' });
  const invite = await rpc(owner, 'board_invite', { p_board: id, p_action: 'get' });
  return { id, invite };
}

before(async () => {
  db = await connectDatabase();
  for (const [user, name] of [[owner, 'Owner'], [member, 'Member'], [other, 'Other']]) {
    await addAccount(db, { id: user.id, email: `exit-${name.toLowerCase()}@example.test`, metadata: { display_name: name } });
    await rpc(user, 'save_settings', { p_data: { display_name: name, timezone: 'UTC', sound: false } });
    const goal = await rpc(user, 'save_goal', { p_id: null, p_data: { title: `${name} goal`, target: 10, current: 0, unit: 'hours', target_date: null } });
    await rpc(user, 'save_item', { p_id: null, p_scope: 'series', p_data: {
      kind: 'task', title: `${name} private task`, date: '2026-11-19', start_time: null,
      end_time: '18:00', timezone: 'UTC', notes: 'Private notes', location: '', category: '',
      reminder: null, repeat: 'none', weekdays: [], repeat_until: null, goal_id: goal, goal_amount: 1,
    } });
    const task = (await workspace(user)).items[0];
    await rpc(user, 'complete_task', { p_id: task.id, p_complete: true });
  }
});
after(async () => { await db?.close(); });

test('a member leaves only their membership and can rejoin with a fresh scoring start', async () => {
  const board = await makeBoard('Members can leave');
  await rpc(member, 'invite_join', { p_token: board.invite });
  await rpc(other, 'invite_join', { p_token: board.invite });
  await db.query("update public.board_members set joined_at = clock_timestamp() - interval '1 day' where board_id = $1 and user_id = $2", [board.id, member.id]);
  const before = await Promise.all([owner, member, other].map(async user => personal(await workspace(user))));
  assert.equal((await rpc(member, 'board_scores', { p_board: board.id, p_weekly: false })).find(row => row.is_me).score, 10);
  await rpc(member, 'board_leave', { p_board: board.id });
  await rpc(member, 'board_leave', { p_board: board.id });
  assert.equal((await workspace(member)).boards.some(entry => entry.id === board.id), false);
  await assert.rejects(rpc(member, 'board_scores', { p_board: board.id, p_weekly: false }));
  const remaining = await db.query('select user_id from public.board_members where board_id = $1', [board.id]);
  assert.deepEqual(new Set(remaining.rows.map(row => row.user_id)), new Set([owner.id, other.id]));
  const after = await Promise.all([owner, member, other].map(async user => personal(await workspace(user))));
  assert.deepEqual(after, before);
  await rpc(member, 'invite_join', { p_token: board.invite });
  assert.equal((await rpc(member, 'board_scores', { p_board: board.id, p_weekly: false })).find(row => row.is_me).score, 0);
});

test('owners must delete their board rather than leave it without an owner', async () => {
  const board = await makeBoard('Owner stays responsible');
  await assert.rejects(rpc(owner, 'board_leave', { p_board: board.id }), /owner|delete/i);
  assert.ok((await workspace(owner)).boards.some(entry => entry.id === board.id && entry.is_owner));
  assert.equal((await db.query('select count(*)::integer as n from public.board_members where board_id = $1 and user_id = $2', [board.id, owner.id])).rows[0].n, 1);
});

test('only the board owner deletes the board, all memberships and invite while preserving personal data', async () => {
  const keep = await makeBoard('Keep this leaderboard');
  const board = await makeBoard('Delete this leaderboard');
  await rpc(member, 'invite_join', { p_token: board.invite });
  await rpc(other, 'invite_join', { p_token: board.invite });
  const before = await Promise.all([owner, member, other].map(async user => personal(await workspace(user))));
  await assert.rejects(rpc(member, 'board_delete', { p_board: board.id }), error => error.code === '42501');
  await assert.rejects(rpc(other, 'board_delete', { p_board: board.id }), error => error.code === '42501');
  await rpc(owner, 'board_delete', { p_board: board.id });
  await rpc(owner, 'board_delete', { p_board: board.id });
  for (const table of ['boards', 'board_members', 'board_invites']) {
    const column = table === 'boards' ? 'id' : 'board_id';
    assert.equal((await db.query(`select count(*)::integer as n from public.${table} where ${column} = $1`, [board.id])).rows[0].n, 0);
  }
  assert.equal(await rpc({ role: 'anon' }, 'invite_preview', { p_token: board.invite }), null);
  await assert.rejects(rpc(member, 'invite_join', { p_token: board.invite }));
  await assert.rejects(rpc(owner, 'board_scores', { p_board: board.id, p_weekly: false }));
  assert.ok((await workspace(owner)).boards.some(entry => entry.id === keep.id));
  assert.deepEqual(await Promise.all([owner, member, other].map(async user => personal(await workspace(user)))), before);
});

test('anonymous calls, missing user identity and null targets cannot remove leaderboard data', async () => {
  const board = await makeBoard('Protected target');
  for (const name of ['board_leave', 'board_delete']) {
    await assert.rejects(rpc({ role: 'anon' }, name, { p_board: board.id }), error => error.code === '42501');
    await assert.rejects(rpc({ role: 'authenticated' }, name, { p_board: board.id }), error => error.code === '28000');
    await assert.rejects(rpc(owner, name, { p_board: null }), error => error.code === '22023');
  }
  assert.equal((await db.query('select count(*)::integer as n from public.boards where id = $1', [board.id])).rows[0].n, 1);
});
