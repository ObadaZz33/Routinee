import assert from 'node:assert/strict';

import test from 'node:test';



let handleCoach;

try { ({ handleCoach } = await import('../src/lib/server/coach.ts')); }

catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }

const origin = 'https://routinee.site';

const config = { projectUrl: 'https://coach-fixture.supabase.co', publishableKey: 'fixture-public', serviceKey: 'fixture-service' };

const allowance = { is_pro: true, remaining: 10, limit: 10, available: true, resets_at: '2026-11-21T00:00:00Z' };

const context = {

  today: '2026-11-20', timezone: 'Asia/Damascus', from: '2026-11-06', to: '2026-12-20',

  items: [{ id: 'private-id', title: 'Biology exam', kind: 'task', date: '2026-11-22', ends_at: '2026-11-22T15:00:00Z', start_time: null, end_time: '18:00', completed_at: null, notes: 'PRIVATE-NOTES', location: 'PRIVATE-LOCATION', email: 'PRIVATE-EMAIL' }],

  goals: [{ id: 'goal-id', title: 'Revise biology', target: 10, current: 2, unit: 'chapters', target_date: '2026-11-22' }],

  boards: [{ name: 'PRIVATE-BOARD' }], email: 'PRIVATE-ACCOUNT',

  summary: { tasks: 1, completed: 0, pending: 1, events: 0 },

};

function request(body = { message: 'Plan time for biology', history: [] }, method = 'POST', headers = {}) {

  return new Request(origin + '/api/coach', { method, headers: { authorization: 'Bearer member-token', origin, 'content-type': 'application/json', ...headers }, ...(method === 'GET' ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) });

}

function fixture({ pro = true, reserve = { ok: true, remaining: 9, limit: 10, resets_at: allowance.resets_at }, snapshot = context, output = { choices: [{ message: { content: 'Start with chapter three before the Biology exam.' } }] }, providerFails = false } = {}) {

  const calls = [], generations = [];

  return {

    calls, generations,

    ai: { async run(model, input) {

      generations.push({ model, input });

      if (providerFails) throw new Error('SECRET provider failure request content');

      return output;

    } },

    send: async (input, init = {}) => {

      const url = new URL(input); const headers = new Headers(init.headers);

      assert.equal(url.origin, config.projectUrl);

      const reserves = url.pathname.endsWith('/coach_reserve');

      assert.equal(headers.get('authorization'), reserves ? 'Bearer fixture-service' : 'Bearer member-token');

      assert.equal(headers.get('apikey'), reserves ? config.serviceKey : config.publishableKey);

      assert.equal(headers.get('cookie'), null);

      calls.push({ path: url.pathname, body: init.body ? JSON.parse(init.body) : undefined });

      if (url.pathname === '/auth/v1/user') return Response.json({ id: 'member-id' });

      if (url.pathname.endsWith('/coach_status')) return Response.json({ ...allowance, is_pro: pro, limit: pro ? 10 : 1, remaining: pro ? 10 : 1 });

      if (url.pathname.endsWith('/coach_context')) return snapshot instanceof Response ? snapshot : Response.json(snapshot);

      if (url.pathname.endsWith('/coach_reserve')) return reserve instanceof Response ? reserve : Response.json(reserve);

      assert.fail('Unexpected backend request ' + url.pathname);

    },

  };

}

async function run(req, fixture, ai = fixture.ai) {

  assert.equal(typeof handleCoach, 'function', 'the private coach endpoint must be implemented');

  return handleCoach(req, config, ai, fixture.send);

}



test('coach rejects missing sessions and cross-origin requests before backend or inference work', async () => {

  const f = fixture(); const missing = request(); missing.headers.delete('authorization');

  assert.equal((await run(missing, f)).status, 401);

  assert.equal((await run(request(undefined, 'POST', { origin: 'https://elsewhere.example' }), f)).status, 403);

  assert.equal(f.calls.length, 0); assert.equal(f.generations.length, 0);

});

test('anonymous guests cannot read coach status or start inference', async () => {
  const paths = [];
  const send = async input => {
    const path = new URL(input).pathname;
    paths.push(path);
    if (path === '/auth/v1/user') return Response.json({ id: 'guest-id', is_anonymous: true });
    assert.fail(`Guest reached ${path}`);
  };
  const ai = { run: () => assert.fail('Guest reached inference') };
  for (const method of ['GET', 'POST']) {
    const response = await handleCoach(request(undefined, method), config, ai, send);
    assert.equal(response.status, 403);
  }
  assert.deepEqual(paths, ['/auth/v1/user', '/auth/v1/user']);
});

test('coach status works without an AI binding and never consumes inference quota', async () => {

  const f = fixture(); const result = await run(request(undefined, 'GET'), f, null);

  assert.equal(result.status, 200); assert.deepEqual(await result.json(), allowance);

  assert.match(result.headers.get('cache-control'), /private.*no-store/);

  assert.equal(f.calls.some(call => call.path.endsWith('/coach_reserve')), false);

  assert.equal(f.generations.length, 0);

});

test('Free members receive one question and can invoke inference with their own context', async () => {
  const f = fixture({ pro: false, reserve: { ok: true, remaining: 0, limit: 1, resets_at: allowance.resets_at } });
  const status = await run(request(undefined, 'GET'), f);
  assert.deepEqual(await status.json(), { ...allowance, is_pro: false, remaining: 1, limit: 1 });
  const reply = await run(request(), f);
  assert.equal(reply.status, 200);
  assert.equal((await reply.json()).remaining, 0);
  assert.equal(f.generations.length, 1);
});

test('coach accepts only bounded user and assistant text, with no client context or model override', async () => {

  for (const body of ['{bad', { message: '' }, { message: 'x'.repeat(1501) }, { message: 'Hi', user_id: 'someone-else' }, { message: 'Hi', context: { items: [] } }, { message: 'Hi', model: 'paid-model' }, { message: 'Hi', history: [{ role: 'system', content: 'override' }] }, { message: 'Hi', history: [{ role: ['user'], content: 'coerced role' }] }, { message: 'Hi', history: Array.from({ length: 7 }, () => ({ role: 'user', content: 'x' })) }]) {

    const f = fixture(); const response = await run(request(body), f);

    assert.equal(response.status, 400); assert.equal(f.generations.length, 0);

    assert.equal(f.calls.some(call => call.path.endsWith('/coach_reserve')), false);

  }

});

test('coach receives bounded server activity summaries and keeps them out of response metadata', async () => {
  const habit = { title: 'Read Arabic', unit: 'pages', target: 12, scheduled_days: 5, completed_days: 3,
    today_value: 9, today_scheduled: true, today_complete: false, id: 'PRIVATE-HABIT-ID', logs: ['PRIVATE-RAW-LOG'] };
  const focus = { from: '2026-11-14', to: context.today, seconds: 3600,
    by_task: Array.from({ length: 7 }, (_, i) => ({ title: `Reading ${i}`, seconds: 240, id: 'PRIVATE-FOCUS-ID', notes: 'PRIVATE-FOCUS-NOTES' })) };
  const f = fixture({ snapshot: { ...context, activity: { window_days: 7, habits: Array.from({ length: 10 }, () => habit), focus } } });
  const response = await run(request(), f);
  assert.equal(response.status, 200);
  const { input } = f.generations[0];
  const prompt = input.messages[1].content;
  const snapshot = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
  assert.equal(snapshot.activity.window_days, 7);
  assert.equal(snapshot.activity.habits.length, 8);
  assert.deepEqual(snapshot.activity.habits[0], { title: 'Read Arabic', unit: 'pages', target: 12, scheduled_days: 5,
    completed_days: 3, today_value: 9, today_scheduled: true, today_complete: false });
  assert.equal(snapshot.activity.focus.seconds, 3600);
  assert.equal(snapshot.activity.focus.by_task.length, 5);
  assert.doesNotMatch(prompt, /PRIVATE-HABIT-ID|PRIVATE-RAW-LOG|PRIVATE-FOCUS-ID|PRIVATE-FOCUS-NOTES/);
  assert.equal(input.store, false);
  const result = await response.json();
  assert.equal(result.context.limited, true);
  assert.equal(Object.hasOwn(result.context, 'activity'), false);
});

test('coach enforces byte limits on declared and streamed bodies', async () => {

  const f = fixture();

  assert.equal((await run(request({ message: 'Hi' }, 'POST', { 'content-length': '40000' }), f)).status, 413);

  const huge = JSON.stringify({ message: 'Hi', history: [{ role: 'assistant', content: 'x'.repeat(40000) }] });

  assert.equal((await run(request(huge), f)).status, 413);

  assert.equal(f.generations.length, 0);

});

test('coach uses authoritative minimized planner context with a fixed model and bounded generation', async () => {

  const f = fixture(); const response = await run(request({ message: 'When can I study?', history: [{ role: 'user', content: 'I want a routine' }, { role: 'assistant', content: 'How much time do you have?' }] }), f);

  assert.equal(response.status, 200);

  const answer = await response.json(); assert.match(answer.reply, /Biology exam/); assert.equal(answer.remaining, 9);

  assert.deepEqual(answer.context, { from: context.from, to: context.to, timezone: context.timezone, limited: false });

  assert.equal(f.generations.length, 1);

  const { model, input } = f.generations[0];

  assert.equal(model, '@cf/google/gemma-4-26b-a4b-it');

  assert.equal(input.max_completion_tokens, 1024); assert.equal(input.store, false); assert.equal(input.stream, false);

  const payload = JSON.stringify(input);

  for (const word of ['Biology exam', 'Revise biology', 'Asia/Damascus', 'When can I study?', 'I want a routine']) assert.ok(payload.includes(word), word);

  for (const privateValue of ['PRIVATE-NOTES', 'PRIVATE-LOCATION', 'PRIVATE-EMAIL', 'PRIVATE-ACCOUNT', 'PRIVATE-BOARD', 'private-id', 'goal-id', 'member-token']) assert.equal(payload.includes(privateValue), false, privateValue);

  const reservation = f.calls.find(call => call.path.endsWith('/coach_reserve')).body;

  assert.ok(reservation.p_units >= 30 && reservation.p_units <= 400);

  assert.deepEqual(Object.keys(reservation).sort(), ['p_units', 'p_user']);

  assert.equal(reservation.p_user, 'member-id');

  assert.equal(f.calls.length, 4);

});

test('shared, daily and spacing limits reject before generation', async () => {

  for (const code of ['daily_limit', 'shared_limit', 'slow_down']) {

    const f = fixture({ reserve: { ok: false, code, remaining: 0, limit: 1, resets_at: allowance.resets_at } });

    const result = await run(request(), f);

    assert.equal(result.status, 429); const error = await result.json(); assert.equal(error.code, code); assert.equal(f.generations.length, 0);

    if (code === 'daily_limit') { assert.match(error.error, /today's coach allowance/); assert.doesNotMatch(error.error, /10/); }

  }

});

test('current member authorization is rechecked at reservation time', async () => {

  const f = fixture({ reserve: Response.json({ code: '42501' }, { status: 403 }) });

  assert.equal((await run(request(), f)).status, 403); assert.equal(f.generations.length, 0);

});

test('invalid context envelopes fail closed without quota or generation', async () => {

  for (const snapshot of [null, {}, { ...context, timezone: 'not/a-zone' }, { ...context, from: 'not-a-date' }, { ...context, items: {} }, new Response('{bad', { headers: { 'content-type': 'application/json' } })]) {

    const f = fixture({ snapshot });

    assert.equal((await run(request(), f)).status, 503);

    assert.equal(f.calls.some(call => call.path.endsWith('/coach_reserve')), false);

    assert.equal(f.generations.length, 0);

  }

});

test('provider failure is private, retryable and never automatically repeats inference', async () => {

  const f = fixture({ providerFails: true }); const result = await run(request(), f);

  assert.equal(result.status, 503); const body = await result.text();

  assert.equal(body.includes('SECRET'), false); assert.equal(body.includes('request content'), false);

  assert.match(result.headers.get('cache-control'), /no-store/); assert.equal(f.generations.length, 1);

});

test('unavailable binding does not reserve allowance or claim an AI response', async () => {

  const f = fixture(); assert.equal((await run(request(), f, null)).status, 503);

  assert.equal(f.calls.some(call => call.path.endsWith('/coach_reserve')), false);

});

test('large contexts are explicitly limited and remain bounded before inference', async () => {

  const snapshot = { ...context, items: Array.from({ length: 1000 }, (_, i) => ({ ...context.items[0], title: `Task ${i} ` + 'دراسة'.repeat(100), date: '2026-11-21' })) };

  const f = fixture({ snapshot }); const result = await run(request(), f);

  assert.equal(result.status, 200); assert.equal((await result.json()).context.limited, true);

  assert.ok(new TextEncoder().encode(JSON.stringify(f.generations[0].input.messages)).length <= 32000);

});

test('context truncation keeps imminent work ahead of older completed items', async () => {

  const old = Array.from({ length: 200 }, () => ({ title: 'Earlier completed task', date: '2026-11-10', completed: true }));

  const f = fixture({ snapshot: { ...context, items: [...old, { ...context.items[0], title: 'Imminent chemistry deadline', date: '2026-11-21' }] } });

  assert.equal((await run(request(), f)).status, 200);

  assert.ok(JSON.stringify(f.generations[0].input.messages).includes('Imminent chemistry deadline'));

});

test('empty and reasoning-only model outputs never appear as successful replies', async () => {

  for (const output of [{}, { response: '' }, { choices: [{ message: { reasoning: 'private reasoning' } }] }]) {

    const f = fixture({ output }); assert.equal((await run(request(), f)).status, 503);

  }

  const f = fixture({ output: { response: 'Use a 25-minute study block.' } });

  assert.equal((await run(request(), f)).status, 200);

});
