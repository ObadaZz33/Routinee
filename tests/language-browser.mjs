import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

async function selectLanguage(page, current, next) {
  await page.getByRole('button', { name: current === 'ar' ? 'اللغة' : 'Language', exact: true }).filter({ visible: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: next === 'ar' ? 'العربية' : 'English', exact: true }).click();
  await page.waitForFunction(code => document.documentElement.lang === code && document.documentElement.dir === (code === 'ar' ? 'rtl' : 'ltr'), next);
}
async function capture(page, filename) {
  if (!filename) return;
  const path = resolve(filename);
  await mkdir(dirname(path), { recursive: true });
  await page.screenshot({ path, fullPage: false });
}

export async function checkLanguages(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 320, height: 812 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const requests = [];
  let remaining = 10;
  try {
    await page.route('**/api/coach', async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { is_pro: true, remaining, limit: 10, available: true, resets_at: '2099-01-01T00:00:00Z' } });
      const body = route.request().postDataJSON();
      requests.push(body); remaining--;
      await route.fulfill({ json: { reply: body.language === 'ar' ? 'ابدأ بمهمة واحدة، ثم خذ استراحة قصيرة.' : 'Begin with one task, then take a short break.', remaining, resets_at: '2099-01-01T00:00:00Z', context: { from: '2026-11-07', to: '2026-12-21', timezone: 'UTC', limited: false } } });
    });
    await page.goto(origin);
    await page.getByRole('button', { name: 'Language', exact: true }).waitFor();
    await selectLanguage(page, 'en', 'ar');
    await page.getByLabel('البريد الإلكتروني', { exact: true }).waitFor();
    await page.reload();
    await page.getByLabel('البريد الإلكتروني', { exact: true }).waitFor();
    assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
    await selectLanguage(page, 'ar', 'en');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByLabel('Display name', { exact: true }).fill('Bilingual member');
    await page.getByLabel('Email', { exact: true }).fill('language-member@example.test');
    await page.getByLabel('Password', { exact: true }).fill('Language-browser-123!');
    await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Add task', exact: true }).first().click();
    await page.getByLabel('Title', { exact: true }).fill('Keep my Biology title');
    await page.locator('input[name="end_time"]').fill('23:59');
    await page.getByRole('button', { name: 'Save task', exact: true }).click();
    await page.getByText('Keep my Biology title', { exact: true }).waitFor();
    await selectLanguage(page, 'en', 'ar');
    await page.getByRole('heading', { name: 'اليوم', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).direction), 'ltr', 'language does not mirror control positions');
    await page.getByText('Keep my Biology title', { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Arabic Home fits 320px');
    await capture(page, process.env.ROUTINEE_ARABIC_HOME_SCREENSHOT);
    for (const path of ['/goals', '/calendar', '/leaderboards', '/review', '/settings']) {
      await page.goto(origin + path);
      await page.waitForFunction(() => document.documentElement.lang === 'ar');
      await page.locator('main h1').waitFor();
      assert.match(await page.locator('main h1').innerText(), /\p{Script=Arabic}/u, path);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Arabic ${path} fits mobile`);
    }
    await page.goto(origin + '/ai');
    await page.getByLabel('سؤالك', { exact: true }).waitFor();
    await page.getByLabel('سؤالك', { exact: true }).fill('What should I do first?');
    await page.getByRole('button', { name: 'اسأل المدرّب', exact: true }).click();
    await page.getByText('ابدأ بمهمة واحدة، ثم خذ استراحة قصيرة.', { exact: true }).waitFor();
    assert.equal(requests[0].language, 'ar');
    await capture(page, process.env.ROUTINEE_ARABIC_COACH_SCREENSHOT);
    await selectLanguage(page, 'ar', 'en');
    await page.getByText('ابدأ بمهمة واحدة، ثم خذ استراحة قصيرة.', { exact: true }).waitFor();
    await page.getByLabel('Your question', { exact: true }).fill('كيف أخطط اليوم؟');
    await page.getByRole('button', { name: 'Ask coach', exact: true }).click();
    await page.getByText('Begin with one task, then take a short break.', { exact: true }).waitFor();
    assert.equal(requests[1].language, 'en');
    assert.equal(requests.length, 2, 'changing language does not send or consume an extra question');
    assert.equal(remaining, 8);
    await page.reload();
    await page.getByRole('heading', { name: 'AI coach', exact: true }).waitFor();
    assert.equal(await page.locator('html').getAttribute('dir'), 'ltr');
    assert.equal(await page.evaluate(() => localStorage.getItem('routinee-language-v1')), 'en');
    const storage = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
    assert.ok(!storage.includes('What should I do first?') && !storage.includes('كيف أخطط اليوم؟'), 'language persistence never stores the chat');
    await page.setViewportSize({ width: 1440, height: 1000 });
    const sidebarBefore = await page.locator('.sidebar').boundingBox();
    await selectLanguage(page, 'en', 'ar');
    const sidebarAfter = await page.locator('.sidebar').boundingBox();
    assert.equal(sidebarAfter.x, sidebarBefore.x, 'sidebar stays on the same side in Arabic');
    assert.ok(sidebarAfter.x < 720, 'sidebar remains on the left');
    await capture(page, process.env.ROUTINEE_ARABIC_DESKTOP_SCREENSHOT);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await context.setOffline(true);
    await page.goto(origin + '/?offline-language-check=1');
    await page.getByRole('heading', { name: 'أنت غير متصل بالإنترنت', exact: true }).waitFor();
    await page.getByRole('button', { name: 'English', exact: true }).click();
    await page.getByRole('heading', { name: 'You’re offline', exact: true }).waitFor();
    await context.setOffline(false);
    console.log('Language checks passed: Arabic/English auth, persisted preference, RTL routes, untouched titles, mobile layouts and explicit coach request language.');
  } finally { await context.close(); }

  const blockedStorage = await browser.newContext({ viewport: { width: 375, height: 812 } });
  try {
    await blockedStorage.addInitScript(() => { Storage.prototype.getItem = () => { throw new Error('Storage disabled'); }; Storage.prototype.setItem = () => { throw new Error('Storage disabled'); }; });
    const guest = await blockedStorage.newPage();
    await guest.goto(origin);
    await guest.getByRole('button', { name: 'Language', exact: true }).waitFor();
    await selectLanguage(guest, 'en', 'ar');
    await guest.getByLabel('البريد الإلكتروني', { exact: true }).waitFor();
  } finally { await blockedStorage.close(); }
}
