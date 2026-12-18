import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

// These regressions catch interval-based drift, client clock skew and charging
// a paused session. Run independently with: node tests/focus-browser.mjs --clock.
export async function checkFocusClock() {
  const source = await readFile(new URL('../src/lib/focus.ts', import.meta.url), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const { anchorFocusStatus, focusRemainingSeconds, breakRemainingSeconds, focusClockText } = await import(`data:text/javascript;base64,${Buffer.from(output).toString('base64')}`);
  const current = { id: 'session', task_id: null, task_title: null, state: 'running', target_seconds: 1500, elapsed_seconds: 100, remaining_seconds: 1400, deadline: '2026-11-21T10:25:00Z' };
  const value = { server_now: '2026-11-21T10:01:40Z', current, today_seconds: 0, week_seconds: 0, completed_today: 0, break_until: null, recent: [] };
  const receivedAt = Date.parse('2026-11-21T14:01:40Z'); // Client clock is four hours ahead.
  const anchor = anchorFocusStatus(value, receivedAt);
  assert.equal(focusRemainingSeconds(anchor, receivedAt), 1400);
  assert.equal(focusRemainingSeconds(anchor, receivedAt + 61_000), 1339, 'background gaps use absolute elapsed time');
  assert.equal(focusRemainingSeconds(anchor, receivedAt + 10_000_000), 0, 'expired timers never become negative');
  const paused = anchorFocusStatus({ ...value, current: { ...current, state: 'paused', deadline: null } }, receivedAt);
  assert.equal(focusRemainingSeconds(paused, receivedAt + 10_000_000), 1400, 'paused time never accrues');
  const breakClock = anchorFocusStatus({ ...value, current: null, break_until: '2026-11-21T10:06:40Z' }, receivedAt);
  assert.equal(breakRemainingSeconds(breakClock, receivedAt + 120_000), 180);
  assert.equal(breakRemainingSeconds(breakClock, receivedAt + 400_000), 0);
  assert.equal(focusClockText(65, 'en'), '01:05');
  assert.match(focusClockText(65, 'ar-SY'), /:/);
  console.log('Focus clock checks passed: server offset, background elapsed time, pause, expiry and break.');
}

async function signup(page, origin) {
  await page.goto(origin);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByLabel('Display name', { exact: true }).fill('Focus member');
  await page.getByLabel('Email', { exact: true }).fill('focus-member@example.test');
  await page.getByLabel('Password', { exact: true }).fill('Focus-browser-123!');
  await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
}

export async function checkFocus(browser, origin, fixture) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: 'reduce', timezoneId: 'UTC' });
  const page = await context.newPage();
  try {
    await signup(page, origin);
    await page.goto(`${origin}/focus`);
    await page.getByRole('heading', { name: 'Focus', exact: true }).waitFor();
    const start = page.getByRole('button', { name: 'Start focus', exact: true });
    await start.waitFor();
    assert.equal(await page.getByRole('button', { name: '25 min', exact: true }).getAttribute('aria-pressed'), 'true');
    await start.click();
    await page.getByRole('button', { name: 'Pause', exact: true }).waitFor();
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    const resume = page.getByRole('button', { name: 'Resume', exact: true });
    await resume.waitFor();
    const paused = await page.locator('[data-focus-clock]').innerText();
    await page.waitForTimeout(1300);
    assert.equal(await page.locator('[data-focus-clock]').innerText(), paused, 'paused display remains fixed');
    await page.reload();
    await page.getByRole('button', { name: 'Resume', exact: true }).waitFor();
    assert.equal(await page.locator('[data-focus-clock]').innerText(), paused, 'paused session survives reload');
    await page.getByRole('button', { name: 'Resume', exact: true }).click();
    await page.getByRole('button', { name: 'Pause', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    const stopping = page.getByRole('dialog', { name: 'Stop focus?', exact: true });
    await stopping.getByRole('button', { name: 'Keep focusing', exact: true }).click();
    await stopping.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await stopping.getByRole('button', { name: 'Stop focus', exact: true }).click();
    await stopping.waitFor({ state: 'hidden' });
    await start.waitFor();
    await page.locator('.focus-history').getByText('Stopped', { exact: true }).waitFor();

    // Age the actual private fixture session, then let the real status RPC
    // finalize it. This verifies completion and saved totals without a long wait.
    await page.getByRole('button', { name: '15 min', exact: true }).click();
    await start.click();
    await page.getByRole('button', { name: 'Pause', exact: true }).waitFor();
    await fixture.finishFocus('focus-member@example.test');
    await page.getByRole('button', { name: 'Refresh focus', exact: true }).click();
    await page.getByRole('heading', { name: 'Time for a break', exact: true }).waitFor();
    await page.locator('.focus-history').getByText('Completed', { exact: true }).waitFor();
    assert.match(await page.locator('[data-focus-clock]').innerText(), /^0[45]:\d{2}$/, 'completed session enters the server five-minute break');
    assert.equal(await page.locator('.focus-totals dl > div').nth(0).locator('dd').innerText(), '15 min', 'completed focus is reflected in today total');
    assert.equal(await page.locator('.focus-totals dl > div').nth(1).locator('dd').innerText(), '15 min', 'completed focus is reflected in week total');
    assert.equal(await page.locator('.focus-totals dl > div').nth(2).locator('dd').innerText(), '1', 'one session completed today');
    assert.equal(await page.locator('.focus-history li').count(), 2, 'completed and stopped sessions are saved exactly once');
    await page.reload();
    await page.getByRole('heading', { name: 'Time for a break', exact: true }).waitFor();
    assert.equal(await page.locator('.focus-history li').count(), 2, 'reload does not duplicate completion');
    assert.equal(await page.locator('.focus-totals dl > div').nth(2).locator('dd').innerText(), '1', 'completion count survives reload');

    await page.setViewportSize({ width: 320, height: 812 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'English focus fits 320px');
    const before = await page.locator('.focus-duration button').evaluateAll(buttons => buttons.map(button => Math.round(button.getBoundingClientRect().x)));
    await page.getByRole('button', { name: 'Language', exact: true }).filter({ visible: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'العربية', exact: true }).click();
    await page.getByRole('heading', { name: 'التركيز', exact: true }).waitFor();
    const after = await page.locator('.focus-duration button').evaluateAll(buttons => buttons.map(button => Math.round(button.getBoundingClientRect().x)));
    assert.deepEqual(after, before, 'Arabic keeps duration controls in their positions');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Arabic focus fits 320px');
    await page.getByRole('heading', { name: 'حان وقت الاستراحة', exact: true }).waitFor();
    if (process.env.ROUTINEE_FOCUS_SCREENSHOT) await page.screenshot({ path: process.env.ROUTINEE_FOCUS_SCREENSHOT, fullPage: true });
    console.log('Focus browser checks passed: start, pause, reload, resume, stop confirmation, completion, persisted break/totals/history and 320px bilingual layout.');
  } finally { await context.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv.includes('--clock')) await checkFocusClock();
