import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

async function signup(page, origin, email) {
  await page.goto(origin);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByLabel('Display name', { exact: true }).fill('Mobile planning member');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('Mobile-polish-123!');
  await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
}

async function inVisibleViewport(locator, message) {
  assert.ok(await locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop ?? 0;
    const bottom = top + (viewport?.height ?? innerHeight);
    return rect.top >= top - 1 && rect.bottom <= bottom + 1 && rect.left >= 0 && rect.right <= innerWidth;
  }), message);
}

// Headless browsers cannot open the OS keyboard. This changes the real visual
// viewport boundary while leaving the layout viewport intact, as mobile Safari
// does when its keyboard covers the bottom of the page.
async function keyboardViewport(page, height, offsetTop = 0) {
  await page.evaluate(({ height, offsetTop }) => {
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => height });
    Object.defineProperty(window.visualViewport, 'offsetTop', { configurable: true, get: () => offsetTop });
    window.visualViewport.dispatchEvent(new Event('resize'));
  }, { height, offsetTop });
}

export async function checkMobilePolish(browser, origin, fixture) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const email = 'mobile-polish@example.test';
  const chat = randomUUID();
  const today = new Date().toISOString().slice(0, 10);
  const plannerContext = { from: today, to: today, timezone: 'UTC', limited: false };
  const longToken = 'Biology'.repeat(100);
  let releaseReply;
  const replyReady = new Promise(resolve => { releaseReply = resolve; });
  try {
    await page.route('**/api/coach', async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { is_pro: true, remaining: 10, limit: 10, available: true, resets_at: '2099-01-01T00:00:00Z' } });
      const body = route.request().postDataJSON();
      await fixture.coachBegin(email, body);
      await replyReady;
      const result = { reply: 'A new reply while you read earlier messages.', remaining: 9, resets_at: '2099-01-01T00:00:00Z', context: plannerContext };
      await fixture.coachFinish(email, { ...body, result });
      return route.fulfill({ json: { ...result, conversation_id: body.conversation_id, request_id: body.request_id } });
    });
    await signup(page, origin, email);
    for (let index = 0; index < 16; index++) {
      const turn = { conversation_id: chat, request_id: randomUUID(), message: `Earlier question ${index + 1}: ${longToken}` };
      await fixture.coachBegin(email, turn);
      await fixture.coachFinish(email, { ...turn, result: { reply: `Earlier answer ${index + 1}. ${'Read one section, write a short note, and take a break. '.repeat(15)}`, remaining: 10, resets_at: '2099-01-01T00:00:00Z', context: plannerContext } });
    }
    await page.goto(origin + '/ai');
    await page.getByText(/^Earlier answer 16\./).waitFor();
    const transcript = page.getByRole('log', { name: 'Conversation', exact: true });
    assert.ok(await transcript.evaluate(element => element.scrollHeight > element.clientHeight + 500 && element.clientHeight <= innerHeight * .7), 'long history scrolls in a bounded transcript instead of pushing the composer many screens away');
    assert.ok(await transcript.evaluate(element => element.scrollWidth <= element.clientWidth), 'long unbroken question text fits inside the conversation');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'long history fits the phone width');

    await page.getByLabel('Your question', { exact: true }).fill('Give me one more next step');
    await page.getByRole('button', { name: 'Ask coach', exact: true }).click();
    await transcript.evaluate(element => { element.scrollTop = 0; element.dispatchEvent(new Event('scroll')); });
    releaseReply();
    await page.getByText('A new reply while you read earlier messages.', { exact: true }).waitFor();
    assert.ok(await transcript.evaluate(element => element.scrollTop < 5), 'an arriving answer does not pull a reader away from earlier history');
    await page.getByRole('button', { name: 'Latest message', exact: true }).click();
    assert.ok(await transcript.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop < 5), 'Latest message returns to the newest answer');

    const question = page.getByLabel('Your question', { exact: true });
    await question.fill('Draft remains available above the keyboard');
    await question.focus();
    await keyboardViewport(page, 360);
    await page.waitForTimeout(80);
    await inVisibleViewport(question, 'the full question field is visible above an open mobile keyboard');
    await inVisibleViewport(page.getByRole('button', { name: 'Ask coach', exact: true }), 'Ask coach stays reachable above the keyboard');
    assert.equal(await question.inputValue(), 'Draft remains available above the keyboard');
    await keyboardViewport(page, 812);

    await page.getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).click();
    await page.getByRole('button', { name: 'Language', exact: true }).filter({ visible: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'العربية', exact: true }).click();
    await page.getByRole('heading', { name: 'اليوم', exact: true }).waitFor();
    await page.getByRole('button', { name: 'إضافة مهمة', exact: true }).filter({ visible: true }).first().click();
    const editor = page.getByRole('dialog', { name: 'إضافة مهمة', exact: true });
    const date = editor.locator('input[name="date"]');
    const deadline = editor.locator('input[name="end_time"]');
    const mixedTitle = 'مراجعة Biology 2 — الصفحات 10–15 و' + 'ChapterReview'.repeat(6);
    await editor.getByLabel('العنوان', { exact: true }).fill(mixedTitle);
    await date.fill(today);
    await deadline.fill('18:45');
    assert.equal(await date.evaluate(element => getComputedStyle(element).direction), 'ltr', 'Arabic date machine fields retain an unambiguous left-to-right order');
    assert.equal(await deadline.evaluate(element => getComputedStyle(element).direction), 'ltr', 'Arabic time machine fields retain an unambiguous left-to-right order');
    assert.equal(await date.inputValue(), today, 'date retains a Gregorian ISO value');
    assert.equal(await deadline.inputValue(), '18:45');
    const notes = editor.getByLabel('ملاحظات (اختياري)', { exact: true });
    assert.equal(await notes.isVisible(), false, 'optional controls start collapsed');
    await editor.getByText('خيارات إضافية', { exact: true }).click();
    await notes.focus();
    await keyboardViewport(page, 360);
    await page.waitForTimeout(80);
    await inVisibleViewport(editor, 'the task dialog stays within the visible keyboard viewport');
    await inVisibleViewport(notes, 'focused lower dialog fields scroll clear of the keyboard');
    const save = editor.getByRole('button', { name: 'حفظ مهمة', exact: true });
    await inVisibleViewport(save, 'the save action stays visible above the keyboard without scrolling to it');
    await page.setViewportSize({ width: 812, height: 375 });
    await keyboardViewport(page, 190, 25);
    await page.waitForTimeout(80);
    await inVisibleViewport(save, 'landscape keyboard keeps Save above the visual viewport bottom');
    await page.setViewportSize({ width: 375, height: 812 });
    await keyboardViewport(page, 360);
    await save.click();
    await editor.waitFor({ state: 'hidden' });
    await keyboardViewport(page, 812);
    const label = page.getByText(mixedTitle, { exact: true });
    await label.waitFor();
    assert.equal(await label.evaluate(element => getComputedStyle(element).direction), 'rtl');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mixed-script title wraps without horizontal overflow');
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).direction), 'ltr', 'mobile polish preserves the existing control and navigation direction');
    console.log('Mobile polish checks passed: long history, reader scroll position, keyboard composer/dialog geometry, and Arabic Gregorian input values.');
  } finally { releaseReply(); await context.close(); }
}
