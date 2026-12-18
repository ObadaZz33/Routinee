const backendPrefix = "/api/backend";
const maxRequestBytes = 65_536;
const authMethods: Record<string, readonly string[]> = {
  "/auth/v1/signup": ["POST"],
  "/auth/v1/token": ["POST"],
  "/auth/v1/user": ["GET", "PUT"],
  "/auth/v1/logout": ["POST"],
  "/auth/v1/verify": ["GET"],
  "/auth/v1/recover": ["POST"],
  "/auth/v1/resend": ["POST"],
};
const plannerFunctions = new Set([
  "workspace", "save_settings", "save_goal", "goal_milestone_state", "save_item", "delete_item", "complete_task",
  "daily_priorities", "set_daily_priority", "move_task", "weekly_review",
  "board_create", "board_scores", "board_invite", "invite_preview", "invite_join", "due_alerts",
  "board_leave", "board_delete", "reminder_snooze",
  "pro_status", "pro_generate_codes", "pro_codes", "pro_revoke_code", "pro_redeem",
  "focus_status", "focus_start", "focus_pause", "focus_resume", "focus_stop", "coach_apply_plan", "owner_dashboard",
  "coach_chats", "coach_chat", "coach_chat_pin", "coach_chat_delete",
  "routine_templates", "routine_template_save", "routine_template_archive", "routine_template_apply",
  "routine_task_choices",
  "habits_overview", "habit_save", "habit_log", "habit_archive", "focus_task_totals",
  "reset_section",
]);
const noStore = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" };

function problem(status: number, message: string) {
  return Response.json({ message }, { status, headers: noStore });
}

function localRedirect(value: string, site: URL) {
  try {
    const target = new URL(value, site.origin);
    return target.origin === site.origin && !target.username && !target.password ? target.href : null;
  } catch {
    return null;
  }
}

async function readBody(request: Request, limit: number) {
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let body = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) return body + decoder.decode();
    size += chunk.value.byteLength;
    if (size > limit) {
      void reader.cancel().catch(() => {});
      return null;
    }
    body += decoder.decode(chunk.value, { stream: true });
  }
}

export async function relayBackend(request: Request, project: string, publishableKey: string, send = fetch) {
  const site = new URL(request.url);
  const loopbackHost = site.port ? `127.0.0.1:${site.port}` : "127.0.0.1";
  // Next dev can normalize a 127.0.0.1 request URL to localhost.
  if (site.protocol === "http:" && site.hostname === "localhost" && request.headers.get("host") === loopbackHost) {
    site.hostname = "127.0.0.1";
  }
  const path = site.pathname.slice(backendPrefix.length);
  const rpcName = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(path)?.[1];
  const allowedMethods = rpcName && plannerFunctions.has(rpcName) ? ["POST"] : authMethods[path];
  if (!site.pathname.startsWith(backendPrefix + "/") || !allowedMethods?.includes(request.method)) {
    return problem(404, "This planner endpoint is unavailable.");
  }
  const confirmation = path === "/auth/v1/verify";
  const origin = request.headers.get("origin");
  if ((origin && origin !== site.origin) || (!confirmation && request.headers.get("apikey") !== publishableKey)) {
    return problem(403, "This request must come from Routinee.");
  }

  const redirect = site.searchParams.get("redirect_to");
  if (redirect && !localRedirect(redirect, site)) {
    return problem(400, "Choose a Routinee return address.");
  }
  const headers = new Headers({ apikey: publishableKey });
  for (const name of ["authorization", "content-type", "accept", "prefer", "content-profile", "x-supabase-api-version"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  try {
    // Routine task arrays allow 70,000 bytes in Postgres, plus the RPC fields.
    const limit = rpcName === "routine_template_save" || rpcName === "routine_template_apply" ? 73_728 : maxRequestBytes;
    const body = await readBody(request, limit);
    if (body === null) return problem(413, "This request is too large.");
    const upstream = new URL(path + site.search, project);
    const response = await send(upstream, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    const replyHeaders = new Headers(noStore);
    const contentType = response.headers.get("content-type");
    if (contentType) replyHeaders.set("content-type", contentType);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      const target = location && localRedirect(location, site);
      if (!confirmation || !target) return problem(502, "Could not return to Routinee.");
      replyHeaders.set("location", target);
    }
    return new Response(response.body, { status: response.status, headers: replyHeaders });
  } catch {
    return problem(502, "Routinee could not reach the planner database. Try again shortly.");
  }
}
