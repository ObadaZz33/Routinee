import app from "../.open-next/worker.js";

export default {
  fetch: app.fetch,

  async scheduled(_event, env, context) {
    if (!env.CRON_SECRET) throw new Error("Routinee reminder scheduling requires CRON_SECRET.");
    const response = await app.fetch(new Request("https://routinee.site/api/cron/reminders", {
      method: "POST",
      headers: { Authorization: "Bearer " + env.CRON_SECRET },
    }), env, context);
    if (!response.ok) throw new Error(`Routinee reminder scheduling returned HTTP ${response.status}.`);
  },
};
