import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

async function signup(page, origin, email) {
  await page.goto(origin);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByLabel('Display name', { exact: true }).fill('Coach member');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('Private-coach-123!');
  await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
}

async function capture(page, filename) {
  if (!filename) return;
  const path = resolve(filename);
  await mkdir(dirname(path), { recursive: true });
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); window.scrollTo(0, 0); });
  await page.screenshot({ path, fullPage: true });
}

// Hosted inference is deliberately mocked in this browser test. Database and
// server tests independently exercise real entitlement and authorization rules.
export async function checkCoach(browser, origin, fixture) {
  const mobileContext = await browser.newContext({ viewport: { width: 320, height: 812 }, reducedMotion: 'reduce' });
  const desktopContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const mobile = await mobileContext.newPage();
  const desktop = await desktopContext.newPage();
  const resets_at = '2026-11-21T00:00:00.000Z';
  const context = { from: '2026-11-06', to: '2026-12-20', timezone: 'UTC', limited: true };
  const literalReply = '<img src=x onerror=alert(1)>\nابدأ بخطوة صغيرة';
  const arabicReply = 'ابدأ بخطوة صغيرة.\nاختر أهم مهمة اليوم، وحدد لها وقتاً يناسب جدولك.';
  let remaining = 10;
  // Pro has ten daily questions; the final scenario covers Free's one-question limit.
  let limit = 10;
  let failNext = false;
  let longReplies = false;
  let available = true;
  let failStatus = false;
  let holdNext;
  let savedEmail = 'coach-pro@example.test';
  const requests = [];
  try {
    await mobile.route('**/api/coach', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ is_pro: false, remaining: 1, limit: 1, resets_at, available: true }) }));
    await signup(mobile, origin, 'coach-free@example.test');
    await mobile.getByRole('link', { name: 'AI coach', exact: true }).filter({ visible: true }).click({ timeout: 3000 });
    await mobile.getByRole('heading', { name: 'AI coach', exact: true }).waitFor();
    await mobile.getByText('1 of 1 question left today', { exact: true }).waitFor();
    assert.equal(await mobile.getByLabel('Your question', { exact: true }).isEnabled(), true);

    await desktop.route('**/api/coach', async route => {
      assert.match(route.request().headers().authorization || '', /^Bearer .+/);
      if (route.request().method() === 'GET') {
        if (failStatus) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Could not check your allowance.' }) });
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ is_pro: limit === 10, remaining, limit, resets_at, available }) });
      }
      const body = route.request().postDataJSON();
      requests.push(body);
      assert.deepEqual(Object.keys(body).filter(key => key !== 'retry_of').sort(), ['conversation_id', 'history', 'include_plan', 'language', 'message', 'request_id']);
      assert.match(body.conversation_id, /^[0-9a-f-]{36}$/i);
      assert.match(body.request_id, /^[0-9a-f-]{36}$/i);
      assert.equal(body.include_plan, true);
      assert.equal(body.language, 'en');
      assert.ok(body.history.length <= 6);
      assert.ok(body.history.every(message => message.content.length <= 6000));
      assert.ok(Buffer.byteLength(route.request().postData(), 'utf8') <= 32768);
      await fixture.coachBegin(savedEmail, body);
      if (holdNext) { const hold = holdNext; holdNext = null; await hold; }
      remaining--;
      if (failNext) {
        failNext = false;
        await fixture.coachFail(savedEmail, body);
        return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'The coach is temporarily unavailable. Try again.' }) });
      }
      const result = { reply: longReplies ? '界'.repeat(8000) : requests.length === 1 ? 'Start with one small task, then make room for a break.' : requests.length === 2 ? literalReply : arabicReply, remaining, resets_at, context };
      await fixture.coachFinish(savedEmail, { ...body, result });
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...result, conversation_id: body.conversation_id, request_id: body.request_id }) });
    });
    await signup(desktop, origin, 'coach-pro@example.test');
    await desktop.getByRole('link', { name: 'AI coach', exact: true }).filter({ visible: true }).click();
    await desktop.getByLabel('Your question', { exact: true }).waitFor();
    await desktop.getByText('10 of 10 questions left today', { exact: true }).waitFor();
    assert.match(await desktop.locator('main').innerText(), /Cloudflare processes your question and your own planner summary/);
    assert.match(await desktop.locator('main').innerText(), /saved.*account|account.*saved/i);
    await desktop.getByRole('button', { name: 'Help me plan a realistic day', exact: true }).click();
    const composer = desktop.getByLabel('Your question', { exact: true });
    assert.equal(await composer.inputValue(), 'Help me plan a realistic day');
    assert.equal(await composer.getAttribute('maxlength'), '1500');
    await composer.press('Shift+Enter');
    assert.equal(requests.length, 0, 'multiline input does not send on Enter');
    await desktop.getByRole('button', { name: 'Ask coach', exact: true }).click();
    await desktop.getByText('Start with one small task, then make room for a break.', { exact: true }).waitFor();
    assert.deepEqual(requests[0].history, []);
    await desktop.getByText('9 of 10 questions left today', { exact: true }).waitFor();
    const window = desktop.locator('.coach-context');
    assert.match(await window.innerText(), /Nov 6, 2026.*Dec 20, 2026/);
    assert.match(await window.innerText(), /UTC/);
    assert.match(await window.innerText(), /Some planner details were omitted/);
    await capture(desktop, process.env.ROUTINEE_COACH_DESKTOP_SCREENSHOT);
    await composer.fill('What should I focus on next?');
    await desktop.getByRole('button', { name: 'Ask coach', exact: true }).click();
    await desktop.getByText(literalReply, { exact: true }).waitFor();
    assert.equal(await desktop.locator('.coach-message img').count(), 0, 'model HTML is literal text');
    assert.equal(await desktop.locator('.coach-message-body').last().getAttribute('dir'), 'auto');
    assert.equal(requests[1].history.length, 2);

    failNext = true;
    let release;
    holdNext = new Promise(resolve => { release = resolve; });
    await composer.fill('Private retry question');
    await desktop.getByRole('button', { name: 'Ask coach', exact: true }).click();
    await desktop.getByRole('button', { name: 'Thinking…', exact: true }).waitFor();
    assert.ok(await composer.isDisabled());
    release();
    await desktop.getByRole('alert').filter({ hasText: 'temporarily unavailable' }).waitFor();
    assert.equal(await composer.inputValue(), 'Private retry question', 'failed questions stay available to retry or edit');
    await desktop.getByRole('button', { name: 'Retry question', exact: true }).click();
    await desktop.getByRole('button', { name: 'Ask coach', exact: true }).waitFor();
    assert.deepEqual(requests.at(-1).history, requests.at(-2).history, 'retry sends the same bounded prior conversation');
    assert.equal(requests.at(-1).message, requests.at(-2).message);
    assert.equal(requests.at(-1).conversation_id, requests.at(-2).conversation_id);
    assert.notEqual(requests.at(-1).request_id, requests.at(-2).request_id);
    assert.equal(requests.at(-1).retry_of, requests.at(-2).request_id);
    assert.equal(await desktop.getByText('Private retry question', { exact: true }).count(), 1);
    const saved = await desktop.evaluate(() => [...Object.values(localStorage), ...Object.values(sessionStorage)].join(' '));
    assert.doesNotMatch(saved, /Private retry question|Start with one small task/);

    // A storage write in this tab does not emit a storage/auth event. This
    // reproduces getSession seeing B before React unmounts A's coach.
    const originalSession = await desktop.evaluate(() => {
      const key = Object.keys(localStorage).find(key => key.startsWith('sb-') && key.endsWith('-auth-token'));
      return { key, value: localStorage.getItem(key) };
    });
    const otherSession = await mobile.evaluate(() => {
      const key = Object.keys(localStorage).find(key => key.startsWith('sb-') && key.endsWith('-auth-token'));
      return localStorage.getItem(key);
    });
    const beforeRace = requests.length;
    await desktop.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: originalSession.key, value: otherSession });
    await desktop.getByLabel('Your question', { exact: true }).fill('Do not send the previous account conversation');
    await desktop.getByRole('button', { name: 'Ask coach', exact: true }).click();
    await desktop.getByRole('button', { name: 'Thinking…', exact: true }).waitFor({ state: 'hidden' });
    assert.equal(requests.length, beforeRace, 'an old mounted coach must not send its transcript under a new account token');
    await desktop.getByRole('alert').filter({ hasText: 'Your account changed' }).waitFor();
    assert.equal(await desktop.locator('.coach-message').count(), 0);
    await desktop.evaluate(({ key, value }) => localStorage.setItem(key, value), originalSession);
    await desktop.getByRole('button', { name: 'Try again', exact: true }).click();
    await desktop.getByLabel('Your question', { exact: true }).waitFor();

    await desktop.getByLabel('Your question', { exact: true }).fill('Clear when leaving the page');
    await desktop.getByRole('button', { name: 'Ask coach', exact: true }).click();
    await desktop.getByRole('button', { name: 'Ask coach', exact: true }).waitFor();
    await desktop.getByText(arabicReply, { exact: true }).last().waitFor();
    await desktop.getByLabel('Your question', { exact: true }).fill('This draft must not survive browser back');
    await desktop.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await desktop.locator('.coach-message-body').filter({ hasText: /^Clear when leaving the page$/ }).waitFor();
    assert.ok(await desktop.locator('.coach-message').count() > 0, 'browser restoration reloads the saved account conversation');
    assert.equal(await desktop.getByLabel('Your question', { exact: true }).inputValue(), '');
    await desktop.getByRole('button', { name: 'New chat', exact: true }).click();
    assert.equal(await desktop.locator('.coach-message').count(), 0);
    await composer.fill('This draft clears on leaving');
    await desktop.getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).click();
    await desktop.getByRole('heading', { name: 'Today', exact: true }).waitFor();
    await desktop.getByRole('link', { name: 'AI coach', exact: true }).filter({ visible: true }).click();
    assert.equal(await desktop.getByLabel('Your question', { exact: true }).inputValue(), '');

    // Reuse the Pro session at a narrow viewport to verify composer and nav.
    await desktop.setViewportSize({ width: 320, height: 812 });
    await desktop.emulateMedia({ reducedMotion: 'reduce' });
    await desktop.getByLabel('Your question', { exact: true }).fill('كيف أخطط ليومي؟');
    await desktop.getByRole('button', { name: 'Ask coach', exact: true }).click();
    await desktop.getByRole('button', { name: 'Ask coach', exact: true }).waitFor();
    await desktop.getByText(arabicReply, { exact: true }).last().waitFor();
    assert.ok(await desktop.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '320px coach has no page overflow');
    for (const name of ['Home', 'Goals', 'Calendar', 'Leaderboards', 'AI coach']) {
      const link = desktop.getByRole('link', { name, exact: true }).filter({ visible: true });
      const box = await link.boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44, `${name} has a usable mobile target`);
    }
    await capture(desktop, process.env.ROUTINEE_COACH_MOBILE_SCREENSHOT);

    remaining = 10;
    await desktop.getByRole('button', { name: 'New chat', exact: true }).click();
    await desktop.getByText('10 of 10 questions left today', { exact: true }).waitFor();
    longReplies = true;
    for (let i = 0; i < 3; i++) {
      await desktop.getByLabel('Your question', { exact: true }).fill(`Bounded history follow-up ${i}`);
      await desktop.getByRole('button', { name: 'Ask coach', exact: true }).click();
      await desktop.getByText(`${9 - i} of 10 questions left today`, { exact: true }).waitFor();
    }
    assert.ok(requests.at(-1).history.length < 4, 'large multibyte history drops oldest entries to fit the request byte budget');
    longReplies = false;

    failStatus = true;
    await desktop.reload();
    await desktop.getByRole('alert').filter({ hasText: 'Could not check your allowance.' }).waitFor();
    failStatus = false;
    await desktop.getByRole('button', { name: 'Try again', exact: true }).click();
    await desktop.getByLabel('Your question', { exact: true }).waitFor();
    available = false;
    await desktop.reload();
    await desktop.getByText('Your coach is temporarily unavailable.', { exact: false }).waitFor();
    assert.ok(await desktop.getByLabel('Your question', { exact: true }).isDisabled());
    available = true;
    await desktop.getByRole('button', { name: 'Check availability', exact: true }).click();
    await desktop.waitForFunction(() => !document.querySelector('#coach-question')?.disabled);

    let releaseReset;
    holdNext = new Promise(resolve => { releaseReset = resolve; });
    await desktop.getByLabel('Your question', { exact: true }).fill('Discard this pending question');
    await desktop.getByRole('button', { name: 'Ask coach', exact: true }).click();
    await desktop.getByRole('button', { name: 'Thinking…', exact: true }).waitFor();
    await desktop.getByRole('button', { name: 'New chat', exact: true }).click();
    releaseReset();
    await desktop.getByRole('heading', { name: 'What would make today feel more manageable?', exact: true }).waitFor();
    await desktop.waitForFunction(() => document.activeElement?.id === 'coach-question');
    assert.equal(await desktop.locator('.coach-message').count(), 0, 'new chat cancels an in-flight reply');

    remaining = 0;
    await desktop.reload();
    await desktop.getByText('0 of 10 questions left today', { exact: true }).waitFor();
    assert.ok(await desktop.getByLabel('Your question', { exact: true }).isDisabled());
    assert.match(await desktop.locator('main').innerText(), /midnight UTC/);

    remaining = 10;
    await desktop.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click();
    await desktop.getByRole('button', { name: 'Sign out', exact: true }).click();
    await desktop.getByRole('button', { name: 'Create account', exact: true }).waitFor();
    await signup(desktop, origin, 'coach-other-account@example.test');
    savedEmail = 'coach-other-account@example.test';
    await desktop.getByRole('link', { name: 'AI coach', exact: true }).filter({ visible: true }).click();
    await desktop.getByLabel('Your question', { exact: true }).waitFor();
    assert.equal(await desktop.locator('.coach-message').count(), 0, 'changing accounts clears the conversation');
    assert.equal(await desktop.getByLabel('Your question', { exact: true }).inputValue(), '');
    limit = 1;
    remaining = 1;
    await desktop.getByRole('button', { name: 'New chat', exact: true }).click();
    await desktop.getByText('1 of 1 question left today', { exact: true }).waitFor();
    const beforeDailyQuestion = requests.length;
    await desktop.getByLabel('Your question', { exact: true }).fill('Give me one useful priority for today');
    await desktop.getByRole('button', { name: 'Ask coach', exact: true }).click();
    await desktop.getByText('0 of 1 question left today', { exact: true }).waitFor();
    assert.ok(await desktop.getByLabel('Your question', { exact: true }).isDisabled());
    assert.ok(await desktop.getByRole('button', { name: 'Ask coach', exact: true }).isDisabled());
    await desktop.getByText(/You have used today.s coach allowance\./).waitFor();
    await capture(desktop, process.env.ROUTINEE_COACH_DAILY_SCREENSHOT);
    await desktop.getByRole('button', { name: 'New chat', exact: true }).click();
    await desktop.getByText('0 of 1 question left today', { exact: true }).waitFor();
    assert.ok(await desktop.getByLabel('Your question', { exact: true }).isDisabled());
    await desktop.reload();
    await desktop.getByText('0 of 1 question left today', { exact: true }).waitFor();
    assert.ok(await desktop.getByLabel('Your question', { exact: true }).isDisabled());
    assert.equal(requests.length, beforeDailyQuestion + 1, 'New chat and reload cannot reset the daily allowance');
    console.log('Coach browser checks passed with mocked hosted inference: Free access, Pro allowance, private multi-turn chat, literal text, retry, reset, allowance, route clearing and 320px accessibility.');
  } finally {
    await Promise.all([mobileContext.close(), desktopContext.close()]);
  }
}
