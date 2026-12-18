import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

async function signup(page, origin, email) {
  await page.goto(origin);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByLabel('Display name', { exact: true }).fill('Chat history member');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('Saved-chat-123!');
  await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
}
async function coach(page) {
  await page.getByRole('link', { name: 'AI coach', exact: true }).filter({ visible: true }).click();
  await page.getByLabel('Your question', { exact: true }).waitFor();
}
async function ask(page, question) {
  await page.getByLabel('Your question', { exact: true }).fill(question);
  await page.getByRole('button', { name: 'Ask coach', exact: true }).click();
}
async function storedSession(page) {
  return page.evaluate(() => {
    const key = Object.keys(localStorage).find(key => key.startsWith('sb-') && key.endsWith('-auth-token'));
    return { key, value: localStorage.getItem(key) };
  });
}

// Only inference is mocked. Each mock POST uses the fixture's service RPC
// helpers so list/get/pin/delete/retries/plan-ledger hydration use real Postgres.
export async function checkChatHistory(browser, origin, fixture) {
  for (const helper of ['coachBegin', 'coachFinish', 'coachFail']) assert.equal(typeof fixture[helper], 'function', `Fixture must provide ${helper}`);
  // Inference fixtures schedule 23:00 UTC; use that same calendar zone when
  // asserting the approved task appears on Today rather than the next day.
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', timezoneId: 'UTC' });
  const otherContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'UTC' });
  const page = await context.newPage();
  const other = await otherContext.newPage();
  const email = 'saved-chat-history@example.test';
  const today = new Date().toISOString().slice(0, 10);
  const plannerContext = { from: today, to: today, timezone: 'UTC', limited: false };
  const firstQuestion = 'Saved biology plan';
  const firstReply = 'Review biology before your deadline.';
  const secondQuestion = 'Another saved question';
  const secondReply = 'Take one small next step.';
  const planId = randomUUID();
  const requests = [];
  let remaining = 10;
  let failNext = false;
  let loseNext = false;
  let failBeforeBegin = 0;
  try {
    await page.route('**/api/coach', async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { is_pro: true, remaining, limit: 10, available: true, resets_at: '2099-01-01T00:00:00Z' } });
      const body = route.request().postDataJSON(); requests.push(body);
      assert.match(body.conversation_id, /^[0-9a-f-]{36}$/i); assert.match(body.request_id, /^[0-9a-f-]{36}$/i);
      assert.ok(body.history.every(message => Object.keys(message).sort().join(',') === 'content,role'));
      assert.ok(Buffer.byteLength(route.request().postData(), 'utf8') <= 32768);
      if (failBeforeBegin > 0) {
        failBeforeBegin--;
        return route.fulfill({ status: 503, json: { error: 'The request could not be confirmed. Try again.' } });
      }
      const begun = await fixture.coachBegin(email, body);
      if (begun.state === 'pending') return route.fulfill({ status: 409, json: { code: 'chat_pending', error: 'A question is still being prepared. Refresh this chat.' } });
      assert.equal(begun.state, 'new');
      if (failNext) {
        failNext = false;
        await fixture.coachFail(email, { conversation_id: body.conversation_id, request_id: body.request_id });
        return route.fulfill({ status: 503, json: { error: 'The coach is temporarily unavailable. Try again.' } });
      }
      const result = { reply: body.language === 'ar' ? 'ابدأ بمراجعة فصل واحد ثم خذ استراحة قصيرة.' : body.message === firstQuestion ? firstReply : secondReply,
        remaining: Math.max(0, --remaining), resets_at: '2099-01-01T00:00:00Z', context: plannerContext,
        ...(body.message === firstQuestion ? { plan: { id: planId, tasks: [{ title: 'Saved biology review', date: today, end_time: '23:00' }] } } : {}) };
      await fixture.coachFinish(email, { conversation_id: body.conversation_id, request_id: body.request_id, result });
      if (loseNext) { loseNext = false; return route.abort('failed'); }
      return route.fulfill({ json: { ...result, conversation_id: body.conversation_id, request_id: body.request_id } });
    });
    await signup(page, origin, email);
    await coach(page);
    await page.getByText('Saved privately in your account.', { exact: true }).waitFor();
    await ask(page, firstQuestion);
    await page.getByText(firstReply, { exact: true }).waitFor();
    await page.getByRole('button', { name: `Open chat: ${firstQuestion}`, exact: true }).waitFor();
    await page.getByRole('button', { name: 'Review plan', exact: true }).click();
    const review = page.getByRole('dialog', { name: 'Review plan', exact: true });
    await review.getByRole('button', { name: 'Add selected tasks', exact: true }).click();
    await review.getByText('1 task added.', { exact: true }).waitFor();
    await review.getByRole('button', { name: 'Close', exact: true }).click();
    await review.waitFor({ state: 'hidden' });
    const firstChat = requests[0].conversation_id;

    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    assert.equal(await page.locator('.coach-message').count(), 0, 'New chat clears the current view without deleting saved history');
    await ask(page, secondQuestion);
    await page.getByText(secondReply, { exact: true }).waitFor();
    await page.getByRole('button', { name: `Open chat: ${secondQuestion}`, exact: true }).waitFor();
    assert.notEqual(requests[1].conversation_id, firstChat);
    const stored = await page.evaluate(() => [...Object.values(localStorage), ...Object.values(sessionStorage)].join(' '));
    assert.doesNotMatch(stored, /Saved biology plan|Review biology before your deadline|Another saved question|Saved biology review/);
    await page.reload();
    await page.getByText(secondReply, { exact: true }).waitFor();
    assert.equal(requests.length, 2, 'reopening a saved chat never calls inference');
    await page.getByRole('button', { name: `Pin chat: ${firstQuestion}`, exact: true }).click();
    await page.getByRole('button', { name: `Unpin chat: ${firstQuestion}`, exact: true }).waitFor();
    assert.match(await page.locator('.coach-chat-list > li').first().innerText(), /Saved biology plan/);
    assert.equal(requests.length, 2, 'pinning never calls inference');

    remaining = 0;
    await page.reload();
    await page.getByText(secondReply, { exact: true }).waitFor();
    assert.ok(await page.getByLabel('Your question', { exact: true }).isDisabled());
    await page.getByRole('button', { name: `Open chat: ${firstQuestion}`, exact: true }).click();
    await page.getByText(firstReply, { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Review plan', exact: true }).click();
    await review.getByText('1 task added.', { exact: true }).waitFor();
    assert.equal(await review.getByRole('button', { name: 'Add selected tasks', exact: true }).count(), 0, 'reopened applied_count prevents resubmission');
    assert.ok(await review.getByLabel('Title 1', { exact: true }).isDisabled());
    await review.getByRole('button', { name: 'Close', exact: true }).click();
    await review.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: `Delete chat: ${firstQuestion}`, exact: true }).click();
    const deletion = page.getByRole('dialog', { name: 'Delete chat', exact: true });
    await deletion.getByRole('button', { name: 'Cancel', exact: true }).click();
    await deletion.waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('button', { name: `Open chat: ${firstQuestion}`, exact: true }).count(), 1);
    await page.getByRole('button', { name: `Delete chat: ${firstQuestion}`, exact: true }).click();
    await deletion.getByRole('button', { name: 'Delete chat', exact: true }).click();
    await deletion.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: `Open chat: ${firstQuestion}`, exact: true }).waitFor({ state: 'hidden' });
    assert.equal(requests.length, 2, 'reading/deleting at zero allowance never calls inference');
    await page.getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).click();
    await page.getByText('Saved biology review', { exact: true }).waitFor();
    assert.equal(await page.getByText('Saved biology review', { exact: true }).count(), 1, 'chat deletion keeps exactly one approved planner task');
    await coach(page);
    await page.getByText(secondReply, { exact: true }).waitFor();

    const pending = { conversation_id: randomUUID(), request_id: randomUUID(), message: 'Saved pending question' };
    await fixture.coachBegin(email, pending);
    await page.reload();
    await page.locator('.coach-message-body').filter({ hasText: /^Saved pending question$/ }).waitFor();
    await page.getByText(/This saved question is still being prepared/).waitFor();
    assert.ok(await page.getByLabel('Your question', { exact: true }).isDisabled());
    await fixture.coachFinish(email, { ...pending, result: { reply: 'The saved pending answer is ready.', remaining: 0, resets_at: '2099-01-01T00:00:00Z', context: plannerContext } });
    await page.getByRole('button', { name: 'Refresh chat', exact: true }).click();
    await page.getByText('The saved pending answer is ready.', { exact: true }).waitFor();
    assert.equal(requests.length, 2, 'pending refresh reads the saved result only');

    remaining = 10;
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.getByText('10 of 10 questions left today', { exact: true }).waitFor();
    failNext = true;
    await ask(page, 'Saved retry question');
    await page.getByRole('button', { name: 'Retry question', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Retry question', exact: true }).click();
    await page.getByText(secondReply, { exact: true }).waitFor();
    assert.equal(requests[3].retry_of, requests[2].request_id);
    assert.notEqual(requests[3].request_id, requests[2].request_id);
    assert.equal(requests[3].conversation_id, requests[2].conversation_id);
    assert.equal(await page.locator('.coach-message-body').filter({ hasText: /^Saved retry question$/ }).count(), 1, 'retry replaces the failed saved turn rather than duplicating its question');
    await page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })); window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
    await page.getByText(secondReply, { exact: true }).waitFor();
    assert.equal(requests.length, 4, 'back-cache restoration reloads saved history without inference');

    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    loseNext = true;
    await ask(page, 'Saved answer with a lost response');
    await page.getByText(secondReply, { exact: true }).waitFor();
    assert.equal(requests.length, 5, 'a lost successful response is recovered from stored history without a second inference');
    assert.equal(await page.getByRole('button', { name: 'Retry question', exact: true }).count(), 0);
    const racePending = { conversation_id: requests[4].conversation_id, request_id: randomUUID(), message: 'A question from another tab' };
    await fixture.coachBegin(email, racePending);
    await ask(page, 'Keep this unsent draft while waiting');
    await page.getByText(/This saved question is still being prepared/).waitFor();
    assert.equal(await page.getByLabel('Your question', { exact: true }).inputValue(), 'Keep this unsent draft while waiting');
    assert.equal(await page.getByRole('button', { name: 'Retry question', exact: true }).count(), 0, 'an unsaved pending-conflict request is never mistaken for a failed saved turn');
    await fixture.coachFinish(email, { ...racePending, result: { reply: 'The other tab finished.', remaining, resets_at: '2099-01-01T00:00:00Z', context: plannerContext } });
    await page.getByRole('button', { name: 'Refresh chat', exact: true }).click();
    await page.getByText('The other tab finished.', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('Your question', { exact: true }).inputValue(), 'Keep this unsent draft while waiting');
    assert.equal(requests.length, 6);

    // A POST failure before begin has no failed turn to replace. A missing
    // chat read must preserve the original submission UUID and exact payload.
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    failBeforeBegin = 1;
    await ask(page, 'A request that did not reach begin');
    await page.getByRole('button', { name: 'Retry question', exact: true }).click();
    await page.getByText(secondReply, { exact: true }).waitFor();
    assert.deepEqual(requests.at(-1), requests.at(-2), 'an unconfirmed first submission is replayed exactly, without retry_of a nonexistent turn');
    assert.equal(requests.at(-1).retry_of, undefined);

    // The same rule applies to an unconfirmed *retry* submission. It must keep
    // both its new request UUID and its original retry_of failed-turn UUID.
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    failNext = true;
    await ask(page, 'A retry that did not reach begin');
    await page.locator('.coach-turn-state').filter({ hasText: /^Not completed$/ }).waitFor();
    failBeforeBegin = 1;
    await page.getByRole('button', { name: 'Retry question', exact: true }).click();
    await page.getByRole('button', { name: 'Retry question', exact: true }).click();
    await page.getByText(secondReply, { exact: true }).waitFor();
    assert.deepEqual(requests.at(-1), requests.at(-2), 'an unconfirmed retry replays its original request UUID and retry_of payload');
    assert.equal(requests.at(-1).retry_of, requests.at(-3).request_id);
    assert.notEqual(requests.at(-1).request_id, requests.at(-3).request_id);

    await page.setViewportSize({ width: 320, height: 812 });
    await page.getByRole('button', { name: 'Language', exact: true }).filter({ visible: true }).click();
    await page.getByRole('button', { name: 'العربية', exact: true }).click();
    await page.getByRole('button', { name: 'محادثة جديدة', exact: true }).click();
    await page.getByLabel('سؤالك', { exact: true }).fill('خطتي العربية المحفوظة');
    await page.getByRole('button', { name: 'اسأل المدرّب', exact: true }).click();
    await page.getByText('ابدأ بمراجعة فصل واحد ثم خذ استراحة قصيرة.', { exact: true }).waitFor();
    if (!(await page.locator('.coach-chats').evaluate(element => element.open))) await page.locator('.coach-chats > summary').click();
    await page.getByRole('button', { name: 'تثبيت المحادثة: خطتي العربية المحفوظة', exact: true }).click();
    await page.getByRole('button', { name: 'إلغاء تثبيت المحادثة: خطتي العربية المحفوظة', exact: true }).waitFor();
    assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'saved Arabic chat list fits 320px');

    await signup(other, origin, 'saved-chat-other@example.test');
    await coach(other);
    await other.getByText('Your first question starts a saved chat.', { exact: false }).waitFor();
    assert.equal(await other.locator('.coach-message').count(), 0, 'another account has no access to saved history');
    const otherSession = await storedSession(other);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    let received;
    const arrived = new Promise(resolve => { received = resolve; });
    await page.route('**/rest/v1/rpc/coach_chat', async route => { const response = await route.fetch(); received(); await held; await route.fulfill({ response }); });
    await page.getByRole('button', { name: 'فتح المحادثة: خطتي العربية المحفوظة', exact: true }).click();
    await arrived;
    await page.evaluate(({ key, value }) => localStorage.setItem(key, value), otherSession);
    release();
    await page.getByRole('alert').filter({ hasText: 'تغيّر حسابك' }).waitFor();
    assert.equal(await page.locator('.coach-message').count(), 0, 'a delayed old-account read cannot render after a session swap');
    assert.equal(await page.locator('.coach-chat-list > li').count(), 0);
    console.log('Saved chat browser checks passed: real persistence, quota-free reading/pins/deletion, atomic retries, applied plan hydration, account privacy and Arabic 320px layout.');
  } finally { await Promise.all([context.close(), otherContext.close()]); }
}
