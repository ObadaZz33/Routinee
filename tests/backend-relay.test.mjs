import assert from "node:assert/strict";
import test from "node:test";
import { relayBackend } from "../src/lib/server/backend-relay.ts";

const app = "https://routinee.site";
const project = "https://project.supabase.co";
const key = "example-publishable-key";

test("routine batches fit the database payload allowance while other endpoints keep their own bound", async () => {
  const request = (name, length) => new Request(`${app}/api/backend/rest/v1/rpc/${name}`, {
    method: "POST", headers: { apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({ p_tasks: "x".repeat(length) }),
  });
  for (const name of ["routine_template_save", "routine_template_apply"]) {
    const response = await relayBackend(request(name, 70_500), project, key, async () => Response.json({}));
    assert.equal(response.status, 200);
    const denied = await relayBackend(request(name, 74_000), project, key, () => assert.fail("oversized request forwarded"));
    assert.equal(denied.status, 413);
  }
  const other = await relayBackend(request("save_item", 70_500), project, key, () => assert.fail("oversized item forwarded"));
  assert.equal(other.status, 413);
});

test("permits member feature RPCs while keeping analytics service-only", async () => {
  for (const name of ["coach_chats", "coach_chat", "coach_chat_pin", "coach_chat_delete", "pro_status", "focus_status", "focus_start", "focus_pause", "focus_resume", "focus_stop", "coach_apply_plan", "owner_dashboard"]) {
    const request = new Request(`${app}/api/backend/rest/v1/rpc/${name}`, { method: "POST", headers: { apikey: key, Authorization: "Bearer user-token" }, body: "{}" });
    assert.equal((await relayBackend(request, project, key, async url => {
      assert.equal(url.pathname, `/rest/v1/rpc/${name}`);
      return Response.json({});
    })).status, 200);
  }
  const request = new Request(`${app}/api/backend/rest/v1/rpc/study_record_access`, { method: "POST", headers: { apikey: key } });
  assert.equal((await relayBackend(request, project, key, () => assert.fail("service RPC exposed"))).status, 404);
  for (const name of ["coach_chat_begin", "coach_chat_finish", "coach_chat_fail"]) {
    const request = new Request(`${app}/api/backend/rest/v1/rpc/${name}`, { method: "POST", headers: { apikey: key } });
    assert.equal((await relayBackend(request, project, key, () => assert.fail("service chat RPC exposed"))).status, 404);
  }
});

test("relays a signed-in planner request only to the configured origin", async () => {
  const request = new Request(`${app}/api/backend/rest/v1/rpc/workspace`, {
    method: "POST",
    headers: { apikey: key, Authorization: "Bearer user-token", "Content-Type": "application/json", Cookie: "unrelated=1" },
    body: '{"p_from":"2026-11-16"}',
  });
  const response = await relayBackend(request, project, key, async (url, init) => {
    assert.equal(String(url), `${project}/rest/v1/rpc/workspace`);
    assert.equal(init.headers.get("authorization"), "Bearer user-token");
    assert.equal(init.headers.get("apikey"), key);
    assert.equal(init.headers.get("cookie"), null);
    assert.equal(init.body, '{"p_from":"2026-11-16"}');
    return new Response('{"items":[]}', { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" } });
  });
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { items: [] });
});

test("rejects cross-origin writes, arbitrary paths, and caller-selected keys", async () => {
  const noFetch = () => assert.fail("unexpected outbound request");
  const request = (path, headers) => new Request(`${app}/api/backend/${path}`, { method: "POST", headers });
  assert.equal((await relayBackend(request("auth/v1/signup", { Origin: "https://other.example", apikey: key }), project, key, noFetch)).status, 403);
  assert.equal((await relayBackend(request("auth/v1/admin/users", { apikey: key }), project, key, noFetch)).status, 404);
  assert.equal((await relayBackend(request("rest/v1/rpc/workspace", { apikey: "alternate" }), project, key, noFetch)).status, 403);
});

test("accepts the loopback origin when Next dev normalizes the request URL to localhost", async () => {
  const origin = "http://127.0.0.1:3000";
  const request = new Request(`http://localhost:3000/api/backend/auth/v1/signup?redirect_to=${encodeURIComponent(origin)}`, {
    method: "POST",
    headers: { Host: "127.0.0.1:3000", Origin: origin, apikey: key },
  });
  const response = await relayBackend(request, project, key, async (url) => {
    assert.equal(url.searchParams.get("redirect_to"), origin);
    return Response.json({});
  });
  assert.equal(response.status, 200);
});

test("allows confirmation redirects only back into Routinee", async () => {
  const request = new Request(`${app}/api/backend/auth/v1/verify?token=abc&type=email`);
  const denied = await relayBackend(request, project, key,
    async () => new Response(null, { status: 303, headers: { Location: "https://other.example" } }));
  assert.equal(denied.status, 502);
  const allowed = await relayBackend(request, project, key,
    async () => new Response(null, { status: 303, headers: { Location: `${app}/?invite=abc#access_token=sample` } }));
  assert.equal(allowed.status, 303);
  assert.equal(allowed.headers.get("location"), `${app}/?invite=abc#access_token=sample`);
});

test("relays password recovery requests with a return address inside Routinee", async () => {
  const redirect = `${app}/reset-password`;
  const body = JSON.stringify({ email: "member@example.test" });
  const request = new Request(`${app}/api/backend/auth/v1/recover?redirect_to=${encodeURIComponent(redirect)}`, {
    method: "POST", headers: { Origin: app, apikey: key, "Content-Type": "application/json" }, body,
  });
  const response = await relayBackend(request, project, key, async (url, init) => {
    assert.equal(url.pathname, "/auth/v1/recover");
    assert.equal(url.searchParams.get("redirect_to"), redirect);
    assert.equal(init.body, body);
    return Response.json({});
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");

  const external = new Request(`${app}/api/backend/auth/v1/recover?redirect_to=https://other.example/reset`, {
    method: "POST", headers: { apikey: key },
  });
  assert.equal((await relayBackend(external, project, key, () => assert.fail("unsafe redirect forwarded"))).status, 400);
});

test("relays password updates using the user's session without exposing admin endpoints", async () => {
  const request = new Request(`${app}/api/backend/auth/v1/user`, {
    method: "PUT",
    headers: { Origin: app, apikey: key, Authorization: "Bearer recovery-user-token", "Content-Type": "application/json" },
    body: JSON.stringify({ password: "Changed-password-123!" }),
  });
  const response = await relayBackend(request, project, key, async (url, init) => {
    assert.equal(url.pathname, "/auth/v1/user");
    assert.equal(init.method, "PUT");
    assert.equal(init.headers.get("authorization"), "Bearer recovery-user-token");
    return Response.json({ id: "member" });
  });
  assert.equal(response.status, 200);
});

test('relays authenticated reminder snoozes and signup confirmation resends', async () => {
  for (const path of ['/rest/v1/rpc/reminder_snooze', '/auth/v1/resend']) {
    const body = path.includes('snooze') ? '{"p_id":"alert-id","p_minutes":15}' : '{"type":"signup","email":"member@example.test"}';
    const request = new Request(app + '/api/backend' + path, { method: 'POST', headers: { apikey: key, Authorization: 'Bearer user-token', 'Content-Type': 'application/json' }, body });
    const response = await relayBackend(request, project, key, async (url, init) => {
      assert.equal(url.pathname, path); assert.equal(init.body, body); assert.equal(init.headers.get('authorization'), 'Bearer user-token');
      return Response.json({ ok: true });
    });
    assert.equal(response.status, 200);
  }
});
