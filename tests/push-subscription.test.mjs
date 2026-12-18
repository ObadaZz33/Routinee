import assert from "node:assert/strict";
import { test } from "node:test";
import { enablePush, pushStatus } from "../src/lib/pwa.ts";

test("a status refresh cannot unsubscribe a new browser subscription before it is saved", async () => {
  const originals = Object.fromEntries(["window", "navigator", "Notification", "fetch"].map(key => [
    key, Object.getOwnPropertyDescriptor(globalThis, key),
  ]));
  const endpoint = "https://fcm.googleapis.com/wp/browser";
  let active = null;
  let serverHasSubscription = false;
  let unsubscribed = false;
  let finishSaving;
  let startSaving;
  const startedSaving = new Promise(resolve => { startSaving = resolve; });
  const allowSave = new Promise(resolve => { finishSaving = resolve; });

  const subscription = {
    endpoint,
    toJSON() { return { endpoint }; },
    async unsubscribe() { active = null; unsubscribed = true; },
  };
  const registration = {
    active: true,
    pushManager: {
      async getSubscription() { return active; },
      async subscribe() { active = subscription; return subscription; },
    },
  };
  const globals = {
    window: { isSecureContext: true, PushManager: true, Notification: true },
    navigator: { serviceWorker: { register: async () => registration } },
    Notification: { permission: "granted" },
    fetch: async (_path, { method } = {}) => {
      if (method === "POST") {
        startSaving();
        await allowSave;
        serverHasSubscription = true;
        return Response.json({ subscribed: true });
      }
      return Response.json({
        configured: true,
        applicationServerKey: Buffer.alloc(65).toString("base64url"),
        subscribed: serverHasSubscription,
      });
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }

  try {
    const status = await pushStatus("test-token");
    assert.equal(status.subscribed, false);
    const enabling = enablePush("test-token");
    await startedSaving;
    await pushStatus("test-token");
    finishSaving();

    assert.equal((await enabling).subscribed, true);
    assert.equal(unsubscribed, false);
  } finally {
    finishSaving();
    for (const [name, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});
