import assert from "node:assert/strict";
import { test } from "node:test";
import { isPushEndpoint, validPushKeys } from "../src/lib/server/push-policy.ts";
import { dispatchReminder } from "../src/lib/server/dispatch-reminder.ts";

const endpoint = "https://fcm.googleapis.com/fcm/send/device";
const task = { id: "job", title: "Study", kind: "task", expires_at: "2099-01-01T00:00:00Z" };
const first = { id: "delivery-one", subscription_id: "sub-one", endpoint, p256dh: "", auth: "" };
const second = { ...first, id: "delivery-two", subscription_id: "sub-two" };

test("allows browser push providers and rejects SSRF targets, user info and ports", () => {
  for (const url of [
    endpoint,
    "https://web.push.apple.com/Qabc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://wns2-am3p.notify.windows.com/w/?token=abc",
  ]) assert.equal(isPushEndpoint(url), true, url);
  for (const url of [
    "https://localhost/push",
    "https://127.0.0.1/push",
    "http://fcm.googleapis.com/fcm/send/device",
    "https://fcm.googleapis.com:444/fcm/send/device",
    "https://fcm.googleapis.com.attacker.example/fcm/send/device",
    "https://user:secret@fcm.googleapis.com/fcm/send/device",
    "https://fcm.googleapis.com",
    "https://fcm.googleapis.com/wp/abc#frag",
    "https:///fcm.googleapis.com/fcm/send/device",
  ]) assert.equal(isPushEndpoint(url), false, url);
});

test("checks public encryption key and auth secret lengths", () => {
  const secret = Buffer.alloc(16).toString("base64url");
  const uncompressedKey = Buffer.concat([Buffer.of(4), Buffer.alloc(64)]).toString("base64url");
  assert.equal(validPushKeys(uncompressedKey, secret), true);
  assert.equal(validPushKeys(uncompressedKey, "abc"), false);
  assert.equal(validPushKeys(uncompressedKey, secret + "="), false);
  assert.equal(validPushKeys(Buffer.alloc(65).toString("base64url"), secret), false);
});

test("rechecks eligibility per endpoint and records provider acceptance separately", async () => {
  const actions = [];
  let checks = 0;
  const result = await dispatchReminder({ id: "job", lease_token: "lease" }, {
    now: () => 0,
    prepare: async () => {
      checks++;
      if (checks === 3) return null;
      return { ...task, deliveries: [first, second] };
    },
    send: async (delivery, payload) => {
      actions.push(["send", delivery.id, payload]);
      return { result: "accepted", statusCode: 201 };
    },
    settle: async (delivery, outcome) => actions.push(["settle", delivery.id, outcome.result]),
    finish: async () => actions.push(["finish"]),
  }, 100000);
  assert.deepEqual(actions.map(action => action.slice(0, 2)), [
    ["send", first.id], ["settle", first.id], ["finish"],
  ]);
  assert.equal(actions[0][2].id, task.id);
  assert.equal(actions[0][2].title, "Routinee");
  assert.doesNotMatch(actions[0][2].body, /Study/);
  assert.deepEqual(result, { accepted: 1, retry: 0, permanent: 0 });
});

test("never sends a completed or otherwise ineligible reminder", async () => {
  let finished = false;
  assert.deepEqual(await dispatchReminder({ id: "job", lease_token: "lease" }, {
    now: () => 0,
    prepare: async () => null,
    send: async () => assert.fail("ineligible reminder sent"),
    settle: async () => assert.fail("ineligible delivery settled"),
    finish: async () => { finished = true; },
  }, 100000), { accepted: 0, retry: 0, permanent: 0 });
  assert.equal(finished, true);
});

test("does not send if the current preparation omits a removed subscription", async () => {
  let checks = 0;
  assert.deepEqual(await dispatchReminder({ id: "job", lease_token: "lease" }, {
    now: () => 0,
    prepare: async () => ({ ...task, deliveries: (++checks === 1 ? [first] : []) }),
    send: async () => assert.fail("removed subscription sent"),
    settle: async () => assert.fail("removed delivery settled"),
    finish: async () => {},
  }, 100000), { accepted: 0, retry: 0, permanent: 0 });
});

test('push uses the current snooze identity while the worker continues to settle the stable job', async () => {
  let sent;
  await dispatchReminder({ id: 'stable-job', lease_token: 'lease' }, {
    now: () => 0,
    prepare: async () => ({ ...task, id: 'stable-job', alert_id: 'snoozed-alert', deliveries: [first] }),
    send: async (_delivery, payload) => { sent = payload; return { result: 'accepted' }; },
    settle: async () => {}, finish: async () => {},
  }, 100000);
  assert.equal(sent.id, 'snoozed-alert');
  assert.equal(sent.reminder_id, 'stable-job');
});
