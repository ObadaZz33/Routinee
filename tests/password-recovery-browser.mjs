import assert from 'node:assert/strict';
import { fixtureKeys } from './local-supabase.mjs';

export async function checkPasswordRecovery(browser, origin, fixture) {
  const email = 'recovery@example.test';
  const original = 'Original-password-123!';
  const changed = 'Changed-password-456!';
  const headers = { apikey: fixtureKeys.publishable };
  const setup = await fetch(`${fixture.url}/auth/v1/signup`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: original, data: { display_name: 'Recovery member' } }),
  });
  assert.equal(setup.status, 200);
  const account = await setup.json();
  const requestContext = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const page = await requestContext.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(origin);
  await page.getByRole('link', { name: 'Forgot password?' }).click({ timeout: 3000 });
  await page.getByRole('heading', { name: 'Reset your password', exact: true }).waitFor();
  assert.equal(await page.getByLabel('Password', { exact: true }).count(), 0);
  await page.getByLabel('Email', { exact: true }).fill('unknown@example.test');
  await page.getByRole('button', { name: 'Send reset link', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'If an account exists' }).waitFor();
  assert.equal(fixture.takeRecoveryEmail('unknown@example.test'), null);
  await page.reload();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Send reset link', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'If an account exists' }).waitFor();
  const emailed = fixture.takeRecoveryEmail(email);
  assert.ok(emailed, 'reset email was produced');
  const verify = new URL(emailed);
  assert.equal(verify.searchParams.get('redirect_to'), `${origin}/reset-password`);
  const recoveryLink = process.env.ROUTINEE_TEST_SAME_ORIGIN === 'true'
    ? `${origin}/api/backend${verify.pathname}${verify.search}` : emailed;
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  const recoveryContext = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const reset = await recoveryContext.newPage();
  reset.setDefaultTimeout(10_000);
  await reset.goto(recoveryLink);
  await reset.getByRole('heading', { name: 'Choose a new password', exact: true }).waitFor();
  await reset.reload();
  await reset.getByLabel('New password', { exact: true }).waitFor();
  await reset.getByLabel('New password', { exact: true }).fill(changed);
  await reset.getByLabel('Confirm new password', { exact: true }).fill(original);
  await reset.getByRole('button', { name: 'Update password', exact: true }).click();
  await reset.getByRole('alert').filter({ hasText: 'Passwords do not match' }).waitFor();
  await reset.getByLabel('Confirm new password', { exact: true }).fill(changed);
  await reset.getByRole('button', { name: 'Update password', exact: true }).click();
  await reset.getByRole('heading', { name: 'Password updated', exact: true }).waitFor();
  await reset.getByRole('link', { name: 'Open my planner', exact: true }).click();
  await reset.getByRole('heading', { name: 'Today', exact: true }).waitFor();
  await reset.goto(`${origin}/reset-password`);
  await reset.getByText('This reset link is missing or has expired.', { exact: true }).waitFor();
  assert.equal(await reset.getByRole('button', { name: 'Update password', exact: true }).count(), 0);

  const login = async password => {
    const response = await fetch(`${fixture.url}/auth/v1/token?grant_type=password`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    return { status: response.status, data: await response.json() };
  };
  assert.equal((await login(original)).status, 400, 'old password no longer signs in');
  const replacement = await login(changed);
  assert.equal(replacement.status, 200);
  assert.equal(replacement.data.user.id, account.user.id, 'recovery keeps the existing account');

  const expiredContext = await browser.newContext();
  const expired = await expiredContext.newPage();
  await expired.goto(recoveryLink);
  await expired.getByText('This reset link is missing or has expired.', { exact: true }).waitFor();
  assert.equal(await expired.getByRole('button', { name: 'Update password', exact: true }).count(), 0);
  await expired.getByRole('link', { name: 'Request a new reset link', exact: true }).click();
  await expired.getByRole('heading', { name: 'Reset your password', exact: true }).waitFor();
  await expired.goto(`${origin}/reset-password`);
  await expired.getByText('This reset link is missing or has expired.', { exact: true }).waitFor();
  await reset.goto(recoveryLink);
  await reset.getByText('This reset link is missing or has expired.', { exact: true }).waitFor();
  assert.equal(await reset.getByRole('button', { name: 'Update password', exact: true }).count(), 0);
  await Promise.all([requestContext.close(), recoveryContext.close(), expiredContext.close()]);
  console.log('Password reset email, cross-browser recovery, mismatch validation, changed credentials and expired-link checks passed.');
}
