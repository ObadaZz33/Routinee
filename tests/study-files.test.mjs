import assert from 'node:assert/strict';
import test from 'node:test';
import { uploadStudyPdf, downloadStudyPdf } from '../src/lib/server/study-files.ts';

const app = 'https://routinee.site';
const project = 'https://study-project.supabase.co';
const config = { projectUrl: project, publishableKey: 'public-fixture', serviceKey: 'service-fixture' };
const id = '40000000-0000-4000-8000-000000000001';
const userId = '40000000-0000-4000-8000-000000000002';
const pdf = '%PDF-1.7\n1 0 obj<</Type/Catalog>>endobj\n%%EOF';

function uploadRequest({ file = pdf, type = 'application/pdf', filename = 'chapter.pdf', title = 'Chapter one', headers = {} } = {}) {
  const body = new FormData();
  body.set('title', title);
  body.set('subject', 'Biology');
  body.set('description', 'Revision notes');
  body.set('file', new File([file], filename, { type }));
  return new Request(`${app}/api/study/materials`, {
    method: 'POST', body,
    headers: { Authorization: 'Bearer member-token', Origin: app, ...headers },
  });
}

function backend({ owner = true, pro = true, publicationFails = false, publicBucket = false, filePath = `materials/${id}.pdf` } = {}) {
  const calls = [];
  let bucketExists = false;
  const send = async (input, init = {}) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    calls.push({ url, ...init, headers });
    assert.equal(url.origin, project, 'never sends secrets to another origin');
    if (url.pathname === '/auth/v1/user') {
      assert.equal(headers.get('apikey'), config.publishableKey);
      assert.equal(headers.get('authorization'), 'Bearer member-token');
      assert.equal(headers.get('cookie'), null);
      return Response.json({ id: userId });
    }
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      if (url.pathname.endsWith('/study_record_access')) {
        assert.equal(headers.get('apikey'), config.serviceKey);
        assert.equal(headers.get('authorization'), `Bearer ${config.serviceKey}`);
        assert.deepEqual(JSON.parse(init.body), { p_user: userId, p_material: id });
        assert.equal(init.redirect, 'manual');
        return Response.json(null);
      }
      assert.equal(headers.get('apikey'), config.publishableKey);
      assert.equal(headers.get('authorization'), 'Bearer member-token');
      const rpc = url.pathname.split('/').at(-1);
      if (rpc === 'study_catalog') return Response.json({ is_owner: owner, is_pro: pro, materials: [] });
      if (rpc === 'study_publish') {
        if (publicationFails) return Response.json({ code: '22023', message: 'database rejected metadata' }, { status: 400 });
        const body = JSON.parse(init.body);
        assert.equal(body.p_title, 'Chapter one');
        assert.equal(body.p_bytes, Buffer.byteLength(pdf));
        return Response.json(body.p_id);
      }
      if (rpc === 'study_file') {
        assert.equal(JSON.parse(init.body).p_id, id);
        return owner || pro
          ? Response.json({ storage_path: filePath, filename: 'chapter.pdf', bytes: Buffer.byteLength(pdf) })
          : Response.json({ message: 'Pro required' }, { status: 403 });
      }
    }
    assert.equal(headers.get('apikey'), config.serviceKey);
    assert.equal(headers.get('authorization'), `Bearer ${config.serviceKey}`);
    if (url.pathname === '/storage/v1/bucket/routinee-study' && (!init.method || init.method === 'GET')) {
      return bucketExists ? Response.json({ public: publicBucket }) : Response.json({ error: 'not found' }, { status: 404 });
    }
    if (url.pathname === '/storage/v1/bucket' && init.method === 'POST') {
      const body = JSON.parse(init.body);
      assert.equal(body.id, 'routinee-study');
      assert.equal(body.public, false);
      assert.equal(body.file_size_limit, 20 * 1024 * 1024);
      assert.deepEqual(body.allowed_mime_types, ['application/pdf']);
      bucketExists = true;
      return Response.json({ name: 'routinee-study' });
    }
    if (url.pathname.startsWith('/storage/v1/object/routinee-study/materials/') && init.method === 'POST') {
      assert.match(url.pathname, /\/materials\/[0-9a-f-]{36}\.pdf$/);
      assert.equal(headers.get('content-type'), 'application/pdf');
      assert.equal(new TextDecoder().decode(init.body), pdf);
      return Response.json({ Key: url.pathname });
    }
    if (url.pathname === '/storage/v1/object/routinee-study' && init.method === 'DELETE') return Response.json([]);
    if (url.pathname === `/storage/v1/object/authenticated/routinee-study/materials/${id}.pdf`) {
      return new Response(pdf, { headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(Buffer.byteLength(pdf)) } });
    }
    assert.fail(`unexpected outbound request ${init.method || 'GET'} ${url.pathname}`);
  };
  return { send, calls };
}

test('upload requires a verified owner and rejects cross-origin writes before consuming bytes', async () => {
  const ordinary = backend({ owner: false });
  const request = uploadRequest();
  assert.equal((await uploadStudyPdf(request, config, ordinary.send)).status, 403);
  assert.equal(request.bodyUsed, false);
  assert.equal(ordinary.calls.some(call => call.url.pathname.startsWith('/storage/')), false);
  const noFetch = () => assert.fail('unauthorized network request');
  const missing = uploadRequest();
  missing.headers.delete('authorization');
  assert.equal((await uploadStudyPdf(missing, config, noFetch)).status, 401);
  assert.equal((await uploadStudyPdf(uploadRequest({ headers: { Origin: 'https://other.example' } }), config, noFetch)).status, 403);
});

test('upload validates file signature, extension, MIME, title and body limit', async () => {
  for (const values of [
    { file: '<html>fake pdf</html>' }, { filename: 'chapter.html' }, { type: 'text/html' }, { title: ' ' },
  ]) {
    const server = backend();
    const result = await uploadStudyPdf(uploadRequest(values), config, server.send);
    assert.ok([400, 415].includes(result.status));
    assert.equal(server.calls.some(call => call.url.pathname.startsWith('/storage/')), false);
  }
  const server = backend();
  const tooLarge = uploadRequest({ headers: { 'Content-Length': String(21 * 1024 * 1024) } });
  assert.equal((await uploadStudyPdf(tooLarge, config, server.send)).status, 413);
});

test('owner upload provisions a private bucket and publishes only after uploading PDF bytes', async () => {
  const server = backend();
  const response = await uploadStudyPdf(uploadRequest(), config, server.send);
  assert.equal(response.status, 201);
  const { id: created } = await response.json();
  assert.match(created, /^[0-9a-f-]{36}$/);
  const upload = server.calls.findIndex(call => call.url.pathname.includes(`/materials/${created}.pdf`));
  const publish = server.calls.findIndex(call => call.url.pathname.endsWith('/study_publish'));
  assert.ok(upload >= 0 && publish > upload);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
});

test('a confirmed database rejection removes only the object from that upload', async () => {
  const server = backend({ publicationFails: true });
  const response = await uploadStudyPdf(uploadRequest(), config, server.send);
  assert.equal(response.status, 503);
  const uploaded = server.calls.find(call => call.url.pathname.includes('/materials/') && call.method === 'POST');
  const cleanup = server.calls.find(call => call.method === 'DELETE');
  assert.deepEqual(JSON.parse(cleanup.body).prefixes, [uploaded.url.pathname.split('/routinee-study/')[1]]);
  assert.doesNotMatch(await response.text(), /service-fixture|database rejected metadata/);
});

test('lost publication responses reconcile a committed row without deleting its PDF', async () => {
  const server = backend();
  let publishedId = null;
  const send = async (url, init) => {
    if (url.pathname.endsWith('/study_publish')) {
      publishedId = JSON.parse(init.body).p_id;
      await server.send(url, init);
      throw new Error('response lost after database commit');
    }
    if (url.pathname.endsWith('/study_catalog') && publishedId) return Response.json({ is_owner: true, materials: [{ id: publishedId }] });
    return server.send(url, init);
  };
  const response = await uploadStudyPdf(uploadRequest(), config, send);
  assert.equal(response.status, 201);
  assert.equal((await response.json()).id, publishedId);
  assert.equal(server.calls.some(call => call.method === 'DELETE'), false);
});

test('uncertain publication retains private bytes when commit cannot be ruled out', async () => {
  const server = backend();
  const send = async (url, init) => {
    if (url.pathname.endsWith('/study_publish')) throw new Error('request interrupted');
    return server.send(url, init);
  };
  const response = await uploadStudyPdf(uploadRequest(), config, send);
  assert.equal(response.status, 503);
  assert.equal(server.calls.some(call => call.method === 'DELETE'), false);
});

test('free users and missing sessions cannot fetch private PDF bytes', async () => {
  const server = backend({ owner: false, pro: false });
  const request = new Request(`${app}/api/study/materials/${id}/file`, { headers: { Authorization: 'Bearer member-token' } });
  assert.equal((await downloadStudyPdf(request, id, config, server.send)).status, 403);
  assert.equal(server.calls.some(call => call.url.pathname.startsWith('/storage/')), false);
  assert.equal((await downloadStudyPdf(new Request(`${app}/api/study/materials/${id}/file`), id, config, () => assert.fail('unauthorized fetch'))).status, 401);
});

test('authorized downloads recheck entitlement and stream uncached PDF bytes', async () => {
  const server = backend({ owner: false, pro: true });
  const request = new Request(`${app}/api/study/materials/${id}/file`, { headers: { Authorization: 'Bearer member-token' } });
  const response = await downloadStudyPdf(request, id, config, server.send);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.match(response.headers.get('content-disposition'), /chapter\.pdf/);
  assert.equal(await response.text(), pdf);
  assert.deepEqual(server.calls.map(call => call.url.pathname), ['/auth/v1/user', '/rest/v1/rpc/study_file', `/storage/v1/object/authenticated/routinee-study/materials/${id}.pdf`, '/rest/v1/rpc/study_record_access']);
});

test('PDF analytics failures and redirects never prevent reading or forward credentials', async () => {
  for (const outcome of ['network', 'redirect', 'rejected']) {
    const server = backend({ owner: false, pro: true });
    let recorded = 0;
    const send = async (url, init) => {
      if (url.pathname.endsWith('/study_record_access')) {
        recorded++;
        assert.equal(new Headers(init.headers).get('apikey'), config.serviceKey);
        assert.equal(init.redirect, 'manual');
        if (outcome === 'network') throw new Error('analytics unavailable');
        return outcome === 'redirect' ? Response.redirect('https://other.example/secret', 307) : new Response(null, { status: 503 });
      }
      return server.send(url, init);
    };
    const request = new Request(`${app}/api/study/materials/${id}/file`, { headers: { Authorization: 'Bearer member-token' } });
    const response = await downloadStudyPdf(request, id, config, send);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), pdf);
    assert.equal(recorded, 1);
  }
});

test('failed PDF storage fetches do not record an open', async () => {
  const server = backend({ owner: false, pro: true });
  let recorded = false;
  const send = (url, init) => {
    if (url.pathname.includes('/storage/v1/object/authenticated/')) return Promise.resolve(new Response(null, { status: 404 }));
    if (url.pathname.endsWith('/study_record_access')) recorded = true;
    return server.send(url, init);
  };
  const request = new Request(`${app}/api/study/materials/${id}/file`, { headers: { Authorization: 'Bearer member-token' } });
  assert.equal((await downloadStudyPdf(request, id, config, send)).status, 503);
  assert.equal(recorded, false);
});

test('deferred analytics returns the PDF before the background callback runs or fails', async () => {
  const server = backend({ owner: false, pro: true });
  const pending = [];
  let counted = false;
  const send = (url, init) => {
    if (url.pathname.endsWith('/study_record_access')) { counted = true; return Promise.reject(new Error('analytics offline')); }
    return server.send(url, init);
  };
  const request = new Request(`${app}/api/study/materials/${id}/file`, { headers: { Authorization: 'Bearer member-token' } });
  const response = await downloadStudyPdf(request, id, config, send, task => pending.push(task));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), pdf);
  assert.equal(counted, false, 'reading does not wait for analytics');
  assert.equal(pending.length, 1);
  await pending[0]();
  assert.equal(counted, true);
});

test('downloads never fetch arbitrary paths from metadata or malformed IDs', async () => {
  const server = backend({ filePath: '../another-bucket/private.pdf' });
  const request = new Request(`${app}/api/study/materials/${id}/file`, { headers: { Authorization: 'Bearer member-token' } });
  assert.equal((await downloadStudyPdf(request, id, config, server.send)).status, 503);
  assert.equal(server.calls.some(call => call.url.pathname.startsWith('/storage/')), false);
  assert.equal((await downloadStudyPdf(request, '../secret', config, () => assert.fail('bad id fetched'))).status, 400);
});
