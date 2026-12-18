// Isolated test fixture for browser checks without Docker or a Supabase project.
// It serves loopback only and recreates the Postgres database on each launch.
import { createServer } from 'node:http';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { addAccount, callRpc, connectDatabase } from './support/database.mjs';

export const fixtureKeys = {
  publishable: 'routinee-browser-fixture-key',
  service: 'routinee-browser-fixture-service-key',
};
const allowedRpc = new Set([
  'workspace', 'save_settings', 'save_goal', 'goal_milestone_state', 'save_item', 'delete_item', 'complete_task',
  'board_create', 'board_scores', 'board_invite', 'invite_preview', 'invite_join',
  'board_leave', 'board_delete',
  'daily_priorities', 'set_daily_priority', 'move_task', 'weekly_review',
  'due_alerts', 'reminder_snooze', 'save_push_subscription', 'remove_push_subscription', 'push_subscription_status',
  'claim_push_test', 'claim_reminders', 'prepare_reminder', 'finish_reminder_delivery', 'finish_reminder',
  'study_catalog', 'study_publish', 'study_set_published', 'study_file',
  'pro_generate_codes', 'pro_codes', 'pro_revoke_code', 'pro_redeem',
  'coach_status', 'coach_context', 'coach_reserve',
  'focus_status', 'focus_start', 'focus_pause', 'focus_resume', 'focus_stop',
  'coach_apply_plan', 'owner_dashboard', 'study_record_access',
  'pro_status',
  'coach_chats', 'coach_chat', 'coach_chat_pin', 'coach_chat_delete',
  'coach_chat_begin', 'coach_chat_finish', 'coach_chat_fail',
  'routine_templates', 'routine_template_save', 'routine_template_archive', 'routine_template_apply',
  'routine_task_choices',
  'habits_overview', 'habit_save', 'habit_log', 'habit_archive', 'focus_task_totals',
  'reset_section',
]);

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value ?? null));
}

function authError(response, status, code, message) {
  json(response, status, { code, msg: message, error_description: message });
}

async function readJson(request) {
  const body = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 32_768) throw Object.assign(new Error('Fixture request too large'), { code: '22P02' });
    body.push(chunk);
  }
  return body.length ? JSON.parse(Buffer.concat(body).toString('utf8')) : {};
}

async function readPdf(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 20 * 1024 * 1024) throw new Error('Fixture PDF is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function profile(id, email, metadata) {
  const createdAt = new Date().toISOString();
  return {
    id,
    aud: 'authenticated',
    role: 'authenticated',
    email,
    email_confirmed_at: createdAt,
    created_at: createdAt,
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: metadata,
    identities: [],
  };
}

function jwtClaim(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export async function startFixture(port = 55321, options = {}) {
  const db = await connectDatabase();
  const accounts = new Map();
  const accessTokens = new Map();
  const refreshTokens = new Map();
  const recoveryTokens = new Map();
  const recoveryEmails = new Map();
  const confirmationRequired = new Set();
  const confirmationTokens = new Map();
  const confirmationEmails = new Map();
  const emailFailures = [];
  const studyObjects = new Map();
  let studyBucket = false;

  function failEmail(kind, address, response) {
    const index = emailFailures.findIndex(failure => failure.kind === kind && failure.address === address);
    if (index === -1) return false;
    const { status, code, message } = emailFailures.splice(index, 1)[0];
    authError(response, status, code, message);
    return true;
  }

  function confirmationEmail(address, redirect, host) {
    for (const [token, pending] of confirmationTokens) if (pending.address === address) confirmationTokens.delete(token);
    const token = randomBytes(32).toString('hex');
    confirmationTokens.set(token, { address, redirect: redirect.href });
    const link = new URL('/auth/v1/verify', `http://${host}`);
    link.search = new URLSearchParams({ token, type: 'signup', redirect_to: redirect.href }).toString();
    confirmationEmails.set(address, link.href);
  }

  function session(user) {
    const expiresAt = Math.floor(Date.now() / 1000) + 3_600;
    const header = jwtClaim({ alg: 'HS256', typ: 'JWT' });
    const payload = jwtClaim({ sub: user.id, exp: expiresAt, role: 'authenticated' });
    const accessToken = `${header}.${payload}.${randomBytes(32).toString('base64url')}`;
    const refreshToken = randomBytes(32).toString('base64url');
    accessTokens.set(accessToken, { user, expiresAt, refreshToken });
    refreshTokens.set(refreshToken, { user, accessToken });
    return {
      user,
      access_token: accessToken,
      expires_in: 3_600,
      expires_at: expiresAt,
      refresh_token: refreshToken,
      token_type: 'bearer',
    };
  }

  const server = createServer(async (request, response) => {
    const origin = request.headers.origin;
    if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
      return json(response, 403, { message: 'Fixture origin must be loopback' });
    }
    if (origin) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] || 'authorization, apikey, content-type, x-client-info');
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      response.setHeader('Vary', 'Origin, Access-Control-Request-Headers');
    }
    if (request.method === 'OPTIONS') return response.writeHead(204).end();

    const { pathname, searchParams } = new URL(request.url, 'http://127.0.0.1');
    if (pathname === '/health') return json(response, 200, { fixture: 'Routinee' });
    const apiKey = request.headers.apikey;
    const verifyingEmail = pathname === '/auth/v1/verify' && request.method === 'GET';
    if (!verifyingEmail && !Object.values(fixtureKeys).includes(apiKey)) return json(response, 401, { message: 'Unexpected fixture API key' });
    const bearer = request.headers.authorization?.replace(/^Bearer\s+/i, '') || '';
    const active = accessTokens.get(bearer);
    const user = active && active.expiresAt > Math.floor(Date.now() / 1000) ? active.user : null;

    try {
      if (pathname.startsWith('/storage/')) {
        if (apiKey !== fixtureKeys.service || bearer !== fixtureKeys.service) return json(response, 403, { message: 'Private fixture storage' });
        if (pathname === '/storage/v1/bucket/routinee-study' && request.method === 'GET') {
          return studyBucket ? json(response, 200, { id: 'routinee-study', public: false }) : json(response, 404, {});
        }
        if (pathname === '/storage/v1/bucket' && request.method === 'POST') {
          const body = await readJson(request);
          if (body.id !== 'routinee-study' || body.public !== false) return json(response, 400, {});
          studyBucket = true;
          return json(response, 200, { name: 'routinee-study' });
        }
        if (pathname === '/storage/v1/object/routinee-study' && request.method === 'DELETE') {
          const body = await readJson(request);
          for (const path of body.prefixes ?? []) studyObjects.delete(path);
          return json(response, 200, []);
        }
        const uploadPath = /^\/storage\/v1\/object\/routinee-study\/(materials\/[0-9a-f-]{36}\.pdf)$/.exec(pathname)?.[1];
        if (uploadPath && request.method === 'POST') {
          if (!studyBucket || studyObjects.has(uploadPath)) return json(response, 409, {});
          studyObjects.set(uploadPath, await readPdf(request));
          return json(response, 200, { Key: uploadPath });
        }
        const downloadPath = /^\/storage\/v1\/object\/authenticated\/routinee-study\/(materials\/[0-9a-f-]{36}\.pdf)$/.exec(pathname)?.[1];
        if (downloadPath && request.method === 'GET') {
          const bytes = studyObjects.get(downloadPath);
          if (!bytes) return json(response, 404, {});
          response.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': bytes.length, 'Cache-Control': 'no-store' });
          return response.end(bytes);
        }
        return json(response, 404, {});
      }
      if (pathname === '/auth/v1/recover' && request.method === 'POST') {
        const body = await readJson(request);
        const address = String(body.email ?? '').trim().toLowerCase();
        const redirect = new URL(searchParams.get('redirect_to'));
        if (!/^https?:$/.test(redirect.protocol) || !['127.0.0.1', 'localhost'].includes(redirect.hostname)) {
          return authError(response, 400, 'validation_failed', 'Fixture recovery must return to loopback');
        }
        if (failEmail('recovery', address, response)) return;
        if (accounts.has(address)) {
          const token = randomBytes(32).toString('hex');
          recoveryTokens.set(token, { address, redirect: redirect.href });
          const link = new URL('/auth/v1/verify', `http://${request.headers.host}`);
          link.search = new URLSearchParams({ token, type: 'recovery', redirect_to: redirect.href }).toString();
          recoveryEmails.set(address, link.href);
        }
        return json(response, 200, {});
      }

      if (verifyingEmail) {
        const token = searchParams.get('token');
        const type = searchParams.get('type');
        const tokens = type === 'signup' ? confirmationTokens : recoveryTokens;
        const pending = tokens.get(token);
        const redirect = new URL(searchParams.get('redirect_to'));
        if (!/^https?:$/.test(redirect.protocol) || !['127.0.0.1', 'localhost'].includes(redirect.hostname)) return json(response, 400, {});
        tokens.delete(token);
        if (!pending || pending.redirect !== redirect.href || !['signup', 'recovery'].includes(type)) {
          redirect.hash = 'error=access_denied&error_code=otp_expired&error_description=Link+expired';
        } else {
          const account = accounts.get(pending.address);
          if (type === 'signup') {
            account.user.email_confirmed_at = new Date().toISOString();
            await db.query('update auth.users set email_confirmed_at = clock_timestamp() where id = $1', [account.user.id]);
          }
          const authenticated = session(account.user);
          redirect.hash = new URLSearchParams({
            access_token: authenticated.access_token, refresh_token: authenticated.refresh_token,
            expires_in: '3600', token_type: 'bearer', type,
          }).toString();
        }
        return response.writeHead(303, { Location: redirect.href }).end();
      }

      if (pathname === '/auth/v1/signup' && request.method === 'POST') {
        const { email, password, data } = await readJson(request);
        if (email === undefined && password === undefined) {
          const created = profile(randomUUID(), null, data ?? {});
          created.is_anonymous = true;
          created.email_confirmed_at = null;
          created.app_metadata = { provider: 'anonymous', providers: ['anonymous'] };
          await addAccount(db, { id: created.id, email: null, metadata: created.user_metadata, isAnonymous: true });
          return json(response, 200, session(created));
        }
        const address = typeof email === 'string' ? email.trim().toLowerCase() : '';
        if (!address.endsWith('@example.test') || typeof password !== 'string' || password.length < 8) {
          return authError(response, 400, 'validation_failed', 'Use an @example.test fixture email and a password of at least eight characters.');
        }
        if (accounts.has(address)) return authError(response, 422, 'user_already_exists', 'Fixture account already exists');
        if (failEmail('verification', address, response)) return;
        const created = profile(randomUUID(), address, data ?? {});
        const needsConfirmation = confirmationRequired.has(address);
        if (needsConfirmation) created.email_confirmed_at = null;
        const salt = randomBytes(16);
        const account = { user: created, salt, hash: scryptSync(password, salt, 32) };
        accounts.set(address, account);
        try {
          await addAccount(db, { id: created.id, email: address, metadata: created.user_metadata });
          if (needsConfirmation) await db.query('update auth.users set email_confirmed_at = null where id = $1', [created.id]);
          if (options.studyOwnerEmail && address === options.studyOwnerEmail) {
            await db.query('insert into routinee_internal.study_owners (user_id) values ($1) on conflict do nothing', [created.id]);
          }
        } catch (error) {
          accounts.delete(address);
          throw error;
        }
        if (needsConfirmation) {
          const redirect = new URL(searchParams.get('redirect_to'));
          if (!/^https?:$/.test(redirect.protocol) || !['127.0.0.1', 'localhost'].includes(redirect.hostname)) {
            return authError(response, 400, 'validation_failed', 'Fixture confirmation must return to loopback');
          }
          confirmationEmail(address, redirect, request.headers.host);
          return json(response, 200, created);
        }
        return json(response, 200, session(created));
      }

      if (pathname === '/auth/v1/resend' && request.method === 'POST') {
        const body = await readJson(request);
        const address = String(body.email ?? '').trim().toLowerCase();
        const redirect = new URL(searchParams.get('redirect_to'));
        if (body.type !== 'signup' || !address.endsWith('@example.test') || !/^https?:$/.test(redirect.protocol) || !['127.0.0.1', 'localhost'].includes(redirect.hostname)) {
          return authError(response, 400, 'validation_failed', 'Fixture resend must use an @example.test email and return to loopback');
        }
        if (failEmail('verification', address, response)) return;
        const account = accounts.get(address);
        if (account && !account.user.email_confirmed_at) confirmationEmail(address, redirect, request.headers.host);
        return json(response, 200, {});
      }

      if (pathname === '/auth/v1/token' && request.method === 'POST') {
        const body = await readJson(request);
        if (searchParams.get('grant_type') === 'password') {
          const account = accounts.get(String(body.email ?? '').trim().toLowerCase());
          if (!account || typeof body.password !== 'string' || !timingSafeEqual(account.hash, scryptSync(body.password, account.salt, 32))) {
            return authError(response, 400, 'invalid_credentials', 'Invalid fixture account credentials');
          }
          if (!account.user.email_confirmed_at) return authError(response, 400, 'email_not_confirmed', 'Email not confirmed');
          return json(response, 200, session(account.user));
        }
        if (searchParams.get('grant_type') === 'refresh_token') {
          const refresh = refreshTokens.get(body.refresh_token);
          if (!refresh) return authError(response, 400, 'refresh_token_not_found', 'Fixture refresh token expired');
          refreshTokens.delete(body.refresh_token);
          accessTokens.delete(refresh.accessToken);
          return json(response, 200, session(refresh.user));
        }
      }

      if (pathname === '/auth/v1/user' && request.method === 'GET') {
        return user ? json(response, 200, user) : authError(response, 401, 'bad_jwt', 'No fixture session');
      }

      if (pathname === '/auth/v1/user' && request.method === 'PUT') {
        if (!user) return authError(response, 401, 'bad_jwt', 'No fixture session');
        const { password } = await readJson(request);
        if (typeof password !== 'string' || password.length < 8) return authError(response, 400, 'weak_password', 'Use at least eight characters.');
        const account = accounts.get(user.email);
        account.salt = randomBytes(16);
        account.hash = scryptSync(password, account.salt, 32);
        return json(response, 200, { user });
      }

      if (pathname === '/auth/v1/logout' && request.method === 'POST') {
        if (!user) return authError(response, 401, 'bad_jwt', 'No fixture session');
        accessTokens.delete(bearer);
        refreshTokens.delete(active.refreshToken);
        return response.writeHead(204).end();
      }

      const name = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(pathname)?.[1];
      if (name && allowedRpc.has(name) && ['POST', 'GET'].includes(request.method)) {
        const role = user ? 'authenticated' : apiKey === fixtureKeys.service && bearer === fixtureKeys.service ? 'service_role' : 'anon';
        const args = request.method === 'GET' ? Object.fromEntries(searchParams) : await readJson(request);
        return json(response, 200, await callRpc(db, { role, id: user?.id }, name, args));
      }
      return json(response, 404, { code: 'PGRST202', message: `Unknown fixture route ${pathname}` });
    } catch (error) {
      const status = error.code === '42501' ? 403 : 400;
      return json(response, status, { code: error.code ?? 'fixture_error', message: error.message, details: error.detail ?? null, hint: error.hint ?? null });
    }
  });

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
  } catch (error) {
    await db.close();
    throw error;
  }
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requireEmailConfirmation(email) {
      if (!email.endsWith('@example.test')) throw new Error('Confirmation fixtures must use @example.test');
      confirmationRequired.add(email.toLowerCase());
    },
    takeConfirmationEmail(email) {
      const link = confirmationEmails.get(email) ?? null;
      confirmationEmails.delete(email);
      return link;
    },
    failNextAuthEmail(kind, email, { status, code, message }) {
      if (!['verification', 'recovery'].includes(kind) || !email.endsWith('@example.test')) throw new Error('Mail-failure fixtures must use @example.test');
      emailFailures.push({ kind, address: email.toLowerCase(), status, code, message });
    },
    takeRecoveryEmail(email) {
      const link = recoveryEmails.get(email) ?? null;
      recoveryEmails.delete(email);
      return link;
    },
    async expireStudyPro(email) {
      const account = accounts.get(email);
      if (!account) throw new Error('Unknown fixture account');
      await db.query("update routinee_internal.pro_memberships set pro_until = clock_timestamp() - interval '1 second' where user_id = $1", [account.user.id]);
    },
    async coachBegin(email, body) {
      const account = accounts.get(email);
      if (!account) throw new Error('Unknown fixture account');
      return callRpc(db, { role: 'service_role' }, 'coach_chat_begin', { p_user: account.user.id, p_chat: body.conversation_id, p_turn: body.request_id, p_question: body.message, p_retry_turn: body.retry_of ?? null });
    },
    async coachFinish(email, { conversation_id, request_id, result }) {
      const account = accounts.get(email);
      if (!account) throw new Error('Unknown fixture account');
      const saved = { ...result };
      delete saved.conversation_id; delete saved.request_id;
      return callRpc(db, { role: 'service_role' }, 'coach_chat_finish', { p_user: account.user.id, p_chat: conversation_id, p_turn: request_id, p_result: saved });
    },
    async coachFail(email, { conversation_id, request_id }) {
      const account = accounts.get(email);
      if (!account) throw new Error('Unknown fixture account');
      return callRpc(db, { role: 'service_role' }, 'coach_chat_fail', { p_user: account.user.id, p_chat: conversation_id, p_turn: request_id });
    },
    async finishFocus(email) {
      const account = accounts.get(email);
      if (!account) throw new Error('Unknown fixture account');
      await db.query("update routinee_internal.focus_sessions set started_at = clock_timestamp() - make_interval(secs => target_seconds), resumed_at = clock_timestamp() - make_interval(secs => target_seconds) where user_id = $1 and state = 'running'", [account.user.id]);
    },
    async close() {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await db.close();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fixture = await startFixture(Number(process.env.ROUTINEE_FIXTURE_PORT || 55321));
  console.log(`Routinee test Supabase fixture listening on ${fixture.url}. Use only @example.test accounts.`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void fixture.close());
}
