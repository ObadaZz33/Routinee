import assert from 'node:assert/strict';

const email = 'habit-member@example.test';
const title = 'Read private habit';

async function signup(page, origin) {
  await page.goto(origin);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByLabel('Display name', { exact: true }).fill('Habit member');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('Habits-browser-123!');
  await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
}

function habitRow(page, name) {
  return page.locator('[data-habit-row]').filter({ has: page.getByRole('heading', { name, exact: true }) });
}

// Catches missing persistence, increment-based retries, destructive archival,
// schedules leaking into today's count and private content stored in the browser.
export async function checkHabits(browser, origin, fixture) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: 'reduce', timezoneId: 'UTC' });
  const page = await context.newPage();
  try {
    await signup(page, origin);
    await page.goto(`${origin}/habits`);
    await page.getByRole('heading', { name: 'Habits', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Add habit', exact: true }).first().click();
    let editor = page.getByRole('dialog', { name: 'Add habit', exact: true });
    await editor.getByLabel('Habit name', { exact: true }).fill(title);
    await editor.getByLabel('Track by', { exact: true }).selectOption('pages');
    await editor.getByLabel('Daily target', { exact: true }).fill('12');
    await editor.getByRole('button', { name: 'Save habit', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    let row = habitRow(page, title);
    await row.getByRole('checkbox', { name: title, exact: true }).waitFor();
    assert.equal(await row.getByRole('checkbox').getAttribute('aria-checked'), 'false');
    await row.getByRole('button', { name: `Set progress for ${title}`, exact: true }).click();
    let progress = page.getByRole('dialog', { name: 'Set progress', exact: true });
    await progress.getByLabel('Pages completed', { exact: true }).fill('6');
    await progress.getByRole('button', { name: 'Save progress', exact: true }).click();
    await progress.waitFor({ state: 'hidden' });
    await page.reload();
    row = habitRow(page, title);
    await row.getByText('6 / 12 pages', { exact: true }).waitFor();

    // Let the actual DB save happen, then drop its response. Retrying a total
    // must still save seven pages rather than counting seven pages twice.
    let dropResponse = true;
    await page.route('**/rest/v1/rpc/habit_log', async route => {
      if (!dropResponse) return route.continue();
      dropResponse = false;
      await route.fetch();
      await route.abort('failed');
    });
    await row.getByRole('button', { name: `Set progress for ${title}`, exact: true }).click();
    progress = page.getByRole('dialog', { name: 'Set progress', exact: true });
    await progress.getByLabel('Pages completed', { exact: true }).fill('7');
    await progress.getByRole('button', { name: 'Save progress', exact: true }).click();
    await progress.getByRole('alert').waitFor();
    assert.equal(await progress.getByLabel('Pages completed', { exact: true }).inputValue(), '7', 'failed save retains the intended absolute total');
    await progress.getByRole('button', { name: 'Save progress', exact: true }).click();
    await progress.waitFor({ state: 'hidden' });
    await page.unroute('**/rest/v1/rpc/habit_log');
    await row.getByText('7 / 12 pages', { exact: true }).waitFor();
    await row.getByRole('checkbox', { name: title, exact: true }).click();
    await page.waitForFunction(name => [...document.querySelectorAll('[data-habit-row]')].find(element => element.querySelector('h3')?.textContent === name)?.querySelector('[role="checkbox"]')?.getAttribute('aria-checked') === 'true', title);
    await row.getByText('12 / 12 pages', { exact: true }).waitFor();
    await row.getByRole('button', { name: `View progress for ${title}`, exact: true }).click();
    let history = page.getByRole('dialog', { name: title, exact: true });
    assert.equal(await history.locator('[data-habit-day]').count(), 28, 'detail includes the full 28-day history');
    assert.equal(await history.locator('[data-habit-day][data-complete="true"]').count(), 1, 'completed day is represented in history');
    await history.locator('[data-habit-selected-day]').getByText('12 / 12 pages', { exact: true }).waitFor();
    const oldestDay = await history.locator('[data-habit-day]').first().getAttribute('data-habit-day');
    await history.locator('[data-habit-day]').first().getByRole('button').click();
    assert.equal(await history.locator('[data-habit-selected-day]').getAttribute('data-habit-selected-day'), oldestDay, 'tap selects the requested historical day');
    await history.locator('[data-habit-selected-day]').getByText('0 / 12 pages', { exact: true }).waitFor();
    await history.getByRole('button', { name: 'Close dialog', exact: true }).click();
    await history.waitFor({ state: 'hidden' });
    await row.getByRole('checkbox', { name: title, exact: true }).click();
    await row.getByText('0 / 12 pages', { exact: true }).waitFor();
    await row.getByRole('checkbox', { name: title, exact: true }).click();
    await row.getByText('12 / 12 pages', { exact: true }).waitFor();

    await row.getByRole('button', { name: `Edit ${title}`, exact: true }).click();
    editor = page.getByRole('dialog', { name: 'Edit habit', exact: true });
    assert.ok(await editor.getByLabel('Track by', { exact: true }).isDisabled(), 'editing cannot reinterpret existing pages as minutes or checkoffs');
    assert.equal(await editor.getByLabel('Track by', { exact: true }).inputValue(), 'pages', 'existing unit remains pages');
    await editor.getByLabel('Daily target', { exact: true }).fill('15');
    await editor.getByRole('button', { name: 'Save habit', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    await row.getByText('12 / 15 pages', { exact: true }).waitFor();
    assert.equal(await row.getByRole('checkbox').getAttribute('aria-checked'), 'false', 'editing target recalculates today without discarding progress');

    // A different weekday must not inflate the due-today summary.
    const currentDay = new Date().getUTCDay() || 7;
    const nextDay = currentDay % 7 + 1;
    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    await page.getByRole('button', { name: 'Add habit', exact: true }).first().click();
    editor = page.getByRole('dialog', { name: 'Add habit', exact: true });
    await editor.getByLabel('Habit name', { exact: true }).fill('Stretch private habit');
    await editor.getByLabel('Repeat', { exact: true }).selectOption('selected');
    await editor.getByRole('checkbox', { name: days[nextDay - 1], exact: true }).check();
    await editor.getByRole('button', { name: 'Save habit', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('region', { name: 'Today’s habits', exact: true }).locator('[data-habit-row]').count(), 1, 'only scheduled habits appear in today list');

    await row.getByRole('button', { name: `Edit ${title}`, exact: true }).click();
    editor = page.getByRole('dialog', { name: 'Edit habit', exact: true });
    await editor.getByRole('button', { name: 'Archive habit', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    assert.equal(await habitRow(page, title).count(), 0, 'archived habit leaves active list');
    await page.getByRole('button', { name: 'Archived habits', exact: true }).click();
    row = habitRow(page, title);
    await row.getByRole('button', { name: `Restore ${title}`, exact: true }).click();
    await row.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Active habits', exact: true }).click();
    row = habitRow(page, title);
    await row.getByText('12 / 15 pages', { exact: true }).waitFor();
    await row.getByRole('button', { name: `View progress for ${title}`, exact: true }).click();
    history = page.getByRole('dialog', { name: title, exact: true });
    assert.equal(await history.locator('[data-habit-day]').count(), 28, 'archival and restoration preserve history');
    await history.getByRole('button', { name: 'Close dialog', exact: true }).click();
    await history.waitFor({ state: 'hidden' });
    const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
    assert.doesNotMatch(storage, /Read private habit|Stretch private habit/, 'private habits are never cached in browser storage');

    await page.setViewportSize({ width: 320, height: 812 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'English habits fit 320px');
    await page.getByRole('button', { name: 'Language', exact: true }).filter({ visible: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'العربية', exact: true }).click();
    await page.getByRole('heading', { name: 'العادات', exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Arabic habits fit 320px');
    await page.getByRole('button', { name: 'إضافة عادة', exact: true }).first().click();
    editor = page.getByRole('dialog', { name: 'إضافة عادة', exact: true });
    await editor.getByLabel('اسم العادة', { exact: true }).fill('عادة عربية');
    assert.ok(await editor.evaluate(element => element.scrollWidth <= element.clientWidth), 'Arabic habit editor fits 320px');
    await editor.getByRole('button', { name: 'إغلاق النافذة', exact: true }).click();
    if (process.env.ROUTINEE_HABITS_SCREENSHOT) await page.screenshot({ path: process.env.ROUTINEE_HABITS_SCREENSHOT, fullPage: true });
    console.log('Habits browser checks passed: absolute progress and retry, completion/undo, edit, schedule, 28-day history, archive/restore, privacy and 320px bilingual UI.');
  } finally { await context.close(); }
}
