import { createClient } from "@supabase/supabase-js";
import webpush from "web-push";
import type { PushOutcome, ReminderPayload } from "@/lib/server/dispatch-reminder";
import { isPushEndpoint, validPushKeys } from "@/lib/server/push-policy";

type PushCredentials = { endpoint: string; p256dh: string; auth: string };

export function notificationConfig() {
  const publicKey = process.env.VAPID_PUBLIC_KEY || process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) return null;

  if (!/^[A-Za-z0-9_-]{87}$/.test(publicKey) || !/^[A-Za-z0-9_-]{43}$/.test(privateKey) ||
      !/^(?:mailto:.+@.+|https:\/\/[^\/]+(?:\/.*)?)$/.test(subject)) return null;
  return { publicKey, privateKey, subject };
}

const statelessAuth = {
  persistSession: false,
  autoRefreshToken: false,
  detectSessionInUrl: false,
};

export function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: statelessAuth });
}

export async function notificationClient(request: Request) {
  const token = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;

  const client = createClient(url, key, {
    auth: statelessAuth,
    global: { headers: { Authorization: "Bearer " + token } },
  });
  const { data, error } = await client.auth.getUser(token);
  return error || !data.user ? null : client;
}

export async function sendPush(
  vapidDetails: NonNullable<ReturnType<typeof notificationConfig>>,
  subscription: PushCredentials,
  payload: ReminderPayload,
  topic: string,
  expiresAt: number,
): Promise<PushOutcome> {
  const { endpoint, p256dh, auth } = subscription;
  if (!isPushEndpoint(endpoint) || !validPushKeys(p256dh, auth)) {
    return { result: "permanent", error: "Invalid browser subscription" };
  }

  try {
    const push = webpush.generateRequestDetails({ endpoint, keys: { p256dh, auth } }, Buffer.from(JSON.stringify(payload)), {
      vapidDetails,
      TTL: Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)),
      urgency: "high",
      topic,
    });
    const headers = new Headers();
    for (const [name, value] of Object.entries(push.headers)) {
      if (value !== undefined) headers.set(name, String(value));
    }
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: Uint8Array.from(push.body),
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    void response.body?.cancel().catch(() => {});
    const statusCode = response.status;
    if (response.ok) return { result: "accepted", statusCode };
    if (statusCode === 404 || statusCode === 410) {
      return { result: "permanent", staleSubscription: true, statusCode, error: "Subscription expired" };
    }
    const retry = statusCode === 401 || statusCode === 403 ||
      statusCode === 408 || statusCode === 425 || statusCode === 429 || statusCode >= 500;
    return {
      result: retry ? "retry" : "permanent",
      statusCode,
      error: "Push provider returned HTTP " + statusCode,
    };
  } catch {
    // Do not persist transport errors that can include the browser endpoint.
    return { result: "retry", error: "Push request failed" };
  }
}
