<p align="center"><img src="public/icons/icon-192.png" width="72" alt=""></p>
<h1 align="center">Routinee</h1>
<p align="center">A daily planner in English and Arabic for turning routines into tasks and tracking progress.</p>
<p align="center"><a href="https://routinee.site"><strong>Open Routinee</strong></a> · <a href="#run-locally">Run locally</a> · <a href="#inside-the-code">Explore the code</a></p>

<p align="center">
  <img src="docs/screens/today.png" width="30%" alt="Today with two of four tasks complete">
  <img src="docs/screens/habits.png" width="30%" alt="Reading progress at 12 of 20 pages">
  <img src="docs/screens/focus-ar.png" width="30%" alt="A 25-minute focus session in Arabic">
</p>

## From a plan to a finished day

Save a morning routine once, then choose which tasks to bring into today. Start a focus session from a task, record how many pages you read, and review the week as you go.

- **Planning** supports recurring tasks, calendar events, goal milestones and reusable routines.
- **Focus** keeps time across page reloads and excludes pauses from your totals.
- **AI coach** suggests tasks in English or Arabic. Review and edit suggestions before adding them to your planner.
- **Private boards** let friends compare progress by invitation. The installable web app also supports push reminders.

## Run locally

Use Node.js 24 and pnpm 11.25.0. The local preview uses an in-memory PostgreSQL database through PGlite.

```sh
git clone https://github.com/ObadaZz33/Routinee.git
cd Routinee
pnpm install --frozen-lockfile
pnpm preview:local
```

Open [localhost](http://127.0.0.1:3000) and choose **Continue as guest**, or create a test account with an address like `maya@example.test` and a password of at least eight characters. Preview data disappears when the process stops. Hosted AI and push delivery require separate configuration.

## Inside the code

| Area | Start here |
| --- | --- |
| Next.js and React interface | [Planner](src/components/planner.tsx) · [Language switcher](src/components/language-switch.tsx) |
| TypeScript domain logic | [Focus clock](src/lib/focus.ts) · [Habits](src/lib/habits.ts) · [Routines](src/lib/routines.ts) |
| Supabase and PostgreSQL | [Database migrations and access policies](supabase/migrations) |
| Cloudflare Workers | [Coach](src/lib/server/coach.ts) · [Scheduled reminders](cloudflare/worker.mjs) |
| Quality checks | [Database fixtures](tests/support/database.mjs) · [Browser tests](tests/browser.mjs) |

Run `pnpm typecheck`, `pnpm test` and `pnpm build` to check the project. For browser checks, run `pnpm test:browser` with Microsoft Edge installed or set `ROUTINEE_BROWSER` to a Chromium executable.

### Hosting your own instance

Use your own Supabase project, apply the [migrations](supabase/migrations) in order and enable anonymous sign-ins for guest access. Copy [.env.example](.env.example) to `.env.local` for development. Keep service credentials and private keys server-side. The public migrations assign no owner by default.

Before deploying, replace the domain and Worker name in [wrangler.jsonc](wrangler.jsonc) and the scheduled request origin in [worker.mjs](cloudflare/worker.mjs). The coach uses a Workers AI binding. Scheduled push delivery requires VAPID credentials and a cron secret.
