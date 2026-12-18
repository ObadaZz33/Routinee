import assert from 'node:assert/strict';

// Generation and application responses are isolated here. Database regression
// tests separately exercise the real atomic/idempotent application procedure.
export async function checkCoachPlans(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 320, height: 812 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const planId = 'd712621d-3040-45d7-9627-a48c6a28a440';
  const today = new Date().toISOString().slice(0, 10);
  const tasks = [{ title: 'Review one chapter', date: today, end_time: '18:00' }, { title: 'Practice two questions', date: today, end_time: '19:00' }];
  const questions = [], applications = [];
  let failApplication = true;
  let rejectValidation = false;
  try {
    await page.route('**/api/coach', route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { is_pro: true, remaining: 10, limit: 10, resets_at: '2099-01-01T00:00:00Z', available: true } });
      questions.push(route.request().postDataJSON());
      return route.fulfill({ json: { reply: 'Review a chapter and practice two questions.', plan: { id: questions.length === 1 ? planId : crypto.randomUUID(), tasks }, remaining: 9, resets_at: '2099-01-01T00:00:00Z', context: { from: today, to: today, timezone: 'UTC', limited: false } } });
    });
    await page.route('**/rest/v1/rpc/coach_apply_plan', route => {
      if (rejectValidation) return route.fulfill({ status: 400, json: { code: '22023', message: 'Choose dates no more than one year ahead.' } });
      applications.push(route.request().postDataJSON());
      assert.match(route.request().headers().authorization, /^Bearer .+/);
      if (failApplication) return route.fulfill({ status: 503, json: { message: 'Ambiguous network failure' } });
      return route.fulfill({ json: { count: 1, created_ids: ['f32b1704-d934-4fea-a318-9817e4b2fa81'], already_applied: true } });
    });
    await page.goto(origin);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByLabel('Display name', { exact: true }).fill('Plan member');
    await page.getByLabel('Email', { exact: true }).fill('coach-plan-review@example.test');
    await page.getByLabel('Password', { exact: true }).fill('Private-plan-123!');
    await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
    await page.getByRole('link', { name: 'AI coach', exact: true }).filter({ visible: true }).click();
    await page.getByLabel('Your question', { exact: true }).fill('Plan two revision tasks for today before 19:00.');
    await page.getByRole('button', { name: 'Ask coach', exact: true }).click();
    await page.getByRole('button', { name: 'Review plan', exact: true }).waitFor();
    assert.equal(questions[0].include_plan, true);
    assert.equal(applications.length, 0, 'receiving a suggestion never saves a task');
    await page.getByRole('button', { name: 'Review plan', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Review plan', exact: true });
    await dialog.waitFor();
    await dialog.getByLabel('Title 1', { exact: true }).fill('Review the first chapter');
    await dialog.getByLabel('Deadline 1', { exact: true }).fill('17:30');
    await dialog.getByLabel('Add task 2', { exact: true }).uncheck();
    assert.equal(applications.length, 0, 'review, editing and deselection never save tasks');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(applications.length, 0, 'cancelling never saves tasks');
    await page.getByRole('button', { name: 'Review plan', exact: true }).click();
    assert.equal(await dialog.getByLabel('Title 1', { exact: true }).inputValue(), 'Review the first chapter');
    assert.equal(await dialog.getByLabel('Date 1', { exact: true }).getAttribute('min'), '1900-01-01');
    rejectValidation = true;
    await dialog.getByRole('button', { name: 'Add selected tasks', exact: true }).click();
    await dialog.getByRole('alert').filter({ hasText: 'No tasks were added.' }).waitFor();
    assert.equal(await dialog.getByLabel('Title 1', { exact: true }).isDisabled(), false, 'a definitive validation rollback permits corrections');
    assert.equal(applications.length, 0);
    rejectValidation = false;
    await dialog.getByRole('button', { name: 'Add selected tasks', exact: true }).click();
    await dialog.getByRole('button', { name: 'Retry same plan', exact: true }).waitFor();
    assert.equal(applications.length, 1);
    assert.deepEqual(applications[0].p_tasks, [{ title: 'Review the first chapter', date: today, end_time: '17:30' }]);
    assert.equal(applications[0].p_request, planId);
    assert.match(applications[0].p_expected_user, /^[0-9a-f-]{36}$/i);
    assert.equal(await dialog.getByLabel('Title 1', { exact: true }).isDisabled(), true, 'ambiguous result freezes the submitted payload');
    assert.equal(await dialog.getByLabel('Add task 2', { exact: true }).isDisabled(), true);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    failApplication = false;
    await page.getByRole('button', { name: 'Review plan', exact: true }).click();
    await dialog.getByRole('button', { name: 'Retry same plan', exact: true }).click();
    await dialog.getByText('1 task added.', { exact: true }).waitFor();
    assert.deepEqual(applications[1], applications[0], 'reopening/retrying uses the identical request UUID and approved payload');
    assert.equal(questions.length, 1, 'applying and retrying do not invoke inference or use AI allowance');
    assert.equal(await dialog.getByRole('button', { name: 'Add selected tasks', exact: true }).count(), 0);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByLabel('Your question', { exact: true }).fill('What should I do next?');
    await page.getByRole('button', { name: 'Ask coach', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.coach-message-assistant').length === 2);
    assert.ok(questions[1].history.every(message => Object.keys(message).sort().join(',') === 'content,role'), 'plan metadata never enters follow-up history');
    const stored = await page.evaluate(() => [...Object.values(localStorage), ...Object.values(sessionStorage)].join(' '));
    assert.doesNotMatch(stored, /Review the first chapter|d712621d|Review one chapter/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'review fits 320px');
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: 'Review plan', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Language', exact: true }).filter({ visible: true }).click();
    await page.getByRole('button', { name: 'العربية', exact: true }).click();
    await page.getByLabel('سؤالك', { exact: true }).fill('ضع خطة لمراجعة فصل اليوم.');
    await page.getByRole('button', { name: 'اسأل المدرّب', exact: true }).click();
    await page.getByRole('button', { name: 'مراجعة الخطة', exact: true }).click();
    const arabicDialog = page.getByRole('dialog', { name: 'مراجعة الخطة', exact: true });
    await arabicDialog.getByLabel('العنوان ١', { exact: true }).waitFor();
    assert.equal(questions.at(-1).language, 'ar');
    assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Arabic review fits 320px');
    assert.equal(applications.length, 2, 'opening the Arabic review does not save');

    // Change the storage session without firing an auth event. An old mounted
    // review must not apply a previous member's plan under the new identity.
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find(key => key.startsWith('sb-') && key.endsWith('-auth-token'));
      const session = JSON.parse(localStorage.getItem(key));
      session.user.id = '8997d968-4c19-40ec-ae01-e7fb56064030';
      localStorage.setItem(key, JSON.stringify(session));
    });
    await arabicDialog.getByRole('button', { name: 'إضافة المهام المحددة', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'تغيّر حسابك' }).waitFor();
    assert.equal(applications.length, 2, 'changed account is caught before application');
    assert.equal(await page.locator('.coach-message').count(), 0);
  } finally { await context.close(); }
}
