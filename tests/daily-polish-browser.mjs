import assert from 'node:assert/strict';

export async function checkDailyPolish(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, timezoneId: 'UTC', reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await page.goto(origin);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByLabel('Display name', { exact: true }).fill('Daily polish');
    await page.getByLabel('Email', { exact: true }).fill('daily-polish@example.test');
    await page.getByLabel('Password', { exact: true }).fill('Daily-polish-123!');
    await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
    assert.equal(await page.locator('details.home-tools').getAttribute('open'), null);
    assert.equal(await page.getByRole('button', { name: 'Replan today', exact: true }).isVisible(), false);
    assert.equal(await page.getByRole('link', { name: 'Study', exact: true }).count(), 0);
    await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click();
    await page.getByLabel('Quiet hours', { exact: true }).check();
    await page.getByLabel('Quiet hours start', { exact: true }).fill('22:30');
    await page.getByLabel('Quiet hours end', { exact: true }).fill('07:15');
    await page.getByRole('button', { name: 'Save settings', exact: true }).click();
    await page.locator('.save-indicator').getByText('Saved', { exact: true }).waitFor();
    await page.reload();
    await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
    assert.equal(await page.getByLabel('Quiet hours', { exact: true }).isChecked(), true);
    assert.equal(await page.getByLabel('Quiet hours start', { exact: true }).inputValue(), '22:30');
    assert.equal(await page.getByLabel('Quiet hours end', { exact: true }).inputValue(), '07:15');
    await page.locator('.phone-check > summary').click();
    await page.getByText('Check notifications on this phone', { exact: true }).waitFor();
    await page.getByLabel('Quiet hours', { exact: true }).uncheck();
    await page.getByRole('button', { name: 'Save settings', exact: true }).click();
    await page.locator('.save-indicator').getByText('Saved', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).click();

    let completeSave;
    const pendingSave = new Promise(resolve => { completeSave = resolve; });
    let failSave = true;
    await page.route('**/rpc/save_item', async route => {
      await pendingSave;
      if (failSave) { failSave = false; return route.fulfill({ status: 503, json: { message: 'Connection interrupted' } }); }
      return route.continue();
    });
    const deadline = new Date(Date.now() + 5 * 60000).toISOString();
    await page.getByRole('button', { name: 'Add task', exact: true }).click();
    await page.getByLabel('Title', { exact: true }).fill('Snooze practice');
    await page.getByLabel('Date', { exact: true }).fill(deadline.slice(0, 10));
    await page.getByLabel('Deadline', { exact: true }).fill(deadline.slice(11, 16));
    await page.getByRole('button', { name: 'Save task', exact: true }).click();
    await page.locator('.save-indicator').getByText('Saving…', { exact: true }).waitFor();
    completeSave();
    await page.locator('.save-indicator').getByText('Couldn’t sync', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('Title', { exact: true }).inputValue(), 'Snooze practice');
    await page.getByRole('button', { name: 'Save task', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.locator('.save-indicator').getByText('Saved', { exact: true }).waitFor();
    const reminder = page.locator('.reminder-banner');
    await reminder.getByText('Snooze practice', { exact: true }).waitFor({ timeout: 22000 });
    const snoozed = page.waitForResponse(response => response.url().endsWith('/rpc/reminder_snooze'));
    await reminder.getByRole('button', { name: 'Snooze 15 min', exact: true }).click();
    const response = await snoozed;
    assert.equal(response.status(), 200);
    const receipt = await response.json();
    assert.ok(Date.parse(receipt.snoozed_until) > Date.now() + 14 * 60000);
    await reminder.waitFor({ state: 'hidden' });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    console.log('Quiet-hour persistence, honest save states, retained failed draft, snooze and uncluttered Home passed.');
  } finally { await context.close(); }
}
