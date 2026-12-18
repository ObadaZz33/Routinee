import assert from 'node:assert/strict';

function localEmailLink(link, origin) {
  const url = new URL(link);
  return process.env.ROUTINEE_TEST_SAME_ORIGIN === 'true'
    ? `${origin}/api/backend${url.pathname}${url.search}` : link;
}

// Run against startFixture() only. No external mailbox or mail provider is used.
export async function checkAccountReliability(browser, origin, fixture) {
  const email = 'classmate-verification@example.test';
  const password = 'Classmate-password-123!';
  fixture.requireEmailConfirmation(email);
  const contexts = [];
  try {
    const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
    contexts.push(context);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.clock.install();
    await page.goto(`${origin}/?invite=classmate-invite`);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByLabel('Display name', { exact: true }).fill('Classmate');
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Verification email requested' }).waitFor();
    const resend = page.getByRole('button', { name: /Resend verification email/ });
    assert.equal(await resend.isDisabled(), true, 'a signup request starts a resend cooldown');
    assert.equal(await page.getByRole('heading', { name: 'Today', exact: true }).count(), 0);
    const firstLink = fixture.takeConfirmationEmail(email);
    assert.ok(firstLink, 'the local fixture captured a confirmation link');
    assert.equal(new URL(firstLink).searchParams.get('redirect_to'), `${origin}/?invite=classmate-invite`);

    await page.getByRole('button', { name: 'Back to sign in', exact: true }).click();
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Confirm your email before signing in' }).waitFor();
    await page.clock.fastForward(61_000);
    fixture.failNextAuthEmail('verification', email, { status: 429, code: 'over_email_send_rate_limit', message: 'Email rate limit exceeded' });
    await resend.click();
    await page.getByRole('alert').filter({ hasText: 'Wait at least a minute' }).waitFor();
    assert.equal(await resend.isDisabled(), true, 'the provider rate limit keeps resend disabled');
    await page.clock.fastForward(61_000);
    fixture.failNextAuthEmail('verification', email, { status: 500, code: 'unexpected_failure', message: 'Error sending confirmation email: fixture SMTP unavailable' });
    await resend.click();
    await page.getByRole('alert').filter({ hasText: 'Email delivery is temporarily unavailable' }).waitFor();
    assert.equal(fixture.takeConfirmationEmail(email), null);
    await page.clock.fastForward(61_000);
    await resend.click();
    await page.getByRole('status').filter({ hasText: 'Verification email requested' }).waitFor();
    const latestLink = fixture.takeConfirmationEmail(email);
    assert.ok(latestLink);
    assert.equal(new URL(latestLink).searchParams.get('redirect_to'), `${origin}/?invite=classmate-invite`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    const verifiedContext = await browser.newContext();
    contexts.push(verifiedContext);
    const verified = await verifiedContext.newPage();
    await verified.goto(localEmailLink(latestLink, origin));
    await verified.getByRole('heading', { name: 'Today', exact: true }).waitFor();
    assert.equal(new URL(verified.url()).searchParams.get('invite'), 'classmate-invite', 'confirmation retains the classmate invitation');
    const expiredContext = await browser.newContext();
    contexts.push(expiredContext);
    const expired = await expiredContext.newPage();
    await expired.goto(localEmailLink(latestLink, origin));
    await expired.getByRole('alert').filter({ hasText: 'verification link has expired or was already used' }).waitFor();
    await expired.getByRole('button', { name: /Resend verification email/ }).waitFor();

    await page.goto(`${origin}/forgot-password`);
    await page.getByLabel('Email', { exact: true }).fill(email);
    fixture.failNextAuthEmail('recovery', email, { status: 500, code: 'unexpected_failure', message: 'Error sending recovery email: fixture SMTP unavailable' });
    await page.getByRole('button', { name: 'Send reset link', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Email delivery is temporarily unavailable' }).waitFor();
    await page.clock.fastForward(61_000);
    await page.getByRole('button', { name: 'Send reset link', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Password reset requested' }).waitFor();
    assert.ok(fixture.takeRecoveryEmail(email), 'the local fixture captured a reset link after verification');
    assert.equal(await page.getByRole('button', { name: /Send reset link/ }).isDisabled(), true);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    console.log('Local classmate signup, confirmation, resend cooldown, expired verification and mail-failure feedback checks passed. Actual email delivery was not tested.');
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
}
