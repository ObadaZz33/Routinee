import assert from 'node:assert/strict';

export async function checkGuest(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto(origin);
    await page.getByRole('button', { name: 'Continue as guest' }).click();
    await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
    await page.getByText('Guest mode').first().waitFor();
    await page.goto(`${origin}/ai`);
    await page.getByRole('heading', { name: 'Create an account to use AI coach' }).waitFor();
    assert.equal(await page.getByRole('textbox', { name: /question/i }).count(), 0);
    await page.goto(`${origin}/review`);
    await page.getByRole('heading', { name: 'Create an account to use Weekly Review' }).waitFor();
    await page.goto(`${origin}/settings`);
    await page.getByText('Guest mode').first().waitFor();
    assert.equal(await page.getByRole('form', { name: 'Redeem Pro code' }).count(), 0);
    console.log('Guest planner access and member-only feature gates passed on mobile.');
  } finally {
    await context.close();
  }
}
