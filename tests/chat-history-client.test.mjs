import assert from 'node:assert/strict';
import test from 'node:test';

let history;
try { history = await import('../src/lib/coach-history.ts'); }
catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
const planId = '56013072-08eb-4808-9f3c-c33972817141';
const result = { reply: 'Study one chapter.', remaining: 0, resets_at: '2026-11-24T00:00:00Z', context: { from: '2026-11-09', to: '2026-12-23', timezone: 'UTC', limited: false }, plan: { id: planId, tasks: [{ title: 'Study', date: '2026-11-23', end_time: '18:00' }] } };

test('saved chat hydration preserves questions, stable plans and already-applied counts', () => {
  assert.equal(typeof history?.hydrateCoachChat, 'function');
  const hydrated = history.hydrateCoachChat({ turns: [{ id: 'first', question: 'Help me study', state: 'complete', result, applied_count: 1 }, { id: 'next', question: 'What next?', state: 'pending', result: null, applied_count: null }] });
  assert.deepEqual(hydrated.messages.map(message => [message.role, message.content]), [['user', 'Help me study'], ['assistant', 'Study one chapter.'], ['user', 'What next?']]);
  assert.equal(hydrated.messages[1].plan.id, planId);
  assert.equal(hydrated.messages[1].plan.appliedCount, 1);
  assert.equal(hydrated.pendingTurn, 'next');
  assert.equal(hydrated.failedTurn, null);
  assert.deepEqual(hydrated.context, result.context);
});

test('failed saved turns expose an explicit retry without inventing an assistant answer', () => {
  assert.equal(typeof history?.hydrateCoachChat, 'function');
  const hydrated = history.hydrateCoachChat({ turns: [{ id: 'failed', question: 'Try this question', state: 'failed', result: null, applied_count: null }] });
  assert.equal(hydrated.messages.length, 1);
  assert.equal(hydrated.failedTurn.id, 'failed');
  assert.equal(hydrated.pendingTurn, null);
});

test('follow-up histories strip all persistence and plan metadata and respect the full new request byte bound', () => {
  assert.equal(typeof history?.boundedCoachHistory, 'function');
  const messages = Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: '界'.repeat(6000), turnId: 'private-id', plan: result.plan, state: 'complete' }));
  const fields = { message: 'Help me', language: 'ar', include_plan: true, conversation_id: planId, request_id: planId, retry_of: planId };
  const bounded = history.boundedCoachHistory(messages, fields);
  assert.ok(new TextEncoder().encode(JSON.stringify({ ...fields, history: bounded })).byteLength <= 32768);
  assert.ok(bounded.length < 6);
  assert.ok(bounded.every(message => Object.keys(message).sort().join(',') === 'content,role'));
});
