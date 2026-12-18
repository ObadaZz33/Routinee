export const runtime = "nodejs";
export function POST() {
  return Response.json({ error: "Study and PDF publishing have been removed." }, { status: 410, headers: { "cache-control": "private, no-store" } });
}
