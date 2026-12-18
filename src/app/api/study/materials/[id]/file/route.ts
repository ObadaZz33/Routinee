export const runtime = "nodejs";
export function GET() {
  return Response.json({ error: "Study PDFs are no longer available." }, { status: 410, headers: { "cache-control": "private, no-store" } });
}
