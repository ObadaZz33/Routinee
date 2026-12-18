import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

async function signup(page, origin, name, email) {
  await page.goto(origin);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByLabel('Display name', { exact: true }).fill(name);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('Leaderboard-exit-123!');
  await page.locator('form').getByRole('button', { name: 'Create account', exact: true }).click();
}
async function createBoard(page, name) {
  await page.getByRole('button', { name: 'Create leaderboard', exact: true }).filter({ visible: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Create leaderboard', exact: true });
  await dialog.getByLabel('Leaderboard name', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Create board', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('heading', { name, exact: true }).waitFor();
}
async function capture(page, name) {
  if (!name) return;
  const path = resolve(name);
  await mkdir(dirname(path), { recursive: true });
  await page.screenshot({ path, fullPage: false });
}

export async function checkBoardExit(browser, origin) {
  const ownerContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const memberContext = await browser.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: 'reduce' });
  const owner = await ownerContext.newPage();
  const member = await memberContext.newPage();
  try {
    await signup(owner, origin, 'Exit owner', 'board-exit-owner@example.test');
    await owner.getByRole('heading', { name: 'Today', exact: true }).waitFor();
    await owner.getByRole('link', { name: 'Leaderboards', exact: true }).filter({ visible: true }).first().click();
    await createBoard(owner, 'Keep this board');
    await createBoard(owner, 'Leaving and deleting');
    await owner.getByRole('button', { name: 'Delete leaderboard', exact: true }).waitFor({ timeout: 3000 });
    assert.equal(await owner.getByRole('button', { name: 'Leave leaderboard', exact: true }).count(), 0);
    await owner.getByRole('button', { name: 'Copy invite link', exact: true }).click();
    const invite = await owner.evaluate(() => navigator.clipboard.readText());
    await signup(member, invite, 'Exit member', 'board-exit-member@example.test');
    await member.getByRole('button', { name: 'Join leaderboard', exact: true }).click();
    await member.getByRole('button', { name: 'Leave leaderboard', exact: true }).waitFor();
    assert.equal(await member.getByRole('button', { name: 'Delete leaderboard', exact: true }).count(), 0);

    await member.getByRole('button', { name: 'Leave leaderboard', exact: true }).click();
    const leaving = member.getByRole('dialog', { name: 'Leave leaderboard', exact: true });
    await leaving.getByText('Leaving and deleting', { exact: true }).waitFor();
    await capture(member, process.env.ROUTINEE_LEAVE_SCREENSHOT);
    await leaving.getByRole('button', { name: 'Cancel', exact: true }).click();
    await leaving.waitFor({ state: 'hidden' });
    await member.getByRole('heading', { name: 'Leaving and deleting', exact: true }).waitFor();

    await member.getByRole('button', { name: 'Leave leaderboard', exact: true }).click();
    let releaseFailure;
    const failureReady = new Promise(resolve => { releaseFailure = resolve; });
    await member.route('**/api/backend/rest/v1/rpc/board_leave', async route => {
      await failureReady;
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Please try leaving again.' }) });
    });
    await leaving.getByRole('button', { name: 'Leave leaderboard', exact: true }).click();
    await leaving.getByRole('button', { name: 'Leaving…', exact: true }).waitFor();
    await member.keyboard.press('Escape');
    releaseFailure();
    await leaving.getByRole('alert').filter({ hasText: 'Please try leaving again.' }).waitFor();
    await leaving.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 3000 });
    await leaving.waitFor({ state: 'hidden' });
    await member.unroute('**/api/backend/rest/v1/rpc/board_leave');
    await member.getByRole('button', { name: 'Leave leaderboard', exact: true }).click();
    await leaving.getByRole('button', { name: 'Leave leaderboard', exact: true }).click();
    await leaving.waitFor({ state: 'hidden' });
    await member.getByRole('heading', { name: 'Start a private leaderboard', exact: true }).waitFor();
    await member.waitForFunction(() => document.activeElement?.textContent?.includes('Create leaderboard'));
    await owner.getByRole('button', { name: 'Refresh scores', exact: true }).click();
    await owner.getByRole('columnheader', { name: 'Member', exact: true }).waitFor();
    assert.equal(await owner.getByRole('rowheader', { name: 'Exit member', exact: true }).count(), 0);

    await member.goto(invite);
    await member.getByRole('button', { name: 'Join leaderboard', exact: true }).click();
    await member.getByRole('button', { name: 'Leave leaderboard', exact: true }).waitFor();
    await owner.getByRole('button', { name: 'Delete leaderboard', exact: true }).click();
    const deleting = owner.getByRole('dialog', { name: 'Delete leaderboard', exact: true });
    await deleting.getByText('Leaving and deleting', { exact: true }).waitFor();
    await capture(owner, process.env.ROUTINEE_DELETE_SCREENSHOT);
    await deleting.getByRole('button', { name: 'Cancel', exact: true }).click();
    await deleting.waitFor({ state: 'hidden' });
    await owner.getByRole('heading', { name: 'Leaving and deleting', exact: true }).waitFor();
    await owner.getByRole('button', { name: 'Delete leaderboard', exact: true }).click();
    await deleting.getByRole('button', { name: 'Delete leaderboard', exact: true }).click();
    await deleting.waitFor({ state: 'hidden' });
    await owner.getByRole('heading', { name: 'Keep this board', exact: true }).waitFor();
    assert.equal(await owner.getByRole('button', { name: /Leaving and deleting/ }).count(), 0);
    await owner.waitForFunction(() => document.activeElement?.textContent?.includes('Create leaderboard'));
    await member.reload();
    await member.getByRole('heading', { name: 'Start a private leaderboard', exact: true }).waitFor();
    await member.goto(invite);
    await member.getByText('This invite link has expired or was revoked.', { exact: true }).waitFor();
    assert.ok(await member.getByRole('button', { name: 'Join leaderboard', exact: true }).isDisabled());
    console.log('Leaderboard leave/delete confirmation, cancellation, failed-request retry, rejoin, fallback selection and revoked invite checks passed.');
  } catch (error) {
    console.error('Owner:', await owner.locator('body').ariaSnapshot().catch(() => 'Unavailable'));
    console.error('Member:', await member.locator('body').ariaSnapshot().catch(() => 'Unavailable'));
    throw error;
  } finally {
    await Promise.all([ownerContext.close(), memberContext.close()]);
  }
}
