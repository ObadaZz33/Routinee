import { relayBackend } from "@/lib/server/backend-relay";

export const dynamic = "force-dynamic";

async function run(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (process.env.NEXT_PUBLIC_SUPABASE_SAME_ORIGIN !== "true" || !url || !key) {
    return Response.json({ message: "The planner database connection is unavailable." }, {
      status: 503,
      headers: { "cache-control": "private, no-store" },
    });
  }
  return relayBackend(request, url, key);
}

export const GET = run;
export const POST = run;
export const PUT = run;
