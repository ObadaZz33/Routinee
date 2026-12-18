import assert from 'node:assert/strict';
import { fixtureKeys } from './local-supabase.mjs';

// The routine RPCs below use the real private fixture database. Only the
// response after a successful application is lost, proving an exact retry
// cannot create the approved tasks twice.
export async function checkRoutineTemplates(browser, origin, fixture) {
  void fixture;
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: 'reduce', timezoneId: 'UTC' });
  const page = await context.newPage();
  const applications = [];
  let loseApplicationResponse = true;
  try {
    await page.route('**/rest/v1/rpc/routine_template_apply', async route => {
      applications.push(route.request().postDataJSON());
      const response = await route.fetch();
      assert.ok(response.ok(), await response.text());
      if (loseApplicationResponse) {
        loseApplicationResponse = false;
        return route.fulfill({ status: 503, json: { message: 'Fixture lost response after commit' } });
      }
      return route.fulfill({ response });
    });
    await page.goto(origin);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByLabel('Display name', { exact: true }).fill('Routine member');
    await page.getByLabel('Email', { exact: true }).fill('routine-templates@example.test');
    await page.getByLabel('Password', { exact: true }).fill('Routine-template-123!');
    await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
    const token = await page.evaluate(() => {
      const key = Object.keys(localStorage).find(value => value.startsWith('sb-') && value.endsWith('-auth-token'));
      return JSON.parse(localStorage.getItem(key)).access_token;
    });
    const distant = new Date(Date.now() + 130 * 86400000).toISOString().slice(0, 10);
    const source = await page.request.post(origin + '/api/backend/rest/v1/rpc/save_item', {
      headers: { apikey: fixtureKeys.publishable, authorization: `Bearer ${token}` },
      data: { p_id: null, p_scope: 'series', p_data: { kind: 'task', title: 'Read ten pages', date: distant,
        end_time: '11:30', timezone: 'Asia/Damascus', notes: 'A private reading note', reminder: 15, repeat: 'none' } },
    });
    assert.ok(source.ok(), await source.text());
    const stretchSource = await page.request.post(origin + '/api/backend/rest/v1/rpc/save_item', {
      headers: { apikey: fixtureKeys.publishable, authorization: `Bearer ${token}` },
      data: { p_id: null, p_scope: 'series', p_data: { kind: 'task', title: 'Stretch gently', date: distant,
        end_time: '09:00', timezone: 'UTC', reminder: null, repeat: 'none' } },
    });
    assert.ok(stretchSource.ok());
    await page.goto(`${origin}/routines`);
    await page.getByRole('heading', { name: 'Routines', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Create routine', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Create routine', exact: true });
    await editor.getByLabel('Routine name', { exact: true }).fill('Quiet morning');
    const pickerTrigger = editor.getByRole('button', { name: 'Choose tasks', exact: true });
    await pickerTrigger.click({ timeout: 5000 });
    const picker = page.getByRole('dialog', { name: 'Choose tasks', exact: true });
    assert.equal(await picker.getByRole('button', { name: 'Add selected tasks', exact: true }).isDisabled(), true);
    await picker.getByLabel('Search tasks', { exact: true }).fill('a task with no matching name');
    await picker.getByText('No tasks match your search.', { exact: true }).waitFor();
    await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
    await picker.waitFor({ state: 'hidden' });
    assert.equal(await editor.getByLabel('Title 1', { exact: true }).inputValue(), '');
    assert.equal(await pickerTrigger.evaluate(element => document.activeElement === element), true, 'closing the picker restores focus to Choose tasks');
    await pickerTrigger.click();
    await picker.getByLabel('Search tasks', { exact: true }).fill('Ten pages');
    await picker.getByText('A private reading note', { exact: true }).waitFor();
    await picker.getByRole('checkbox', { name: /Read ten pages/ }).check();
    await picker.getByLabel('Search tasks', { exact: true }).fill('Stretch gently');
    await picker.getByRole('checkbox', { name: /Stretch gently/ }).check();
    await picker.getByText('2 tasks selected', { exact: true }).waitFor();
    await picker.getByRole('button', { name: 'Add selected tasks', exact: true }).click();
    await picker.waitFor({ state: 'hidden' });
    assert.equal(await editor.getByLabel('Title 1', { exact: true }).inputValue(), 'Read ten pages');
    assert.equal(await editor.getByLabel('Deadline 1', { exact: true }).inputValue(), '08:30');
    assert.equal(await editor.getByLabel('Notes 1', { exact: true }).inputValue(), 'A private reading note');
    assert.equal(await editor.getByLabel('Reminder 1', { exact: true }).inputValue(), '15');
    assert.equal(await editor.getByLabel('Routine name', { exact: true }).inputValue(), 'Quiet morning');
    assert.equal(await editor.getByLabel('Title 2', { exact: true }).inputValue(), 'Stretch gently');
    await pickerTrigger.click();
    await picker.getByLabel('Search tasks', { exact: true }).fill('Read ten pages');
    assert.equal(await picker.getByRole('checkbox', { name: /Read ten pages/ }).isDisabled(), true);
    await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
    await picker.waitFor({ state: 'hidden' });
    for (let index = 3; index <= 15; index++) await editor.getByRole('button', { name: 'Add another task', exact: true }).click();
    assert.equal(await editor.getByRole('button', { name: 'Add another task', exact: true }).isEnabled(), true, 'routines support more than twelve task rows');
    for (let index = 15; index >= 3; index--) await editor.getByRole('button', { name: `Remove task ${index}`, exact: true }).click();
    assert.equal(await editor.getByRole('button', { name: 'Add another task', exact: true }).isEnabled(), true);
    await editor.getByRole('button', { name: 'Save routine', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    await page.reload();
    const card = page.locator('.routine-template-card').filter({ has: page.getByRole('heading', { name: 'Quiet morning', exact: true }) });
    await card.waitFor();
    await card.getByRole('button', { name: 'Add to a day', exact: true }).click();
    const initialPreview = page.getByRole('dialog', { name: 'Add routine to a day', exact: true });
    await initialPreview.getByRole('button', { name: 'Cancel', exact: true }).click();
    await initialPreview.waitFor({ state: 'hidden' });
    await card.getByRole('button', { name: 'Edit routine: Quiet morning', exact: true }).click();
    const editing = page.getByRole('dialog', { name: 'Edit routine', exact: true });
    assert.equal(await editing.getByLabel('Notes 1', { exact: true }).inputValue(), 'A private reading note');
    assert.equal(await editing.getByLabel('Reminder 1', { exact: true }).inputValue(), '15');
    await editing.getByLabel('Routine name', { exact: true }).fill('Morning reset');
    await editing.getByLabel('Title 2', { exact: true }).fill('Stretch with care');
    await editing.getByRole('button', { name: 'Save routine', exact: true }).click();
    await editing.waitFor({ state: 'hidden' });
    const updated = page.locator('.routine-template-card').filter({ has: page.getByRole('heading', { name: 'Morning reset', exact: true }) });
    await updated.getByRole('button', { name: 'Add to a day', exact: true }).click();
    const preview = page.getByRole('dialog', { name: 'Add routine to a day', exact: true });
    assert.equal(await preview.getByLabel('Title 2', { exact: true }).inputValue(), 'Stretch with care', 'a saved routine edit refreshes its unused preview');
    await preview.getByText('2 tasks selected', { exact: true }).waitFor({ timeout: 5000 });
    await preview.getByLabel('Title 1', { exact: true }).fill('Read the opening chapter');
    await preview.getByLabel('Deadline 1', { exact: true }).fill('08:45');
    await preview.getByLabel('Add task 2', { exact: true }).uncheck();
    await preview.getByText('1 task selected', { exact: true }).waitFor();
    const deadlines = preview.getByRole('list', { name: 'Selected deadlines' });
    assert.match(await deadlines.innerText(), /Read the opening chapter\s+08:45/);
    assert.doesNotMatch(await deadlines.innerText(), /Stretch gently/);
    await page.setViewportSize({ width: 320, height: 464 });
    assert.ok(await preview.getByRole('button', { name: 'Add selected tasks' }).evaluate(button => button.getBoundingClientRect().bottom <= innerHeight), 'preview action visible within a short phone screen');
    await page.setViewportSize({ width: 375, height: 812 });
    assert.equal(applications.length, 0, 'opening and editing a preview writes no tasks');
    await preview.getByRole('button', { name: 'Cancel', exact: true }).click();
    await preview.waitFor({ state: 'hidden' });
    assert.equal(applications.length, 0, 'cancelling writes no tasks');
    await updated.getByRole('button', { name: 'Add to a day', exact: true }).click();
    assert.equal(await preview.getByLabel('Title 1', { exact: true }).inputValue(), 'Read the opening chapter', 'reopening retains the reviewed draft');
    await preview.getByRole('button', { name: 'Add selected tasks', exact: true }).click();
    await preview.getByRole('button', { name: 'Retry same tasks', exact: true }).waitFor();
    assert.equal(applications.length, 1);
    assert.equal(await preview.getByLabel('Title 1', { exact: true }).isDisabled(), true, 'an uncertain write freezes all approved fields');
    assert.equal(await preview.getByLabel('Date', { exact: true }).isDisabled(), true);
    assert.equal(await preview.getByLabel('Add task 2', { exact: true }).isDisabled(), true);
    await preview.getByRole('button', { name: 'Close', exact: true }).click();
    await preview.waitFor({ state: 'hidden' });
    await updated.getByRole('button', { name: 'Resume adding tasks', exact: true }).click();
    await preview.getByRole('button', { name: 'Retry same tasks', exact: true }).click();
    await preview.getByText('1 task added.', { exact: true }).waitFor();
    assert.deepEqual(applications[1], applications[0], 'a retry preserves the UUID, owner, day, timezone and edited tasks exactly');
    assert.deepEqual(applications[0].p_tasks, [{ title: 'Read the opening chapter', end_time: '08:45', notes: 'A private reading note', reminder: 15 }]);
    assert.match(applications[0].p_expected_user, /^[0-9a-f-]{36}$/i);
    await preview.getByRole('button', { name: 'Close', exact: true }).click();
    await preview.waitFor({ state: 'hidden' });
    await page.goto(origin);
    await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
    assert.equal(await page.getByText('Read the opening chapter', { exact: true }).count(), 1, 'a committed request whose response was lost creates one task');
    assert.equal(await page.getByText('Stretch gently', { exact: true }).count(), 0, 'deselected template tasks are not created');
    await page.goto(`${origin}/routines`);
    await updated.waitFor();
    await updated.getByRole('button', { name: 'Archive routine: Morning reset', exact: true }).click();
    const archive = page.getByRole('dialog', { name: 'Archive routine?', exact: true });
    await archive.getByRole('button', { name: 'Keep routine', exact: true }).click();
    await archive.waitFor({ state: 'hidden' });
    await updated.waitFor();
    await updated.getByRole('button', { name: 'Archive routine: Morning reset', exact: true }).click();
    await archive.getByRole('button', { name: 'Archive routine', exact: true }).click();
    await archive.waitFor({ state: 'hidden' });
    await updated.waitFor({ state: 'hidden' });
    await page.reload();
    await page.getByRole('button', { name: 'Archived routines', exact: true }).click();
    await updated.waitFor();
    await updated.getByRole('button', { name: 'Restore routine: Morning reset', exact: true }).click();
    const restore = page.getByRole('dialog', { name: 'Restore routine?', exact: true });
    await restore.getByRole('button', { name: 'Restore routine', exact: true }).click();
    await restore.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Active routines', exact: true }).click();
    await updated.waitFor();
    const stored = await page.evaluate(() => [...Object.values(localStorage), ...Object.values(sessionStorage)].join(' '));
    assert.doesNotMatch(stored, /Morning reset|Quiet morning|A private reading note|Read the opening chapter/);
    for (let index = 1; index <= 28; index++) {
      const result = await page.request.post(origin + '/api/backend/rest/v1/rpc/save_item', {
        headers: { apikey: fixtureKeys.publishable, authorization: `Bearer ${token}` },
        data: { p_id: null, p_scope: 'series', p_data: { kind: 'task', title: `Checklist task ${index}`,
          date: distant, end_time: '18:00', timezone: 'UTC', repeat: 'none' } },
      });
      assert.ok(result.ok());
    }
    await page.getByRole('button', { name: 'Create routine', exact: true }).click();
    await editor.getByLabel('Routine name', { exact: true }).fill('Batch checklist');
    await pickerTrigger.click();
    await picker.getByLabel('Search tasks', { exact: true }).fill('Checklist task');
    await picker.getByRole('checkbox', { name: 'Select all shown', exact: true }).check();
    await picker.getByText('25 tasks selected', { exact: true }).waitFor();
    const loadMore = picker.getByRole('button', { name: 'Load more tasks', exact: true });
    await loadMore.click();
    await picker.getByRole('button', { name: 'All tasks loaded', exact: true }).waitFor();
    assert.equal(await picker.getByRole('button', { name: 'All tasks loaded', exact: true }).evaluate(element => element === document.activeElement), true);
    await picker.getByRole('checkbox', { name: 'Select all shown', exact: true }).check();
    await picker.getByRole('checkbox', { name: /^Checklist task 28 / }).uncheck();
    await picker.getByText('27 tasks selected', { exact: true }).waitFor();
    await picker.getByLabel('Search tasks', { exact: true }).fill('Read ten pages');
    await picker.getByRole('checkbox', { name: /Read ten pages/ }).check();
    await picker.getByText('28 tasks selected', { exact: true }).waitFor();
    await page.setViewportSize({ width: 320, height: 464 });
    assert.ok(await picker.getByRole('button', { name: 'Add selected tasks', exact: true }).evaluate(button => button.getBoundingClientRect().bottom <= innerHeight));
    await picker.getByRole('button', { name: 'Add selected tasks', exact: true }).click();
    await picker.waitFor({ state: 'hidden' });
    assert.equal(await editor.locator('.routine-task-fields').count(), 28);
    assert.equal(await editor.getByLabel('Title 28', { exact: true }).inputValue(), 'Read ten pages');
    await editor.getByRole('button', { name: 'Save routine', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    await page.reload();
    const batch = page.locator('.routine-template-card').filter({ has: page.getByRole('heading', { name: 'Batch checklist', exact: true }) });
    await batch.getByRole('button', { name: 'Edit routine: Batch checklist', exact: true }).click();
    assert.equal(await editing.locator('.routine-task-fields').count(), 28);
    await editing.getByRole('button', { name: 'Cancel', exact: true }).click();
    await editing.waitFor({ state: 'hidden' });
    const applyPath = '**/rest/v1/rpc/routine_template_apply';
    const tooLarge = route => route.fulfill({ status: 413, json: { message: 'This request is too large.' } });
    await page.route(applyPath, tooLarge);
    await batch.getByRole('button', { name: 'Add to a day', exact: true }).click();
    await preview.getByRole('button', { name: 'Add selected tasks', exact: true }).click();
    await preview.getByRole('alert').filter({ hasText: 'This routine is too large.' }).waitFor();
    assert.equal(await preview.getByLabel('Title 1', { exact: true }).isEnabled(), true, 'a size rejection keeps the routine editable');
    await preview.getByRole('button', { name: 'Cancel', exact: true }).click();
    await preview.waitFor({ state: 'hidden' });
    await page.unroute(applyPath, tooLarge);
    await page.setViewportSize({ width: 320, height: 812 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'routine list fits 320px');
    await page.getByRole('button', { name: 'Language', exact: true }).filter({ visible: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'العربية', exact: true }).click();
    await page.getByRole('heading', { name: 'الروتينات', exact: true }).waitFor();
    await page.getByRole('button', { name: 'إنشاء روتين', exact: true }).click();
    const arabicEditor = page.getByRole('dialog', { name: 'إنشاء روتين', exact: true });
    await arabicEditor.getByRole('button', { name: 'اختيار المهام', exact: true }).click();
    const arabicPicker = page.getByRole('dialog', { name: 'اختيار المهام', exact: true });
    await arabicPicker.getByLabel('البحث عن المهام', { exact: true }).fill('Read ten pages');
    await arabicPicker.getByRole('checkbox', { name: /Read ten pages/ }).check();
    await arabicPicker.getByText('المهام المحددة: ١', { exact: true }).waitFor();
    assert.ok(await arabicPicker.evaluate(element => element.scrollWidth <= element.clientWidth), 'Arabic task picker fits at 320px');
    await arabicPicker.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await arabicPicker.waitFor({ state: 'hidden' });
    await arabicEditor.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await arabicEditor.waitFor({ state: 'hidden' });
    await updated.getByRole('button', { name: 'إضافة إلى يوم', exact: true }).click();
    const arabicPreview = page.getByRole('dialog', { name: 'إضافة الروتين إلى يوم', exact: true });
    await arabicPreview.waitFor();
    assert.equal(await arabicPreview.getByLabel('التاريخ', { exact: true }).getAttribute('dir'), 'ltr');
    assert.equal(await arabicPreview.getByLabel('الموعد النهائي ١', { exact: true }).getAttribute('dir'), 'ltr');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Arabic preview fits 320px');
    if (process.env.ROUTINEE_ROUTINES_SCREENSHOT) await page.screenshot({ path: process.env.ROUTINEE_ROUTINES_SCREENSHOT, fullPage: true });
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find(key => key.startsWith('sb-') && key.endsWith('-auth-token'));
      const session = JSON.parse(localStorage.getItem(key));
      session.user.id = '8997d968-4c19-40ec-ae01-e7fb56064030';
      localStorage.setItem(key, JSON.stringify(session));
    });
    await arabicPreview.getByRole('button', { name: 'إضافة المهام المحددة', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'تغيّر حسابك' }).waitFor();
    assert.equal(applications.length, 2, 'an outdated account cannot apply the previous account’s routine');
    assert.equal(await page.locator('.routine-template-card').count(), 0, 'private routine content is removed when the account changes');
    console.log('Routine template checks passed: private save/edit/reload, editable preview, cancel, exact retry after committed response loss, archive/restore and 320px bilingual layout.');
  } finally { await context.close(); }
}
