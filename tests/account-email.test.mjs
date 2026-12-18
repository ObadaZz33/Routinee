import assert from 'node:assert/strict';
import test from 'node:test';

let emailHelp;
try { emailHelp = await import('../src/components/email-help.ts'); }
catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }

test('confirmation redirects preserve an invitation without forwarding credentials or arbitrary return URLs', () => {
  assert.equal(typeof emailHelp?.emailRedirect, 'function');
  assert.equal(emailHelp.emailRedirect('https://routinee.site/leaderboards?invite=classmate%2Bboard&next=https://outside.test#access_token=secret'), 'https://routinee.site/?invite=classmate%2Bboard');
  assert.equal(emailHelp.emailRedirect('https://routinee.site/?invite=' + 'a'.repeat(257)), 'https://routinee.site/');
  assert.equal(emailHelp.emailRedirect('http://127.0.0.1:3000/forgot-password?invite=classmate', '/reset-password'), 'http://127.0.0.1:3000/reset-password?invite=classmate');
});

test('unconfirmed sign-ins expose verification help without exposing server internals', () => {
  assert.equal(typeof emailHelp?.accountEmailFeedback, 'function');
  const feedback = emailHelp.accountEmailFeedback({ code: 'email_not_confirmed', message: 'Email not confirmed' });
  assert.equal(feedback.needsVerification, true);
  assert.match(feedback.en, /confirm.*email/i);
  assert.ok(feedback.ar.length > 0);
  const invalid = emailHelp.accountEmailFeedback({ code: 'invalid_credentials', message: 'internal fixture detail' });
  assert.match(invalid.en, /email or password/i);
  assert.doesNotMatch(invalid.en, /internal fixture/);
});

test('provider rate limits and mail failures give actionable feedback without claiming delivery', () => {
  assert.equal(typeof emailHelp?.accountEmailFeedback, 'function');
  for (const failure of [{ code: 'over_email_send_rate_limit' }, { code: 'over_request_rate_limit' }, { status: 429 }]) {
    const feedback = emailHelp.accountEmailFeedback(failure);
    assert.equal(feedback.cooldown, true);
    assert.match(feedback.en, /wait|minute/i);
  }
  for (const failure of [
    { code: 'email_address_not_authorized', message: 'Email address is not authorized' },
    { code: 'unexpected_failure', message: 'Error sending confirmation email: SMTP credentials rejected' },
    { code: 'unexpected_failure', message: 'Error sending recovery email' },
  ]) {
    const feedback = emailHelp.accountEmailFeedback(failure);
    assert.match(feedback.en, /email.*unavailable/i);
    assert.doesNotMatch(feedback.en, /credentials|sent|delivered/i);
  }
});

test('expired confirmation callbacks offer a fresh verification request', () => {
  assert.equal(typeof emailHelp?.confirmationLinkFeedback, 'function');
  assert.equal(emailHelp.confirmationLinkFeedback('https://routinee.site/#access_token=token'), null);
  const failure = emailHelp.confirmationLinkFeedback('https://routinee.site/?invite=class#' + new URLSearchParams({ error: 'access_denied', error_code: 'otp_expired', error_description: 'Sensitive provider detail' }));
  assert.equal(failure.needsVerification, true);
  assert.match(failure.en, /expired|used/i);
  assert.doesNotMatch(failure.en, /Sensitive provider/);
});
