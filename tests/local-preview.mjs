import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { fixtureKeys, startFixture } from "./local-supabase.mjs";

const require = createRequire(import.meta.url);
const fixture = await startFixture(0);
const port = process.env.ROUTINEE_PREVIEW_PORT || "3000";
const next = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "dev", "--hostname", "127.0.0.1", "--port", port], {
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  stdio: "inherit",
  env: {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: fixture.url,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: fixtureKeys.publishable,
    SUPABASE_SERVICE_ROLE_KEY: fixtureKeys.service,
    VAPID_PUBLIC_KEY: "",
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: "",
    VAPID_PRIVATE_KEY: "",
    VAPID_SUBJECT: "",
    CRON_SECRET: "",
  },
});

console.log(`Routinee local preview at http://127.0.0.1:${port}.`);
console.log("Create an account with an @example.test email. Preview data lasts until the process stops.");

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => next.kill());
try {
  const [code] = await once(next, "exit");
  process.exitCode = code ?? 0;
} finally {
  await fixture.close();
}
