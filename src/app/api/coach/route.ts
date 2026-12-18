import { getCloudflareContext } from "@opennextjs/cloudflare";
import { handleCoach, type CoachAI } from "@/lib/server/coach";

export const runtime = "nodejs";

async function handle(request: Request) {
  const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!projectUrl || !publishableKey) return Response.json({ error: "AI coach is temporarily unavailable." }, {
    status: 503, headers: { "cache-control": "private, no-store" },
  });
  let ai: CoachAI | null = null;
  let keepAlive: ((work: Promise<void>) => void) | undefined;
  if (request.method === "POST") {
    try {
      const { env, ctx } = getCloudflareContext();
      ai = (env as unknown as { AI?: CoachAI }).AI ?? null;
      keepAlive = work => ctx.waitUntil(work);
    } catch { /* A plain local Next.js server has no hosted inference binding. */ }
  }
  const processing = handleCoach(request, { projectUrl, publishableKey, serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY }, ai);
  // Allow a dispatched answer to finish saving when the member closes the tab.
  keepAlive?.(processing.then(() => {}, () => {}));
  return processing;
}

export const GET = handle;
export const POST = handle;
