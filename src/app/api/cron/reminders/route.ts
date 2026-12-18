import { timingSafeEqual } from "node:crypto";
import { dispatchReminder, type PreparedReminder, type ReminderClaim } from "@/lib/server/dispatch-reminder";
import { notificationConfig, sendPush, serviceClient } from "@/lib/server/notifications";

export const runtime = "nodejs";
export const maxDuration = 60;

function schedulerAuthorized(request: Request, secret: string) {
  const expected = Buffer.from("Bearer " + secret);
  const actual = Buffer.from(request.headers.get("authorization") ?? "");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function run(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !schedulerAuthorized(request, secret)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const client = serviceClient();
  const config = notificationConfig();
  const counts = { claimed: 0, accepted: 0, retry: 0, permanent: 0, workerErrors: 0 };
  if (!client) return Response.json({ error: "Reminder scheduler is not configured." }, { status: 503 });

  const stopAt = Date.now() + 45000;
  for (let batch = 0; batch < 6 && Date.now() < stopAt; batch++) {
    // Claim synchronizes recurrence and reminder jobs, even without VAPID. Leave
    // every job available in that mode so in-app alerts can still read them.
    const { data, error } = await client.rpc("claim_reminders", { p_limit: config ? 8 : 0 });
    if (error) return Response.json({ ...counts, error: "Could not claim reminders." }, { status: 503 });
    const claims = (data ?? []) as ReminderClaim[];
    if (!config || !claims.length) break;

    counts.claimed += claims.length;
    const results = await Promise.allSettled(claims.map(claim =>
      dispatchReminder(claim, {
        now: Date.now,
        prepare: async () => {
          const result = await client.rpc("prepare_reminder", { p_id: claim.id, p_lease: claim.lease_token });
          if (result.error) throw new Error("Could not recheck reminder");
          return result.data as PreparedReminder | null;
        },
        send: (delivery, payload, topic, expiresAt) => sendPush(config, delivery, payload, topic, expiresAt),
        settle: async (delivery, outcome) => {
          const result = await client.rpc("finish_reminder_delivery", {
            p_id: claim.id,
            p_lease: claim.lease_token,
            p_delivery: delivery.id,
            p_result: outcome.result,
            p_error: outcome.error ?? null,
          });
          if (result.error) throw new Error("Could not record push outcome");
          if (outcome.staleSubscription) {
            await client.from("push_subscriptions").delete().eq("id", delivery.subscription_id);
          }
        },
        finish: async () => {
          const result = await client.rpc("finish_reminder", { p_id: claim.id, p_lease: claim.lease_token });
          if (result.error) throw new Error("Could not release reminder");
        },
      }, stopAt),
    ));

    for (const result of results) {
      if (result.status === "rejected") {
        counts.workerErrors++;
      } else {
        counts.accepted += result.value.accepted;
        counts.retry += result.value.retry;
        counts.permanent += result.value.permanent;
      }
    }
    if (claims.length < 8) break;
  }

  return Response.json({ ...counts, deliveryConfirmed: false }, { status: counts.workerErrors ? 503 : 200 });
}

export const GET = run;
export const POST = run;
