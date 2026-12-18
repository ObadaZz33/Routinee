import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Resolve Wrangler's own runtime and bundler, including in strict pnpm installs.
const require = createRequire(import.meta.url);
const fromWrangler = createRequire(require.resolve('wrangler/package.json'));
const { Miniflare, convertV4MiniflareOptions } = fromWrangler('miniflare');
const { build } = fromWrangler('esbuild');
const project = 'https://supabase.example.test';
const app = 'https://routinee.example.test';
const member = '10000000-0000-4000-8000-000000000001';
const material = '20000000-0000-4000-8000-000000000002';
const pdf = '%PDF-1.7\n%%EOF';
const auth = '/auth/v1/user';
const rpc = '/rest/v1/rpc/';
const objectPath = '/storage/v1/object/authenticated/routinee-study/materials/' + material + '.pdf';
const requests = [];
let redirectPath, simulator;

// workerd validates and executes each native fetch. Its only outbound service
// is this fixture, including requests to an unexpected redirect destination.
async function supabase(request) {
  const url = new URL(request.url);
  requests.push(url);
  if (url.origin !== project) return new Response('Unexpected origin', { status: 500 });
  if (url.pathname === redirectPath) {
    return Response.redirect('https://other.example.test/redirect-target', 307);
  }
  switch (url.pathname) {
    case auth: return Response.json({ id: member });
    case rpc + 'coach_status': return Response.json({
      is_pro: true, available: true, remaining: 1, limit: 1, resets_at: '2026-11-21T00:00:00Z',
    });
    case rpc + 'coach_context': return Response.json({
      today: '2026-11-20', from: '2026-11-06', to: '2026-12-20', timezone: 'UTC',
      items: [], goals: [], summary: { tasks: 0, events: 0, pending: 0, completed: 0 },
    });
    case rpc + 'coach_reserve': return Response.json({ ok: true, remaining: 0, resets_at: '2026-11-21T00:00:00Z' });
    case rpc + 'coach_chat_begin':
      assert.equal(request.headers.get('apikey'), 'fixture-service');
      assert.equal((await request.json()).p_user, member);
      return Response.json({ state: 'new', result: null, history: [] });
    case rpc + 'coach_chat_finish':
      assert.equal(request.headers.get('apikey'), 'fixture-service');
      assert.equal((await request.json()).p_result.reply, 'Fixture reply.');
      return Response.json(true);
    case rpc + 'coach_chat_fail': return Response.json(null);
    case rpc + 'study_catalog': return Response.json({ is_owner: true, materials: [] });
    case '/storage/v1/bucket/routinee-study': return Response.json({ public: false });
    case rpc + 'study_publish': return Response.json((await request.json()).p_id);
    case rpc + 'study_file': return Response.json({ filename: 'chapter.pdf', storage_path: 'materials/' + material + '.pdf' });
    case rpc + 'study_record_access':
      assert.equal(request.headers.get('apikey'), 'fixture-service');
      assert.equal(request.headers.get('authorization'), 'Bearer fixture-service');
      assert.deepEqual(await request.json(), { p_user: member, p_material: material });
      return Response.json(null);
    case objectPath: return new Response(pdf, { headers: { 'content-type': 'application/pdf' } });
    default:
      if (request.method === 'POST' && url.pathname.startsWith('/storage/v1/object/routinee-study/materials/')) {
        return (await request.text()) === pdf ? Response.json({}) : new Response(null, { status: 400 });
      }
      return new Response(null, { status: 404 });
  }
}

before(async () => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../', import.meta.url)),
      contents: `
        import { handleCoach } from './src/lib/server/coach.ts';
        import { downloadStudyPdf, uploadStudyPdf } from './src/lib/server/study-files.ts';
        const config = { projectUrl: '${project}', publishableKey: 'fixture-public', serviceKey: 'fixture-service' };
        const ai = { async run() { return { choices: [{ message: { content: 'Fixture reply.' } }] }; } };
        export default { fetch(request) {
          const path = new URL(request.url).pathname;
          if (path === '/coach') return handleCoach(request, config, ai);
          if (request.method === 'POST') return uploadStudyPdf(request, config);
          return downloadStudyPdf(request, '${material}', config);
        } };
      `,
    },
    bundle: true, format: 'esm', write: false,
  });
  simulator = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: outputFiles[0].text, compatibilityDate: '2026-11-13',
    compatibilityFlags: ['nodejs_compat'], outboundService: supabase,
  }));
  await simulator.ready;
});
after(async () => { await simulator?.dispose(); });
beforeEach(() => { requests.length = 0; redirectPath = undefined; });

function request(path, options = {}) {
  return simulator.dispatchFetch(app + path, {
    ...options,
    headers: { authorization: 'Bearer fixture-member', ...options.headers },
  });
}
function question(saved = false) {
  return request('/coach', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'Plan one study block.', history: [], ...(saved ? { conversation_id: '30000000-0000-4000-8000-000000000003', request_id: '40000000-0000-4000-8000-000000000004' } : {}) }) });
}

test('workerd commits saved conversation text through service-only transport before success', async () => {
  const response = await question(true);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).conversation_id, '30000000-0000-4000-8000-000000000003');
  assert.deepEqual(requests.map(url => url.pathname), [auth, rpc + 'coach_status', rpc + 'coach_chat_begin', rpc + 'coach_context', rpc + 'coach_reserve', rpc + 'coach_chat_finish']);
});

test('workerd saved-chat write redirects never forward service credentials or report success', async () => {
  redirectPath = rpc + 'coach_chat_finish';
  const response = await question(true);
  assert.equal(response.status, 503);
  assert.equal(requests.filter(url => url.pathname === redirectPath).length, 2);
  assert.ok(requests.every(url => url.origin === project));
});

test('workerd coach verifies the session, reserves quota, and returns an answer', async () => {
  const response = await question();
  assert.deepEqual(requests.map(url => url.pathname), [auth, rpc + 'coach_status', rpc + 'coach_context', rpc + 'coach_reserve']);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).reply, 'Fixture reply.');
});

test('workerd publishes an owner PDF through private storage', async () => {
  const body = new FormData();
  body.set('title', 'Chapter');
  body.set('file', new File([pdf], 'chapter.pdf', { type: 'application/pdf' }));
  // Serialize using one Fetch implementation. Miniflare's dispatcher and
  // Node's global FormData are separate implementations.
  const multipart = new Response(body);
  const response = await request('/study', {
    method: 'POST', headers: { 'content-type': multipart.headers.get('content-type') },
    body: new Uint8Array(await multipart.arrayBuffer()),
  });
  assert.equal(response.status, 201, await response.clone().text());
  const { id } = await response.json();
  assert.deepEqual(requests.map(url => url.pathname), [auth, rpc + 'study_catalog', '/storage/v1/bucket/routinee-study',
    '/storage/v1/object/routinee-study/materials/' + id + '.pdf', rpc + 'study_publish']);
});

test('workerd downloads PDF bytes after verifying access', async () => {
  const response = await request('/study');
  assert.equal(response.status, 200);
  assert.equal(await response.text(), pdf);
  assert.deepEqual(requests.map(url => url.pathname), [auth, rpc + 'study_file', objectPath, rpc + 'study_record_access']);
});

test('workerd analytics redirects leave the PDF readable without forwarding service credentials', async () => {
  redirectPath = rpc + 'study_record_access';
  const response = await request('/study');
  assert.equal(response.status, 200);
  assert.equal(await response.text(), pdf);
  assert.equal(requests.at(-1)?.pathname, redirectPath);
  assert.ok(requests.every(url => url.origin === project));
});

for (const { title, path, action } of [
  { title: 'member session', path: auth, action: question },
  { title: 'service-role reservation', path: rpc + 'coach_reserve', action: question },
  { title: 'private PDF storage', path: objectPath, action: () => request('/study') },
]) {
  test('workerd rejects redirects without forwarding ' + title + ' credentials', async () => {
    redirectPath = path;
    const response = await action();
    assert.equal(response.ok, false);
    assert.equal(requests.at(-1)?.pathname, path);
    assert.ok(requests.every(url => url.origin === project));
    assert.equal(response.headers.get('location'), null);
  });
}
