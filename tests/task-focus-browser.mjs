import assert from 'node:assert/strict';

export async function checkTaskFocus(browser, origin, fixture) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, timezoneId: 'UTC', reducedMotion: 'reduce' });
  const page = await context.newPage();
  const email = 'task-focus@example.test';
  const starts = [];
  try {
    await page.route('**/rpc/focus_start', route => { starts.push(route.request().postDataJSON()); return route.continue(); });
    await page.goto(origin);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByLabel('Display name', { exact: true }).fill('Task focus member');
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill('Linked-focus-123!');
    await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
    for (const title of ['Read biology chapter', 'Practice algebra']) {
      await page.getByRole('button', { name: 'Add task', exact: true }).click();
      await page.getByLabel('Title', { exact: true }).fill(title);
      await page.getByLabel('Deadline', { exact: true }).fill('22:00');
      await page.getByRole('button', { name: 'Save task', exact: true }).click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
    }
    await page.getByRole('button', { name: 'Focus on Read biology chapter', exact: true }).click();
    await page.getByRole('heading', { name: 'Focus', exact: true }).waitFor();
    const selected = await page.getByLabel('Focus task', { exact: true }).inputValue();
    assert.match(selected, /^[0-9a-f-]{36}$/i);
    assert.equal(starts.length, 0, 'choosing a task does not start a session');
    await page.getByRole('button', { name: 'Start focus', exact: true }).click();
    await page.getByRole('button', { name: 'Pause', exact: true }).waitFor();
    assert.equal(starts.length, 1);
    assert.equal(starts[0].p_task, selected);
    assert.equal(await page.getByLabel('Focus task', { exact: true }).isDisabled(), true);
    await page.getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).click();
    await page.getByRole('button', { name: 'Focus on Practice algebra', exact: true }).click();
    await page.getByRole('button', { name: 'Pause', exact: true }).waitFor();
    assert.equal(await page.getByLabel('Focus task', { exact: true }).inputValue(), selected, 'an existing session keeps its original task');
    assert.equal(starts.length, 1);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('button', { name: 'Resume', exact: true }).waitFor();
    await page.reload();
    await page.getByRole('button', { name: 'Resume', exact: true }).waitFor();
    await page.locator('.focus-task').filter({ hasText: 'Read biology chapter' }).waitFor();
    await page.getByRole('button', { name: 'Resume', exact: true }).click();
    await page.getByRole('button', { name: 'Pause', exact: true }).waitFor();
    await fixture.finishFocus(email);
    await page.getByRole('button', { name: 'Refresh focus', exact: true }).click();
    await page.getByRole('heading', { name: 'Time for a break', exact: true }).waitFor();
    await page.locator('.focus-history').getByText('Read biology chapter', { exact: true }).waitFor();
    await page.locator('.focus-by-task > summary').click();
    const row = page.locator('.focus-by-task li').filter({ hasText: 'Read biology chapter' });
    await row.waitFor();
    assert.match(await row.innerText(), /25 min/);
    await page.getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).click();
    await page.getByRole('button', { name: 'Complete Read biology chapter', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Complete Read biology chapter', exact: true }).count(), 1, 'focus never silently completes the task');
    await page.getByRole('button', { name: 'Language', exact: true }).filter({ visible: true }).click();
    await page.getByRole('button', { name: 'العربية', exact: true }).click();
    await page.getByRole('button', { name: 'التركيز على Practice algebra', exact: true }).click();
    await page.getByLabel('مهمة التركيز', { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    console.log('Task-linked focus passed: explicit start, fixed active task, pause/reload, real time totals and Arabic mobile layout.');
  } finally { await context.close(); }
}
