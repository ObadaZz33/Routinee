import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../../supabase/migrations/', import.meta.url);
const appRoles = new Set(['anon', 'authenticated', 'service_role']);

const supabaseShim = `
  create role anon noinherit nologin;
  create role authenticated noinherit nologin;
  create role service_role noinherit nologin bypassrls;
  create schema auth;
  create table auth.users (
    id uuid primary key,
    email text unique,
    is_anonymous boolean not null default false,
    email_confirmed_at timestamptz default clock_timestamp(),
    raw_user_meta_data jsonb not null default '{}',
    raw_app_meta_data jsonb not null default '{}'
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
  $$;
  grant usage on schema auth, public to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
`;

export async function connectDatabase({ throughMigration } = {}) {
  const db = await PGlite.create();
  try {
    await migrate(db, { throughMigration });
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

export async function migrate(db, { throughMigration } = {}) {
  await db.exec(supabaseShim);
  const files = (await readdir(migrations).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  })).filter(file => file.endsWith('.sql')).sort();
  // Historical regression suites may pin a real migration filename. Current
  // feature suites omit this option and always exercise the complete schema.
  if (throughMigration !== undefined && !files.includes(throughMigration)) {
    throw new Error(`Unknown migration cutoff: ${throughMigration}`);
  }
  for (const file of files) {
    if (throughMigration !== undefined && file > throughMigration) break;
    try {
      await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    } catch (error) {
      throw new Error(`Failed to apply migration ${file}: ${error.message}`, { cause: error });
    }
  }
}

export async function addAccount(db, { id, email, metadata = {}, isAnonymous = false }) {
  await db.query('insert into auth.users (id, email, raw_user_meta_data, is_anonymous) values ($1, $2, $3, $4)', [id, email, metadata, isAnonymous]);
}

export function queryAs(db, session, statement, parameters = []) {
  if (!appRoles.has(session.role)) throw new Error('Unknown fixture role');
  return db.transaction(async tx => {
    await tx.exec(`set local role ${session.role}`);
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [session.id || '']);
    return tx.query(statement, parameters);
  });
}

export async function callRpc(db, session, name, args = {}) {
  const entries = Object.entries(args);
  if (!/^[a-z][a-z0-9_]*$/.test(name) || entries.some(([key]) => !/^p_[a-z][a-z0-9_]*$/.test(key))) {
    throw new Error('Invalid fixture RPC or parameter name');
  }
  const functions = await db.query(`
    select p.proretset
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
    where ns.nspname = 'public' and p.proname = $1 and p.prokind = 'f'
  `, [name]);
  if (functions.rows.length !== 1) throw new Error(`Fixture RPC ${name} does not have a single definition`);
  const parameters = entries.map(([, value]) => value);
  const argumentsSql = entries.map(([key], i) => `${key} => $${i + 1}`).join(', ');
  const call = `public.${name}(${argumentsSql})`;
  const set = functions.rows[0].proretset;
  const result = await queryAs(db, session, set ? `select * from ${call}` : `select ${call} as payload`, parameters);
  return set ? result.rows : result.rows[0].payload;
}
