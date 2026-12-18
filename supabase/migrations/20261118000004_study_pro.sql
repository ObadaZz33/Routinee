-- Study metadata, owner identity and Pro entitlements are reachable only through
-- the explicitly granted, authenticated RPCs below. Storage remains private.
create table routinee_internal.study_owners (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp()
);

-- This distribution has no preassigned owner. Provision a verified UUID privately if needed.

create table routinee_internal.study_materials (
  id uuid primary key,
  title text not null check (char_length(title) between 1 and 160),
  subject text not null check (char_length(subject) <= 80),
  description text not null default '' check (char_length(description) <= 2000),
  filename text not null check (char_length(filename) between 1 and 180),
  bytes bigint not null check (bytes between 1 and 20971520),
  published boolean not null default true,
  created_at timestamptz not null default clock_timestamp()
);

create table routinee_internal.pro_memberships (
  user_id uuid primary key references auth.users(id) on delete cascade,
  pro_until timestamptz not null
);

create table routinee_internal.pro_codes (
  id uuid primary key default gen_random_uuid(),
  code_digest text not null unique check (code_digest ~ '^[0-9a-f]{64}$'),
  hint text not null,
  label text not null default '' check (char_length(label) <= 120),
  created_at timestamptz not null default clock_timestamp(),
  created_by uuid references auth.users(id) on delete set null,
  redeemed_at timestamptz,
  redeemed_by uuid references auth.users(id) on delete set null,
  revoked_at timestamptz,
  check (redeemed_at is null or revoked_at is null)
);

create table routinee_internal.pro_redemption_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  attempted_at timestamptz not null default clock_timestamp()
);
create index pro_attempts_by_user_time on routinee_internal.pro_redemption_attempts (user_id, attempted_at);

alter table routinee_internal.study_owners enable row level security;
alter table routinee_internal.study_materials enable row level security;
alter table routinee_internal.pro_memberships enable row level security;
alter table routinee_internal.pro_codes enable row level security;
alter table routinee_internal.pro_redemption_attempts enable row level security;
revoke all on routinee_internal.study_owners, routinee_internal.study_materials,
  routinee_internal.pro_memberships, routinee_internal.pro_codes,
  routinee_internal.pro_redemption_attempts from public, anon, authenticated;

create function routinee_internal.require_study_owner() returns uuid
language plpgsql stable set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
begin
  if not exists (select 1 from routinee_internal.study_owners where user_id = account_id) then
    raise exception 'Owner permission required.' using errcode = '42501';
  end if;
  return account_id;
end;
$$;

create function public.study_catalog() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  owns_library boolean;
  expires_at timestamptz;
begin
  select exists (select 1 from routinee_internal.study_owners where user_id = account_id) into owns_library;
  select pro_until into expires_at from routinee_internal.pro_memberships where user_id = account_id;
  return jsonb_build_object(
    'is_owner', owns_library,
    'is_pro', owns_library or coalesce(expires_at > statement_timestamp(), false),
    'pro_until', expires_at,
    'materials', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id, 'title', m.title, 'subject', m.subject, 'description', m.description,
        'filename', m.filename, 'bytes', m.bytes, 'published', m.published, 'created_at', m.created_at
      ) order by m.created_at desc, m.id)
      from routinee_internal.study_materials m where m.published or owns_library
    ), '[]'::jsonb)
  );
end;
$$;

create function public.study_publish(p_id uuid, p_title text, p_subject text,
  p_description text, p_filename text, p_bytes bigint) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_study_owner();
begin
  if p_id is null or p_title is null or char_length(btrim(p_title)) not between 1 and 160
    or char_length(btrim(coalesce(p_subject, ''))) > 80
    or char_length(coalesce(p_description, '')) > 2000 then
    raise exception 'Choose a valid title, subject and description.' using errcode = '22023';
  end if;
  if p_bytes is null or p_bytes not between 1 and 20971520 then
    raise exception 'Choose a valid PDF size up to 20 MiB.' using errcode = '22023';
  end if;
  if p_filename is null or char_length(p_filename) not between 1 and 180
    or p_filename !~* '\.pdf$' or p_filename ~ '[/\\]' or p_filename ~ '[[:cntrl:]]' then
    raise exception 'Choose a valid PDF filename.' using errcode = '22023';
  end if;
  insert into routinee_internal.study_materials (id, title, subject, description, filename, bytes, published)
  values (p_id, btrim(p_title), btrim(coalesce(p_subject, '')), coalesce(p_description, ''), p_filename, p_bytes, true)
  on conflict (id) do update set title = excluded.title, subject = excluded.subject,
    description = excluded.description, filename = excluded.filename, bytes = excluded.bytes, published = true;
  return p_id;
end;
$$;

create function public.study_set_published(p_id uuid, p_published boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_study_owner();
begin
  if p_id is null or p_published is null then
    raise exception 'Choose a valid publication state.' using errcode = '22023';
  end if;
  update routinee_internal.study_materials set published = p_published where id = p_id;
  if not found then
    raise exception 'Material unavailable.' using errcode = '42501';
  end if;
end;
$$;

create function public.study_file(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  owns_library boolean;
  material routinee_internal.study_materials;
begin
  select exists (select 1 from routinee_internal.study_owners where user_id = account_id) into owns_library;
  select * into material from routinee_internal.study_materials m where m.id = p_id
    and (owns_library or (m.published and exists (
      select 1 from routinee_internal.pro_memberships p
      where p.user_id = account_id and p.pro_until > statement_timestamp()
    )));
  if not found then
    raise exception 'Material access unavailable.' using errcode = '42501';
  end if;
  return jsonb_build_object('storage_path', 'materials/' || material.id::text || '.pdf',
    'filename', material.filename, 'bytes', material.bytes);
end;
$$;

create function public.pro_generate_codes(p_count integer, p_label text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_study_owner();
  generated jsonb := '[]'::jsonb;
  secret text;
  formatted text;
  saved routinee_internal.pro_codes;
begin
  if p_count is null or p_count not between 1 and 50 then
    raise exception 'Choose between 1 and 50 codes.' using errcode = '22023';
  end if;
  if char_length(coalesce(p_label, '')) > 120 then
    raise exception 'Choose a label up to 120 characters.' using errcode = '22023';
  end if;
  for i in 1..p_count loop
    secret := upper(replace(gen_random_uuid()::text, '-', ''));
    formatted := 'RTN-' || substr(secret, 1, 8) || '-' || substr(secret, 9, 8)
      || '-' || substr(secret, 17, 8) || '-' || substr(secret, 25, 8);
    insert into routinee_internal.pro_codes (code_digest, hint, label, created_by)
    values (encode(sha256(convert_to('RTN' || secret, 'UTF8')), 'hex'),
      'RTN-••••-' || right(secret, 4), btrim(coalesce(p_label, '')), account_id)
    returning * into saved;
    generated := generated || jsonb_build_array(jsonb_build_object(
      'id', saved.id, 'code', formatted, 'hint', saved.hint, 'label', saved.label, 'created_at', saved.created_at
    ));
  end loop;
  return generated;
end;
$$;

create function public.pro_codes() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_study_owner();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'hint', c.hint,
    'label', c.label, 'created_at', c.created_at, 'redeemed_at', c.redeemed_at, 'revoked_at', c.revoked_at)
    order by c.created_at desc, c.id) from routinee_internal.pro_codes c), '[]'::jsonb);
end;
$$;

create function public.pro_revoke_code(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_study_owner();
begin
  update routinee_internal.pro_codes set revoked_at = coalesce(revoked_at, clock_timestamp())
    where id = p_id and redeemed_at is null;
  if not found then
    raise exception 'Choose an unused code.' using errcode = '22023';
  end if;
end;
$$;

create function public.pro_redeem(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  attempt_time timestamptz;
  normalized text;
  code_row routinee_internal.pro_codes;
  expires_at timestamptz;
begin
  -- Account serialization protects both the rolling limit and entitlement
  -- stacking, including the account's very first redemption.
  perform pg_advisory_xact_lock(hashtextextended('routinee.pro:' || account_id::text, 0));
  attempt_time := clock_timestamp();
  if char_length(p_code) <= 128 then
    normalized := upper(regexp_replace(p_code, '[[:space:]-]', '', 'g'));
  end if;
  if normalized ~ '^RTN[0-9A-F]{32}$' then
    -- Every contender takes this row lock before inspecting its lifecycle.
    select * into code_row from routinee_internal.pro_codes
      where code_digest = encode(sha256(convert_to(normalized, 'UTF8')), 'hex') for update;
  end if;

  -- Successful retries are harmless even after expiry, and cannot add time.
  if code_row.redeemed_at is not null and code_row.redeemed_by = account_id then
    select pro_until into expires_at from routinee_internal.pro_memberships where user_id = account_id;
    return jsonb_build_object('ok', true, 'message', 'This code has already been applied.', 'pro_until', expires_at);
  end if;

  delete from routinee_internal.pro_redemption_attempts a
    where a.user_id = account_id and a.attempted_at <= attempt_time - interval '15 minutes';
  if (select count(*) from routinee_internal.pro_redemption_attempts where user_id = account_id) >= 10 then
    return jsonb_build_object('ok', false, 'message', 'Too many attempts. Try again in 15 minutes.');
  end if;
  insert into routinee_internal.pro_redemption_attempts (user_id, attempted_at) values (account_id, attempt_time);

  -- Return failures instead of raising: failed-code attempts must commit.
  if code_row.id is null or code_row.redeemed_at is not null or code_row.revoked_at is not null then
    return jsonb_build_object('ok', false, 'message', 'Unable to redeem this code.');
  end if;
  insert into routinee_internal.pro_memberships (user_id, pro_until)
    values (account_id, attempt_time + interval '168 hours')
  on conflict (user_id) do update set pro_until = greatest(routinee_internal.pro_memberships.pro_until, attempt_time) + interval '168 hours'
  returning pro_until into expires_at;
  update routinee_internal.pro_codes set redeemed_at = attempt_time, redeemed_by = account_id where id = code_row.id;
  return jsonb_build_object('ok', true, 'message', 'Seven days of Pro added.', 'pro_until', expires_at);
end;
$$;

revoke all on function routinee_internal.require_study_owner() from public, anon, authenticated;
revoke all on function public.study_catalog(), public.study_publish(uuid, text, text, text, text, bigint),
  public.study_set_published(uuid, boolean), public.study_file(uuid), public.pro_generate_codes(integer, text),
  public.pro_codes(), public.pro_revoke_code(uuid), public.pro_redeem(text) from public, anon, authenticated;
grant execute on function public.study_catalog(), public.study_publish(uuid, text, text, text, text, bigint),
  public.study_set_published(uuid, boolean), public.study_file(uuid), public.pro_generate_codes(integer, text),
  public.pro_codes(), public.pro_revoke_code(uuid), public.pro_redeem(text) to authenticated;
