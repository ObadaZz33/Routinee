import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadEnvConfig } = createRequire(require.resolve("next/package.json"))("@next/env");
loadEnvConfig(process.cwd());

const project = URL.parse(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
if (project?.protocol !== "https:" || project.pathname !== "/" || !key ||
    process.env.NEXT_PUBLIC_SUPABASE_SAME_ORIGIN !== "true") {
  console.error("Set the hosted Supabase URL, publishable key, and NEXT_PUBLIC_SUPABASE_SAME_ORIGIN=true in .env.production.local.");
  process.exit(1);
}
