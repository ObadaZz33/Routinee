import assert from 'node:assert/strict';
import { fixtureKeys } from './local-supabase.mjs';

export async function checkDayRoutine(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, timezoneId: 'UTC' });
  const page = await context.newPage();
  try {
    await page.goto(origin);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByLabel('Display name', { exact: true }).fill('Day routine');
    await page.getByLabel('Email', { exact: true }).fill('day-routine@example.test');
    await page.getByLabel('Password', { exact: true }).fill('Day-routine-123!');
    await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Add task', exact: true }).click();
    const task = page.getByRole('dialog');
    await task.getByLabel('Title', { exact: true }).fill('Read geography');
    await task.getByText('More options', { exact: true }).click();
    await task.getByLabel('Time zone', { exact: true }).selectOption('Asia/Damascus');
    await task.getByLabel('Deadline', { exact: true }).fill('11:45');
    await task.getByLabel('Notes (optional)', { exact: true }).fill('Bring the atlas');
    await task.locator('input[name="reminder"]').fill('0');
    await task.getByText('More options', { exact: true }).click();
    await task.getByRole('button', { name: 'Save task', exact: true }).click();
    await task.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Complete Read geography', exact: true }).click();
    await page.getByRole('button', { name: 'Undo Read geography', exact: true }).waitFor();
    const action = page.getByRole('button', { name: 'Save day as routine', exact: true });
    assert.equal(await action.isVisible(), false, 'Home action belongs inside collapsed Planning tools');
    await page.locator('details.home-tools > summary').click();
    await action.click({ timeout: 5000 });
    const editor = page.getByRole('dialog', { name: 'Create routine', exact: true });
    assert.equal(await editor.getByLabel('Title 1', { exact: true }).inputValue(), 'Read geography');
    assert.equal(await editor.getByLabel('Deadline 1', { exact: true }).inputValue(), '08:45');
    assert.equal(await editor.getByLabel('Notes 1', { exact: true }).inputValue(), 'Bring the atlas');
    assert.equal(await editor.getByLabel('Reminder 1', { exact: true }).inputValue(), '0');
    await editor.getByLabel('Routine name', { exact: true }).fill('Geography mornings');
    await editor.getByLabel('Title 1', { exact: true }).fill('Review geography notes');
    await editor.getByRole('button', { name: 'Save routine', exact: true }).click();
    await page.getByRole('heading', { name: 'Geography mornings', exact: true }).waitFor();
    await page.getByRole('link', { name: 'Calendar', exact: true }).filter({ visible: true }).click();
    const selected = page.getByRole('region', { name: 'Selected day', exact: true });
    await selected.getByRole('button', { name: 'Save day as routine', exact: true }).click();
    assert.equal(await editor.getByLabel('Title 1', { exact: true }).inputValue(), 'Read geography', 'source task stays intact and Calendar opens a fresh draft');
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    await page.getByRole('heading', { name: 'Geography mornings', exact: true }).waitFor();
    assert.equal(await page.locator('.routine-template-card').count(), 1, 'cancel creates no template');
    await page.getByRole('button', { name: 'Create routine', exact: true }).click();
    assert.equal(await editor.getByLabel('Title 1', { exact: true }).inputValue(), '', 'a canceled copy does not reappear in a new routine');
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });

    const auth = await page.evaluate(() => {
      const key = Object.keys(localStorage).find(value => value.startsWith('sb-') && value.endsWith('-auth-token'));
      return JSON.parse(localStorage.getItem(key)).access_token;
    });
    const headers = { apikey: fixtureKeys.publishable, authorization: `Bearer ${auth}` };
    const date = new Date().toISOString().slice(0, 10);
    const add = async data => {
      const result = await page.request.post(`${origin}/api/backend/rest/v1/rpc/save_item`, {
        headers, data: { p_id: null, p_scope: 'series', p_data: { date, timezone: 'UTC', end_time: '18:00', repeat: 'none', ...data } },
      });
      assert.equal(result.status(), 200);
    };
    for (let index = 1; index <= 12; index++) await add({ kind: 'task', title: `Routine choice ${index}` });
    await add({ kind: 'event', title: 'Calendar event to leave out', start_time: '17:00' });
    await page.goto(`${origin}/calendar`);
    await selected.getByText('Calendar event to leave out', { exact: true }).waitFor();
    await selected.getByRole('button', { name: 'Save day as routine', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'Choose tasks for the routine', exact: true });
    await picker.waitFor();
    assert.equal(await picker.getByRole('checkbox').count(), 13);
    assert.equal(await picker.getByText('Calendar event to leave out', { exact: true }).count(), 0);
    const picks = picker.getByRole('checkbox');
    for (let index = 0; index < 13; index++) await picks.nth(index).check();
    assert.equal(await picks.nth(12).isEnabled(), true);
    await picker.getByRole('button', { name: 'Review tasks', exact: true }).click();
    await editor.getByLabel('Routine name', { exact: true }).fill('Thirteen selected tasks');
    await editor.getByRole('button', { name: 'Save routine', exact: true }).click();
    const card = page.locator('.routine-template-card').filter({ hasText: 'Thirteen selected tasks' });
    await card.getByRole('button', { name: 'Add to a day', exact: true }).click();
    const preview = page.getByRole('dialog', { name: 'Add routine to a day', exact: true });
    await preview.getByText('13 tasks selected', { exact: true }).waitFor();
    const deadlines = preview.getByRole('list', { name: 'Selected deadlines', exact: true });
    assert.equal(await deadlines.isVisible(), false, 'a long recap starts collapsed');
    await preview.getByText('Selected deadlines', { exact: true }).click();
    assert.equal(await deadlines.getByRole('listitem').count(), 13);
    await preview.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('link', { name: 'Calendar', exact: true }).filter({ visible: true }).click();
    await selected.getByRole('button', { name: 'Save day as routine', exact: true }).click();
    await picker.getByRole('checkbox', { name: /Routine choice 12/ }).check();
    await picker.getByRole('button', { name: 'Review tasks', exact: true }).click();
    assert.equal(await editor.getByLabel('Title 1', { exact: true }).inputValue(), 'Routine choice 12');
    assert.equal(await editor.getByLabel('Title 2', { exact: true }).count(), 0);
    assert.ok(await editor.evaluate(element => element.scrollWidth <= element.clientWidth));
    console.log('Save day as routine passed from Home and Calendar, including editable copies, cancellation and choosing from a full day.');
  } finally { await context.close(); }
}
