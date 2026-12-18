import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { fixtureKeys, startFixture } from './local-supabase.mjs';
import { checkPasswordRecovery } from './password-recovery-browser.mjs';
import { checkPro } from './pro-browser.mjs';
import { checkBoardExit } from './board-exit-browser.mjs';
import { checkCoach } from './coach-browser.mjs';
import { checkLanguages } from './language-browser.mjs';
import { checkFocus, checkFocusClock } from './focus-browser.mjs';
import { checkCoachPlans } from './coach-plans-browser.mjs';
import { checkChatHistory } from './chat-history-browser.mjs';
import { checkMobilePolish } from './mobile-polish-browser.mjs';
import { checkDailyPolish } from './daily-polish-browser.mjs';
import { checkAccountReliability } from './account-reliability-browser.mjs';
import { checkTaskFocus } from './task-focus-browser.mjs';
import { checkRoutineTemplates } from './routine-templates-browser.mjs';
import { checkDayRoutine } from './day-routine-browser.mjs';
import { checkHabits } from './habits-browser.mjs';
import { checkSectionResets } from './section-reset-browser.mjs';
import { checkGuest } from './guest-browser.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const password = 'Routinee-smoke-123!';
const desktopCapture = process.env.ROUTINEE_DESKTOP_SCREENSHOT;
const mobileCapture = process.env.ROUTINEE_MOBILE_SCREENSHOT;
const iosUserAgent = devices['iPhone 13'].userAgent;

async function freePort() {
  const socket = createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  return port;
}

async function ready(url, next) {
  for (let i = 0; i < 120; i++) {
    if (next.exitCode !== null) throw new Error(`Next.js stopped with exit code ${next.exitCode}`);
    if (await fetch(url).then(result => result.ok).catch(() => false)) return;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`Next.js did not become ready at ${url}`);
}

async function signUp(page, email) {
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await fillCredentials(page, email);
  const display = page.getByLabel('Display name', { exact: true });
  if (await display.count()) await display.fill(email.split('@')[0]);
  await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
}

async function signIn(page, email) {
  await fillCredentials(page, email);
  await page.getByRole('button', { name: 'Sign in', exact: true }).first().click();
}

async function fillCredentials(page, email) {
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
}

async function screenshot(page, filename, fullPage = true) {
  if (!filename) return;
  const path = resolve(filename);
  await mkdir(dirname(path), { recursive: true });
  await page.screenshot({ path, fullPage });
}

async function navigate(page, name) {
  await page.getByRole('link', { name, exact: true }).filter({ visible: true }).click();
}

async function checkAssets(page, origin) {
  const manifestPath = await page.locator('link[rel="manifest"]').getAttribute('href');
  assert.ok(manifestPath);
  const response = await page.request.get(new URL(manifestPath, origin).href);
  assert.ok(response.ok(), 'manifest endpoint succeeds');
  const manifest = await response.json();
  assert.equal(manifest.name, 'Routinee');
  assert.equal(manifest.short_name, 'Routinee');
  assert.equal(manifest.display, 'standalone');
  for (const field of ['id', 'scope', 'start_url', 'theme_color', 'background_color']) assert.ok(manifest[field], `manifest has ${field}`);
  for (const size of ['192x192', '512x512']) assert.ok(manifest.icons.some(icon => icon.sizes === size));
  assert.ok(manifest.icons.some(icon => icon.purpose?.split(' ').includes('maskable')));
  for (const icon of manifest.icons) {
    const file = await page.request.get(new URL(icon.src, origin).href);
    assert.ok(file.ok());
    const png = await file.body();
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes);
  }
  const apple = await page.locator('link[rel="apple-touch-icon"]').first().getAttribute('href');
  const appleFile = await page.request.get(new URL(apple, origin).href);
  assert.ok(appleFile.ok());
  const applePng = await appleFile.body();
  assert.equal(applePng.readUInt32BE(16), 180);
  assert.equal(applePng.readUInt32BE(20), 180);
  const worker = await page.request.get(`${origin}/sw.js`);
  assert.ok(worker.ok());
  assert.match(worker.headers()['cache-control'], /no-store/);
}

async function checkInstallDialog(page, { standalone = false, reducedMotion = false } = {}) {
  await page.getByRole('button', { name: 'How to install Routinee' }).click();
  const panel = page.getByRole('dialog', { name: 'Install Routinee' });
  await panel.waitFor();
  if (reducedMotion) assert.equal(await panel.evaluate(dialog => dialog.getAnimations().length), 0);
  assert.match(await panel.innerText(), /iPhone/i);
  assert.match(await panel.innerText(), /Android/i);
  assert.match(await panel.innerText(), /16\.4/);
  if (standalone) assert.match(await panel.innerText(), /You opened Routinee from your home screen/);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'How to install Routinee');
}

async function checkLayout(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'page fits viewport without horizontal scrolling');
}

async function checkForegroundReminder(page) {
  const deadline = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  await page.getByRole('button', { name: 'Add task', exact: true }).filter({ visible: true }).first().click();
  await page.getByLabel('Title', { exact: true }).fill('Foreground reminder check');
  await page.getByLabel('Date', { exact: true }).fill(deadline.slice(0, 10));
  await page.getByLabel('Deadline', { exact: true }).fill(deadline.slice(11, 16));
  await page.getByRole('button', { name: 'Save task', exact: true }).click();
  const reminder = page.locator('.reminder-banner');
  await reminder.getByText('Foreground reminder check', { exact: true }).waitFor({ timeout: 22_000 });
  await reminder.getByRole('button', { name: 'Dismiss reminder' }).click();
  await reminder.waitFor({ state: 'hidden' });
}

async function checkPlanningFeatures(page) {
  for (const title of ['Outline essay', 'Prepare notes', 'Pack bag']) {
    await page.getByRole('button', { name: 'Add task', exact: true }).click();
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByRole('button', { name: 'Save task', exact: true }).click();
    await page.getByRole('button', { name: `Complete ${title}`, exact: true }).waitFor();
  }
  await page.locator('details.home-tools > summary').click();
  await page.getByRole('button', { name: 'Replan today' }).click();
  const plan = page.getByRole('dialog', { name: 'Replan today' });
  for (const title of ['Read chapter', 'Outline essay', 'Prepare notes']) {
    await plan.getByRole('button', { name: `Priority for ${title}`, exact: true }).click();
  }
  await plan.getByText('3 of 3 priorities', { exact: true }).waitFor();
  assert.ok(await plan.getByRole('button', { name: 'Priority for Pack bag' }).isDisabled());
  await plan.getByRole('button', { name: 'Move Outline essay to tomorrow', exact: true }).click();
  await plan.getByText('Outline essay moved to tomorrow.').waitFor();
  await plan.getByText('2 of 3 priorities', { exact: true }).waitFor();
  await plan.getByRole('button', { name: 'Close dialog' }).click();
  await plan.waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('button', { name: 'Complete Outline essay', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Complete Read chapter', exact: true }).click();
  await page.getByRole('button', { name: 'Undo Read chapter', exact: true }).waitFor();

  await page.locator('main').getByRole('link', { name: 'Weekly review', exact: true }).click();
  await page.getByRole('heading', { name: 'Weekly review', exact: true }).waitFor();
  await page.getByText('Read chapter', { exact: true }).waitFor();
  await page.getByText('+0.5 hours', { exact: true }).waitFor();
  await page.getByText('Outline essay', { exact: true }).waitFor();
  await page.getByText('Moved 1 time', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Previous review week' }).click();
  await page.getByText('No tasks finished this week.').waitFor();
  await page.getByRole('button', { name: 'Plan next week' }).click();
  await page.getByRole('heading', { name: 'Calendar', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'week', exact: true }).getAttribute('aria-pressed'), 'true');
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + (8 - (date.getUTCDay() || 7)));
  await page.getByRole('button', { name: 'Add event', exact: true }).click();
  assert.equal(await page.getByLabel('Date', { exact: true }).inputValue(), date.toISOString().slice(0, 10));
  await page.getByRole('button', { name: 'Close dialog' }).click();
  console.log('Replan priorities, moving an occurrence, weekly progress and next-week planning passed.');
}

async function run(browser, origin) {
  const ownerContext = await browser.newContext({ timezoneId: 'UTC', permissions: ['clipboard-read', 'clipboard-write'], viewport: { width: 1440, height: 1000 } });
  const owner = await ownerContext.newPage();
  const unauthorized = await owner.request.post(`${origin}/api/cron/reminders`);
  assert.equal(unauthorized.status(), 401);
  const scheduler = await owner.request.post(`${origin}/api/cron/reminders`, { headers: { authorization: 'Bearer routinee-local-smoke-scheduler' } });
  assert.ok(scheduler.ok(), `authenticated scheduler responded ${scheduler.status()}`);
  assert.equal((await scheduler.json()).deliveryConfirmed, false);
  await owner.goto(origin);
  await checkAssets(owner, origin);
  await signUp(owner, 'owner@example.test');
  await owner.getByRole('heading', { name: 'Today', exact: true }).waitFor();
  await checkInstallDialog(owner);
  await checkLayout(owner);

  await navigate(owner, 'Goals');
  await owner.getByRole('button', { name: 'Add goal', exact: true }).filter({ visible: true }).first().click();
  await owner.getByLabel('Goal title', { exact: true }).fill('Study hours');
  await owner.getByLabel('Target', { exact: true }).fill('2');
  await owner.getByLabel('Unit', { exact: true }).fill('hours');
  await owner.getByLabel('Current value', { exact: true }).fill('0');
  await owner.getByRole('button', { name: 'Save goal', exact: true }).click();
  await owner.getByText('Study hours', { exact: true }).waitFor();

  await navigate(owner, 'Home');
  await owner.getByRole('button', { name: 'Add task', exact: true }).filter({ visible: true }).first().click();
  await owner.getByLabel('Title', { exact: true }).fill('Read chapter');
  await owner.getByLabel('Deadline', { exact: true }).fill('22:00');
  await owner.getByRole('combobox', { name: /^Goal\b/ }).selectOption({ label: 'Study hours' });
  await owner.getByLabel('Contribution', { exact: true }).fill('0.5');
  await owner.getByRole('button', { name: 'Save task', exact: true }).click();
  await owner.getByRole('button', { name: 'Complete Read chapter', exact: true }).click();
  await owner.getByRole('button', { name: 'Undo Read chapter', exact: true }).waitFor();
  await navigate(owner, 'Goals');
  await owner.getByText(/25\s*%/).first().waitFor();
  await navigate(owner, 'Home');
  await owner.getByRole('button', { name: 'Undo Read chapter', exact: true }).click();
  await owner.getByRole('button', { name: 'Complete Read chapter', exact: true }).waitFor();
  await navigate(owner, 'Goals');
  await owner.getByText(/^0\s*%$/).first().waitFor();

  await navigate(owner, 'Calendar');
  await owner.getByRole('button', { name: 'Add event', exact: true }).filter({ visible: true }).first().click();
  await owner.getByLabel('Title', { exact: true }).fill('Course appointment');
  await owner.getByLabel('Start time', { exact: true }).fill('23:20');
  await owner.getByLabel('End time', { exact: true }).fill('23:50');
  await owner.getByRole('button', { name: 'Save event', exact: true }).click();
  for (const mode of ['week', 'agenda', 'month']) {
    await owner.getByRole('button', { name: mode, exact: true }).click();
    await owner.getByText('Course appointment', { exact: true }).filter({ visible: true }).first().waitFor();
  }
  await navigate(owner, 'Home');
  await owner.getByRole('heading', { name: 'Today', exact: true }).waitFor();
  await owner.getByRole('button', { name: 'Dismiss message' }).waitFor({ state: 'hidden' });
  await screenshot(owner, desktopCapture);
  console.log('Desktop task, goal, calendar and install-dialog checks passed.');

  await navigate(owner, 'Leaderboards');
  await owner.getByRole('button', { name: 'Create leaderboard', exact: true }).filter({ visible: true }).first().click();
  await owner.getByLabel('Leaderboard name', { exact: true }).fill('Routinee friends');
  await owner.getByRole('button', { name: 'Create board', exact: true }).click();
  await owner.getByRole('button', { name: 'Copy invite link', exact: true }).click();
  const invite = await owner.evaluate(() => navigator.clipboard.readText());
  assert.ok(new URL(invite).searchParams.get('invite'));

  const mobileContext = await browser.newContext({ ...devices['iPhone 13'], timezoneId: 'UTC', viewport: { width: 375, height: 812 }, userAgent: iosUserAgent, reducedMotion: 'reduce' });
  const friend = await mobileContext.newPage();
  await friend.goto(invite);
  await signUp(friend, 'friend@example.test');
  await friend.getByText('Routinee friends', { exact: true }).filter({ visible: true }).first().waitFor();
  await friend.getByRole('button', { name: 'Join leaderboard', exact: true }).click();
  await friend.getByRole('button', { name: 'Weekly', exact: true }).waitFor();
  await navigate(owner, 'Home');
  await owner.getByRole('button', { name: 'Add task', exact: true }).filter({ visible: true }).first().click();
  await owner.getByLabel('Title', { exact: true }).fill('New points task');
  await owner.getByRole('button', { name: 'Save task', exact: true }).click();
  await owner.getByRole('button', { name: 'Complete New points task', exact: true }).click();
  await owner.getByRole('button', { name: 'Undo New points task', exact: true }).waitFor();
  await friend.reload();
  for (const period of ['Weekly', 'All time']) {
    await friend.getByRole('button', { name: period, exact: true }).click();
    await friend.getByRole('cell', { name: '10', exact: true }).waitFor();
    assert.doesNotMatch(await friend.locator('main').innerText(), /@example\.test|Read chapter|Course appointment|New points task/);
  }

  await navigate(friend, 'Home');
  await friend.getByRole('heading', { name: 'Today', exact: true }).waitFor();
  assert.equal(await friend.getByText('Read chapter', { exact: true }).count(), 0);
  await friend.locator('details.home-tools > summary').click();
  await friend.locator('main').getByRole('link', { name: 'Weekly review', exact: true }).click();
  await friend.getByRole('heading', { name: 'Weekly review', exact: true }).waitFor();
  await friend.getByText('No tasks finished this week.').waitFor();
  await checkLayout(friend);
  await navigate(friend, 'Home');
  await friend.getByRole('heading', { name: 'Today', exact: true }).waitFor();
  await screenshot(friend, mobileCapture, false);
  await checkLayout(friend);
  await friend.setViewportSize({ width: 812, height: 375 });
  await checkLayout(friend);
  await friend.setViewportSize({ width: 375, height: 812 });
  await friend.bringToFront();
  await checkForegroundReminder(friend);
  console.log('Two-account invite, private scoring, mobile layout and foreground reminder checks passed.');

  await friend.context().addInitScript(() => Object.defineProperty(navigator, 'standalone', { configurable: true, value: true }));
  await friend.emulateMedia({ reducedMotion: 'reduce' });
  await friend.reload();
  await checkInstallDialog(friend, { standalone: true, reducedMotion: true });
  await navigate(friend, 'Settings');
  await friend.getByRole('heading', { name: 'Notifications', exact: true }).waitFor();
  await friend.getByText('Browser permission', { exact: true }).waitFor();
  await friend.getByText('Not subscribed', { exact: true }).waitFor();
  await friend.getByRole('button', { name: 'Enable Notifications', exact: true }).waitFor();
  await friend.getByRole('button', { name: 'Send Test Notification', exact: true }).waitFor();
  await friend.evaluate(() => navigator.serviceWorker.ready);
  const cached = await friend.evaluate(async () => (await Promise.all((await caches.keys()).map(async key => {
    return (await (await caches.open(key)).keys()).map(request => new URL(request.url).pathname);
  }))).flat().sort());
  assert.deepEqual(cached, ['/icons/icon-192.png', '/offline.html']);
  await friend.context().setOffline(true);
  await friend.goto(`${origin}/?offline-check=1`);
  assert.match(await friend.locator('body').innerText(), /offline/i);
  assert.doesNotMatch(await friend.locator('body').innerText(), /Read chapter|Course appointment/);
  await friend.waitForFunction(() => document.querySelector('h1 img')?.naturalWidth === 192);

  const passwordContext = await browser.newContext();
  const returning = await passwordContext.newPage();
  await returning.goto(invite);
  await signIn(returning, 'friend@example.test');
  await returning.getByText('Routinee friends', { exact: true }).filter({ visible: true }).first().waitFor();
  await checkPlanningFeatures(owner);
  await Promise.all([ownerContext.close(), mobileContext.close(), passwordContext.close()]);
}

const fixture = await startFixture(0, { studyOwnerEmail: 'study-owner@example.test' });
const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const next = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', String(port)], {
  cwd: root,
  stdio: 'inherit',
  windowsHide: true,
  env: {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: fixture.url,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: fixtureKeys.publishable,
    NEXT_PUBLIC_SUPABASE_SAME_ORIGIN: process.env.ROUTINEE_TEST_SAME_ORIGIN || "",
    SUPABASE_SERVICE_ROLE_KEY: fixtureKeys.service,
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: '',
    VAPID_PRIVATE_KEY: '',
    CRON_SECRET: 'routinee-local-smoke-scheduler',
  },
});

let browser;
try {
  await ready(origin, next);
  browser = await chromium.launch({ executablePath: process.env.ROUTINEE_BROWSER, channel: process.env.ROUTINEE_BROWSER ? undefined : 'msedge' });
  const boardExitOnly = process.env.ROUTINEE_TEST_BOARD_EXIT_ONLY === 'true';
  const coachOnly = process.env.ROUTINEE_TEST_COACH_ONLY === 'true';
  const languageOnly = process.env.ROUTINEE_TEST_LANGUAGE_ONLY === 'true';
  const featuresOnly = process.env.ROUTINEE_TEST_FEATURES_ONLY === 'true';
  const historyOnly = process.env.ROUTINEE_TEST_CHAT_HISTORY_ONLY === 'true';
  const polishOnly = process.env.ROUTINEE_TEST_POLISH_ONLY === 'true';
  const accountOnly = process.env.ROUTINEE_TEST_ACCOUNT_ONLY === 'true';
  const dailyOnly = process.env.ROUTINEE_TEST_DAILY_ONLY === 'true';
  const taskFocusOnly = process.env.ROUTINEE_TEST_TASK_FOCUS_ONLY === 'true';
  const routinesOnly = process.env.ROUTINEE_TEST_ROUTINES_ONLY === 'true';
  const habitsOnly = process.env.ROUTINEE_TEST_HABITS_ONLY === 'true';
  const resetsOnly = process.env.ROUTINEE_TEST_RESETS_ONLY === 'true';
  const guestOnly = process.env.ROUTINEE_TEST_GUEST_ONLY === 'true';
  if (!polishOnly && !accountOnly && !dailyOnly && !taskFocusOnly && !routinesOnly && !habitsOnly && !resetsOnly && !guestOnly) {
  if (!languageOnly && !featuresOnly && !historyOnly) {
  if (!coachOnly && !boardExitOnly && process.env.ROUTINEE_TEST_STUDY_ONLY !== 'true') await checkPasswordRecovery(browser, origin, fixture);
  if (!coachOnly && !boardExitOnly && process.env.ROUTINEE_TEST_PASSWORD_RECOVERY_ONLY !== 'true') await checkPro(browser, origin, fixture);
  if (!coachOnly && !boardExitOnly && process.env.ROUTINEE_TEST_PASSWORD_RECOVERY_ONLY !== 'true' && process.env.ROUTINEE_TEST_STUDY_ONLY !== 'true') await run(browser, origin);
  if (!coachOnly && (boardExitOnly || process.env.ROUTINEE_TEST_PASSWORD_RECOVERY_ONLY !== 'true' && process.env.ROUTINEE_TEST_STUDY_ONLY !== 'true')) await checkBoardExit(browser, origin);
  if (coachOnly || !boardExitOnly && process.env.ROUTINEE_TEST_PASSWORD_RECOVERY_ONLY !== 'true' && process.env.ROUTINEE_TEST_STUDY_ONLY !== 'true') await checkCoach(browser, origin, fixture);
  }
  if (languageOnly || !historyOnly && !featuresOnly && !coachOnly && !boardExitOnly && process.env.ROUTINEE_TEST_PASSWORD_RECOVERY_ONLY !== 'true' && process.env.ROUTINEE_TEST_STUDY_ONLY !== 'true') await checkLanguages(browser, origin);
  if (featuresOnly || !historyOnly && !languageOnly && !coachOnly && !boardExitOnly && process.env.ROUTINEE_TEST_PASSWORD_RECOVERY_ONLY !== 'true' && process.env.ROUTINEE_TEST_STUDY_ONLY !== 'true') {
    await checkFocusClock();
    await checkFocus(browser, origin, fixture);
    await checkCoachPlans(browser, origin);
  }
  if (historyOnly || !featuresOnly && !languageOnly && !coachOnly && !boardExitOnly && process.env.ROUTINEE_TEST_PASSWORD_RECOVERY_ONLY !== 'true' && process.env.ROUTINEE_TEST_STUDY_ONLY !== 'true') await checkChatHistory(browser, origin, fixture);
  }
  const fullSuite = ![polishOnly, accountOnly, dailyOnly, taskFocusOnly, routinesOnly, habitsOnly, resetsOnly, guestOnly, languageOnly, featuresOnly, historyOnly, coachOnly, boardExitOnly].some(Boolean)
    && process.env.ROUTINEE_TEST_PASSWORD_RECOVERY_ONLY !== 'true' && process.env.ROUTINEE_TEST_STUDY_ONLY !== 'true';
  if (polishOnly || fullSuite) await checkMobilePolish(browser, origin, fixture);
  if (accountOnly || fullSuite) await checkAccountReliability(browser, origin, fixture);
  if (dailyOnly || fullSuite) await checkDailyPolish(browser, origin);
  if (taskFocusOnly || fullSuite) await checkTaskFocus(browser, origin, fixture);
  if (routinesOnly && habitsOnly) {
    const checks = await Promise.allSettled([checkRoutineTemplates(browser, origin, fixture), checkHabits(browser, origin, fixture)]);
    const errors = checks.filter(check => check.status === 'rejected').map(check => check.reason);
    if (errors.length) throw new AggregateError(errors, 'Routine and habit browser checks failed');
  } else {
    if (routinesOnly || fullSuite) await checkRoutineTemplates(browser, origin, fixture);
    if (habitsOnly || fullSuite) await checkHabits(browser, origin, fixture);
  }
  if (routinesOnly || fullSuite) await checkDayRoutine(browser, origin);
  if (resetsOnly || fullSuite) await checkSectionResets(browser, origin);
  if (guestOnly || fullSuite) await checkGuest(browser, origin);
  console.log('Browser checks passed across desktop and emulated mobile viewports.');
} catch (error) {
  if (process.env.ROUTINEE_BROWSER_DEBUG && browser) {
    for (const context of browser.contexts()) for (const page of context.pages()) {
      console.error(page.url(), await page.locator('body').ariaSnapshot({ timeout: 1000 }).catch(() => 'Unavailable'));
    }
  }
  throw error;
} finally {
  await browser?.close();
  next.kill();
  await fixture.close();
}
