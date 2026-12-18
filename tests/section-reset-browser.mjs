import assert from 'node:assert/strict';

export async function checkSectionResets(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' });
  const page = await context.newPage();
  const requests = [];
  let drop = true;
  try {
    await page.goto(origin);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByLabel('Display name', { exact: true }).fill('Section reset tester');
    await page.getByLabel('Email', { exact: true }).fill('section-reset@example.test');
    await page.getByLabel('Password', { exact: true }).fill('Section-reset-123!');
    await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
    async function addTask(title) {
      await page.getByRole('button', { name: 'Add task', exact: true }).click();
      const form = page.getByRole('dialog', { name: 'Add task', exact: true });
      await form.getByLabel('Title', { exact: true }).fill(title);
      await form.getByRole('button', { name: 'Save task', exact: true }).click();
      await form.waitFor({ state: 'hidden' });
      await page.getByText(title, { exact: true }).waitFor();
    }
    await addTask('One task to clear');
    await addTask('Another task to clear');
    await page.route('**/api/backend/rest/v1/rpc/reset_section', async route => {
      const body = route.request().postDataJSON();
      requests.push(body);
      if (body.p_section !== 'tasks' || !drop) return route.continue();
      drop = false;
      const result = await route.fetch();
      assert.ok(result.ok());
      await route.abort();
    });
    await page.locator('details.home-tools > summary').click();
    const trigger = page.getByRole('button', { name: 'Reset all tasks', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Reset all tasks?', exact: true });
    await trigger.click({ timeout: 6000 });
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(requests.length, 0);
    assert.ok(await page.getByText('One task to clear', { exact: true }).isVisible());
    await trigger.click();
    await dialog.getByRole('button', { name: 'Reset all tasks', exact: true }).click();
    await dialog.getByRole('alert').waitFor();
    await dialog.getByRole('button', { name: 'Retry reset', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('heading', { name: 'Nothing on your list today' }).waitFor();
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], requests[1], 'a lost response retries with the same request ID');
    await addTask('A task on the calendar');

    await page.getByRole('button', { name: 'Language', exact: true }).filter({ visible: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'العربية', exact: true }).click();
    await page.getByRole('link', { name: 'التقويم', exact: true }).filter({ visible: true }).click();
    await page.getByRole('button', { name: 'إفراغ التقويم', exact: true }).click();
    const calendar = page.getByRole('dialog', { name: 'هل تريد إفراغ التقويم؟', exact: true });
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'ar');
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).direction), 'ltr');
    await calendar.getByRole('button', { name: 'إفراغ التقويم', exact: true }).click();
    await calendar.waitFor({ state: 'hidden' });
    await page.getByRole('link', { name: 'الرئيسية', exact: true }).filter({ visible: true }).click();
    await page.getByText('لا توجد مهام في قائمتك اليوم', { exact: true }).waitFor();

    for (const [path, label] of [
      ['/goals', 'حذف كل الأهداف'], ['/routines', 'حذف كل الروتينات'], ['/habits', 'حذف كل العادات'],
      ['/focus', 'مسح سجل التركيز'], ['/ai', 'حذف كل المحادثات'], ['/review', 'مسح سجل المراجعة'],
    ]) {
      await page.goto(origin + path);
      await page.getByRole('button', { name: label, exact: true }).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} fits at phone width`);
    }
    for (const path of ['/leaderboards', '/pro', '/settings']) {
      await page.goto(origin + path);
      await page.locator('main h1').first().waitFor();
      assert.equal(await page.locator('.section-reset-button').count(), 0);
    }
    console.log('Personal section resets passed in English and Arabic, including cancel and a retry after lost response.');
  } finally {
    await context.close();
  }
}
