-- Focus history, approved task batches and anonymous aggregate library statistics.
-- Every table stays private; browser access is limited to the RPCs below.
create table routinee_internal.focus_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  task_id uuid references public.occurrences(id) on delete set null,
  task_title text,
  target_seconds integer not null check (target_seconds in (900, 1500, 3000)),
  focused_seconds numeric not null default 0 check (focused_seconds >= 0 and focused_seconds <= target_seconds),
  state text not null check (state in ('running', 'paused', 'completed', 'stopped')),
  started_at timestamptz not null default clock_timestamp(),
  resumed_at timestamptz,
  ended_at timestamptz,
  check ((state = 'running') = (resumed_at is not null)),
  check ((state in ('completed', 'stopped')) = (ended_at is not null)),
  check (state <> 'completed' or focused_seconds = target_seconds)
);
create unique index one_active_focus_per_user on routinee_internal.focus_sessions (user_id)
  where state in ('running', 'paused');
create index focus_history_by_user on routinee_internal.focus_sessions (user_id, ended_at desc)
  where ended_at is not null;

-- Closed intervals preserve real focus across midnight, week boundaries and pauses.
-- There is no interval for paused time. The running interval lives in resumed_at.
create table routinee_internal.focus_segments (
  id bigint generated always as identity primary key,
  session_id uuid not null references routinee_internal.focus_sessions(id) on delete cascade,
  started_at timestamptz not null,
  ended_at timestamptz not null check (ended_at >= started_at)
);
create index focus_segments_by_session on routinee_internal.focus_segments (session_id);

-- A request UUID belongs permanently to its original account. No conversation or
-- suggestion content is retained: accepted tasks live in the normal planner.
create table routinee_internal.coach_plan_applications (
  request_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  created_ids uuid[] not null check (cardinality(created_ids) between 1 and 6),
  applied_at timestamptz not null default clock_timestamp()
);

create table routinee_internal.study_access_daily (
  material_id uuid not null references routinee_internal.study_materials(id) on delete cascade,
  day date not null,
  opens bigint not null check (opens > 0),
  primary key (material_id, day)
);
create table routinee_internal.study_access_tracking (
  singleton boolean primary key default true check (singleton),
  tracking_since timestamptz not null default clock_timestamp()
);
insert into routinee_internal.study_access_tracking (singleton) values (true);

alter table routinee_internal.focus_sessions enable row level security;
alter table routinee_internal.focus_segments enable row level security;
alter table routinee_internal.coach_plan_applications enable row level security;
alter table routinee_internal.study_access_daily enable row level security;
alter table routinee_internal.study_access_tracking enable row level security;
revoke all on routinee_internal.focus_sessions, routinee_internal.focus_segments,
  routinee_internal.coach_plan_applications, routinee_internal.study_access_daily,
  routinee_internal.study_access_tracking from public, anon, authenticated, service_role;
revoke all on sequence routinee_internal.focus_segments_id_seq from public, anon, authenticated, service_role;

-- Callers hold the per-account transaction lock before sampling their server time.
-- A delayed read completes at the true deadline rather than charging the delay.
create function routinee_internal.settle_focus(p_user uuid, p_now timestamptz, p_state text default null)
returns void language plpgsql set search_path = '' as $$
declare
  active routinee_internal.focus_sessions;
  deadline timestamptz;
  segment_end timestamptz;
  final_state text;
begin
  select * into active from routinee_internal.focus_sessions
    where user_id = p_user and state = 'running' for update;
  if not found then return; end if;
  deadline := active.resumed_at + (active.target_seconds - active.focused_seconds) * interval '1 second';
  if p_now >= deadline then
    final_state := 'completed';
    segment_end := deadline;
  elsif p_state in ('paused', 'stopped') then
    final_state := p_state;
    segment_end := greatest(active.resumed_at, p_now);
  else
    return;
  end if;

  insert into routinee_internal.focus_segments (session_id, started_at, ended_at)
    values (active.id, active.resumed_at, segment_end);
  update routinee_internal.focus_sessions set
    focused_seconds = case when final_state = 'completed' then target_seconds
      else least(target_seconds, focused_seconds + extract(epoch from segment_end - active.resumed_at)) end,
    state = final_state, resumed_at = null,
    ended_at = case when final_state in ('completed', 'stopped') then segment_end else null end
    where id = active.id;
end;
$$;

create function routinee_internal.focus_snapshot(p_user uuid, p_now timestamptz)
returns jsonb language plpgsql set search_path = '' as $$
declare
  zone text;
  day_start timestamptz;
  week_start timestamptz;
  active routinee_internal.focus_sessions;
  elapsed integer;
  today_seconds bigint;
  week_seconds bigint;
  current_json jsonb := null;
begin
  select timezone into zone from public.settings where user_id = p_user;
  zone := coalesce(zone, 'UTC');
  day_start := date_trunc('day', p_now at time zone zone) at time zone zone;
  week_start := date_trunc('week', p_now at time zone zone) at time zone zone;
  select * into active from routinee_internal.focus_sessions
    where user_id = p_user and state in ('running', 'paused');
  if found then
    elapsed := floor(least(active.target_seconds, active.focused_seconds + case when active.state = 'running'
      then greatest(0, extract(epoch from p_now - active.resumed_at)) else 0 end))::integer;
    current_json := jsonb_build_object('id', active.id, 'task_id', active.task_id, 'task_title', active.task_title,
      'state', active.state, 'target_seconds', active.target_seconds, 'elapsed_seconds', elapsed,
      'remaining_seconds', active.target_seconds - elapsed,
      'deadline', case when active.state = 'running' then
        active.resumed_at + (active.target_seconds - active.focused_seconds) * interval '1 second' else null end);
  end if;

  with intervals as (
    select segment.started_at, segment.ended_at
      from routinee_internal.focus_segments segment
      join routinee_internal.focus_sessions session on session.id = segment.session_id
      where session.user_id = p_user and segment.ended_at > week_start
    union all
    select resumed_at, p_now from routinee_internal.focus_sessions
      where user_id = p_user and state = 'running'
  )
  select floor(coalesce(sum(greatest(0, extract(epoch from least(ended_at, p_now) - greatest(started_at, day_start)))), 0))::bigint,
    floor(coalesce(sum(greatest(0, extract(epoch from least(ended_at, p_now) - greatest(started_at, week_start)))), 0))::bigint
    into today_seconds, week_seconds from intervals;

  return jsonb_build_object('server_now', p_now, 'current', current_json,
    'today_seconds', today_seconds, 'week_seconds', week_seconds,
    'completed_today', (select count(*) from routinee_internal.focus_sessions
      where user_id = p_user and state = 'completed' and ended_at >= day_start and ended_at <= p_now),
    'break_until', (select max(ended_at) + interval '5 minutes' from routinee_internal.focus_sessions
      where user_id = p_user and state = 'completed' and ended_at + interval '5 minutes' > p_now),
    'recent', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'task_title', task_title,
      'focused_seconds', floor(focused_seconds)::integer, 'ended_at', ended_at, 'state', state)
      order by ended_at desc, id) from (select * from routinee_internal.focus_sessions
        where user_id = p_user and state in ('completed', 'stopped') order by ended_at desc, id limit 10) recent), '[]'::jsonb));
end;
$$;

create function public.focus_status() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  server_now timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended('routinee.focus:' || account_id::text, 0));
  server_now := clock_timestamp();
  perform routinee_internal.settle_focus(account_id, server_now);
  return routinee_internal.focus_snapshot(account_id, server_now);
end;
$$;

create function public.focus_start(p_minutes integer, p_task uuid default null, p_expected_user uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  server_now timestamptz;
  task_title text;
begin
  if p_expected_user is not null and p_expected_user <> account_id then
    raise exception 'Your account changed. Refresh and try again.' using errcode = '42501';
  end if;
  if p_minutes is null or p_minutes not in (15, 25, 50) then
    raise exception 'Choose a 15, 25 or 50 minute session.' using errcode = '22023';
  end if;
  if p_task is not null then
    select title into task_title from public.occurrences
      where id = p_task and user_id = account_id and kind = 'task' and deleted_at is null and not is_excluded;
    if not found then raise exception 'Task unavailable.' using errcode = '42501'; end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('routinee.focus:' || account_id::text, 0));
  server_now := clock_timestamp();
  perform routinee_internal.settle_focus(account_id, server_now);
  if not exists (select 1 from routinee_internal.focus_sessions where user_id = account_id and state in ('running', 'paused')) then
    insert into routinee_internal.focus_sessions (user_id, task_id, task_title, target_seconds, state, started_at, resumed_at)
      values (account_id, p_task, task_title, p_minutes * 60, 'running', server_now, server_now);
  end if;
  return routinee_internal.focus_snapshot(account_id, server_now);
end;
$$;

create function routinee_internal.change_focus(p_session uuid, p_action text) returns jsonb
language plpgsql set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  server_now timestamptz;
  session routinee_internal.focus_sessions;
begin
  perform pg_advisory_xact_lock(hashtextextended('routinee.focus:' || account_id::text, 0));
  server_now := clock_timestamp();
  select * into session from routinee_internal.focus_sessions where id = p_session and user_id = account_id for update;
  if not found then raise exception 'Focus session unavailable.' using errcode = '42501'; end if;
  perform routinee_internal.settle_focus(account_id, server_now);
  select * into session from routinee_internal.focus_sessions where id = p_session;
  if session.state = 'running' and p_action in ('paused', 'stopped') then
    perform routinee_internal.settle_focus(account_id, server_now, p_action);
  elsif session.state = 'paused' and p_action = 'running' then
    update routinee_internal.focus_sessions set state = 'running', resumed_at = server_now where id = p_session;
  elsif session.state = 'paused' and p_action = 'stopped' then
    update routinee_internal.focus_sessions set state = 'stopped', ended_at = server_now where id = p_session;
  end if;
  return routinee_internal.focus_snapshot(account_id, server_now);
end;
$$;

create function public.focus_pause(p_session uuid) returns jsonb
language sql security definer set search_path = '' as $$ select routinee_internal.change_focus(p_session, 'paused'); $$;
create function public.focus_resume(p_session uuid) returns jsonb
language sql security definer set search_path = '' as $$ select routinee_internal.change_focus(p_session, 'running'); $$;
create function public.focus_stop(p_session uuid) returns jsonb
language sql security definer set search_path = '' as $$ select routinee_internal.change_focus(p_session, 'stopped'); $$;

create function public.coach_apply_plan(p_request uuid, p_tasks jsonb, p_expected_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_user();
  zone text;
  today date;
  entry jsonb;
  task_date date;
  task_title text;
  payload_digest text;
  previous routinee_internal.coach_plan_applications;
  created uuid[] := '{}';
  created_id uuid;
begin
  if p_expected_user is null or p_expected_user <> account_id then
    raise exception 'Your account changed. Refresh and try again.' using errcode = '42501';
  end if;
  if p_request is null or jsonb_typeof(p_tasks) is distinct from 'array' then
    raise exception 'Choose between one and six valid tasks.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_tasks) not between 1 and 6 or octet_length(p_tasks::text) > 12000 then
    raise exception 'Choose between one and six valid tasks.' using errcode = '22023';
  end if;
  payload_digest := encode(sha256(convert_to(p_tasks::text, 'UTF8')), 'hex');
  perform pg_advisory_xact_lock(hashtextextended('routinee.plan:' || p_request::text, 0));
  select * into previous from routinee_internal.coach_plan_applications where request_id = p_request for update;
  if found then
    if previous.user_id <> account_id then
      raise exception 'This plan belongs to a different account.' using errcode = '42501';
    end if;
    if previous.payload_hash <> payload_digest then
      raise exception 'This plan has already been applied with different tasks.' using errcode = '22023';
    end if;
    return jsonb_build_object('created_ids', previous.created_ids, 'count', cardinality(previous.created_ids), 'already_applied', true);
  end if;
  select timezone into zone from public.settings where user_id = account_id;
  zone := coalesce(zone, 'UTC');
  today := (clock_timestamp() at time zone zone)::date;

  -- Validate the complete batch before saving. save_item remains authoritative;
  -- any later failure rolls back both all tasks and the application metadata.
  for entry in select value from jsonb_array_elements(p_tasks) loop
    if jsonb_typeof(entry) is distinct from 'object' then
      raise exception 'Check every task title, date and deadline.' using errcode = '22023';
    end if;
    task_title := btrim(entry->>'title');
    if jsonb_typeof(entry->'title') is distinct from 'string'
      or task_title is null or char_length(task_title) not between 1 and 140
      or char_length(entry->>'title') > 140 or task_title ~ '[[:cntrl:]]'
      or jsonb_typeof(entry->'date') is distinct from 'string'
      or (entry->>'date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or jsonb_typeof(entry->'end_time') is distinct from 'string'
      or (entry->>'end_time') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      or (entry - array['title', 'date', 'end_time']::text[]) <> '{}'::jsonb then
      raise exception 'Check every task title, date and deadline.' using errcode = '22023';
    end if;
    begin
      task_date := (entry->>'date')::date;
    exception when invalid_datetime_format or datetime_field_overflow then
      raise exception 'Choose a real date for every task.' using errcode = '22023';
    end;
    if task_date < date '1900-01-01' or task_date > (today + interval '1 year')::date
      or to_char(task_date, 'YYYY-MM-DD') <> entry->>'date' then
      raise exception 'Choose dates no more than one year ahead.' using errcode = '22023';
    end if;
  end loop;

  for entry in select value from jsonb_array_elements(p_tasks) loop
    created_id := public.save_item(null, 'series', jsonb_build_object(
      'kind', 'task', 'title', btrim(entry->>'title'), 'date', entry->>'date', 'timezone', zone,
      'start_time', null, 'end_time', entry->>'end_time', 'notes', '', 'location', '', 'category', '',
      'reminder', null, 'repeat', 'none', 'weekdays', '[]'::jsonb, 'repeat_until', null, 'goal_id', null, 'goal_amount', null));
    created := array_append(created, created_id);
  end loop;
  insert into routinee_internal.coach_plan_applications (request_id, user_id, payload_hash, created_ids)
    values (p_request, account_id, payload_digest, created);
  return jsonb_build_object('created_ids', created, 'count', cardinality(created), 'already_applied', false);
end;
$$;

-- The server calls this only after fetching the private PDF successfully. The
-- explicit target is checked against the same entitlement as study_file; a JWT
-- subject on the service request cannot substitute a different target.
create function public.study_record_access(p_user uuid, p_material uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  owns_library boolean;
  access_time timestamptz := clock_timestamp();
begin
  if p_user is null or not exists (select 1 from auth.users where id = p_user) then
    raise exception 'Material access unavailable.' using errcode = '42501';
  end if;
  owns_library := exists (select 1 from routinee_internal.study_owners where user_id = p_user);
  if not exists (select 1 from routinee_internal.study_materials m where m.id = p_material
    and (owns_library or (m.published and exists (select 1 from routinee_internal.pro_memberships p
      where p.user_id = p_user and p.pro_until > access_time)))) then
    raise exception 'Material access unavailable.' using errcode = '42501';
  end if;
  if owns_library then return; end if;
  insert into routinee_internal.study_access_daily (material_id, day, opens)
    values (p_material, (access_time at time zone 'UTC')::date, 1)
    on conflict (material_id, day) do update set opens = routinee_internal.study_access_daily.opens + 1;
end;
$$;

create function public.owner_dashboard() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := routinee_internal.require_study_owner();
  server_now timestamptz := clock_timestamp();
  result jsonb;
begin
  with members as (
    select u.id, s.display_name, u.raw_user_meta_data, p.pro_until
    from auth.users u
    left join public.settings s on s.user_id = u.id
    left join routinee_internal.pro_memberships p on p.user_id = u.id
    where u.email_confirmed_at is not null
      and not exists (select 1 from routinee_internal.study_owners o where o.user_id = u.id)
  ), popularity as (
    select m.id, m.title, m.subject, sum(a.opens)::bigint as opens
    from routinee_internal.study_materials m join routinee_internal.study_access_daily a on a.material_id = m.id
    where m.published group by m.id
  )
  select jsonb_build_object(
    'verified_members', (select count(*) from members),
    'active_pro', (select count(*) from members where pro_until > server_now),
    'expiring_7_days', (select count(*) from members where pro_until > server_now and pro_until <= server_now + interval '7 days'),
    'codes', (select jsonb_build_object('created', count(*), 'used', count(*) filter (where redeemed_at is not null),
      'unused', count(*) filter (where redeemed_at is null and revoked_at is null),
      'revoked', count(*) filter (where revoked_at is not null)) from routinee_internal.pro_codes),
    'expiring', coalesce((select jsonb_agg(jsonb_build_object('display_name',
      coalesce(nullif(btrim(display_name), ''), nullif(left(btrim(raw_user_meta_data->>'display_name'), 60), ''), 'Member'),
      'pro_until', pro_until) order by pro_until, id) from (select * from members
        where pro_until > server_now and pro_until <= server_now + interval '7 days'
        order by pro_until, id limit 25) upcoming), '[]'::jsonb),
    'popular_materials', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'title', title, 'subject', subject, 'opens', opens)
      order by opens desc, id) from (select * from popularity order by opens desc, id limit 10) top_materials), '[]'::jsonb),
    'pdf_opens', (select coalesce(sum(opens), 0) from popularity),
    'tracking_since', (select tracking_since from routinee_internal.study_access_tracking where singleton)
  ) into result;
  return result;
end;
$$;

revoke all on function routinee_internal.settle_focus(uuid, timestamptz, text),
  routinee_internal.focus_snapshot(uuid, timestamptz), routinee_internal.change_focus(uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.focus_status(), public.focus_start(integer, uuid, uuid),
  public.focus_pause(uuid), public.focus_resume(uuid), public.focus_stop(uuid),
  public.coach_apply_plan(uuid, jsonb, uuid), public.owner_dashboard(), public.study_record_access(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.focus_status(), public.focus_start(integer, uuid, uuid),
  public.focus_pause(uuid), public.focus_resume(uuid), public.focus_stop(uuid),
  public.coach_apply_plan(uuid, jsonb, uuid), public.owner_dashboard() to authenticated;
grant execute on function public.study_record_access(uuid, uuid) to service_role;
