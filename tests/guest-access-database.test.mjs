import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addAccount, callRpc, connectDatabase } from './support/database.mjs';

const guest = { role: 'authenticated', id: '89000000-0000-4000-8000-000000000001' };
const member = { role: 'authenticated', id: '89000000-0000-4000-8000-000000000002' };
let db;

before(async () => {
  db = await connectDatabase();
  await addAccount(db, { id: guest.id, email: null, isAnonymous: true });
  await addAccount(db, { id: member.id, email: 'member@example.test' });
});

after(async () => { await db?.close(); });

test('guest can use a private planner but cannot open Weekly Review', async () => {
  const workspace = await callRpc(db, guest, 'workspace', { p_from: '2026-12-07', p_to: '2026-12-07' });
  assert.deepEqual(workspace.items, []);
  await assert.rejects(
    callRpc(db, guest, 'weekly_review', { p_week: '2026-12-07', p_timezone: 'UTC' }),
    /Create an account to use Weekly Review/,
  );
  const memberReview = await callRpc(db, member, 'weekly_review', { p_week: '2026-12-07', p_timezone: 'UTC' });
  assert.deepEqual(memberReview.completed, []);
});

test('guest cannot redeem a Pro code', async () => {
  await assert.rejects(callRpc(db, guest, 'pro_redeem', { p_code: 'RTN-NOT-A-CODE' }), /Create an account to use Pro/);
});
