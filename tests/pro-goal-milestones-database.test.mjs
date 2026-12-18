import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addAccount, callRpc, connectDatabase } from './support/database.mjs';

const member = { role: 'authenticated', id: 'a1000000-0000-4000-8000-000000000001' };
const other = { role: 'authenticated', id: 'a1000000-0000-4000-8000-000000000002' };
let db;
before(async () => {
  db = await connectDatabase();
  await addAccount(db, { id: member.id, email: 'milestones@example.test' });
  await addAccount(db, { id: other.id, email: 'other-milestones@example.test' });
});
after(async () => { await db?.close(); });
const rpc = (user, name, args = {}) => callRpc(db, user, name, args);

test('Pro goal starting values stay stable across progress updates and reset on target edits', async () => {
  const data = { title: 'Read pages', target: 100, unit: 'pages', current: 20, target_date: '2027-04-01' };
  const id = await rpc(member, 'save_goal', { p_id: null, p_data: data });
  await assert.rejects(rpc(member, 'goal_milestone_state'), error => error.code === '42501');
  await db.query('insert into routinee_internal.pro_memberships(user_id, pro_until) values ($1, clock_timestamp() + interval \'7 days\')', [member.id]);
  let [state] = await rpc(member, 'goal_milestone_state');
  assert.equal(state.goal_id, id);
  assert.equal(Number(state.start_value), 20);
  const started = state.started_on;
  await rpc(member, 'save_goal', { p_id: id, p_data: { ...data, current: 30 } });
  [state] = await rpc(member, 'goal_milestone_state');
  assert.equal(Number(state.start_value), 20);
  assert.equal(state.started_on.toISOString(), started.toISOString());
  await rpc(member, 'save_goal', { p_id: id, p_data: { ...data, current: 30, target: 120 } });
  [state] = await rpc(member, 'goal_milestone_state');
  assert.equal(Number(state.start_value), 30);
  assert.equal(state.started_on.toISOString(), started.toISOString());
  assert.deepEqual(await rpc(other, 'workspace', { p_from: '2026-11-30', p_to: '2026-11-30' }).then(data => data.goals), []);
});
