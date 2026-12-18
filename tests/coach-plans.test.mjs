import assert from 'node:assert/strict';
import test from 'node:test';
import { handleCoach } from '../src/lib/server/coach.ts';

const origin = 'https://routinee.site';
const config = { projectUrl: 'https://plan-fixture.supabase.co', publishableKey: 'fixture-public', serviceKey: 'fixture-service' };
const today = '2026-11-21';
const task = { title: 'Review chapter one', date: today, end_time: '18:00' };
function fixture(output = 'Start with one small task.') {
  const calls = [], generations = [];
  return {
    calls, generations,
    ai: { async run(model, input) { generations.push({ model, input }); return { response: output }; } },
    async send(url, init = {}) {
      const path = new URL(url).pathname;
      calls.push({ path, body: init.body && JSON.parse(init.body) });
      if (path === '/auth/v1/user') return Response.json({ id: 'member-plan-fixture' });
      if (path.endsWith('/coach_status')) return Response.json({ is_pro: false, limit: 1, remaining: 1, available: true });
      if (path.endsWith('/coach_context')) return Response.json({ today, from: '2026-11-07', to: '2026-12-21', timezone: 'Asia/Damascus', items: [], goals: [], summary: { tasks: 0, pending: 0, completed: 0, events: 0 } });
      if (path.endsWith('/coach_reserve')) return Response.json({ ok: true, limit: 1, remaining: 0 });
      assert.fail(`Generation must never save planner records: ${path}`);
    },
  };
}
function request(include_plan, extra = {}) {
  return new Request(origin + '/api/coach', { method: 'POST', headers: { origin, authorization: 'Bearer plan-member', 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'Plan a short revision session.', history: [], language: 'en', ...(include_plan === undefined ? {} : { include_plan }), ...extra }) });
}
async function run(f, include_plan, extra) { return handleCoach(request(include_plan, extra), config, f.ai, f.send); }

test('legacy omitted and false plan requests preserve plain inference and its prompt', async () => {
  const prompts = [];
  for (const flag of [undefined, false]) {
    const f = fixture(); const response = await run(f, flag);
    assert.equal(response.status, 200);
    const result = await response.json(); assert.equal(result.reply, 'Start with one small task.'); assert.equal(result.plan, undefined);
    prompts.push(f.generations[0].input);
    assert.equal(f.generations[0].input.response_format, undefined, 'legacy inference options remain unchanged');
    assert.equal(f.generations.length, 1); assert.equal(f.calls.filter(call => call.path.endsWith('/coach_reserve')).length, 1);
  }
  assert.deepEqual(prompts[0], prompts[1]);
});

test('include_plan accepts only an optional boolean before quota or inference', async () => {
  for (const flag of [null, 'true', 0, 1, {}, [], ['true']]) {
    const f = fixture(); const response = await run(f, flag);
    assert.equal(response.status, 400); assert.equal(f.generations.length, 0);
    assert.equal(f.calls.some(call => call.path.endsWith('/coach_reserve')), false);
  }
});

test('one opted-in inference returns a bounded sanitized review plan without saving it', async () => {
  const tasks = [{ ...task, title: '  Review   chapter one  ', repeat: 'daily', user_id: 'other-member' }, ...Array.from({ length: 8 }, (_, i) => ({ ...task, title: `Step ${i}` }))];
  const f = fixture(JSON.stringify({ reply: 'Review a chapter, then take a break.', tasks }));
  const response = await run(f, true); assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.reply, 'Review a chapter, then take a break.'); assert.equal(result.remaining, 0);
  assert.match(result.plan.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(result.plan.tasks.length, 6); assert.deepEqual(result.plan.tasks[0], task);
  assert.equal(f.generations.length, 1); assert.equal(f.generations[0].model, '@cf/google/gemma-4-26b-a4b-it');
  assert.equal(f.generations[0].input.max_completion_tokens, 1024);
  const format = f.generations[0].input.response_format;
  assert.equal(format?.type, 'json_schema');
  assert.equal(format.json_schema.strict, true);
  assert.deepEqual(format.json_schema.schema.required, ['reply', 'tasks']);
  assert.equal(format.json_schema.schema.additionalProperties, false);
  assert.equal(format.json_schema.schema.properties.tasks.maxItems, 6);
  assert.deepEqual(format.json_schema.schema.properties.tasks.items.required, ['title', 'date', 'end_time']);
  assert.equal(format.json_schema.schema.properties.tasks.items.additionalProperties, false);
  assert.match(f.generations[0].input.messages[0].content, /JSON/);
  assert.ok(new TextEncoder().encode(JSON.stringify(f.generations[0].input.messages)).byteLength <= 32000);
  const promptBytes = new TextEncoder().encode(JSON.stringify(f.generations[0].input.messages)).byteLength + new TextEncoder().encode(JSON.stringify(format)).byteLength;
  assert.ok(promptBytes <= 32000);
  const expectedUnits = Math.max(80, Math.ceil((promptBytes + 1024) * 9091 / 1_000_000 + (1024 + 128) * 27273 / 1_000_000) + 5);
  assert.equal(f.calls.find(call => call.path.endsWith('/coach_reserve')).body.p_units, expectedUnits, 'shared neuron reservation covers the schema and existing output ceiling');
  assert.equal(f.calls.length, 4);
});

test('malicious, impossible, oversized and far-future suggestions are dropped', async () => {
  const invalid = [
    { ...task, title: '<script>alert(1)</script>' }, { ...task, title: 'Bad\u0000title' }, { ...task, title: 'x'.repeat(141) },
    { ...task, date: '2026-02-30' }, { ...task, date: '2028-11-21' }, { ...task, end_time: '24:00' },
    { ...task, end_time: '18:00:00' }, { ...task, title: { text: 'Wrong type' } },
  ];
  for (const candidate of invalid) {
    const f = fixture(JSON.stringify({ reply: 'Check the details before planning.', tasks: [candidate] }));
    const response = await run(f, true); assert.equal(response.status, 200);
    const result = await response.json(); assert.equal(result.plan, undefined, JSON.stringify(candidate));
    assert.equal(result.reply, 'Check the details before planning.');
  }
});

test('structured formatting shares the existing byte ceiling and drops oldest follow-up text when needed', async () => {
  const f = fixture(JSON.stringify({ reply: 'Keep the next step small.', tasks: [task] }));
  const history = Array.from({ length: 5 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `Earlier message ${i} ` + 'x'.repeat(5900) }));
  const response = await run(f, true, { history });
  assert.equal(response.status, 200);
  const input = f.generations[0].input;
  const bytes = new TextEncoder().encode(JSON.stringify(input.messages)).byteLength + new TextEncoder().encode(JSON.stringify(input.response_format)).byteLength;
  assert.ok(bytes <= 32000);
  assert.ok(input.messages.length < history.length + 3, 'oldest history is discarded before the schema can exceed the input ceiling');
  assert.equal(f.generations.length, 1);
});

test('opted-in plain text and valid fenced JSON remain useful; malformed JSON is never displayed', async () => {
  const plain = fixture('Try one 20-minute study block.');
  const response = await run(plain, true); assert.equal(response.status, 200);
  assert.equal((await response.json()).reply, 'Try one 20-minute study block.');
  const fenced = fixture('```json\n' + JSON.stringify({ reply: 'ابدأ بمراجعة فصل واحد.', tasks: [{ ...task, title: 'مراجعة الفصل الأول' }] }) + '\n```');
  const ar = await run(fenced, true, { language: 'ar' }); assert.equal(ar.status, 200);
  const result = await ar.json(); assert.equal(result.plan.tasks[0].title, 'مراجعة الفصل الأول');
  assert.match(fenced.generations[0].input.messages[0].content, /Arabic/);
  for (const output of ['{"reply":"Unfinished', '{"tasks":[]}', '[{"title":"no reply"}]', '```json\n{"reply":"broken', 'Here is the plan:\n{"reply":"broken', 'Plan:\n```json\n{"reply":"broken']) {
    const f = fixture(output); const response = await run(f, true);
    assert.equal(response.status, 503); assert.doesNotMatch(await response.text(), /Unfinished|no reply|broken/);
    assert.equal(f.generations.length, 1);
  }
});
