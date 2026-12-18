export type ReminderClaim = { id: string; lease_token: string };
export type ReminderDelivery = {
  id: string;
  subscription_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};
export type PreparedReminder = {
  id: string;
  alert_id?: string;
  kind: "task" | "event";
  expires_at: string;
  deliveries: ReminderDelivery[];
};
export type ReminderPayload = {
  id: string;
  reminder_id?: string;
  title: "Routinee";
  kind: "task" | "event" | "test";
  body: string;
};
export type PushOutcome = {
  result: "accepted" | "retry" | "permanent";
  statusCode?: number;
  staleSubscription?: boolean;
  error?: string;
};
type DispatchDependencies = {
  now: () => number;
  prepare: () => Promise<PreparedReminder | null>;
  send: (delivery: ReminderDelivery, payload: ReminderPayload, topic: string, expiresAt: number) => Promise<PushOutcome>;
  settle: (delivery: ReminderDelivery, outcome: PushOutcome) => Promise<void>;
  finish: () => Promise<void>;
};

export async function dispatchReminder(claim: ReminderClaim, dependencies: DispatchDependencies, stopAt: number) {
  const counts = { accepted: 0, retry: 0, permanent: 0 };
  const prepared = await dependencies.prepare();
  for (const candidate of prepared?.deliveries ?? []) {
    if (dependencies.now() >= stopAt) break;

    // Re-read after the previous send. A task can be completed or a subscription
    // removed while this job is leased.
    const current = await dependencies.prepare();
    if (!current) break;
    const delivery = current.deliveries.find(item => item.id === candidate.id);
    if (!delivery) continue;
    const expiresAt = Date.parse(current.expires_at);
    if (!Number.isFinite(expiresAt) || dependencies.now() >= expiresAt) break;

    const outcome = await dependencies.send(delivery, {
      id: current.alert_id ?? claim.id,
      reminder_id: claim.id,
      title: "Routinee",
      kind: current.kind,
      body: current.kind === "event" ? "A calendar reminder is ready." : "A task reminder is ready.",
    }, delivery.id.replaceAll("-", ""), expiresAt);
    await dependencies.settle(delivery, outcome);
    counts[outcome.result]++;
  }

  await dependencies.finish();
  return counts;
}
