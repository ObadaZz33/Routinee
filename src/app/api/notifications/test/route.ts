import { randomUUID } from "node:crypto";
import { notificationClient, notificationConfig, sendPush } from "@/lib/server/notifications";
import { isPushEndpoint } from "@/lib/server/push-policy";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const client = await notificationClient(request);
  if (!client) return Response.json({ error: "Sign in to send a test notification." }, { status: 401 });
  const config = notificationConfig();
  if (!config) return Response.json({ error: "Web Push is unavailable until the server is configured." }, { status: 503 });

  const body = await request.json().catch(() => null);
  if (!isPushEndpoint(body?.endpoint)) {
    return Response.json({ error: "Enable notifications on this device first." }, { status: 400 });
  }

  const { data: subscription, error } = await client.rpc("claim_push_test", { p_endpoint: body.endpoint });
  if (error) return Response.json({ error: "Could not check your notification subscription." }, { status: 503 });
  if (!subscription) return Response.json({ error: "Enable notifications first, or wait one minute before trying another test." }, { status: 429 });

  const id = randomUUID();
  const outcome = await sendPush(config, subscription, {
    id,
    kind: "test",
    title: "Routinee",
    body: "This is your test notification.",
  }, id.replaceAll("-", ""), Date.now() + 60000);

  if (outcome.staleSubscription) await client.rpc("remove_push_subscription", { p_endpoint: body.endpoint });
  if (outcome.result !== "accepted") {
    return Response.json({
      accepted: false,
      deliveryConfirmed: false,
      error: outcome.staleSubscription ? "This subscription expired. Enable notifications again." : "The push provider could not accept the test.",
    }, { status: outcome.staleSubscription ? 410 : 502 });
  }
  return Response.json({ accepted: true, deliveryConfirmed: false });
}
