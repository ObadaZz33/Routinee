import { notFound, redirect } from "next/navigation";

const sections = ["goals", "calendar", "leaderboards", "review", "settings", "study", "ai", "pro", "focus", "routines", "habits", "forgot-password", "reset-password"];
export const dynamicParams = false;

export function generateStaticParams() {
  return [{ section: [] }, ...sections.map((section) => ({ section: [section] }))];
}

export default async function Page({ params }: { params: Promise<{ section?: string[] }> }) {
  const section = (await params).section ?? [];
  if (section.length === 1 && section[0] === "study") redirect("/");
  if (section.length && (section.length !== 1 || !sections.includes(section[0]))) notFound();
  return null;
}
