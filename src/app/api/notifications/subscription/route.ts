import { notificationClient, notificationConfig } from "@/lib/server/notifications";
import { isPushEndpoint, validPushKeys } from "@/lib/server/push-policy";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const client = await notificationClient(request);
  if (!client) return Response.json({ error: "Sign in to manage notifications." }, { status: 401 });
  const config = notificationConfig();
  const endpoint = request.headers.get("x-routinee-push-endpoint");
  let subscribed = false;
  if (isPushEndpoint(endpoint)) {
    const { data, error } = await client.rpc("push_subscription_status", { p_endpoint: endpoint });
    if (error) return Response.json({ error: "Could not check this device’s subscription." }, { status: 503 });
    subscribed = data === true;
  }

  return Response.json({
    subscribed,
    configured: Boolean(config),
    applicationServerKey: config?.publicKey,
  });
}

export async function POST(request: Request) {
  const client = await notificationClient(request);
  if (!client) return Response.json({ error: "Sign in to enable notifications." }, { status: 401 });
  if (!notificationConfig()) return Response.json({ error: "Web Push is unavailable until the server is configured." }, { status: 503 });
  const body = await request.json().catch(() => null);
  if (!isPushEndpoint(body?.endpoint) || !validPushKeys(body?.keys?.p256dh, body?.keys?.auth)) {
    return Response.json({ error: "This browser did not provide a supported push subscription." }, { status: 400 });
  }

  const { data, error } = await client.rpc("save_push_subscription", {
    p_endpoint: body.endpoint,
    p_p256dh: body.keys.p256dh,
    p_auth: body.keys.auth,
  });
  if (error || data === false) return Response.json({ error: "Could not save this device’s subscription. Try enabling notifications again." }, { status: 409 });
  return Response.json({ subscribed: true });
}

export async function DELETE(request: Request) {
  const client = await notificationClient(request);
  if (!client) return Response.json({ error: "Sign in to manage notifications." }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (typeof body?.endpoint !== "string" || body.endpoint.length > 2048) {
    return Response.json({ error: "A browser subscription is required." }, { status: 400 });
  }

  const { error } = await client.rpc("remove_push_subscription", { p_endpoint: body.endpoint });
  if (error) return Response.json({ error: "Could not remove this device’s subscription." }, { status: 503 });
  return Response.json({ subscribed: false });
}
