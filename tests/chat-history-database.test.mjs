import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addAccount, callRpc, connectDatabase, queryAs } from './support/database.mjs';

const id = (prefix, n) => `${prefix}000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const account = n => ({ role: 'authenticated', id: id('76', n) });
const [member, other, capped, longChat, planner, sorting] = Array.from({ length: 6 }, (_, n) => account(n + 1));
const chat = n => id('77', n);
const turn = n => id('78', n);
const plan = n => id('79', n);
const anon = { role: 'anon' };
const service = { role: 'service_role' };
const code = value => error => error.code === value;
let db, day, reset;
const rpc = (session, name, args = {}) => callRpc(db, session, name, args);
const list = user => rpc(user, 'coach_chats');
const get = (user, conversation) => rpc(user, 'coach_chat', { p_chat: conversation });
const begin = (user, conversation, request, question, retry = null, session = service, allowNew = true) => rpc(session, 'coach_chat_begin', {
  p_user: user?.id ?? null, p_chat: conversation, p_turn: request, p_question: question, p_retry_turn: retry, p_allow_new: allowNew,
});
const finish = (user, conversation, request, result, session = service) => rpc(session, 'coach_chat_finish', {
  p_user: user?.id ?? null, p_chat: conversation, p_turn: request, p_result: JSON.stringify(result),
});
const fail = (user, conversation, request) => rpc(service, 'coach_chat_fail', { p_user: user.id, p_chat: conversation, p_turn: request });
const pin = (user, conversation, value, expected = user.id) => rpc(user, 'coach_chat_pin', { p_chat: conversation, p_pinned: value, p_expected_user: expected });
const remove = (user, conversation, expected = user.id) => rpc(user, 'coach_chat_delete', { p_chat: conversation, p_expected_user: expected });
const result = (reply = 'A private saved answer.', proposed = null) => ({
  reply, remaining: 0, resets_at: reset, context: { from: day, to: day, timezone: 'UTC', limited: false },
  ...(proposed ? { plan: proposed } : {}),
});

before(async () => {
  db = await connectDatabase();
  ({ day, reset } = (await db.query("select (clock_timestamp() at time zone 'UTC')::date::text as day, (((clock_timestamp() at time zone 'UTC')::date + 1)::timestamp at time zone 'UTC')::text as reset")).rows[0]);
  for (const user of [member, other, capped, longChat, planner, sorting]) {
    await addAccount(db, { id: user.id, email: `history-${user.id}@example.test` });
    await rpc(user, 'save_settings', { p_data: { display_name: 'Private member', timezone: 'UTC', sound: false } });
  }
});
after(async () => { await db?.close(); });

test('chat RPC grants separate own-account readers from verified server writers', async () => {
  for (const [name, args] of [
    ['coach_chats', {}], ['coach_chat', { p_chat: chat(1) }],
    ['coach_chat_pin', { p_chat: chat(1), p_pinned: true, p_expected_user: member.id }],
    ['coach_chat_delete', { p_chat: chat(1), p_expected_user: member.id }],
  ]) {
    for (const session of [anon, service]) await assert.rejects(rpc(session, name, args), code('42501'));
    await assert.rejects(rpc({ role: 'authenticated' }, name, args), code('28000'));
  }
  for (const session of [anon, member, other, { role: 'authenticated' }]) {
    await assert.rejects(begin(member, chat(1), turn(1), 'Question', null, session), code('42501'));
    await assert.rejects(finish(member, chat(1), turn(1), result(), session), code('42501'));
    await assert.rejects(rpc(session, 'coach_chat_fail', { p_user: member.id, p_chat: chat(1), p_turn: turn(1) }), code('42501'));
  }
  await assert.rejects(begin(null, chat(1), turn(1), 'Question'), code('42501'));
  await assert.rejects(begin(account(999), chat(1), turn(1), 'Question'), code('42501'));
  assert.deepEqual(await list(member), []);
});

test('begin and finish are idempotent, owner-bound, and never insert a second live pending question', async () => {
  const question = `  ${'Study '.repeat(20)}  `;
  const value = await begin(member, chat(1), turn(1), question, null, { ...service, id: other.id });
  assert.deepEqual(value, { state: 'new', result: null, history: [] });
  const listed = await list(member);
  assert.equal(listed.length, 1);
  assert.deepEqual(Object.keys(listed[0]).sort(), ['created_at', 'id', 'pinned', 'title', 'turn_count', 'updated_at']);
  assert.equal(listed[0].title, question.trim().slice(0, 80));
  assert.equal(listed[0].turn_count, 1);
  assert.equal(listed[0].pinned, false);
  assert.deepEqual(await list(other), []);
  assert.equal((await begin(member, chat(1), turn(1), question.trim())).state, 'pending');
  await assert.rejects(begin(member, chat(1), turn(1), 'Changed question'), code('22023'));
  await assert.rejects(begin(member, chat(2), turn(1), question), code('42501'));
  await assert.rejects(begin(other, chat(1), turn(2), 'Other member'), code('42501'));
  await assert.rejects(get(other, chat(1)), code('42501'));
  const blocked = await begin(member, chat(1), turn(2), 'While another request is running');
  assert.equal(blocked.state, 'pending');
  assert.equal((await get(member, chat(1))).turns.length, 1);
  const answer = result();
  assert.equal(await finish(member, chat(1), turn(1), answer), true);
  assert.equal(await finish(member, chat(1), turn(1), answer), true);
  await assert.rejects(finish(member, chat(1), turn(1), result('Changed answer')), code('22023'));
  await assert.rejects(finish(other, chat(1), turn(1), answer), code('42501'));
  await fail(member, chat(1), turn(1));
  assert.deepEqual(await begin(member, chat(1), turn(1), question), { state: 'complete', result: answer, history: [] });
  assert.deepEqual(await begin(member, chat(1), turn(1), question, null, service, false), { state: 'complete', result: answer, history: [] });
  const saved = await get(member, chat(1));
  assert.deepEqual(Object.keys(saved).sort(), ['created_at', 'id', 'limit', 'pinned', 'title', 'turns', 'updated_at']);
  assert.equal(saved.limit, 100);
  assert.deepEqual(saved.turns.map(({ id, question, state, result, applied_count }) => ({ id, question, state, result, applied_count })), [
    { id: turn(1), question: question.trim(), state: 'complete', result: answer, applied_count: null },
  ]);
});

test('blocked new requests store no chat or question while existing pending and failed requests retain their state', async () => {
  const beforeChats = (await db.query('select count(*)::int as n from routinee_internal.coach_conversations')).rows[0].n;
  const beforeTurns = (await db.query('select count(*)::int as n from routinee_internal.coach_conversation_turns')).rows[0].n;
  assert.deepEqual(await begin(member, chat(8), turn(8), 'Unavailable inference', null, service, false), { state: 'blocked', result: null, history: [] });
  assert.equal((await db.query('select count(*)::int as n from routinee_internal.coach_conversations')).rows[0].n, beforeChats);
  assert.equal((await db.query('select count(*)::int as n from routinee_internal.coach_conversation_turns')).rows[0].n, beforeTurns);
  await begin(member, chat(8), turn(8), 'Unavailable inference');
  assert.equal((await begin(member, chat(8), turn(8), 'Unavailable inference', null, service, false)).state, 'pending');
  assert.equal((await begin(member, chat(8), turn(9), 'A denied different request', null, service, false)).state, 'blocked');
  await fail(member, chat(8), turn(8));
  assert.equal((await begin(member, chat(8), turn(8), 'Unavailable inference', null, service, false)).state, 'failed');
  assert.equal((await begin(member, chat(8), turn(9), 'Unavailable inference', turn(8), service, false)).state, 'blocked');
  assert.equal((await get(member, chat(8))).turns[0].id, turn(8), 'denied retries do not retire the original failed question');
});

test('history contains only the last six completed own messages before the current question, in transcript order', async () => {
  for (let i = 10; i < 14; i++) {
    await begin(member, chat(10), turn(i), `Question ${i}`);
    await finish(member, chat(10), turn(i), result(`Answer ${i}`));
  }
  await begin(member, chat(10), turn(14), 'Failed question is excluded');
  await fail(member, chat(10), turn(14));
  const value = await begin(member, chat(10), turn(15), 'Current question is excluded');
  assert.deepEqual(value.history, [
    { role: 'user', content: 'Question 11' }, { role: 'assistant', content: 'Answer 11' },
    { role: 'user', content: 'Question 12' }, { role: 'assistant', content: 'Answer 12' },
    { role: 'user', content: 'Question 13' }, { role: 'assistant', content: 'Answer 13' },
  ]);
  const oldCached = await begin(member, chat(10), turn(11), 'Question 11');
  assert.deepEqual(oldCached.history, [{ role: 'user', content: 'Question 10' }, { role: 'assistant', content: 'Answer 10' }]);
  assert.equal(JSON.stringify(value.history).includes(other.id), false);
  await fail(member, chat(10), turn(15));
});

test('explicit retry atomically replaces a failed question and stale pending requests become retryable after five minutes', async () => {
  await begin(member, chat(20), turn(20), 'Retry this exact question');
  await fail(member, chat(20), turn(20));
  await assert.rejects(begin(member, chat(20), turn(21), 'Changed question', turn(20)), code('22023'));
  await assert.rejects(begin(member, chat(20), turn(21), 'Retry this exact question', turn(14)), code('42501'));
  assert.equal((await begin(member, chat(20), turn(21), 'Retry this exact question', turn(20))).state, 'new');
  assert.equal((await begin(member, chat(20), turn(21), 'Retry this exact question', turn(20))).state, 'pending');
  await assert.rejects(begin(member, chat(20), turn(21), 'Retry this exact question'), code('22023'));
  assert.equal((await get(member, chat(20))).turns.length, 1);
  assert.equal((await get(member, chat(20))).turns[0].id, turn(21));
  assert.equal(await finish(member, chat(20), turn(20), result('Late old answer')), false);
  await assert.rejects(begin(member, chat(20), turn(20), 'Retry this exact question'), code('42501'));
  await db.query("update routinee_internal.coach_conversation_turns set created_at = clock_timestamp() - interval '6 minutes' where id = $1", [turn(21)]);
  assert.equal((await get(member, chat(20))).turns[0].state, 'failed');
  assert.equal(await finish(member, chat(20), turn(21), result('Expired pending answer')), false);
  assert.equal((await begin(member, chat(20), turn(22), 'Retry this exact question', turn(21))).state, 'new');
  assert.equal(await finish(member, chat(20), turn(22), result('Recovered answer')), true);
  assert.equal((await get(member, chat(20))).turns.length, 1);
  await assert.rejects(begin(member, chat(20), turn(23), 'Retry this exact question', turn(22)), code('22023'));
  const retired = (await db.query('select question, question_hash, result from routinee_internal.coach_conversation_turns where id = $1', [turn(20)])).rows[0];
  assert.deepEqual(retired, { question: '', question_hash: '0'.repeat(64), result: null });
});

test('pin sorting leaves activity timestamps unchanged, and deletion clears content without allowing late resurrection', async () => {
  for (const n of [30, 31]) { await begin(sorting, chat(n), turn(n), `Sort ${n}`); await fail(sorting, chat(n), turn(n)); }
  await db.query("update routinee_internal.coach_conversations set updated_at = clock_timestamp() - interval '1 day' where id = $1", [chat(30)]);
  const oldUpdated = (await get(sorting, chat(30))).updated_at;
  await pin(sorting, chat(30), true);
  assert.deepEqual((await list(sorting)).map(item => item.id), [chat(30), chat(31)]);
  assert.equal((await get(sorting, chat(30))).updated_at, oldUpdated);
  await pin(sorting, chat(30), false);
  assert.deepEqual((await list(sorting)).map(item => item.id), [chat(31), chat(30)]);
  for (const expected of [null, other.id]) {
    await assert.rejects(pin(sorting, chat(30), true, expected), code('42501'));
    await assert.rejects(remove(sorting, chat(30), expected), code('42501'));
  }
  await assert.rejects(pin(other, chat(30), true), code('42501'));
  await assert.rejects(remove(other, chat(30)), code('42501'));
  await assert.rejects(pin(sorting, chat(30), null), code('22023'));
  await begin(sorting, chat(32), turn(32), 'Pending content to delete');
  await remove(sorting, chat(32));
  await remove(sorting, chat(32));
  assert.equal(await finish(sorting, chat(32), turn(32), result('Late after deletion')), false);
  await fail(sorting, chat(32), turn(32));
  await assert.rejects(begin(sorting, chat(32), turn(33), 'Never recreated'), code('42501'));
  await assert.rejects(get(sorting, chat(32)), code('42501'));
  assert.equal((await list(sorting)).some(item => item.id === chat(32)), false);
  assert.deepEqual((await db.query('select title, pinned from routinee_internal.coach_conversations where id = $1', [chat(32)])).rows, [{ title: '', pinned: false }]);
  assert.deepEqual((await db.query('select question, question_hash, result from routinee_internal.coach_conversation_turns where conversation_id = $1', [chat(32)])).rows, [{ question: '', question_hash: '0'.repeat(64), result: null }]);
  await remove(sorting, chat(39));
  await assert.rejects(begin(sorting, chat(39), turn(39), 'A late begin after deleting an unknown request'), code('42501'));
  await assert.rejects(begin(other, chat(32), turn(32), 'Pending content to delete'), code('42501'));
});

test('question validation and fifty-chat cap reject without silently deleting conversations, while deletion frees a slot', async () => {
  for (const question of [null, '', '   ', 'x'.repeat(1501)]) await assert.rejects(begin(capped, chat(100), turn(100), question), code('22023'));
  await assert.rejects(begin(capped, null, turn(100), 'Question'), code('22023'));
  await assert.rejects(begin(capped, chat(100), null, 'Question'), code('22023'));
  assert.deepEqual(await list(capped), []);
  for (let i = 100; i < 150; i++) { await begin(capped, chat(i), turn(i), `Chat ${i}`); await fail(capped, chat(i), turn(i)); }
  assert.equal((await list(capped)).length, 50);
  await assert.rejects(begin(capped, chat(150), turn(150), 'Exceeds saved chats'), /limit of 50 saved chats/);
  assert.equal((await begin(capped, chat(100), turn(100), 'Chat 100')).state, 'failed');
  await remove(capped, chat(100));
  assert.equal((await begin(capped, chat(150), turn(150), '界'.repeat(1500))).state, 'new');
  assert.equal((await list(capped)).length, 50);
  assert.ok((await list(capped)).some(item => item.id === chat(101)));
});

test('one hundred visible turns cap a conversation, but replacing its failed last turn does not consume a new slot', async () => {
  for (let i = 200; i < 300; i++) {
    await begin(longChat, chat(200), turn(i), `Question ${i}`);
    if (i < 299) await finish(longChat, chat(200), turn(i), result(`Answer ${i}`));
    else await fail(longChat, chat(200), turn(i));
  }
  assert.equal((await get(longChat, chat(200))).turns.length, 100);
  await assert.rejects(begin(longChat, chat(200), turn(300), 'Over the turn cap'), /limit of 100 questions/);
  assert.equal((await begin(longChat, chat(200), turn(298), 'Question 298')).state, 'complete');
  assert.equal((await begin(longChat, chat(200), turn(300), 'Question 299', turn(299))).state, 'new');
  await finish(longChat, chat(200), turn(300), result('Retry at capacity'));
  assert.equal((await get(longChat, chat(200))).turns.length, 100);
  assert.equal((await list(longChat))[0].turn_count, 100);
});

test('finish bounds and validates saved ReplyJSON without changing a pending turn on rejected content', async () => {
  await begin(member, chat(400), turn(400), 'Validate the reply');
  const proposed = { id: plan(400), tasks: [{ title: 'Read a chapter', date: day, end_time: '18:30' }] };
  const invalid = [null, [], {}, { ...result(), reply: '' }, { ...result(), remaining: -1 },
    { ...result(), context: { ...result().context, items: [{ title: 'Do not save snapshot' }] } },
    { ...result(), history: [{ role: 'user', content: 'Do not save caller input history' }] },
    { ...result(), resets_at: 'not a timestamp' }, { ...result(), context: { ...result().context, from: '2026-02-30' } },
    { ...result(), context: { ...result().context, limited: 'false' } }, { ...result(), context: { ...result().context, timezone: 'Not/AZone' } },
    result('Bad plan', { ...proposed, id: 'not-a-uuid' }), result('Bad plan', { ...proposed, tasks: [{ ...proposed.tasks[0], end_time: '24:00' }] }),
    result('Bad plan', { ...proposed, tasks: Array.from({ length: 7 }, () => proposed.tasks[0]) }), result('x'.repeat(33000)),
  ];
  for (const value of invalid) await assert.rejects(finish(member, chat(400), turn(400), value), code('22023'));
  assert.equal((await get(member, chat(400))).turns[0].state, 'pending');
  const bounded = result('界'.repeat(8000), proposed);
  assert.equal(await finish(member, chat(400), turn(400), bounded), true);
  assert.deepEqual((await get(member, chat(400))).turns[0].result, bounded);
  assert.equal(await finish(member, chat(404), turn(404), bounded), false);
});

test('concurrent begin retries admit one new turn and competing finish payloads cannot overwrite the winner', async () => {
  const starts = await Promise.all(Array.from({ length: 4 }, () => begin(other, chat(500), turn(500), 'Only infer once')));
  assert.equal(starts.filter(value => value.state === 'new').length, 1);
  assert.equal(starts.filter(value => value.state === 'pending').length, 3);
  assert.equal((await get(other, chat(500))).turns.length, 1);
  const answer = result('Only save once');
  assert.deepEqual(await Promise.all([finish(other, chat(500), turn(500), answer), finish(other, chat(500), turn(500), answer)]), [true, true]);
  await assert.rejects(finish(other, chat(500), turn(500), result('A different contender')), code('22023'));
  assert.equal((await get(other, chat(500))).turns[0].result.reply, 'Only save once');
});

test('applied_count joins only the owner plan ledger, and deleting a chat preserves approved tasks and application records', async () => {
  const tasks = [{ title: 'Approved saved plan', date: day, end_time: '18:00' }, { title: 'Second approved task', date: day, end_time: '19:00' }];
  for (const n of [600, 601]) {
    await begin(planner, chat(n), turn(n), 'Make a reviewable plan');
    await finish(planner, chat(n), turn(n), result('Review these suggestions.', { id: plan(n), tasks }));
  }
  assert.equal((await get(planner, chat(600))).turns[0].applied_count, null);
  await rpc(other, 'coach_apply_plan', { p_request: plan(600), p_tasks: JSON.stringify(tasks), p_expected_user: other.id });
  assert.equal((await get(planner, chat(600))).turns[0].applied_count, null, 'another account application must never annotate this transcript');
  const applied = await rpc(planner, 'coach_apply_plan', { p_request: plan(601), p_tasks: JSON.stringify(tasks), p_expected_user: planner.id });
  assert.equal((await get(planner, chat(601))).turns[0].applied_count, 2);
  await remove(planner, chat(601));
  assert.equal((await queryAs(db, planner, 'select id from public.occurrences where id = any($1::uuid[])', [applied.created_ids])).rows.length, 2);
  assert.deepEqual(await rpc(planner, 'coach_apply_plan', { p_request: plan(601), p_tasks: JSON.stringify(tasks), p_expected_user: planner.id }), { ...applied, already_applied: true });
});

test('chat tables and helpers are private and reading, pinning and deletion do not consume AI quota or revive retired Study', async () => {
  const tables = ['coach_conversations', 'coach_conversation_turns'];
  const flags = (await db.query("select relname, relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'routinee_internal' and c.relname = any($1::text[])", [tables])).rows;
  assert.equal(flags.length, 2);
  assert.ok(flags.every(row => row.relrowsecurity));
  for (const session of [anon, member, other, service]) for (const table of tables) {
    await assert.rejects(queryAs(db, session, `select * from routinee_internal.${table}`), code('42501'));
    await assert.rejects(queryAs(db, session, `delete from routinee_internal.${table}`), code('42501'));
  }
  for (const user of [member, other, planner]) assert.equal((await rpc(user, 'coach_status')).remaining, 1);
  assert.equal((await db.query('select count(*)::int as n from routinee_internal.coach_member_usage')).rows[0].n, 0);
  await assert.rejects(rpc(member, 'study_catalog'), code('42501'));
  assert.deepEqual(await rpc(member, 'pro_status'), { is_owner: false, is_pro: false, pro_until: null });
});
